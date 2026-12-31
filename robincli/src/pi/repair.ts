/** Mends what a model got almost right, before Pi acts on it, and keeps it from going in circles or ending without a word. */
import { isRetryableAssistantError } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { inHeredoc } from "../tools/patch.ts";
import { type Args, fixJson, readWritten, toolArgs, toolName, writtenCall } from "../tools/repair.ts";
import type { Secrets } from "../tools/secrets.ts";
import { type Message, truth } from "../tools/truth.ts";
import { CUT, LOOPED, NO_ANSWER, ONLY_WROTE } from "../words.ts";

type ToolCall = { type: "toolCall"; id: string; name: string; arguments: Args; argumentsError?: string };

/**
 * Calls in a row that returned nothing new: the third is told so, from the sixth on they aren't run, and a model that
 * still goes on is stopped at the eighth. The first two numbers are Droid's (its post of 2026-10-29).
 */
const WARN = 3;
const REFUSE = 6;
const STOP = 8;
/** Changes to files that fail one after the other, whatever they say, end at the same number. In 400 public runs it was never more than three. */
const CHANGES = /^(edit|write|apply_patch)$/;
const MAX_NUDGES = 2;
/** Pi puts what the model sent behind this line when it could not read it. */
const RECEIVED = "\n\nReceived arguments:\n";
/** How much of a written call is said back. */
const SHOWN = 500;

/** Why an answer isn't the end yet, and what the model hears then. */
const NUDGES = {
  cut: "Your last reply was cut off. Go on exactly where it stopped.",
  empty: "Your last reply was empty. Continue the task, or say that it is done.",
  /**
   * From OpenClaw (MIT, Copyright (c) 2026 OpenClaw Foundation), src/agents/embedded-agent-runner/run/
   * incomplete-turn-recovery.ts at 2c3e5d2. We only ask. A call that was written down is never run, it may be an example.
   */
  wrote: "You wrote a tool call as text, so nothing ran for that call. Continue from the current state and call the tool natively through the tool interface. Do not print tool-call JSON or markup as your answer.",
};

/** `takes`: the parameters of a tool, for a call that can't be mended. */
function mend(call: ToolCall, tools: string[], takes: (tool: string) => string): ToolCall | undefined {
  const name = toolName(call.name, tools);
  const { argumentsError, ...rest } = call;
  const raw = argumentsError?.split(RECEIVED)[1];
  const fixed = raw === undefined ? undefined : fixJson(raw);
  if (argumentsError && !fixed) return { ...call, name, argumentsError: `${argumentsError}\n\nNothing was run. ${name} takes: ${takes(name)}.` };
  const args = toolArgs(name, fixed ?? call.arguments);
  // GPT learned in Codex to send its patch through the shell.
  const patch = (name === "bash" || name === "powershell") && tools.includes("apply_patch") ? inHeredoc(String(args.command), "apply_?patch") : undefined;
  if (patch) return { ...rest, name: "apply_patch", arguments: { input: patch } };
  if (name === call.name && !fixed && JSON.stringify(args) === JSON.stringify(call.arguments)) return undefined;
  return { ...rest, name, arguments: args };
}

/** Says something beside the answer. A script reads it on stderr and by exit code 1. */
function tell(ctx: ExtensionContext, text: string): void {
  if (ctx.hasUI) return ctx.ui.notify(text);
  console.error(text);
  process.exitCode = 1;
}

