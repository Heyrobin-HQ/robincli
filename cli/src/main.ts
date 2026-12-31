/** The command line's entry: parse, load settings and credentials, run one command, save what changed. */
import { parse, type Args } from "./args.ts";
import { keysCommand, loginCommand, logoutCommand, statusCommand, usageCommand } from "./commands/account.ts";
import { appsCommand } from "./commands/apps.ts";
import { mcpCommand } from "./commands/mcp.ts";
import { modelsCommand } from "./commands/models.ts";
import { HELP, configCommand, doctorCommand, updateCommand } from "./commands/setup.ts";
import { setupToolsCommand } from "./commands/tools.ts";
import { verifyCommand } from "./commands/verify.ts";
import { readConfig, resolveSettings } from "./config.ts";
import { openStore } from "./credentials.ts";
import { ApiError, type App, flushCtx, HEYROBIN, loadCtx, type Ctx } from "./http.ts";
import { clean, type Io } from "./io.ts";
import { CliError, EXIT, exitForCode } from "./output.ts";
import { oneShot } from "./run.ts";
import { interactive } from "./session.ts";
import { findSession, listSessions } from "./sessions.ts";
import { VERSION } from "./version.ts";

async function resume(ctx: Ctx, args: Args, run: (id: string | null) => Promise<number>): Promise<number> {
  const id = args.rest[0];
  if (id) return run(id);
  const sessions = (await listSessions(ctx.io, ctx.store)).filter((session) => session.server === ctx.server).slice(0, 20);
  if (!sessions.length) {
    ctx.io.stderr.write("No saved conversations.\n");
    return EXIT.ok;
  }
  for (const session of sessions) ctx.io.stdout.write(`${session.id}  ${session.updatedAt.slice(0, 16).replace("T", " ")}  ${clean(session.title)}\n`);
  ctx.io.stderr.write("Open one with robin resume <id>.\n");
  return EXIT.ok;
}

/** `app`: the program that runs this: heyrobin (heyrobin.ts), or RobinCode with an account command or the Private chat. */
export async function main(argv: string[], io: Io, app: App = HEYROBIN): Promise<number> {
  let ctx: Ctx | null = null;
  try {
    const args = parse(argv);
    if (args.version || args.command === "version") {
      io.stdout.write(`${VERSION}\n`);
      return EXIT.ok;
    }
    if (args.help || args.command === "help") {
      io.stdout.write(`${HELP}\n`);
      return EXIT.ok;
    }
    const config = await readConfig(io);
    const settings = resolveSettings(io, config, { ...(args.server ? { server: args.server } : {}), ...(args.model ? { model: args.model } : {}), ...(args.effort ? { effort: args.effort } : {}), web: args.web });
    const store = openStore(io, (text) => io.stderr.write(`${text}\n`));
    ctx = await loadCtx(io, settings.server, store, app);
    const current = ctx;

    switch (args.command) {
      case "login":
        return await loginCommand(current, args);
      case "logout":
        return await logoutCommand(current);
      case "status":
        return await statusCommand(current, args);
      case "usage":
        return await usageCommand(current, args);
      case "keys":
        return await keysCommand(current, args);
      case "models":
        return await modelsCommand(current, args);
      case "mcp":
        return await mcpCommand(current, args);
      case "apps":
        return await appsCommand(current, args);
      case "setup":
        return await setupToolsCommand(current, args);
      case "verify":
        return await verifyCommand(current, args);
      case "config":
        return await configCommand(current, args);
      case "doctor":
        return await doctorCommand(current, settings, args);
      case "update":
        return await updateCommand(current);
      case "init":
        return await oneShot(current, settings, { ...args, print: true }, true);
      case "resume":
        return await resume(current, args, async (id) => {
          const session = id ? await findSession(io, current.store, id) : null;
          if (!session) throw new CliError(`No single saved conversation starts with ${id}.`, EXIT.usage);
          if (!io.stdin.isTTY) throw new CliError("Resuming needs a terminal.", EXIT.usage);
          return interactive(current, settings, { ...args, rest: [] }, { firstPrompt: "", resume: session, continueLast: false });
        });
      default:
        break;
    }

    if (args.print || !io.stdin.isTTY) {
      if (args.continue) throw new CliError("-c continues a conversation in a terminal; it does not combine with -p.", EXIT.usage);
      return await oneShot(current, settings, args);
    }
    if (args.output !== "text") throw new CliError("--output json and stream-json are for -p.", EXIT.usage);
    return await interactive(current, settings, args, { firstPrompt: args.rest.join(" "), resume: null, continueLast: args.continue });
  } catch (error) {
    if (error instanceof CliError) {
      io.stderr.write(`${error.message}\n`);
      return error.exit;
    }
    if (error instanceof ApiError) {
      io.stderr.write(`HeyRobin: ${clean(error.message)}${error.code && error.code !== "request_failed" ? ` (${error.code})` : ""}\n`);
      return exitForCode(error.code, error.status);
    }
    if ((error as Error)?.name === "AbortError") {
      io.stderr.write("Stopped.\n");
      return EXIT.interrupted;
    }
    io.stderr.write(`Something went wrong: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT.failed;
  } finally {
    if (ctx) await flushCtx(ctx).catch((error: unknown) => io.stderr.write(`Could not save the session: ${error instanceof Error ? error.message : String(error)}\n`));
  }
}
