/**
 * A client for one local MCP server over stdio, the Model Context Protocol's local transport: the server is a child
 * process, and JSON-RPC 2.0 messages go one per line on its stdin and come back on its stdout. It covers only what a
 * Work turn needs: initialize, tools/list and tools/call. A ping from the server is answered; any other request from
 * it is refused, so a server cannot ask this machine for files or for model calls.
 *
 * The child gets a short list of environment variables plus the ones configured for it, never this process's whole
 * environment, so no HeyRobin key or session reaches it. Its stderr is kept (the last 2 KB) for an error message only.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { killTree } from "../project/shell.ts";
import { VERSION } from "../version.ts";
import type { ServerConfig } from "./config.ts";

export const PROTOCOL_VERSION = "2025-06-18";
const MAX_MESSAGE_CHARS = 4 * 1024 * 1024;
const MAX_TOOLS = 256;
const START_MS = 30_000;
const CALL_MS = 5 * 60_000;

/** What a server's process may see of this one's environment, besides its own variables. */
const PASSED_ENV = [
  "PATH", "PATHEXT", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "TEMP", "TMP", "TMPDIR",
  "NODEFAULTCURRENTDIRECTORYINEXEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "TZ", "TERM", "SHELL", "USER",
  "USERNAME", "LOGNAME", "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY",
];

export type McpTool = { name: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean };
export type McpResult = { ok: boolean; output: string };

export class McpError extends Error {}

export function serverEnv(env: NodeJS.ProcessEnv, own: Record<string, string>): NodeJS.ProcessEnv {
  const passed = new Set(PASSED_ENV);
  const copy: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) if (passed.has(name.toUpperCase()) && value !== undefined) copy[name] = value;
  return { ...copy, ...own };
}

/** One argument for cmd.exe, which the Windows shell needs to start npx and other .cmd files. */
const winQuote = (arg: string) => (/^[A-Za-z0-9_\-./:=@\\]+$/.test(arg) ? arg : `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`);

/** A tool call's result as the model reads it: the text parts, a note for anything else, and whether it failed. */
export function resultText(raw: unknown): McpResult {
  const result = raw as { content?: unknown; isError?: unknown; structuredContent?: unknown } | null;
  const parts: string[] = [];
  for (const item of Array.isArray(result?.content) ? result.content : []) {
    const part = item as { type?: unknown; text?: unknown; resource?: { text?: unknown; uri?: unknown } } | null;
    if (part?.type === "text" && typeof part.text === "string") parts.push(part.text);
    else if (part?.type === "resource" && typeof part.resource?.text === "string") parts.push(part.resource.text);
    else if (part?.type === "image" || part?.type === "audio") parts.push(`(${part.type}, not shown)`);
    else if (part?.type === "resource_link" || part?.type === "resource") parts.push(`(a resource${typeof part.resource?.uri === "string" ? `: ${part.resource.uri}` : ""})`);
  }
  if (!parts.length && result?.structuredContent !== undefined) parts.push(JSON.stringify(result.structuredContent));
  const failed = result?.isError === true;
  const text = parts.join("\n").trim() || "(no output)";
  return { ok: !failed, output: failed ? `The tool reported an error:\n${text}` : text };
}

type Waiting = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

export class McpClient {
  private readonly child: ChildProcess;
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 1;
  private buffer = "";
  private stderr = "";
  private ended: string | null = null;

