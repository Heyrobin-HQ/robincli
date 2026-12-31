/** help, config, doctor and update: the commands about the CLI itself. None of them calls a model. */
import { spawn } from "node:child_process";
import type { Args } from "../args.ts";
import { readKey, signedInAccount } from "../account.ts";
import { CONFIG_KEYS, checkConfigValue, configPath, readConfig, readState, writeConfig, writeState, type ConfigKey, type Settings } from "../config.ts";
import { getJson, HEYROBIN, type Ctx } from "../http.ts";
import { DOWNLOAD_BASE, fileInstall, installRelease, latestRelease, target } from "../install.ts";
import type { Io } from "../io.ts";
import { CliError, EXIT } from "../output.ts";
import { CHANNEL, VERSION } from "../version.ts";

export const HELP = `HeyRobin in your terminal.

Usage
  robin                         start a conversation here
  robin "question"              start one with this question
  robin -p "question"           answer once and exit; reads stdin when piped
  robin -c                      continue the last conversation in this folder
  robin resume [id]             pick a saved conversation

  robin login | logout | status
  robin models [--private]      the models, with price and what each can do
  robin usage                   plan, allowance, credit and recent spend
  robin keys list | create | revoke <id>
  robin verify                  check the Private enclaves on this machine; sends no prompt
  robin apps [connect | on | off <name>]  your apps on HeyRobin (Robinhood, Notion, …) for conversations
  robin mcp list | add | remove | check   local MCP servers for project work
  robin setup claude-code|codex point that tool at HeyRobin with a key of its own
  robin setup uninstall [tool]  put its settings back and revoke that key
  robin init                    write HEYROBIN.md, this project's rules file
  robin config get | set | list | path
  robin doctor                  check the setup; calls no model
  robin update

Options
  -m, --model <id>              a model id, or auto (the default)
  --effort <level>              low, medium, high, xhigh or ultra
  --private                     Private: sealed and checked here when signed in, else the Private route on a key
  --no-web                      no web search or page reading
  --edits ask|auto|plan         how file edits are handled (ask first by default)
  --no-project                  conversation only: no file or command tools
  --allow-edit                  one-shot: edits in the project without asking
  --allow-run "<command>"       one-shot: this exact command runs without asking (repeatable)
  --allow-tool server/tool      one-shot: this local MCP tool runs without asking (repeatable)
  --max-steps <n>               stop after this many steps
  --output text|json|stream-json, --json
  --no-history                  do not save this conversation
  --pay credit                  let this request use credit when the plan would refuse it
  --server <url>                another HeyRobin server
  -h, --help, --version

In a project folder HeyRobin reads files freely once you trust the folder; every command, delete and local
tool call asks, and edits ask until you allow them for the project. There is no switch that approves
everything. On an API key (HEYROBIN_API_KEY) the agent works too, billed to the key's credit under its cap.

Exit codes: 0 done, 1 failed, 2 bad command line, 3 needed an approval nobody could give,
4 not signed in or key refused, 5 out of allowance or credit, 130 interrupted.`;

export async function configCommand(ctx: Ctx, args: Args): Promise<number> {
  const [action = "list", key, ...value] = args.rest;
  const io = ctx.io;
  if (action === "path") {
    io.stdout.write(`${configPath(io)}\n`);
    return EXIT.ok;
  }
  const config = await readConfig(io);
  if (action === "list") {
    if (args.output === "json") io.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
    else for (const name of Object.keys(CONFIG_KEYS) as ConfigKey[]) io.stdout.write(`${name} = ${config[name] ?? "(default)"}    ${CONFIG_KEYS[name]}\n`);
    return EXIT.ok;
  }
  if (!key || !Object.hasOwn(CONFIG_KEYS, key)) throw new CliError(`Name a setting: ${Object.keys(CONFIG_KEYS).join(", ")}.`, EXIT.usage);
  const name = key as ConfigKey;
  if (action === "get") {
    io.stdout.write(`${config[name] ?? ""}\n`);
    return EXIT.ok;
  }
  if (action === "set") {
    if (!value.length) throw new CliError(`Give a value: robin config set ${name} <value>`, EXIT.usage);
    (config as Record<string, unknown>)[name] = checkConfigValue(name, value.join(" "));
    await writeConfig(io, config);
    io.stderr.write(`${name} set.\n`);
    return EXIT.ok;
  }
  if (action === "unset") {
    delete config[name];
    await writeConfig(io, config);
    io.stderr.write(`${name} back to the default.\n`);
    return EXIT.ok;
  }
  throw new CliError("robin config takes get, set, unset, list or path.", EXIT.usage);
}

