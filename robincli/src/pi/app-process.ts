/** One Pi RPC process per open chat. cwd, tool grants and the account router are process-local. */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fields, Refusal, type Fields } from "./app-wire.ts";
import type { AppServer } from "./app-servers.ts";

type Pending = (result?: Fields, failure?: Error) => void;

export class AppProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<string, Pending>();
  private readonly done: Promise<void>;
  private next = 0;
  private closing = false;
  private stopped = false;

  constructor(cwd: string, session: string | undefined, form: boolean, servers: AppServer[], receive: (event: Fields) => void, ended: (error: Error) => void) {
    // Use the packed launcher's heap limit and its warmed bytecode, without inheriting inspectors or preload flags.
    const args = ["--max-semi-space-size=4", process.argv[1]!, "--mode", "rpc", ...(session ? ["--session", session] : [])];
    const child = this.child = spawn(process.execPath, args, {
      cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"],
      env: { ...process.env, ROBINCODE_EDITOR: form ? "form" : "editor" },
    }) as ChildProcessWithoutNullStreams;
    child.stderr.resume();
    child.on("message", (message) => {
      if (message === "servers" && child.connected) child.send(servers, (error) => { if (error) void this.close(); });
      const data = fields(message);
      if (data?.type === "history") this.pending.get(String(data.id))?.(data, data.error ? new Refusal(-32603, "I couldn't read this chat.") : undefined);
      if (data?.type === "context") this.pending.get(String(data.id))?.(data, data.error ? new Refusal(-32602, "I couldn't attach that picture.") : undefined);
    });
    child.stdin.on("error", () => void this.close());
    this.done = new Promise((resolve) => {
      const stop = (code?: number | null) => {
        if (this.stopped) return;
        this.stopped = true;
        const error = code === 4
          ? new Refusal(-32000, "Sign in to HeyRobin first.")
          : new Refusal(-32603, "I couldn't keep this chat open. Open it again in its own folder.");
        for (const settle of this.pending.values()) settle(undefined, error);
        ended(error);
        resolve();
      };
      child.once("close", stop);
      child.once("error", () => stop());
    });
    const input = createInterface({ input: child.stdout, crlfDelay: Infinity, terminal: false });
    input.on("line", (line) => {
      try {
        const event = fields(JSON.parse(line));
        if (event?.type === "response") {
          const settle = this.pending.get(String(event.id));
          if (event.success === true) settle?.(fields(event.data));
          else settle?.(undefined, new Refusal(-32603, "I couldn't finish that step in the chat."));
        } else if (event) receive(event);
      } catch {
        // A non-protocol line from a dependency must never reach the editor.
      }
    });
  }

  send(message: object): void {
    if (!this.closing && !this.stopped && this.child.stdin.writable) this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  request(type: string, args: Fields = {}): Promise<Fields> {
    if (this.stopped || this.closing) return Promise.reject(new Refusal(-32603, "This chat is closed."));
    const id = String(++this.next);
    return new Promise((resolve, reject) => {
      // A prompt may be waiting for the person at a dialog.
      const timer = type === "prompt" ? undefined : setTimeout(() => {
        this.pending.delete(id);
        reject(new Refusal(-32603, "The chat took too long to answer."));
        void this.close();
      }, 30_000).unref();
      this.pending.set(id, (result, error) => {
        this.pending.delete(id);
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(result ?? {});
      });
      if (type === "context" || type === "history") {
        this.child.send({ type, id, ...args }, (error) => { if (error) this.pending.get(id)?.(undefined, error); });
      } else this.send({ type, id, ...args });
    });
  }

  async close(): Promise<void> {
    if (this.closing || this.stopped) return this.done;
    this.closing = true;
    // EOF lets Pi shut down its tools, release the chat and stop managed children.
    this.child.stdin.end();
    const fallback = setTimeout(() => {
      if (this.stopped || this.child.exitCode !== null || this.child.signalCode || !this.child.pid) return;
      if (process.platform === "win32") {
        const kill = spawn(join(process.env.SystemRoot ?? "C:/Windows", "System32/taskkill.exe"), ["/F", "/T", "/PID", String(this.child.pid)], { stdio: "ignore", windowsHide: true });
        kill.on("error", () => this.child.kill());
      } else this.child.kill("SIGKILL");
    }, 7_000).unref();
    await this.done;
    clearTimeout(fallback);
  }
}
