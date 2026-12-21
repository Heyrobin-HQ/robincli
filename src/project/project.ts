/**
 * A project folder in a conversation: the tree a Work turn sends, the eight tools run here with their approvals asked
 * in the terminal, and the record of what changed for /undo and /diff.
 *
 * What asks, as the design says: every command (once, always for this exact text in this project, or no), every
 * delete, and each edit while edits are "ask" (where "allow edits in this project" switches to "auto"). With nobody to
 * ask, anything that would ask is refused and recorded; a one-shot can allow edits (--allow-edit) and exact commands
 * (--allow-run) in advance, never a delete. Plan mode refuses every change and command.
 *
 * Local MCP tools (mcp/local.ts) ask the same way: every call, unless that tool is allowed always in this project or,
 * in a one-shot, with --allow-tool server/tool. Plan mode holds them unless the server marks the tool read-only.
 */
import type { EditMode } from "../args.ts";
import type { AgentMessage } from "../agent-turn.ts";
import { movesMoney } from "../calls.ts";
import { clean } from "../io.ts";
import type { RunResult } from "../output.ts";
import type { Choice, Prompter } from "../prompts.ts";
import type { Renderer } from "../render.ts";
import type { ProjectApprovals } from "./approvals.ts";
import type { Checkpoints } from "./checkpoints.ts";
import { statLabel } from "./diff.ts";
import { PLAN_PREFIX, RULES_TAG, readRules, rulesBlock } from "./instructions.ts";
import { commandOutput, runShell } from "./shell.ts";
import { PLAN_BLOCKED, PLAN_REFUSAL, cut, isWorkTool, runTool, type ChangeOp, type EditProposal, type ToolContext } from "./tools.ts";
import { treeSummary, WORK_NAME_CHARS } from "./tree.ts";
import type { Workspace } from "./workspace.ts";
import type { DeclaredTool, LocalTools } from "../mcp/local.ts";

export type WorkInfo = { name: string; tree: string; local: true; tools?: DeclaredTool[] };
export type ClientCall = { id: string; name: string; arguments: string };
export type ClientResults = Record<string, { ok: boolean; output: string }>;

export const MODE_LABEL: Record<EditMode, string> = { ask: "edits ask first", auto: "edits auto", plan: "plan mode" };

export interface ProjectOptions {
  mode: EditMode;
  allowEdit: boolean;
  allowRun: readonly string[];
  /** One-shot only: these local MCP tools (`server/tool`) run without asking. */
  allowTools?: readonly string[];
  local?: LocalTools | null;
}

const ONCE_ALWAYS_NO: Choice[] = [
  { key: "y", label: "once", long: "Yes, once", aliases: ["yes"] },
  { key: "a", label: "always in this project", long: "Yes, and always in this project", aliases: ["always"] },
  { key: "n", label: "no", long: "No", aliases: ["no"] },
];
/** For a local tool that may move money: yes this once, or no. Never "always". */
const ONCE_NO: Choice[] = [
  { key: "y", label: "once", long: "Yes, this once", aliases: ["yes"] },
  { key: "n", label: "no", long: "No", aliases: ["no"] },
];
const MONEY_WARNING = "Its name says it may move money or change an order, so it asks every time and never runs unasked.";

export class Project {
  readonly ws: Workspace;
  readonly approvals: ProjectApprovals;
  readonly checkpoints: Checkpoints;
  mode: EditMode;
  readonly local: LocalTools | null;
  private readonly allowEdit: boolean;
  private readonly allowRun: ReadonlySet<string>;
  private readonly allowTools: ReadonlySet<string>;

  constructor(ws: Workspace, approvals: ProjectApprovals, checkpoints: Checkpoints, options: ProjectOptions) {
    this.ws = ws;
    this.approvals = approvals;
    this.checkpoints = checkpoints;
    this.mode = options.mode;
    this.allowEdit = options.allowEdit;
    this.allowRun = new Set(options.allowRun);
    this.allowTools = new Set(options.allowTools ?? []);
    this.local = options.local ?? null;
  }

  async work(): Promise<WorkInfo> {
    const listing = await this.ws.list("");
    const tools = this.local?.declared() ?? [];
    return { name: this.ws.name.slice(0, WORK_NAME_CHARS), tree: treeSummary(listing.entries, listing.truncated), local: true, ...(tools.length ? { tools } : {}) };
  }

  /** Stops the local MCP servers. */
  async close(): Promise<void> {
    await this.local?.close();
  }

  /** Switches the edit mode; "auto" and "ask" are remembered for this folder, plan is for this session. */
  async setMode(mode: EditMode): Promise<void> {
    this.mode = mode;
    if (mode !== "plan") await this.approvals.setEditsAuto(this.ws.id, this.ws.name, mode === "auto");
  }

