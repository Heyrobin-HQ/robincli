/**
 * heyrobin mcp: the local MCP servers in ~/.heyrobin/mcp.json. `add` saves one (`heyrobin mcp add <name> [--env NAME=value] --
 * <command> [args]`), `remove` deletes one, `list` shows them (environment variable names only, never their values),
 * and `check` starts them and lists their tools, as a project turn would, without calling a model.
 */
import type { Args } from "../args.ts";
import type { Ctx } from "../http.ts";
import { clean } from "../io.ts";
import { McpClient } from "../mcp/client.ts";
import { MAX_SERVERS, SERVER_NAME, loadServers, mcpFile, saveServers, serverFrom } from "../mcp/config.ts";
import { CliError, EXIT } from "../output.ts";

export async function mcpCommand(ctx: Ctx, args: Args): Promise<number> {
  const [action = "list", name, ...rest] = args.rest;
  const io = ctx.io;
  const servers = await loadServers(io);
  if (action === "list") {
    if (args.output === "json") {
      const listed = [...servers].map(([server, config]) => ({ name: server, command: config.command, args: config.args, env: Object.keys(config.env) }));
      io.stdout.write(`${JSON.stringify({ file: mcpFile(io), servers: listed }, null, 2)}\n`);
      return EXIT.ok;
    }
    if (!servers.size) {
      io.stderr.write("No local MCP servers. Add one: heyrobin mcp add <name> -- <command> [args]\n");
      return EXIT.ok;
    }
    for (const [server, config] of servers) {
      const env = Object.keys(config.env);
      io.stdout.write(`${server}  ${clean([config.command, ...config.args].join(" "))}${env.length ? `  (env: ${env.join(", ")})` : ""}\n`);
    }
    return EXIT.ok;
  }
  if (action === "add") {
    if (!name || !SERVER_NAME.test(name)) throw new CliError("Name the server: lower-case letters, digits and dashes, up to 24 (heyrobin mcp add github -- npx -y <package>).", EXIT.usage);
    const [command, ...commandArgs] = rest;
    if (!command) throw new CliError("Give the command that starts it after --: heyrobin mcp add <name> -- <command> [args].", EXIT.usage);
    if (!servers.has(name) && servers.size >= MAX_SERVERS) throw new CliError(`There are already ${MAX_SERVERS} servers. Remove one first.`, EXIT.usage);
    const replaced = servers.has(name);
    servers.set(name, serverFrom(command, commandArgs, args.env));
    await saveServers(io, servers);
    io.stderr.write(`${replaced ? "Replaced" : "Added"} ${name}. It starts with the project tools; heyrobin mcp check starts it now.\n`);
    return EXIT.ok;
  }
  if (action === "remove") {
    if (!name || !servers.delete(name)) throw new CliError(`No server is named ${name ?? ""}. heyrobin mcp list shows them.`, EXIT.usage);
    await saveServers(io, servers);
    io.stderr.write(`Removed ${name}.\n`);
    return EXIT.ok;
  }
  if (action === "check") {
    const chosen = name ? [...servers].filter(([server]) => server === name) : [...servers];
    if (!chosen.length) throw new CliError(name ? `No server is named ${name}.` : "No local MCP servers to check.", EXIT.usage);
    const report: { name: string; ok: boolean; tools: string[]; error?: string }[] = [];
    for (const [server, config] of chosen) {
      let client: McpClient | null = null;
      try {
        client = await McpClient.start(config, { env: io.env, cwd: io.cwd });
        const tools = await client.listTools();
        report.push({ name: server, ok: true, tools: tools.map((tool) => tool.name) });
      } catch (error) {
        report.push({ name: server, ok: false, tools: [], error: error instanceof Error ? error.message : String(error) });
      } finally {
        await client?.close();
      }
    }
    if (args.output === "json") io.stdout.write(`${JSON.stringify({ servers: report }, null, 2)}\n`);
    else {
      for (const item of report) {
        io.stdout.write(item.ok ? `${item.name}: ${item.tools.length} tool${item.tools.length === 1 ? "" : "s"}\n` : `${item.name}: didn't start: ${clean(item.error ?? "").slice(0, 300)}\n`);
        for (const tool of item.tools) io.stdout.write(`  ${item.name}/${clean(tool)}\n`);
      }
    }
    return report.every((item) => item.ok) ? EXIT.ok : EXIT.failed;
  }
  throw new CliError("heyrobin mcp takes list, add, remove or check.", EXIT.usage);
}