type Check = { name: string; ok: boolean; detail: string };

export async function doctorCommand(ctx: Ctx, settings: Settings, args: Args): Promise<number> {
  const checks: Check[] = [];
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  checks.push({ name: "node", ok: major > 22 || (major === 22 && minor >= 18), detail: `Node ${process.versions.node}${fileInstall() ? ", inside this file" : major > 22 || (major === 22 && minor >= 18) ? "" : "; needs 22.18 or newer"}` });
  checks.push({ name: "config", ok: true, detail: configPath(ctx.io) });
  try {
    const network = await getJson<{ chain_id?: unknown; name?: unknown }>(ctx, "none", "/v1", { timeoutMs: 10_000 });
    checks.push({ name: "server", ok: true, detail: `${ctx.server} answers${typeof network.chain_id === "number" ? ` (chain ${network.chain_id})` : ""}` });
  } catch (error) {
    checks.push({ name: "server", ok: false, detail: error instanceof Error ? error.message : String(error) });
  }
  checks.push({ name: "credentials", ok: true, detail: `kept in the ${ctx.store.kind} store` });
  if (ctx.session) {
    try {
      const account = await signedInAccount(ctx);
      checks.push({ name: "session", ok: Boolean(account), detail: account ? `signed in as ${account.account?.label ?? "your account"}` : `ended; run ${ctx.app.command} login` });
    } catch (error) {
      checks.push({ name: "session", ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  } else {
    checks.push({ name: "session", ok: true, detail: "not signed in" });
  }
  if (ctx.key) {
    try {
      const key = await readKey(ctx);
      checks.push({ name: "api key", ok: true, detail: `${key.label} from ${ctx.keySource === "env" ? "HEYROBIN_API_KEY" : "the credential store"}` });
    } catch (error) {
      checks.push({ name: "api key", ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  } else {
    checks.push({ name: "api key", ok: true, detail: "none (for scripts and CI without a session, and the Private route)" });
  }
  // Another program looks for its own updates.
  const checkDetail = !settings.updateCheck ? (CHANNEL === "test" && !fileInstall() ? "off in a test build" : "off") : fileInstall() ? `once a day in a session, from ${DOWNLOAD_BASE}` : "once a day in a session";
  if (ctx.app.name === HEYROBIN.name) checks.push({ name: "update check", ok: true, detail: checkDetail });
  if (args.output === "json") ctx.io.stdout.write(`${JSON.stringify({ v: 1, version: ctx.app.version, checks }, null, 2)}\n`);
  else for (const check of checks) ctx.io.stdout.write(`${check.ok ? "ok  " : "FAIL"}  ${check.name.padEnd(13)} ${check.detail}\n`);
  return checks.every((check) => check.ok) ? EXIT.ok : EXIT.failed;
}

const REGISTRY = "https://registry.npmjs.org/heyrobincli/latest";

/** Semver order: 0.1.0 is newer than 0.1.0-test.3, and 0.1.0-test.10 newer than 0.1.0-test.9. */
export function newer(latest: string, current: string): boolean {
  const split = (version: string) => {
    const dash = version.indexOf("-");
    const core = (dash < 0 ? version : version.slice(0, dash)).split(".").map((part) => Number(part) || 0);
    return { core, pre: dash < 0 ? [] : version.slice(dash + 1).split(".") };
  };
  const [a, b] = [split(latest), split(current)];
  for (let i = 0; i < 3; i += 1) {
    if ((a.core[i] ?? 0) !== (b.core[i] ?? 0)) return (a.core[i] ?? 0) > (b.core[i] ?? 0);
  }
  if (a.pre.length === 0 || b.pre.length === 0) return a.pre.length === 0 && b.pre.length > 0;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const [x, y] = [a.pre[i], b.pre[i]];
    if (x === undefined || y === undefined) return y === undefined;
    if (x === y) continue;
    const [nx, ny] = [/^\d+$/.test(x) ? Number(x) : null, /^\d+$/.test(y) ? Number(y) : null];
    if (nx !== null && ny !== null) return nx > ny;
    if (nx !== null || ny !== null) return ny !== null;
    return x > y;
  }
  return false;
}

async function latestVersion(io: Io): Promise<string | null> {
  if (fileInstall()) {
    const name = target(io.platform, process.arch);
    return name && DOWNLOAD_BASE ? ((await latestRelease(io, DOWNLOAD_BASE, name))?.version ?? null) : null;
  }
  try {
    const response = await io.fetch(REGISTRY, { headers: { accept: "application/json", "user-agent": "heyrobin-cli" }, signal: AbortSignal.timeout(5_000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { version?: unknown };
    // Checked whole: on Windows the version reaches npm through a shell.
    return typeof body.version === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,40})?$/.test(body.version) ? body.version : null;
  } catch {
    return null;
  }
}

/** At most once a day, in an interactive session only: one line when a newer version is published. */
export async function updateNotice(io: Io, settings: Settings): Promise<string | null> {
  if (!settings.updateCheck || !io.stdout.isTTY) return null;
  const state = await readState(io);
  const now = io.now();
  let latest = state.latestVersion ?? null;
  if (!state.lastUpdateCheck || now - state.lastUpdateCheck > 24 * 60 * 60_000) {
    latest = await latestVersion(io);
    await writeState(io, { ...state, lastUpdateCheck: now, ...(latest ? { latestVersion: latest } : {}) }).catch(() => undefined);
  }
  return latest && newer(latest, VERSION) ? `RobinCLI ${latest} is out (you have ${VERSION}). Run robin update.` : null;
}

export async function updateCommand(ctx: Ctx): Promise<number> {
  if (fileInstall()) return fileUpdate(ctx);
  if (CHANNEL === "test") {
    ctx.io.stderr.write(`This is a test build (${VERSION}). It updates when you install the next test file you're given.\n`);
    return EXIT.ok;
  }
  const latest = await latestVersion(ctx.io);
  if (!latest) {
    ctx.io.stderr.write("No published version of the RobinCLI was found.\n");
    return EXIT.failed;
  }
  if (!newer(latest, VERSION)) {
    ctx.io.stderr.write(`You have the latest version, ${VERSION}.\n`);
    return EXIT.ok;
  }
  const command = ["install", "-g", `heyrobincli@${latest}`];
  const viaNpm = /[\\/]node_modules[\\/]heyrobincli[\\/]/.test(process.argv[1] ?? "");
  if (!viaNpm) {
    ctx.io.stderr.write(`RobinCLI ${latest} is out (you have ${VERSION}). Update with: npm ${command.join(" ")}\n`);
    return EXIT.ok;
  }
  ctx.io.stderr.write(`Updating to ${latest} with npm ${command.join(" ")}\n`);
  const code = await new Promise<number>((resolve) => {
    const child = spawn(ctx.io.platform === "win32" ? "npm.cmd" : "npm", command, { stdio: "inherit", shell: ctx.io.platform === "win32" });
    child.once("error", () => resolve(1));
    child.once("close", (exit) => resolve(exit ?? 1));
  });
  return code === 0 ? EXIT.ok : EXIT.failed;
}

/** The single-file install updates itself from where it was installed from. */
async function fileUpdate(ctx: Ctx): Promise<number> {
  const name = target(ctx.io.platform, process.arch);
  const base = DOWNLOAD_BASE;
  const release = name && base ? await latestRelease(ctx.io, base, name) : null;
  if (!name || !base || !release) {
    ctx.io.stderr.write(`Couldn't read the latest version from ${base}.\n`);
    return EXIT.failed;
  }
  if (!newer(release.version, VERSION)) {
    ctx.io.stderr.write(`You have the latest version, ${VERSION}.\n`);
    return EXIT.ok;
  }
  ctx.io.stderr.write(`Downloading RobinCLI ${release.version} (${Math.max(1, Math.round(release.size / 1_048_576))} MB) from ${base}\n`);
  await installRelease(ctx.io, base, release, process.execPath);
  ctx.io.stderr.write(`Updated to ${release.version}. The download matched its SHA-256.\n`);
  return EXIT.ok;
}