  /** The message as it goes: the rules file when the conversation hasn't seen it, plan mode, then the words. */
  async compose(text: string, transcript: readonly AgentMessage[]): Promise<string> {
    const parts: string[] = [];
    const seen = transcript.some((message) => message.role === "user" && message.content.includes(RULES_TAG));
    if (!seen) {
      const rules = await readRules(this.ws).catch(() => null);
      if (rules) parts.push(rulesBlock(rules));
    }
    if (this.mode === "plan") parts.push(PLAN_PREFIX);
    parts.push(text);
    return parts.join("\n\n");
  }

  changes(): RunResult["changes"] {
    return this.checkpoints.changed.map((op) => {
      if (op.type === "write") return { path: op.path, change: op.before === null ? "created" as const : "edited" as const };
      if (op.type === "move") return { path: op.from, change: "moved" as const, to: op.to };
      return { path: op.path, change: "deleted" as const };
    });
  }

  /** Runs one pause's calls, in order, and returns their results for the server. */
  hook(renderer: Renderer, prompter: Prompter | null, refused: RunResult["refused"]): (calls: ClientCall[], signal: AbortSignal) => Promise<ClientResults> {
    return async (calls, signal) => {
      const results: ClientResults = {};
      for (const call of calls) {
        if (signal.aborted) break;
        if (this.local?.origin(call.name)) {
          results[call.id] = await this.localCall(renderer, prompter, refused, call, signal);
          continue;
        }
        if (!isWorkTool(call.name)) {
          results[call.id] = { ok: false, output: `${call.name} is not available in RobinCLI.` };
          continue;
        }
        if (this.mode === "plan" && PLAN_BLOCKED.has(call.name)) {
          renderer.line(`  held by plan mode: ${clean(call.name)}`, "yellow");
          results[call.id] = { ok: false, output: PLAN_REFUSAL };
          continue;
        }
        const seen = { diff: false };
        const context: ToolContext = {
          ws: this.ws,
          signal,
          confirm: (question) => this.yesNo(renderer, prompter, refused, "delete_file", question),
          approve: (change) => this.approveChange(renderer, prompter, refused, change, seen),
          command: (command, commandSignal) => this.command(renderer, prompter, refused, command, commandSignal),
          onChange: (op) => {
            this.checkpoints.record(op);
            if (!seen.diff) this.showChange(renderer, op);
          },
        };
        const outcome = await runTool(call.name, call.arguments, context);
        if (call.name !== "run") renderer.toolDone(outcome.summary, outcome.ok);
        results[call.id] = { ok: outcome.ok, output: cut(outcome.output) };
      }
      return results;
    };
  }

  /**
   * One local MCP tool call: shown, asked unless allowed, then run on its server. A tool whose name says it may move
   * money (calls.ts movesMoney) asks every time: no "always", and neither a saved allowance nor --allow-tool covers it.
   */
  private async localCall(renderer: Renderer, prompter: Prompter | null, refused: RunResult["refused"], call: ClientCall, signal: AbortSignal): Promise<{ ok: boolean; output: string }> {
    const origin = this.local!.origin(call.name)!;
    const key = `${origin.server}/${origin.tool}`;
    const declined = { ok: false, output: `The user declined to run ${key}. It did not run. Continue without it, or ask them.` };
    renderer.endLine();
    renderer.localTool(key, call.arguments);
    if (this.mode === "plan" && !origin.readOnly) {
      renderer.line("        held by plan mode", "yellow");
      return { ok: false, output: PLAN_REFUSAL };
    }
    const money = movesMoney(origin.tool);
    if (money || (!this.allowTools.has(key) && !this.approvals.isToolAllowed(this.ws.id, key))) {
      if (!prompter) {
        refused.push({ kind: "tool", name: key, summary: call.arguments.slice(0, 200) });
        renderer.line(money ? `        Not run: ${clean(key)} may move money, so it asks every time, and nobody could answer.` : `        Not run: local tools ask first, and nobody could answer. --allow-tool ${clean(key)} allows it in a one-shot.`, "yellow");
        return declined;
      }
      const answer = await prompter.choose("", money ? ONCE_NO : ONCE_ALWAYS_NO, { indent: "        ", title: `Run ${key}?`, detail: [call.arguments.replace(/\s+/g, " ").slice(0, 300)], ...(money ? { warning: MONEY_WARNING } : {}) });
      if (answer === "a") await this.approvals.allowTool(this.ws.id, this.ws.name, key);
      else if (answer !== "y") {
        renderer.line("        Not run.", "dim");
        return declined;
      }
    }
    const result = await this.local!.call(call.name, call.arguments, signal);
    renderer.localToolEnd(result.ok, result.output);
    return { ok: result.ok, output: cut(result.output) };
  }

