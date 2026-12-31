/**
 * Script engine for headless (`-p` / piped / `--json`) runs:
 * - Structured NDJSON output (`session` | `text` | `tool` | `result` | `error`) with zero system prompt,
 *   model internals, or secrets.
 * - Exit code classification (0 done, 1 failed, 2 wrong use, 4 not signed in or not paid, 5 refused because nobody could be asked).
 * - Initial `--effort` enforcement and `-f` text/image attachment delivery.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import type { Level } from "../models/defaults.ts";
import type { Mode } from "../tools/safety.ts";
import type { Secrets } from "../tools/secrets.ts";
import { inScript, NEEDS, PICTURE_TOO_LARGE_FOR_FREE, TOO_LITTLE_FREE, TOO_LONG, TOO_LONG_FOR_FREE } from "../words.ts";
import { CANT_SEE } from "./attachments.ts";
import { toPiLevel } from "./models.ts";
import type { ScriptAttachments } from "./script-files.ts";

/** Exit codes for RobinCLI script runs (FORM.md section 13). */
export const SCRIPT_EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  auth: 4,
  refused: 5,
} as const;

export type ScriptUsage = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
};

export type ScriptRefusal = {
  tool: string;
  reason: string;
};

export type ScriptEvent =
  | { type: "session"; id: string; model: string | null; mode: Mode; effort?: string; saved: boolean }
  | { type: "text"; text: string }
  | { type: "tool"; id: string; name: string; input: unknown; status: "ok" | "error" | "refused"; output: string; durationMs?: number; parentId?: string }
  | { type: "result"; ok: boolean; exitCode: number; session: string | null; model: string | null; text: string; usage: ScriptUsage; refused: boolean; refusals?: ScriptRefusal[] }
  | { type: "error"; message: string; exitCode: number };

const FREE_BILLING = new Set([TOO_LONG_FOR_FREE, PICTURE_TOO_LARGE_FOR_FREE, TOO_LITTLE_FREE]);

/** Maps an assistant-level error to FORM section 13 exit codes (4 auth/payment, 5 unasked route refusal, 1 failed). */
export function scriptExitForAssistantError(link: Pick<AccountLink, "state">, rawError: string, finalMessage: string): number {
  const { kind } = link.state;
  if (kind === "revoked" || kind === "noCredit" || kind === "planUsed") return SCRIPT_EXIT.auth;
  if (NEEDS.test(rawError) || NEEDS.test(finalMessage)) return SCRIPT_EXIT.auth;
  if (FREE_BILLING.has(finalMessage) || finalMessage.startsWith(TOO_LITTLE_FREE)) return SCRIPT_EXIT.auth;
  return SCRIPT_EXIT.failed;
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part): part is { type: string; text?: string } => typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text")
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .join("");
}

function toolResultText(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  return contentText((result as { content?: unknown }).content);
}

const MAX_TOOL_OUTPUT = 8_192;
function clipOutput(text: string): string {
  return text.length > MAX_TOOL_OUTPUT ? `${text.slice(0, MAX_TOOL_OUTPUT)}…` : text;
}

export type ScriptControllerOptions = {
  json: boolean;
  emitStdout: (chunk: string) => void;
  mode: () => Mode;
  effort?: Level;
  attachments?: ScriptAttachments;
  keys: Pick<Secrets, "hide" | "hideIn">;
  link: Pick<AccountLink, "state">;
};

export class ScriptController {
  private readonly json: boolean;
  private readonly emitStdout: (chunk: string) => void;
  private readonly mode: () => Mode;
  private readonly effort: Level | undefined;
  private attachments: ScriptAttachments | undefined;
  private readonly keys: Pick<Secrets, "hide" | "hideIn">;
  private readonly link: Pick<AccountLink, "state">;

  private sessionId: string | null = null;
  private modelId: string | null = null;
  private saved = true;
  private effortApplied = false;
  private sessionEmitted = false;
  private finished = false;

