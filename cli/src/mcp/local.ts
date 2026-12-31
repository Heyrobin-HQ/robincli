/**
 * The local MCP servers in a Work turn. They start when a project opens on the agent route, and their tools are
 * declared to the HeyRobin server as local__<server>__<tool> (web/src/lib/work/declared-tools.ts), within its limits: 64
 * tools, a 1,024-character description and an 8,000-character schema each. When the model calls one, the turn pauses
 * like a file tool and the call runs here, after the person's yes (Project.hook). A server that answers that it takes
 * no declared tools gets none for the rest of the session.
 */
import { createHash } from "node:crypto";
import type { Io } from "../io.ts";
import { clean } from "../io.ts";
import type { Renderer } from "../render.ts";
import { McpClient, type McpResult, type McpTool } from "./client.ts";
import { loadServers, type ServerConfig } from "./config.ts";

export const DECLARED_PREFIX = "local__";
export const MAX_DECLARED = 64;
const MAX_DESCRIPTION = 1_024;
const MAX_SCHEMA = 8_000;

export type DeclaredTool = { name: string; description: string; parameters: Record<string, unknown> };
export type LocalTool = { server: string; tool: string; readOnly: boolean };

/** The name a tool is declared under: unique, at most 64 characters, only what a function name may hold. */
export function declaredName(server: string, tool: string, taken: ReadonlySet<string>): string {
  const base = `${DECLARED_PREFIX}${server}__`;
  const safe = tool.replace(/[^A-Za-z0-9_-]/g, "_");
  const room = 64 - base.length;
  let name = `${base}${safe}`;
  if (safe.length > room || taken.has(name)) {
    const hash = createHash("sha256").update(`${server}/${tool}`).digest("hex").slice(0, 6);
    name = `${base}${safe.slice(0, Math.max(1, room - 7))}_${hash}`;
  }
  return name;
}

/** A tool as declared, or the reason it can't be. */
export function declare(name: string, server: string, tool: McpTool): DeclaredTool | string {
  const schema = { ...tool.inputSchema, type: "object" };
  if (JSON.stringify(schema).length > MAX_SCHEMA) return "its input schema is larger than HeyRobin takes";
  const description = `[${server}] ${clean(tool.description).replace(/\s+/g, " ").trim()}`.slice(0, MAX_DESCRIPTION);
  return { name, description, parameters: schema };
}

export class LocalTools {
  private readonly servers: Map<string, ServerConfig>;
  private readonly clients = new Map<string, McpClient>();
  private readonly origins = new Map<string, LocalTool>();
  private list: DeclaredTool[] = [];
  private started = false;
  /** The HeyRobin server takes no declared tools (an older server); none are sent for the rest of the session. */
  refused = false;

  constructor(servers: Map<string, ServerConfig>) {
    this.servers = servers;
  }

  /** The configured servers, or null when there are none. */
  static async load(io: Pick<Io, "env">): Promise<LocalTools | null> {
    const servers = await loadServers(io);
    return servers.size ? new LocalTools(servers) : null;
  }

  /** Starts every server once and learns its tools; one that fails is reported and left out. */
  async start(io: Pick<Io, "env">, cwd: string, renderer: Renderer): Promise<void> {
    if (this.started) return;
    this.started = true;
    const started = await Promise.all([...this.servers].map(async ([name, config]) => {
      try {
        const client = await McpClient.start(config, { env: io.env, cwd });
        try {
          return { name, client, tools: await client.listTools() };
        } catch (error) {
          await client.close();
          throw error;
        }
      } catch (error) {
        renderer.line(`  MCP server ${name} didn't start: ${clean(error instanceof Error ? error.message : String(error)).slice(0, 300)}`, "yellow");
        return null;
      }
    }));
    const taken = new Set<string>();
    const shown: string[] = [];
    for (const entry of started) {
      if (!entry) continue;
      this.clients.set(entry.name, entry.client);
      let count = 0;
      for (const tool of entry.tools) {
        if (this.list.length >= MAX_DECLARED) {
          renderer.line(`  Only the first ${MAX_DECLARED} local tools are offered; ${entry.name}/${clean(tool.name)} and later ones are not.`, "dim");
          break;
        }
        const name = declaredName(entry.name, tool.name, taken);
        const declared = declare(name, entry.name, tool);
        if (typeof declared === "string") {
          renderer.line(`  ${entry.name}/${clean(tool.name)} is not offered: ${declared}.`, "dim");
          continue;
        }
        taken.add(name);
        this.list.push(declared);
        this.origins.set(name, { server: entry.name, tool: tool.name, readOnly: tool.readOnly });
        count += 1;
      }
      shown.push(`${entry.name} (${count})`);
    }
    if (shown.length) renderer.line(`  local tools: ${shown.join(", ")}`, "dim");
  }

  declared(): DeclaredTool[] {
    return this.refused ? [] : [...this.list];
  }

  origin(name: string): LocalTool | null {
    return this.origins.get(name) ?? null;
  }

  async call(name: string, argsText: string, signal: AbortSignal): Promise<McpResult> {
    const origin = this.origins.get(name);
    const client = origin ? this.clients.get(origin.server) : undefined;
    if (!origin || !client) return { ok: false, output: `${name} is not available here.` };
    let args: unknown;
    try {
      args = argsText.trim() ? JSON.parse(argsText) : {};
    } catch {
      return { ok: false, output: "The arguments were not valid JSON." };
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) return { ok: false, output: "The arguments must be a JSON object." };
    return client.callTool(origin.tool, args as Record<string, unknown>, signal);
  }

  async close(): Promise<void> {
    const clients = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(clients.map((client) => client.close()));
  }
}