  private showChange(renderer: Renderer, op: ChangeOp): void {
    if (op.type === "write") renderer.diff(op.before, op.after, 16);
  }

  private async yesNo(renderer: Renderer, prompter: Prompter | null, refused: RunResult["refused"], tool: string, question: string): Promise<boolean> {
    if (!prompter) {
      refused.push({ kind: "tool", name: tool, summary: question.slice(0, 200) });
      renderer.line(`  Declined: ${clean(question)} Nobody could answer.`, "yellow");
      return false;
    }
    renderer.endLine();
    const answer = await prompter.choose(clean(question), [{ key: "y", label: "yes", long: "Yes", aliases: ["yes"] }, { key: "n", label: "no", long: "No", aliases: ["no"] }], { indent: "  " });
    return answer === "y";
  }

  private async approveChange(renderer: Renderer, prompter: Prompter | null, refused: RunResult["refused"], change: EditProposal, seen: { diff: boolean }): Promise<boolean> {
    if (change.kind === "delete") {
      const what = change.folder ? `${change.path} and the ${change.files} file${change.files === 1 ? "" : "s"} in it` : change.path;
      renderer.change("delete", what);
      return this.yesNo(renderer, prompter, refused, "delete_file", `Delete ${what}? It is removed from disk.`);
    }
    if (this.mode === "auto" || this.allowEdit) return true;
    renderer.endLine();
    if (change.kind === "write") {
      const stat = statLabel(change.before, change.after);
      renderer.change(change.before === null ? "create" : "edit", change.path, stat);
      renderer.diff(change.before, change.after, 60);
      seen.diff = true;
    } else {
      renderer.change("move", `${change.from} → ${change.to}`);
    }
    const summary = change.kind === "write" ? `${change.before === null ? "create" : "edit"} ${change.path}` : `move ${change.from} to ${change.to}`;
    if (!prompter) {
      refused.push({ kind: "tool", name: change.kind === "write" ? "edit_file" : "move_file", summary });
      renderer.line("    Skipped: edits ask first, and nobody could answer. --allow-edit allows them in a one-shot.", "yellow");
      return false;
    }
    const title = `${summary[0]!.toUpperCase()}${summary.slice(1)}?`;
    const answer = await prompter.choose("Apply?", [{ key: "y", label: "yes", long: "Yes", aliases: ["yes"] }, { key: "a", label: "allow edits in this project", long: "Yes, and allow edits in this project from now on", aliases: ["always"] }, { key: "n", label: "no", long: "No", aliases: ["no"] }], { indent: "  ", title: clean(title) });
    if (answer === "a") {
      await this.setMode("auto");
      renderer.line(`  Edits in ${clean(this.ws.name)} now run without asking. /edits ask turns that off.`, "dim");
      return true;
    }
    return answer === "y";
  }

  private async command(renderer: Renderer, prompter: Prompter | null, refused: RunResult["refused"], command: string, signal: AbortSignal): Promise<{ ok: boolean; output: string }> {
    renderer.endLine();
    renderer.commandStart(command, this.ws.root);
    const declined = () => ({ ok: false, output: commandOutput(command, { approved: false, exitCode: null, signal: null, timedOut: false, stopped: false, output: "", truncated: false }) });
    const allowed = this.allowRun.has(command) || this.approvals.isAllowed(this.ws.id, command);
    if (!allowed) {
      if (!prompter) {
        refused.push({ kind: "tool", name: "run", summary: command.slice(0, 200) });
        renderer.line("        Not run: every command asks, and nobody could answer. --allow-run \"<command>\" allows it in a one-shot.", "yellow");
        return declined();
      }
      const answer = await prompter.choose("", ONCE_ALWAYS_NO, { indent: "        ", title: "Run this command?", detail: [`$ ${clean(command)}`, `in ${clean(this.ws.root)}`] });
      if (answer === "a") await this.approvals.allow(this.ws.id, this.ws.name, command);
      else if (answer !== "y") {
        renderer.line("        Not run.", "dim");
        return declined();
      }
    }
    const result = await runShell(command, this.ws.root, signal, (text) => renderer.commandOutput(text));
    renderer.commandOutput(null);
    const ending = result.timedOut ? "stopped after 10 minutes" : result.stopped ? "stopped" : `exit ${result.exitCode ?? result.signal ?? "?"}`;
    renderer.commandEnd(`${ending} · ${(result.ms / 1000).toFixed(1)}s`, result.exitCode === 0);
    return { ok: result.exitCode === 0, output: commandOutput(command, result) };
  }
}
