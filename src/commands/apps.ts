/**
 * heyrobin apps: the account's apps on HeyRobin (its MCP connectors), as the web's Apps sheet has them. `list` shows
 * them with their switch and what could be connected, `connect <name>` opens the browser at the app's own sign-in (or
 * the Apps sheet, for one that takes a token), and `on|off <name>` flips the web's switch. The CLI never holds an app's
 * token: a connected app runs on the server, in signed-in conversations, and every call that moves money asks first.
 */
import { appLines, connectTarget, findConnected, readApps, setAppEnabled } from "../apps.ts";
import type { Args } from "../args.ts";
import type { Ctx } from "../http.ts";
import { clean } from "../io.ts";
import { CliError, EXIT } from "../output.ts";

export async function appsCommand(ctx: Ctx, args: Args): Promise<number> {
  const io = ctx.io;
  const [action = "list", ...words] = args.rest;
  const name = words.join(" ").trim();
  if (!ctx.session) throw new CliError("Apps are part of your HeyRobin account. Run heyrobin login first.", EXIT.auth);
  const apps = await readApps(ctx);
  const host = new URL(ctx.server).host;
  if (action === "list") {
    if (args.output === "json") {
      io.stdout.write(`${JSON.stringify({ v: 1, ...apps }, null, 2)}\n`);
      return EXIT.ok;
    }
    for (const line of appLines(apps, host)) io.stdout.write(`${line.text}\n`);
    io.stderr.write("heyrobin apps connect <name> connects one in the browser; heyrobin apps on|off <name> switches it.\n");
    return EXIT.ok;
  }
  if (action === "connect") {
    if (!name) throw new CliError("Name the app: heyrobin apps connect <name> (heyrobin apps lists them).", EXIT.usage);
    const target = connectTarget(ctx.server, apps, name);
    if ("refused" in target) throw new CliError(target.refused, EXIT.usage);
    io.stderr.write(`Opening the browser to connect ${target.label}:\n  ${target.url}\nFinish there, then heyrobin apps shows it here.\n`);
    await io.openUrl(target.url).catch(() => io.stderr.write("The browser didn't open: open the link above yourself.\n"));
    return EXIT.ok;
  }
  if (action === "on" || action === "off") {
    if (!name) throw new CliError(`Name the app: heyrobin apps ${action} <name>.`, EXIT.usage);
    const app = findConnected(apps, name);
    if (!app) throw new CliError(`No connected app is called ${clean(name)}. heyrobin apps lists them.`, EXIT.usage);
    await setAppEnabled(ctx, app, action === "on");
    io.stderr.write(`${app.label} is ${action}.\n`);
    return EXIT.ok;
  }
  throw new CliError("heyrobin apps takes list, connect <name>, on <name> or off <name>.", EXIT.usage);
}
