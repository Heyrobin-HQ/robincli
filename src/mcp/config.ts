/**
 * The local MCP servers this person set up, in ~/.heyrobin/mcp.json (owner-only): a name, a command with its arguments,
 * and environment variables for it, which may hold the server's own tokens. Only this file starts a server. Nothing in
 * a project's files can add one, because opening a cloned repository must never run a program on this machine.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { heyrobinHome, writePrivateFile } from "../config.ts";
import type { Io } from "../io.ts";
import { CliError, EXIT } from "../output.ts";

export const MAX_SERVERS = 16;
export const SERVER_NAME = /^[a-z0-9][a-z0-9-]{0,23}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const MAX_ARGS = 64;
const MAX_ENV = 64;

export type ServerConfig = { command: string; args: string[]; env: Record<string, string> };
type Stored = { version: 1; servers: Record<string, ServerConfig> };

export const mcpFile = (io: Pick<Io, "env">) => join(heyrobinHome(io), "mcp.json");

const plain = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max && !/[\0\r\n]/.test(value);

function readServer(raw: unknown): ServerConfig | null {
  const value = raw as Partial<ServerConfig> | null;
  if (!value || typeof value !== "object" || !plain(value.command, 1_000)) return null;
  const args = Array.isArray(value.args) ? value.args : [];
  if (args.length > MAX_ARGS || !args.every((arg) => typeof arg === "string" && arg.length <= 4_000 && !/[\0\r\n]/.test(arg))) return null;
  const env: Record<string, string> = {};
  const entries = value.env && typeof value.env === "object" ? Object.entries(value.env) : [];
  if (entries.length > MAX_ENV) return null;
  for (const [name, text] of entries) {
    if (!ENV_NAME.test(name) || typeof text !== "string" || text.length > 8_000 || /[\0\r\n]/.test(text)) return null;
    env[name] = text;
  }
  return { command: value.command, args: [...args], env };
}

/** The servers as saved; a damaged file or entry is left out, never fatal. */
export async function loadServers(io: Pick<Io, "env">): Promise<Map<string, ServerConfig>> {
  const servers = new Map<string, ServerConfig>();
  const text = await readFile(mcpFile(io), "utf8").catch(() => null);
  if (!text) return servers;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return servers;
  }
  const stored = (raw as Partial<Stored> | null)?.servers;
  if (!stored || typeof stored !== "object") return servers;
  for (const [name, value] of Object.entries(stored)) {
    if (servers.size >= MAX_SERVERS || !SERVER_NAME.test(name)) continue;
    const server = readServer(value);
    if (server) servers.set(name, server);
  }
  return servers;
}

export async function saveServers(io: Pick<Io, "env">, servers: Map<string, ServerConfig>): Promise<void> {
  const stored: Stored = { version: 1, servers: Object.fromEntries(servers) };
  await writePrivateFile(mcpFile(io), `${JSON.stringify(stored, null, 2)}\n`);
}

/** The server a command line describes, checked as loadServers would read it back. */
export function serverFrom(command: string, args: string[], envPairs: string[]): ServerConfig {
  const env: Record<string, string> = {};
  for (const pair of envPairs) {
    const at = pair.indexOf("=");
    const name = at > 0 ? pair.slice(0, at) : "";
    if (!ENV_NAME.test(name)) throw new CliError(`--env takes NAME=value; ${pair.split("=")[0] || pair} is not a variable name.`, EXIT.usage);
    env[name] = pair.slice(at + 1);
  }
  const server = readServer({ command, args, env });
  if (!server) throw new CliError("That server's command, arguments or environment can't be saved: one line each, within the limits.", EXIT.usage);
  return server;
}