  private constructor(child: ChildProcess) {
    this.child = child;
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (text: string) => this.take(text));
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (text: string) => {
      this.stderr = (this.stderr + text).slice(-2_000);
    });
    child.stdin?.on("error", () => undefined);
    child.once("error", (error) => this.end(error.message));
    child.once("exit", (code, signal) => this.end(`it exited (${signal ?? code ?? "?"})`));
  }

  /** Starts the server and completes the handshake. */
  static async start(config: ServerConfig, options: { env: NodeJS.ProcessEnv; cwd: string; platform?: NodeJS.Platform }): Promise<McpClient> {
    const platform = options.platform ?? process.platform;
    const env = serverEnv(options.env, config.env);
    const child = platform === "win32"
      ? spawn([config.command, ...config.args].map(winQuote).join(" "), { cwd: options.cwd, env, shell: true, stdio: ["pipe", "pipe", "pipe"], windowsHide: true })
      : spawn(config.command, config.args, { cwd: options.cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const client = new McpClient(child);
    try {
      await client.request("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "heyrobin-cli", version: VERSION } }, START_MS);
      client.notify("notifications/initialized");
    } catch (error) {
      await client.close();
      throw error;
    }
    return client;
  }

  /** Every tool the server lists, page by page, up to MAX_TOOLS. */
  async listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20 && tools.length < MAX_TOOLS; page += 1) {
      const result = (await this.request("tools/list", cursor ? { cursor } : {}, START_MS)) as { tools?: unknown; nextCursor?: unknown } | null;
      for (const item of Array.isArray(result?.tools) ? result.tools : []) {
        const tool = item as { name?: unknown; description?: unknown; inputSchema?: unknown; annotations?: { readOnlyHint?: unknown } } | null;
        if (typeof tool?.name !== "string" || !tool.name || tool.name.length > 128) continue;
        const schema = tool.inputSchema && typeof tool.inputSchema === "object" && !Array.isArray(tool.inputSchema) ? tool.inputSchema as Record<string, unknown> : { type: "object" };
        tools.push({ name: tool.name, description: typeof tool.description === "string" ? tool.description : "", inputSchema: schema, readOnly: tool.annotations?.readOnlyHint === true });
      }
      cursor = typeof result?.nextCursor === "string" && result.nextCursor ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    return tools.slice(0, MAX_TOOLS);
  }

  async callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<McpResult> {
    if (signal.aborted) return { ok: false, output: "Stopped before it ran." };
    const id = this.nextId;
    const stop = () => {
      this.notify("notifications/cancelled", { requestId: id, reason: "The person stopped the turn." });
      this.fail(id, new McpError("stopped"));
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      return resultText(await this.request("tools/call", { name, arguments: args }, CALL_MS));
    } catch (error) {
      if (signal.aborted) return { ok: false, output: "The person stopped it while it ran." };
      return { ok: false, output: `The tool did not run: ${error instanceof Error ? error.message : String(error)}` };
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** Stops the server and its process tree; resolves once it has exited, or after three seconds. */
  async close(): Promise<void> {
    this.end("it was closed");
    this.child.stdin?.end();
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => this.child.once("exit", () => resolve()));
    if (this.child.pid) killTree(this.child.pid, process.platform);
    await Promise.race([exited, new Promise<void>((resolve) => setTimeout(resolve, 3_000).unref())]);
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (this.ended) return Promise.reject(new McpError(this.reason()));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(id, new McpError(`it did not answer ${method} within ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
      timer.unref();
      this.waiting.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  private notify(method: string, params?: Record<string, unknown>): void {
    if (!this.ended) this.write({ jsonrpc: "2.0", method, ...(params ? { params } : {}) });
  }

  private write(message: unknown): void {
    this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  private fail(id: number, error: Error): void {
    const waiting = this.waiting.get(id);
    if (!waiting) return;
    this.waiting.delete(id);
    clearTimeout(waiting.timer);
    waiting.reject(error);
  }

  private take(text: string): void {
    this.buffer += text;
    if (this.buffer.length > MAX_MESSAGE_CHARS && !this.buffer.includes("\n")) {
      this.end("it sent a message larger than 4 MB");
      void this.close();
      return;
    }
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.handle(line);
      newline = this.buffer.indexOf("\n");
    }
  }

  private handle(line: string): void {
    let message: { id?: unknown; method?: unknown; result?: unknown; error?: { message?: unknown } } | null;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    if (typeof message.method === "string") {
      // A request from the server: a ping is answered, anything else refused; a notification needs nothing.
      if (message.id === undefined || message.id === null) return;
      if (message.method === "ping") this.write({ jsonrpc: "2.0", id: message.id, result: {} });
      else this.write({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "The RobinCLI does not offer this." } });
      return;
    }
    if (typeof message.id !== "number") return;
    const waiting = this.waiting.get(message.id);
    if (!waiting) return;
    this.waiting.delete(message.id);
    clearTimeout(waiting.timer);
    if (message.error) waiting.reject(new McpError(typeof message.error.message === "string" ? message.error.message.slice(0, 500) : "it answered with an error"));
    else waiting.resolve(message.result);
  }

  private reason(): string {
    const said = this.stderr.trim().split("\n").at(-1)?.trim();
    return `${this.ended ?? "it stopped"}${said ? `: ${said.slice(0, 300)}` : ""}`;
  }

  private end(reason: string): void {
    if (this.ended) return;
    this.ended = reason;
    for (const id of [...this.waiting.keys()]) this.fail(id, new McpError(this.reason()));
  }
}