  private detail: string | undefined;
  private status: number | undefined;
  private rawError: string | undefined;
  private failure: { exitCode: number; message: string } | undefined;
  private readonly waiting = new Set<string>();
  private blockedRoute = false;
  // Pi forwards tool errors as text. A program can print the same words as a question.
  readonly unasked = (id?: string): void => {
    if (id === undefined) this.blockedRoute = true;
    else this.waiting.add(id);
  };
  private readonly refusals: ScriptRefusal[] = [];
  private readonly toolInputs = new Map<string, unknown>();
  private emittedText = "";
  private lastText = "";
  private readonly usage: ScriptUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };

  constructor(options: ScriptControllerOptions) {
    this.json = options.json;
    this.emitStdout = options.emitStdout;
    this.mode = options.mode;
    this.effort = options.effort;
    this.attachments = options.attachments;
    this.keys = options.keys;
    this.link = options.link;
  }

  // Print mode sends disk errors and completed-but-truncated answers to stderr.
  // Keep the same words for the final JSON event when the model itself did not report an error.
  readonly notice = (detail: string): void => {
    if (detail.trim()) this.detail = detail.trim();
  };

  private emit(event: ScriptEvent): void {
    if (!this.json) return;
    this.emitStdout(`${JSON.stringify(this.keys.hideIn(event))}\n`);
  }

  /** Runs before `limits` and `repair`: records raw provider errors and enforces `--effort` after `plan.ts`. */
  readonly beforeLimits = (pi: ExtensionAPI): void => {
    pi.on("before_agent_start", (_event, ctx) => {
      if (this.effort && !this.effortApplied && ctx.model) {
        this.effortApplied = true;
        const target = toPiLevel(this.effort);
        if (pi.getThinkingLevel() !== target) pi.setThinkingLevel(target);
      }
    });
    pi.on("message_start", ({ message }) => {
      if (message.role === "assistant") this.rawError = undefined;
    });
    pi.on("after_provider_response", ({ status }) => { this.status = status; });
    pi.on("message_end", ({ message }) => {
      if (message.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted")) {
        this.rawError = message.errorMessage ?? "";
      }
    });
  };

  /** Runs after `guard` and `claude`, before `secrets`: attaches `-f` files and validates vision capability. */
  readonly attachInput = (pi: ExtensionAPI): void => {
    pi.on("input", (event, ctx) => {
      if (event.source === "extension" || !this.attachments) return { action: "continue" };
      const attached = this.attachments;
      this.attachments = undefined;
      if (attached.images.length > 0 && ctx.model && !ctx.model.input.includes("image")) {
        const message = inScript(CANT_SEE);
        this.failure = { exitCode: SCRIPT_EXIT.usage, message };
        process.stderr.write(`${message}\n`);
        return { action: "handled" };
      }
      if (!attached.text && !attached.images.length) return { action: "continue" };
      const base = event.text.trim() ? event.text : "";
      const text = [base, attached.text].filter(Boolean).join("\n\n");
      const images = [...(event.images ?? []), ...attached.images];
      return { action: "transform", text, ...(images.length ? { images } : {}) };
    });
  };

  /** Runs after `limits`, `repair`, and `secrets`: emits structured JSON events and tracks exit state. */
  readonly afterLimits = (pi: ExtensionAPI): void => {
    pi.on("session_start", (_event, ctx) => {
      this.sessionId = ctx.sessionManager.getSessionId();
      this.modelId = ctx.model?.id ?? null;
      this.saved = Boolean(ctx.sessionManager.getSessionFile());
    });

    pi.on("before_agent_start", (_event, ctx) => {
      this.sessionId = ctx.sessionManager.getSessionId();
      this.modelId = ctx.model?.id ?? this.modelId;
      this.saved = Boolean(ctx.sessionManager.getSessionFile());
      if (!this.sessionEmitted) {
        this.sessionEmitted = true;
        const level = pi.getThinkingLevel();
        const effort = ctx.model?.reasoning ? level : undefined;
        this.emit({
          type: "session",
          id: this.sessionId,
          model: this.modelId,
          mode: this.mode(),
          ...(effort ? { effort } : {}),
          saved: this.saved,
        });
      }
    });

    pi.on("tool_execution_start", ({ toolCallId, args }) => {
      this.toolInputs.set(toolCallId, this.keys.hideIn(args ?? {}));
    });

    pi.on("tool_execution_end", ({ toolCallId, toolName, result, isError, durationMs, parentToolCallId }) => {
      const input = this.toolInputs.get(toolCallId) ?? {};
      this.toolInputs.delete(toolCallId);
      const rawOutput = toolResultText(result);
      const refused = this.waiting.delete(toolCallId) && isError;
      const hidden = this.keys.hide(rawOutput);
      const output = clipOutput(hidden);
      if (refused) {
        this.refusals.push({ tool: toolName, reason: hidden });
      }
      this.emittedText = "";
      this.emit({
        type: "tool",
        id: toolCallId,
        name: toolName,
        input,
        status: refused ? "refused" : isError ? "error" : "ok",
        output,
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(parentToolCallId ? { parentId: parentToolCallId } : {}),
      });
    });

    pi.on("message_end", ({ message }, ctx) => {
      if (message.role !== "assistant") return;
      this.modelId = message.model ?? ctx.model?.id ?? this.modelId;
      if (message.usage) {
        this.usage.input += message.usage.input ?? 0;
        this.usage.output += message.usage.output ?? 0;
        this.usage.cacheRead += message.usage.cacheRead ?? 0;
        this.usage.cacheWrite += message.usage.cacheWrite ?? 0;
        this.usage.total += message.usage.totalTokens ?? 0;
      }
      if (message.stopReason === "error" || message.stopReason === "aborted") {
        const finalMessage = message.errorMessage ?? `Request ${message.stopReason}`;
        const exitCode = this.blockedRoute ? SCRIPT_EXIT.refused : this.status === 401 || this.status === 402 ? SCRIPT_EXIT.auth : scriptExitForAssistantError(this.link, this.rawError ?? finalMessage, finalMessage);
        this.failure = { exitCode, message: this.keys.hide(finalMessage) };
        return;
      }
      this.failure = undefined;
      this.blockedRoute = false;
      this.rawError = undefined;
      const text = this.keys.hide(contentText(message.content));
      if (text) {
        const delta = this.emittedText && text.startsWith(this.emittedText) ? text.slice(this.emittedText.length) : text;
        this.lastText = text;
        this.emittedText = text;
        if (delta) this.emit({ type: "text", text: delta });
      }
    });

    pi.on("session_compact_failed", ({ reason }) => {
      if (reason === "overflow") {
        this.failure = { exitCode: SCRIPT_EXIT.failed, message: inScript(TOO_LONG) };
      }
    });
  };

  /** Emits the terminal JSON event (if `--json`) and returns the authoritative FORM section 13 exit code. */
  finalize(piExitCode: number | undefined): number {
    const code = this.failure
      ? this.failure.exitCode
      : piExitCode && piExitCode !== 0
        ? piExitCode
        : this.refusals.length > 0
          ? SCRIPT_EXIT.refused
          : SCRIPT_EXIT.ok;

    if (this.json && !this.finished) {
      this.finished = true;
      if (code === SCRIPT_EXIT.ok) {
        this.emit({
          type: "result",
          ok: true,
          exitCode: SCRIPT_EXIT.ok,
          session: this.sessionId,
          model: this.modelId,
          text: this.lastText,
          usage: { ...this.usage },
          refused: false,
        });
      } else if (code === SCRIPT_EXIT.refused && !this.failure) {
        this.emit({
          type: "result",
          ok: false,
          exitCode: SCRIPT_EXIT.refused,
          session: this.sessionId,
          model: this.modelId,
          text: this.lastText,
          usage: { ...this.usage },
          refused: true,
          refusals: this.refusals,
        });
      } else {
        this.emit({
          type: "error",
          message: this.failure?.message ?? this.detail ?? "I couldn't finish this run.",
          exitCode: code,
        });
      }
    }
    return code;
  }
}
