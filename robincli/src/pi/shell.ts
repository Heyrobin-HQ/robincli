/** Which shell the agent works in, and what its output looks like to the model. Long commands are background.ts's part. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { type BashOperations, type BashToolDetails, createLocalPowerShellOperations, createPowerShellToolDefinition, type ExtensionAPI, getShellConfig, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { ofWindows } from "../../../cli/src/programs.ts";
import { orLeave, stillRunning } from "../tools/leave.ts";
import { chatSignal } from "./ask.ts";
import { collapseCarriageReturns } from "../tools/oppi.ts";
import type { Seen } from "../tools/seen.ts";
import type { Shells } from "../tools/shells.ts";
import { atLimit, isAnswer, LIMIT_HINT, LIMIT_RULE, limitOf, plain, STOPPED, withExitCode } from "../tools/shell.ts";
import { IN_ORDER } from "./files.ts";
import type { Files } from "./undo.ts";

export type ShellTool = "bash" | "powershell";

/** Pi asks `where` for a program, and that names one in the current folder before any on the PATH. From here there is none. */
function elsewhere<T>(ask: () => T): T {
  if (process.platform !== "win32") return ask();
  const here = process.cwd();
  process.chdir(process.env.SystemRoot ?? "C:\\Windows");
  try {
    return ask();
  } finally {
    process.chdir(here);
  }
}

let found: string | Error | undefined;
/** The shell Pi would take, looked up once, also when the answer is that there is none. Then it throws. */
export function findShell(): string {
  if (found === undefined) {
    try {
      found = elsewhere(() => getShellConfig().shell);
    } catch (error) {
      found = error as Error;
    }
  }
  if (found instanceof Error) throw found;
  return found;
}

/** Bash wherever there is one: on Windows the one that comes with Git. The Bash of WSL runs in another system, so not that. */
export function shellTool(): ShellTool {
  if (process.platform !== "win32") return "bash";
  try {
    const shell = findShell();
    return /\\(system32|sysnative|windowsapps)\\/i.test(shell) || !/^bash/i.test(basename(shell)) ? "powershell" : "bash";
  } catch {
    return "powershell";
  }
}

/**
 * How to start Git's Bash itself. The bash.exe that Pi finds is a small program that sets three variables and starts the
 * real one, which makes two processes of every command. `first` sets the three, before anything else in a command.
 */
export function directBash(): { shellPath?: string; first?: string } {
  if (process.platform !== "win32") return {};
  // Pi gets a whole path in every case, or it would look for one itself. WSL's lies here, and Pi says so when it doesn't.
  if (shellTool() !== "bash") return { shellPath: ofWindows("bash.exe") };
  const git = /^(.+)\\bin\\bash\.exe$/i.exec(findShell())?.[1];
  const shellPath = git && join(git, "usr\\bin\\bash.exe");
  if (!shellPath || !existsSync(shellPath) || !existsSync(join(git, "mingw64\\bin"))) return { shellPath: findShell() };
  return { shellPath, first: 'export MSYSTEM=MINGW64 PLINK_PROTOCOL=ssh PATH="/mingw64/bin:/usr/bin:$HOME/bin:$PATH"' };
}

const isShell = (tool: string): tool is ShellTool => tool === "bash" || tool === "powershell";

/** A shell tool whose Esc doesn't wait for every last process. What is left is ended behind it, or named. */
export const leftOnEsc = <E extends ToolDefinition<any, any, any>["execute"]>(execute: E, shells: Shells): E => ((id, params, signal, onUpdate, ctx) => {
  const { command } = params as { command: string };
  const chat = chatSignal(ctx);
  return orLeave((update) => execute(id, params, signal, update, ctx), {
    signal,
    onUpdate,
    sweep: () => shells.end("killed"),
    // What Windows PowerShell gets has our lines before the person's.
    stays: () => {
      if (!chat?.aborted) ctx.ui.notify(stillRunning(command.split("$global:LASTEXITCODE = 0\n").at(-1)!), "warning");
    },
  });
}) as E;