/** `writesCalls`: whether this model is one of those that sometimes write a tool call into their answer. */
export const repair = (writesCalls: (modelId: string) => boolean, keys: Pick<Secrets, "hide">) => (pi: ExtensionAPI) => {
  const takes = (name: string) => Object.keys((pi.getAllTools().find((tool) => tool.name === name)?.parameters as { properties?: object } | undefined)?.properties ?? {}).join(", ") || "nothing";
  let broke: keyof typeof NUDGES | undefined;
  let nudges = 0;
  /** One question about a written call for each message of the person. A model that does it again would do it a third time. */
  let asked = false;
  /** What the written call wanted, when it could be read. The markup itself goes, and with it the model's own word on that. */
  let meant: string | undefined;
  /** The answer so far when it was cut off. A script gets the last answer only, and that has to be the whole one. */
  let before = "";

  /** The places of what has arrived whole in the running answer. GPT's calls overlap, so an earlier one may still be open, and a host can send one id twice. */
  let arrived = new Set<number>();
  pi.on("message_start", () => {
    arrived = new Set();
  });
  pi.on("message_update", ({ assistantMessageEvent: part }) => {
    if (part.type === "text_end" || part.type === "thinking_end" || part.type === "toolcall_end") arrived.add(part.contentIndex);
  });

  /** Remembers the calls of an answer until their results are there. */
  const begin = (content: readonly { type: string }[]): string[] =>
    content.flatMap((block) => {
      if (block.type !== "toolCall") return [];
      const { id, name, arguments: args, argumentsError } = block as ToolCall;
      const call = JSON.stringify([name, args, argumentsError]);
      running.set(id, call);
      return [call];
    });

  // Pi hands over the finished message before it looks for tool calls, so changing it here is enough.
  pi.on("message_end", (event, ctx) => {
    const { message } = event;
    if (message.role !== "assistant") return undefined;
    if (message.stopReason === "error" && isRetryableAssistantError(message)) {
      // The line broke. Whole calls run and whole paragraphs stay, so nothing is done or written twice. Of anything less
      // the whole answer is asked for again.
      const { errorMessage: _broken, ...rest } = message;
      // In the chat format a call has no end of its own, and Pi ends them all when the line does. Then none is sure.
      const sure = !/ended without/i.test(message.errorMessage ?? "");
      const tools = pi.getActiveTools();
      const kept = message.content.flatMap((block, i): typeof message.content => {
        if (!arrived.has(i)) return [];
        if (block.type !== "toolCall") return [block];
        const call = (mend(block as ToolCall, tools, takes) as typeof block | undefined) ?? block;
        return sure && tools.includes(call.name) ? [call] : [];
      });
      if (kept.some((block) => block.type === "toolCall")) {
        before = "";
        begin(kept);
        return { message: { ...rest, stopReason: "toolUse" as const, content: kept } };
      }
      const text = message.content.map((block) => (block.type === "text" ? block.text : "")).join("");
      const end = text.lastIndexOf("\n\n");
      if (end <= 0 || nudges >= MAX_NUDGES) return undefined;
      broke = "cut";
      before += text.slice(0, end + 2);
      return { message: { ...rest, stopReason: "stop" as const, content: [...kept.filter((block) => block.type === "thinking"), { type: "text" as const, text: text.slice(0, end) }] } };
    }
    if (message.stopReason === "error" || message.stopReason === "aborted") return undefined;
    broke = undefined;
    /** Ends with a sentence of ours. A script also gets exit code 1, because the work isn't done. */
    const giveUp = (why: string, said: typeof message.content) =>
      ctx.mode === "tui"
        ? { message: { ...message, stopReason: "stop" as const, content: [...said, { type: "text" as const, text: why }] } }
        : { message: { ...message, stopReason: "error" as const, errorMessage: why, content: said } };

    const calls = message.content.some((block) => block.type === "toolCall");
    let wrote = false;
    // The markup goes, or the model copies it from its own history the next time.
    const content = !writesCalls(message.model) ? message.content : message.content.flatMap((block) => {
      const at = block.type === "text" ? writtenCall(block.text) : undefined;
      if (block.type !== "text" || at === undefined) return [block];
      wrote = true;
      meant = readWritten(block.text.slice(at), pi.getActiveTools());
      const text = block.text.slice(0, at).trimEnd();
      return text ? [{ ...block, text }] : [];
    });
    if (wrote && !calls) {
      if (asked) return giveUp(ONLY_WROTE, content);
      asked = true;
      broke = "wrote";
      return { message: { ...message, stopReason: "stop" as const, content } };
    }

    if (calls) {
      before = "";
      const tools = pi.getActiveTools();
      let mended = wrote;
      const better = content.map((block) => {
        const fixed = block.type === "toolCall" ? mend(block as ToolCall, tools, takes) : undefined;
        if (fixed) mended = true;
        return fixed ?? block;
      });
      // A call that Pi refuses before it runs never gets to the hook below.
      if (begin(better).every((call) => made.has(call)) && stale >= STOP - 2) return giveUp(LOOPED, better.filter((block) => block.type !== "toolCall"));
      return mended ? { message: { ...message, content: better } as typeof message } : undefined;
    }

    const text = content.map((block) => (block.type === "text" ? block.text : "")).join("");
    // An answer that was cut off with room left in the window. Pi would drop it and shorten the chat; it is continued instead.
    // One that stands at its own limit is not shortened by Pi either, so it is continued here.
    const full = message.usage.totalTokens > 0.8 * (ctx.model?.contextWindow ?? Infinity) && !(message.usage.output >= (ctx.model?.maxTokens ?? Infinity));
    if (message.stopReason === "length" && !full && nudges < MAX_NUDGES) {
      broke = "cut";
      before += text;
      return { message: { ...message, stopReason: "stop" as const } };
    }
    if (!text.trim() && message.stopReason === "stop") {
      if (nudges >= MAX_NUDGES) return giveUp(NO_ANSWER, content);
      broke = "empty";
      return undefined;
    }
    const whole = ctx.mode === "print" ? before + text : text;
    before = "";
    // Cut off every time. Pi would drop what is there and end without a word.
    const last = message.stopReason === "length" && !full;
    if (last) tell(ctx, CUT);
    if (!last && whole === text) return undefined;
    return { message: { ...message, stopReason: "stop" as const, content: [...content.filter((block) => block.type !== "text"), { type: "text" as const, text: whole }] } };
  });

  let made = new Set<string>();
  /** Calls under way, by their id, as the model made them. */
  let running = new Map<string, string>();
  /** The last results, and for a circle of one to four calls how long it has gone round. Reading 200 files again is none. */
  let recent: string[] = [];
  let circles = [0, 0, 0, 0];
  let stale = 0;
  let refused = 0;
  let unfit = 0;
  let looped = false;
  pi.on("before_agent_start", () => {
    made = new Set();
    running = new Map();
    recent = [];
    circles = [0, 0, 0, 0];
    stale = refused = nudges = unfit = 0;
    asked = looped = false;
    before = "";
  });
  /** Counts a finished call once, by what it returned. */
  const count = (id: string, content: unknown): boolean => {
    const call = running.get(id);
    if (call === undefined) return false;
    running.delete(id);
    made.add(call);
    const key = JSON.stringify([call, content]);
    circles = circles.map((length, i) => (recent.at(-1 - i) === key ? length + 1 : 0));
    recent = [...recent.slice(-3), key];
    stale = Math.max(...circles);
    if (!stale) refused = 0;
    return true;
  };
  pi.on("tool_result", (event) => {
    const counted = count(event.toolCallId, event.content);
    if (CHANGES.test(event.toolName)) unfit = event.isError ? unfit + 1 : 0;
    if (!counted || stale !== WARN - 1) return undefined;
    return { content: [...event.content, { type: "text" as const, text: `\nThe last ${WARN} calls repeated earlier ones and returned the same. Try another way, or say what stands in yours.` }] };
  });
  // A call that was refused never gets to tool_result: the person said no, or an argument is missing.
  pi.on("tool_execution_end", (event) => void count(event.toolCallId, (event.result as { content?: unknown }).content));
  pi.on("tool_call", (event) => {
    const again = made.has(running.get(event.toolCallId) ?? "");
    if (unfit >= STOP && CHANGES.test(event.toolName)) {
      looped = true;
      return { block: true, terminate: true, reason: `Not run: ${STOP} changes in a row did not fit. Read the file again.` };
    }
    // `stale` leaves out the first of them and the one that is about to run.
    if (!again || stale < REFUSE - 2) return undefined;
    looped = REFUSE + refused++ >= STOP;
    running.delete(event.toolCallId);
    return { block: true, terminate: looped, reason: `Not run: this call was made before, and the last ${stale + 1} calls returned nothing new. Try another way, or say what you found and what stands in yours.` };
  });

  pi.on("agent_before_settle", (event, ctx) => {
    if (looped) {
      looped = false;
      tell(ctx, LOOPED);
      return undefined;
    }
    // Another part may have asked already, and once is enough.
    const why = event.outcome === "completed" && !event.continue ? broke : undefined;
    broke = undefined;
    if (!why) return undefined;
    let content = NUDGES[why];
    if (why === "wrote" && meant) {
      // Hidden before it is cut, so no key is left in halves.
      const said = [...keys.hide(meant)];
      const shown = said.length > SHOWN ? `${said.slice(0, SHOWN).join("")}…` : said.join("");
      content = content.replace("so nothing ran for that call.", () => `so nothing ran for that call. It was: ${shown}`);
    }
    nudges++;
    return { entries: [...event.entries, { type: "custom_message", customType: "robin-nudge", content, display: false }], continue: true };
  });

  pi.on("context", ({ messages }) => ({ messages: truth(messages as Message[]) as typeof messages }));
};
