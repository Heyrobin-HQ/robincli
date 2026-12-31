/** JSON-RPC on the editor's stdin and stdout. Requests in either direction may overlap. */
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

export type Id = string | number;
export type Fields = Record<string, unknown>;
export const fields = (value: unknown): Fields | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
export const isId = (value: unknown): value is Id => typeof value === "string" || Number.isSafeInteger(value);
export class Refusal extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
export function invalid(message = "Check the arguments and try again."): never {
  throw new Refusal(-32602, message);
}

type Handler = (method: string, params: Fields, id: Id, signal: AbortSignal) => Promise<object>;

export class AppWire {
  private readonly calls = new Map<Id, AbortController>();
  private readonly questions = new Map<Id, (reply?: Fields) => void>();
  private closed = false;
  form = false;
  url = false;

  private send(message: object): void {
    if (!this.closed) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  private error(id: Id | null, code: number, message: string): void {
    this.send({ id, error: { code, message } });
  }
  tell(method: string, params: object): void {
    this.send({ method, params });
  }
  ask(method: string, params: object, signal: AbortSignal): Promise<Fields | undefined> {
    if (signal.aborted || this.closed) return Promise.resolve(undefined);
    const id = randomUUID();
    return new Promise((resolve) => {
      const finish = (reply?: Fields) => {
        this.questions.delete(id);
        signal.removeEventListener("abort", cancel);
        resolve(reply);
      };
      const cancel = () => {
        this.tell("$/cancel_request", { requestId: id });
        finish();
      };
      signal.addEventListener("abort", cancel, { once: true });
      this.questions.set(id, finish);
      this.send({ id, method, params });
    });
  }

  private async read(line: string, handle: Handler, cancel: (session: string) => void): Promise<void> {
    line = line.trim();
    if (!line) return;
    let message: Fields | undefined;
    try {
      message = fields(JSON.parse(line));
    } catch {
      return this.error(null, -32700, "Invalid JSON.");
    }
    if (message?.jsonrpc !== "2.0") return this.error(null, -32600, "Invalid request.");
    const { id, method } = message;
    if (method === undefined && isId(id) && ("result" in message || "error" in message)) {
      return this.questions.get(id)?.(message.error ? undefined : fields(message.result));
    }
    if (typeof method !== "string" || (id !== undefined && !isId(id))) return this.error(null, -32600, "Invalid request.");
    const params = message.params === undefined ? {} : fields(message.params);
    if (id === undefined) {
      if (method === "session/cancel" && typeof params?.sessionId === "string") cancel(params.sessionId);
      if (method === "$/cancel_request" && isId(params?.requestId)) this.calls.get(params.requestId)?.abort();
      return;
    }
    if (!params) return this.error(id, -32602, "Expected an object.");
    if (this.calls.has(id)) return this.error(id, -32600, "That request is already open.");
    const stop = new AbortController();
    this.calls.set(id, stop);
    try {
      const result = await handle(method, params, id, stop.signal);
      this.send({ id, result });
    } catch (error) {
      if (stop.signal.aborted) this.error(id, -32800, "Cancelled.");
      else if (error instanceof Refusal) this.error(id, error.code, error.message);
      else this.error(id, -32603, "I couldn't finish that request.");
    } finally {
      this.calls.delete(id);
    }
  }

  async listen(handle: Handler, cancel: (session: string) => void): Promise<void> {
    const input = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
    const close = () => input.close();
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const signal of signals) process.once(signal, close);
    process.stdout.once("error", close);
    try {
      for await (const line of input) void this.read(line, handle, cancel);
    } finally {
      this.closed = true;
      for (const controller of this.calls.values()) controller.abort();
      for (const settle of this.questions.values()) settle();
      process.stdout.off("error", close);
      for (const signal of signals) process.off(signal, close);
    }
  }
}