/** Pi puts this behind the output. */
const ENDING = /(?:^|\n\n)((?:Command exited with code \d+|Command (?:timed out|aborted))[^\n]*)$/;
/** What Pi shows of long output, and the most of a saved one that is looked through for what is left without its codes. */
const MOST = 50 * 1024;
const MOST_READ = 20 * 1024 * 1024;
const clean = (raw: string) => plain(collapseCarriageReturns(raw));

/** Resolve the executable outside the project and pass the working directory separately. */
export function powerShellOperations(): BashOperations {
  const local = createLocalPowerShellOperations();
  return { exec: (command, ...rest) => elsewhere(() => local.exec(withExitCode(command), ...rest)) };
}

export const shell = (seen: Seen, shells: Shells, disk: Files) => (pi: ExtensionAPI): void => {
  /** What each running command may change. */
  const settle = new Map<string, () => void>();
  if (process.platform === "win32") {
    // ! follows the job runner. With Git Bash, leave the command to Pi.
    const operations = shellTool() === "powershell" ? powerShellOperations() : undefined;
    pi.on("user_bash", () => operations ? { operations } : undefined);
  }
  if (process.platform === "win32" && shellTool() === "bash") {
    const local = createLocalPowerShellOperations();
    // The program is looked up before the first wait in there, and the folder to work in is given apart.
    const own = createPowerShellToolDefinition(process.cwd(), { operations: { exec: (...call) => elsewhere(() => local.exec(...call)) } });
    const { properties } = own.parameters;
    pi.registerTool({ ...own, parameters: { ...own.parameters, properties: { ...properties, timeout: { ...properties.timeout, description: LIMIT_RULE } } }, execute: (id, params, signal, onUpdate, ctx) => disk.around(ctx, params.command, () => leftOnEsc(own.execute, shells)(id, { ...params, timeout: limitOf(params.timeout) }, signal, onUpdate, ctx), "powershell"), ...IN_ORDER });
  }
  pi.on("tool_call", (event) => {
    if (!isShell(event.toolName)) return;
    settle.set(event.toolCallId, seen.watch());
    if (event.toolName !== "powershell") return;
    const input = event.input as { command: string; timeout?: number };
    if (input.timeout !== undefined) input.timeout = limitOf(input.timeout);
    if (shellTool() !== "powershell") input.command = withExitCode(input.command);
  });
  pi.on("tool_result", (event) => {
    if (event.toolName === "bg_status") return { content: event.content.map((part) => (part.type === "text" ? { ...part, text: clean(part.text) } : part)) };
    if (!isShell(event.toolName)) return undefined;
    settle.get(event.toolCallId)?.();
    settle.delete(event.toolCallId);
    if (event.isError && /Command aborted$/.test(event.content.at(-1)?.type === "text" ? (event.content.at(-1) as { text: string }).text : "")) shells.end("killed");
    const all = event.content.map((part) => (part.type === "text" ? part.text : "")).join("");
    const ending = ENDING.exec(all)?.[1] ?? "";
    const full = (event.details as BashToolDetails | undefined)?.fullOutputPath;
    // Pi counted a progress bar's every step. Often all that is left of a long output fits.
    const whole = full && statSync(full).size < MOST_READ ? clean(readFileSync(full, "utf8")).trimEnd() : "";
    const output = whole && Buffer.byteLength(whole) <= MOST ? whole : clean(ending ? all.slice(0, all.length - ENDING.exec(all)![0].length) : all);
    const kind = /code 1$/.test(ending) ? isAnswer((event.input as { command: string }).command) : undefined;
    if (kind === "search" && /^\s*(\(no output\)\s*)?$/.test(output)) return { content: [{ type: "text", text: "Nothing found." }], isError: false };
    const limit = /timed out after (\d+)/.exec(ending)?.[1];
    const said = limit ? atLimit(limit) : /^Command aborted/.test(ending) ? STOPPED : ending;
    const text = [output.trim() && output, said, limit && LIMIT_HINT].filter(Boolean).join("\n\n") || "(no output)";
    return text === all && !kind ? undefined : { content: [{ type: "text", text }], ...(kind === "comparison" ? { isError: false } : {}) };
  });
};
