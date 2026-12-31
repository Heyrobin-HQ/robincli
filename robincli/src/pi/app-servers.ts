/** Servers the editor lent this chat. Config travels on the child's private IPC
 * channel, never on a command line, in its environment, or in a settings file. */
import { join } from "node:path";
import { loadMcpConfig } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import { claudeHome, mcpServers, serverName } from "../tools/claude.ts";
import { trusted } from "../tools/trust.ts";
import { fields, invalid, type Fields } from "./app-wire.ts";

export type AppServer = { name: string; config: Fields };

function pairs(value: unknown, headers: boolean): Record<string, string> {
  if (value === undefined) return {};
  if (!Array.isArray(value)) invalid();
  return Object.fromEntries(value.map((item) => {
    const { name, value } = fields(item) ?? {};
    if (typeof name !== "string" || !name || /[=\0\r\n]/.test(name) || name === "ROBIN_SERVER" ||
        typeof value !== "string" || value.includes("\0") || (headers && /[\r\n]/.test(value))) invalid();
    // ACP values are literal, including a leading exclamation point or a dollar.
    return [name, value.replaceAll("$", "$$$$").replace(/^!/, "$$!")];
  }));
}

export function appServers(value: unknown, home: string, cwd: string): AppServer[] {
  if (!Array.isArray(value)) invalid("Give a list of MCP servers.");
  if (!value.length) return [];
  // Pi gives saved entries precedence. Don't let the editor unknowingly use
  // the saved service when it asked for a different one under the same name.
  const own = loadMcpConfig({ agentDir: join(home, "agent"), cwd: join(home, "quiet"), projectTrusted: false });
  const names = new Set(own.servers.map(({ name }) => serverName(name)));
  for (const name of mcpServers(cwd, claudeHome(), trusted(cwd)).keys()) names.add(serverName(name));
  return value.map((item) => {
    const server = fields(item);
    if (!server || typeof server.name !== "string" || !server.name.trim()) invalid("Give each server a name.");
    const name = serverName(server.name);
    if (names.has(name)) invalid(`Another server uses the name ${name}. Choose a different name.`);
    names.add(name);
    if (server.type === "http") {
      if (typeof server.url !== "string" || !/^https?:\/\//i.test(server.url) || !URL.canParse(server.url)) invalid("Check the server address.");
      return { name, config: { url: server.url, headers: pairs(server.headers, true) } };
    }
    if (server.type !== undefined && server.type !== "stdio") invalid("Choose a local command or an HTTP server.");
    const { command, args = [] } = server;
    if (typeof command !== "string" || !command.trim() || command.includes("\0") || !Array.isArray(args) ||
        args.some((arg) => typeof arg !== "string" || arg.includes("\0"))) invalid("Check the server command.");
    return { name, config: { command, args, env: pairs(server.env, false) } };
  });
}
