/** Where keys are taken out and put back: every way in to the model, and the way into the tools that work on this computer. */
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { type ExtensionAPI, type ExtensionContext, SessionManager } from "@earendil-works/pi-coding-agent";
import { visible } from "../tools/claude.ts";
import { shellOf } from "../tools/commands.ts";
import type { Outputs } from "../tools/outputs.ts";
import { written } from "../tools/places.ts";
import { withoutSettings } from "../tools/quoted.ts";
import { reaches } from "../tools/reaches.ts";
import { visible as whole } from "../tools/safety.ts";
import { hasMark, type Secrets } from "../tools/secrets.ts";
import { fullDisk } from "../diagnostics.ts";
import { DISK_FULL } from "../words.ts";
import { ask, nameKeys } from "./ask.ts";
import { finishLastLine } from "./chat-tail.ts";
import { saved } from "./chats.ts";
import { SAID_INSTEAD, SAID_NO } from "./guard.ts";

/** Never a search on the web or another server's tool. */
const TAKES_KEYS = new Set(["bash", "powershell", "bg_run", "read", "edit", "write", "apply_patch", "grep", "find", "ls"]);
const RUNS = new Set(["bash", "powershell", "bg_run"]);
/** What is written here is read by others. A mark looks harmless, so models quote it. */
const PUBLISHES = /\bgit\b[^\n;&|]*\s(?:commit|tag|notes)\b|\bgh\s+(?:pr|issue|release|gist)\b[^\n;&|]*\s(?:create|edit|comment|review|merge|close|reopen|upload)\b/;
/** The file such a text is taken from. */
const FROM_FILE = /\s(?:-F|--(?:file|body-file|notes-file))(?:[ \t]+|=)(?:(["'])(.+?)\1|([^\s"';&|]+))/g;
const PUBLIC = "Not run: {{SECRET:...}} stands for a key, and this command also writes a commit or to GitHub. Leave the key out of that text, or run the two as separate commands.";
const THEIRS = "Not run: a key doesn't go to another server's tool. Do it with a command, or ask the user to do it there.";
export const HINT = "[{{SECRET:...}} stands for a key. Write it like that, and the key itself goes into the file or command.]";
const WITHHELD = "It ran, but its result is not shown, because it could not be searched for keys.";

/** What stands in a file that is not too large to be looked through. */
function textOf(name: string, cwd: string): string {
  try {
    const path = written(name, cwd);
    const seen = statSync(path);
    return seen.isFile() && seen.size < 2_000_000 ? readFileSync(path, "utf8") : "";
  } catch {
    return "";
  }
}

const list = (words: string[]) => words.join(", ").replace(/, ([^,]*)$/, " and $1");
/** Asks whether a key may leave this computer. Gives the reason when it may not. */
async function maySend(ctx: ExtensionContext, callId: string, command: string, names: string[], to: string[] | "unknown"): Promise<string | undefined> {
  const key = list(names.map(visible));
  const where = to === "unknown" ? undefined : list(to.map(visible));
  if (!ctx.hasUI) {
    process.stderr.write(`I didn't run a command that ${where ? `would send ${key} to ${where}` : `gets ${key}, and I couldn't tell where it goes`}, because nobody was here to say yes.\n`);
    return `Not run: this ${where ? `sends a key to ${where}` : "gets a key, and it can't be told from the command where that goes"}, and nobody is here to allow it. Do it without the key, or tell the user what to run.`;
  }
  const title = where ? `Shall I send ${key} to ${where}?` : `Shall I give ${key} to this command, although I can't tell where it goes from there?`;
  const answer = await ask(ctx, { title, detail: { text: whole(command), shell: true }, callId, choices: [{ id: "no", label: "Don't" }, { id: "yes", label: where ? "Send it" : "Run it" }], blocks: true, instead: "instead" });
  return answer === "yes" ? undefined : answer === "instead" ? SAID_INSTEAD : SAID_NO;
}

/** Pi writes what the person ran with ! into the chat's file and tells nobody before, so it is met on its way there. */
function guardFile(keys: Secrets, outputs: Outputs): void {
  endTornLines();
  const { prototype } = SessionManager;
  const append = prototype.appendMessage;
  prototype.appendMessage = function (this: SessionManager, message) {
    if (message.role !== "bashExecution") return append.call(this, message);
    outputs.add(message.fullOutputPath);
    return append.call(this, { ...message, command: keys.hide(message.command), output: keys.hide(message.output) });
  };
}

const PATCHED = Symbol.for("robincode.persist");
const fullDiskError = (error: unknown): Error => Object.assign(new Error(DISK_FULL), { code: (error as NodeJS.ErrnoException).code });

/** Recheck the tail on opening a saved chat or after a failed write. */
function endTornLines(): void {
  const prototype = SessionManager.prototype as unknown as {
    _persist(this: { flushed: boolean; sessionFile?: string }, entry: unknown): void;
    [PATCHED]?: true;
  };
  if (prototype[PATCHED]) return;
  prototype[PATCHED] = true;
  const persist = prototype._persist;
  const ready = new WeakMap<object, string>();
  prototype._persist = function (entry) {
    const fresh = !this.flushed && this.sessionFile && !existsSync(this.sessionFile);
    try {
      if (this.flushed && this.sessionFile && ready.get(this) !== this.sessionFile) finishLastLine(this.sessionFile);
      persist.call(this, entry);
      if (this.flushed && this.sessionFile) {
        ready.set(this, this.sessionFile);
        saved(this.sessionFile);
      }
    } catch (error) {
      ready.delete(this);
      if (fresh && this.sessionFile && fullDisk(error)) {
        try {
          unlinkSync(this.sessionFile);
        } catch {
          // Report the original error even when this partial file is still locked.
        }
      }
      if (fullDisk(error)) throw fullDiskError(error);
      throw error;
    }
  };
}

/** Goes last, so that nothing else, and no question to the person, ever holds a key. */
export const secrets = (keys: Secrets, outputs: Outputs, backgroundShell: "bash" | "powershell" = "bash", onUnasked?: (id: string) => void) => {
  guardFile(keys, outputs);
  nameKeys((text) => keys.told(text));
  return (pi: ExtensionAPI): void => watch(pi, keys, outputs, backgroundShell, onUnasked);
};

function watch(pi: ExtensionAPI, keys: Secrets, outputs: Outputs, backgroundShell: "bash" | "powershell", onUnasked?: (id: string) => void): void {
  /** The hint is given once in a chat, and only in one where a key came up. */
  let hint: "none" | "due" | "given" = "none";
  pi.on("session_start", () => {
    hint = "none";
  });
  pi.on("session_compact", () => {
    hint = "none";
  });
  pi.on("input", ({ text }) => {
    const hidden = keys.hideTyped(text);
    if (hint === "none" && hasMark(hidden)) hint = "due";
    return hidden === text ? { action: "continue" } : { action: "transform", text: hidden };
  });
  pi.on("before_agent_start", ({ systemPromptOptions: { contextFiles } }) => {
    for (const file of contextFiles) file.content = keys.hide(file.content);
    if (hint === "none" && contextFiles.some(({ content }) => hasMark(content))) hint = "due";
    if (hint !== "due") return undefined;
    hint = "given";
    return { message: { customType: "robin-keys", content: HINT, display: false } };
  });
  pi.on("tool_call", async (event, ctx) => {
    if (RUNS.has(event.toolName)) outputs.begin();
    if (event.toolName.startsWith("mcp__") && hasMark(JSON.stringify(event.input))) return { block: true, reason: THEIRS };
    if (!TAKES_KEYS.has(event.toolName)) return undefined;
    const shell = shellOf(event.toolName, backgroundShell);
    const { command } = event.input as { command?: string };
    for (const [, , quoted, bare] of command !== undefined && PUBLISHES.test(command) ? command.matchAll(FROM_FILE) : []) {
      const name = quoted ?? bare!;
      const text = textOf(name, ctx.cwd);
      if (keys.hide(text) !== text) return { block: true, reason: `Not run: there is a key in ${name}, and this command writes that text into a commit or to GitHub. Take the key out of it first.` };
    }
    // What is set for one program alone, such as its own sign-in, is in no text it writes.
    if (command !== undefined && hasMark(command) && PUBLISHES.test(command) && hasMark(shell === "powershell" ? command : withoutSettings(command))) return { block: true, reason: PUBLIC };
    // From here on the line holds the key itself, and what goes out can't be taken back. So it is asked every time, in every mode.
    const to = command !== undefined && hasMark(command) ? reaches(command, shell) : null;
    if (to !== null) {
      const refused = await maySend(ctx, event.toolCallId, command!, keys.namesIn(command!), to);
      if (refused && !ctx.hasUI) onUnasked?.(event.toolCallId);
      if (refused) return { block: true, reason: refused };
    }
    try {
      Object.assign(event.input, keys.showFor(shell ?? event.toolName, event.input));
    } catch (error) {
      return { block: true, reason: (error as Error).message };
    }
    return undefined;
  });
  // A long command says where its output is while it still runs.
  pi.on("tool_execution_update", ({ partialResult }) => outputs.add((partialResult as { details?: { fullOutputPath?: unknown } } | undefined)?.details?.fullOutputPath));
  pi.on("user_bash", () => outputs.begin());
  pi.on("tool_result", (event, ctx) => {
    outputs.add((event.details as { fullOutputPath?: unknown } | undefined)?.fullOutputPath);
    try {
      const { structuredContent } = event;
      // The middle of a private key looks like nothing. So its file is looked through from the first line on.
      const { path, offset } = event.input as { path?: unknown; offset?: unknown };
      if (event.toolName === "read" && typeof path === "string" && Number(offset) > 1) keys.hide(textOf(path, ctx.cwd));
      const content = event.content.map((part) => (part.type === "text" ? { ...part, text: keys.hide(part.text) } : part));
      const found = content.some((part, i) => part.type === "text" && part.text !== (event.content[i] as { text: string }).text);
      if (hint === "none" && found) hint = "due";
      if (hint === "due") content.push({ type: "text", text: HINT });
      if (hint === "due") hint = "given";
      return { content, details: keys.hideIn(event.details), ...(structuredContent === undefined ? {} : { structuredContent: keys.hideIn(structuredContent) }) };
    } catch {
      return { content: [{ type: "text", text: WITHHELD }], details: {}, isError: true };
    }
  });
  // What the person ran with ! goes to the model as well. The files of older chats have it as it was.
  pi.on("context", ({ messages }) => ({ messages: messages.map((message) => (message.role === "bashExecution" ? { ...message, command: keys.hide(message.command), output: keys.hide(message.output) } : message)) }));
}
