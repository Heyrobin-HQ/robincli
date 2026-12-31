/**
 * Running one command in the project folder, as the desktop app does (desktop/src/terminal.ts and its approval path):
 * the user's shell, no input, ten minutes at most, the whole process tree stopped on Ctrl-C or the time limit. The
 * child does not get the HeyRobin key from the environment. What the model reads is the command, its output (the end of
 * it when long) and how it ended.
 */
import { spawn } from "node:child_process";
import { ofWindows } from "../programs.ts";

export const COMMAND_TIMEOUT_MS = 10 * 60_000;
/** Output kept while a command runs; the model gets the end of it, cut again to the result cap. */
const KEEP_CHARS = 200_000;

export type CommandResult = { approved: boolean; exitCode: number | null; signal: string | null; timedOut: boolean; stopped: boolean; output: string; truncated: boolean; ms: number };

export function killTree(pid: number, platform: NodeJS.Platform): void {
  if (platform === "win32") {
    const killer = spawn(ofWindows("taskkill.exe"), ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    killer.on("error", () => undefined);
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    return;
  }
  setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }, 3_000).unref();
}

export function childEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...env };
  for (const name of Object.keys(copy)) if (/^HEYROBIN_(API_KEY|SESSION)/i.test(name)) delete copy[name];
  return copy;
}

export function runShell(command: string, cwd: string, signal: AbortSignal, onOutput?: (text: string) => void, timeoutMs = COMMAND_TIMEOUT_MS): Promise<CommandResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let output = "";
    let truncated = false;
    let timedOut = false;
    let stopped = false;
    let settled = false;
    const platform = process.platform;
    const child = spawn(command, { cwd, shell: true, stdio: ["ignore", "pipe", "pipe"], detached: platform !== "win32", windowsHide: true, env: childEnv(process.env) });
    const take = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      onOutput?.(text);
      output += text;
      if (output.length > KEEP_CHARS) {
        output = output.slice(output.length - KEEP_CHARS);
        truncated = true;
      }
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    const stop = () => {
      stopped = true;
      if (child.pid) killTree(child.pid, platform);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      if (child.pid) killTree(child.pid, platform);
    }, timeoutMs);
    signal.addEventListener("abort", stop, { once: true });
    const finish = (exitCode: number | null, exitSignal: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve({ approved: true, exitCode, signal: exitSignal, timedOut, stopped: stopped && !timedOut, output: output.replace(/\r\n/g, "\n"), truncated, ms: Date.now() - started });
    };
    child.once("error", (error) => {
      output += `${error.message}\n`;
      finish(null, null);
    });
    child.once("close", (code, exitSignal) => finish(code, exitSignal));
  });
}

/** What the model reads after a command (desktop/renderer/src/lib/agent-tools.ts commandOutput). */
export function commandOutput(command: string, result: Omit<CommandResult, "ms">): string {
  if (!result.approved) return `The user declined to run \`${command}\`. It did not run. Do not run it again unless they ask; continue without it, or ask them.`;
  const ending = result.timedOut ? "It was stopped after running too long."
    : result.stopped ? "The user stopped it."
    : result.exitCode === 0 ? "It finished (exit code 0)."
    : result.exitCode !== null ? `It failed (exit code ${result.exitCode}).`
    : `It ended by signal ${result.signal ?? "unknown"}.`;
  const printed = result.output.trimEnd();
  return `$ ${command}\n${result.truncated ? "(earlier output cut)\n" : ""}${printed || "(no output)"}\n${ending}`;
}
