/** The command-line entry uses Pi's published MCP command with our streams, trust and isolated environment. */
import { existsSync, lstatSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { CONFIG_DIR_NAME, ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { runMcpCommand } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/cli.js";
import { loadMcpConfig, type McpServerEntry } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import type { Io } from "../../../cli/src/io.ts";
import { CALLED } from "../called.ts";
import { isObject, object, projectServerPrint, readJson, visible } from "../tools/claude.ts";
import { addressArgs, connector, connectorLines, nameAlone, WEB_ONLY } from "../tools/connectors.ts";
import { lendKeys, lendPath, personalValue } from "../tools/secret-names.ts";
import { saltIn, Secrets } from "../tools/secrets.ts";
import { folderOf, keepIn, setAside, standing, trusted } from "../tools/trust.ts";
import { sanitizeMcpText, tightenAuthFile } from "./mcp.ts";
import { connectAdded, toolCount } from "./mcp-add.ts";
import { openBrowserUrl } from "./screen/open.ts";
import { importedSwitch, withCliSpawnGuard } from "./servers.ts";

const VALID_SUBCOMMANDS = new Set(["list", "add", "remove", "login", "logout"]);

const CLI_HELP = `Manage MCP servers.
  ${CALLED} mcp [list] [--json]
  ${CALLED} mcp add                     what I know by name
  ${CALLED} mcp add <name>
  ${CALLED} mcp add <name> --url <address>
  ${CALLED} mcp add <name> -- <command> [args]
  ${CALLED} mcp login <name> | logout <name>
  ${CALLED} mcp remove <name> [-l]
Yours    ~/.robincode/agent/mcp.json
Here -l  .robincode/mcp.json`;

/** Pi's command reads the whole project file at once. It may start it only when every entry is allowed and on. */
function projectChoices(cwd: string, home: string) {
  const report = { waiting: [] as string[], off: [] as string[], on: [] as string[] };
  const file = join(cwd, CONFIG_DIR_NAME, "mcp.json");
  if (!existsSync(file)) return report;
  const saved = readJson(join(home, "claude.json"));
  const answers = object(saved.servers);
  const project = folderOf(cwd);
  for (const [name, raw] of Object.entries(object(readJson(file).mcpServers))) {
    if (!isObject(raw)) continue;
    if ((raw.command === undefined && raw.url === undefined && raw.type === undefined) || raw.enabled === false) continue;
    const print = projectServerPrint(cwd, project, name, raw);
    if (answers[print] !== "yes") report.waiting.push(name);
    else if (importedSwitch(home, print).off()) report.off.push(name);
    else report.on.push(name);
  }
  return report;
}

/** Adds `--oauth-client-name RobinCLI` to HTTP `robin mcp add` when the caller didn't name a client or pick `cimd`. */
function withRobinClientName(args: string[]): string[] {
  const dash = args.indexOf("--");
  const head = dash >= 0 ? args.slice(0, dash) : args;
  const isHttp = head.includes("--url");
  if (!isHttp) return args;
  if (head.includes("--oauth-client-name") || head.includes("--oauth-client-id")) return args;
  const regIndex = head.indexOf("--oauth-client-registration");
  if (regIndex >= 0 && head[regIndex + 1] === "cimd") return args;
  const insertAt = dash >= 0 ? dash : args.length;
  return [...args.slice(0, insertAt), "--oauth-client-name", "RobinCLI", ...args.slice(insertAt)];
}

/** Pi also accepts shell commands as setting values. All RobinCLI paths treat these as data. */
function runsSettings({ config }: McpServerEntry): boolean {
  const values = "url" in config ? [...Object.values(config.headers ?? {}), config.oauth?.clientSecret] : Object.values(config.env ?? {});
  return values.some((value) => typeof value === "string" && value.startsWith("!"));
}

function addressOf({ config }: McpServerEntry): string {
  if ("command" in config) return basename(config.command);
  // User info, query strings and fragments can carry private values.
  return config.url.split(/[?#]/, 1)[0]!.replace(/^(https?:\/\/)[^/]*@/i, "$1");
}

type Listing = { servers?: Record<string, unknown>[]; errors?: unknown[]; note?: string };

const pad = (text: string, to: number): string => text + " ".repeat(Math.max(0, to - visibleWidth(text)));

function listRows(list: Listing, servers: McpServerEntry[], hide: (text: string) => string, width = Infinity): string[] {
  const words: Record<string, string> = {
    "needs-auth": "needs sign-in", disabled: "off", "needs-yes": "waiting for your yes in a chat", unchecked: "on", connecting: "starting",
  };
  const items = (list.servers ?? []).map((item) => {
    const state = item.state === "connected" && Array.isArray(item.tools)
      ? toolCount(item.tools.length) : words[String(item.state)] ?? "doesn't answer";
    const entry = servers.find((server) => server.name === item.name && server.scope === item.scope);
    return {
      name: visible(hide(String(item.name))),
      state,
      address: entry ? visible(hide(addressOf(entry))) : undefined,
    };
  });
  const nameWidth = Math.max(0, ...items.map((item) => visibleWidth(item.name)));
  const stateWidth = Math.max(0, ...items.map((item) => (item.address ? visibleWidth(item.state) : 0)));
  const rows = items.map(({ name, state, address }) => {
    const head = `${pad(name, nameWidth)}   ${state}`;
    if (!address) return head;
    if (width < 56 || nameWidth + 3 + stateWidth + 3 + visibleWidth(address) > width) return `${head}\n  ${address}`;
    return `${pad(name, nameWidth)}   ${pad(state, stateWidth)}   ${address}`;
  });
  for (const error of list.errors ?? []) rows.push(rewriteCliLine(String(error), hide));
  if (!rows.length) rows.push(`No MCP servers yet. Run ${CALLED} mcp add to add one.`);
  if (list.note) rows.push(rewriteCliLine(list.note, hide));
  return rows;
}

function projectJsonServer(server: Record<string, unknown>): Record<string, unknown> {
  const { exposure: _exposure, toolExposure: _toolExposure, ...rest } = server;
  return { ...rest, scope: server.scope === "project" ? "project" : "you" };
}

/** Rewrites Pi's CLI strings to RobinCLI's command name and folder, hiding secrets and escape sequences. */
function rewriteCliLine(line: string, hide: (text: string) => string): string {
  // Unwrap only Pi's own chalk styling on static help text so untrusted ANSI escapes from server names or errors still get visible-encoded.
  if (/mcp\.json: .*?(?:JSON|Unexpected token|Unexpected end)/i.test(line)) return "Check the format of mcp.json.";
  const signed = /^(?:Already signed|Signed) in to MCP server ".*" \((\d+) tools\)\.$/.exec(line);
  if (signed) return `Signed in. ${toolCount(Number(signed[1]))}.`;
  const missing = /^No (global|project) MCP server named "([^"]+)"/.exec(line);
  if (missing) {
    const other = line.includes("use --local") ? " Add -l for this project." : line.includes("omit --local") ? " Leave out -l." : "";
    return `I couldn't find ${visible(hide(missing[2]!))}.${other}`;
  }
  const bare = line
    .replace(/\x1b\[2m(Use "[^"]+" for usage\.)\x1b\[22m/g, "$1")
    .replace(/\x1b\[1m(Usage:)\x1b\[22m/g, "$1");
  const reworded = bare
    .replace(/^Sign in to MCP server "[^"]+" in your browser:/, "Sign in in your browser:")
    .replace(/^Signed out of MCP server "([^"]+)"\./, "Signed out of $1.")
    .replace(/^No stored credentials for MCP server "([^"]+)"\./, "You're signed out of $1.")
    .replace(/^MCP server "([^"]+)" is defined in .*omit --local\./, "Leave out -l for $1.")
    .replace(/^MCP server "([^"]+)" failed to connect:/, "$1 doesn't answer.")
    .replace(/^Sign-in to MCP server "([^"]+)"/, "Sign-in to $1")
    .replace(/^(?:No )?MCP server (?:named )?"([^"]+)"/, (match, name) => match.startsWith("No ") ? `I couldn't find ${name}` : name)
    .replace(/\b(?:robincode|pi) mcp\b/g, `${CALLED} mcp`)
    .replace(/\b(?:robincode|pi) auth\b/g, `${CALLED} login`)
    .replace(/Start (?:robincode|pi) in the project/g, `Start ${CALLED} in this folder`)
    .replace(/\.pi\/mcp\.json/g, ".robincode/mcp.json")
    .replace(/~\/\.pi\/agent\/mcp\.json/g, "~/.robincode/agent/mcp.json")
    .replace(/No MCP servers configured\. Add them to .*/, `No MCP servers yet. Run ${CALLED} mcp add to add one.`);
  return sanitizeMcpText(reworded, hide);
}

/** Sanitizes string values recursively inside `--json` output without breaking JSON syntax. */
function sanitizeJsonValue(value: unknown, hide: (text: string) => string): unknown {
  if (typeof value === "string") return sanitizeMcpText(value, hide);
  if (Array.isArray(value)) return value.map((item) => sanitizeJsonValue(item, hide));
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [sanitizeMcpText(k, hide), sanitizeJsonValue(v, hide)]));
  return value;
}

/**
 * RobinCLI records consent for a folder's identity (path and file number). Pi's command would
 * use the path alone and inherit a parent's answer. Lend only this exact decision during the
 * synchronous config read, restoring the method before any connection is awaited.
 */
function readForFolder<T>(cwd: string, allowed: boolean, start: () => T): T {
  const store = ProjectTrustStore.prototype;
  const original = store.get;
  store.get = function (path) { return path === cwd ? allowed : original.call(this, path); };
  try {
    return start();
  } finally {
    store.get = original;
  }
}

/** Runs `robin mcp ...` on Pi's `extensions/mcp/cli.js` with RobinCLI's trust, consent, environment, browser and hiding rules. */
export async function runMcp(argv: string[], io: Io, home: string): Promise<number> {
  const [rawFirst] = argv;
  if (rawFirst === "help" || argv.includes("--help") || argv.includes("-h")) {
    io.stdout.write(`${CLI_HELP}\n`);
    return 0;
  }
  const normalized = argv.length === 0 || rawFirst === "--json" ? ["list", ...argv] : argv;
  const [command, ...given] = normalized;
  if (!VALID_SUBCOMMANDS.has(command!)) {
    io.stderr.write(`There is no ${CALLED} mcp ${visible(command!)}. Run ${CALLED} mcp --help to see what there is.\n`);
    return 2;
  }
  if (command === "add" && !given.length) {
    io.stdout.write(`${connectorLines(CALLED, io.stdout.isTTY ? io.stdout.columns : undefined).join("\n")}\n`);
    return 0;
  }
  const alone = command === "add" ? nameAlone(given) : undefined;
  const known = alone === undefined ? undefined : connector(alone);
  if (alone !== undefined && Object.hasOwn(WEB_ONLY, alone)) {
    io.stderr.write(`${alone} works only on heyrobin.si. ${WEB_ONLY[alone]}.\n`);
    return 1;
  }
  if (alone !== undefined && !known) {
    io.stderr.write(`I don't know ${visible(alone)}. Run ${CALLED} mcp add for the list, or add its address with --url.\n`);
    return 2;
  }
  const rest = known ? [...given, ...addressArgs(known)] : given;

  delete process.env.HEYROBIN_API_KEY;
  process.env.PI_OFFLINE = "1";
  process.env.PI_SKIP_VERSION_CHECK = "1";
  const agentDir = join(home, "agent");
  process.env.ROBINCODE_CODING_AGENT_DIR = agentDir;
  process.env.PI_CODING_AGENT_DIR = agentDir;

  setAside(join(agentDir, "trust.json"));
  keepIn(new ProjectTrustStore(agentDir));
  const isKnown = trusted(io.cwd);
  lendKeys(isKnown);
  lendPath(isKnown, standing(io.cwd) === "home" ? undefined : folderOf(io.cwd));
  const keys = new Secrets(saltIn(join(home, "marks")));
  const hide = (text: string) => keys.told(keys.hide(text), "");

  const projectConfig = join(io.cwd, CONFIG_DIR_NAME, "mcp.json");
  const edits = command === "add" || command === "remove";
  const flags = rest.slice(0, rest.includes("--") ? rest.indexOf("--") : rest.length);
  const local = flags.includes("-l") || flags.includes("--local");
  if (edits) {
    const dir = local ? join(io.cwd, CONFIG_DIR_NAME) : agentDir;
    const file = join(dir, "mcp.json");
    const folder = lstatSync(dir, { throwIfNoEntry: false });
    const saved = lstatSync(file, { throwIfNoEntry: false });
    if ((folder && !folder.isDirectory()) || (saved && (!saved.isFile() || saved.nlink !== 1))) {
      io.stderr.write(`I can't change a linked MCP file. Check ${visible(file)}.\n`);
      return 1;
    }
    // Pi replaces a server of the same name. Who types only a name has not seen what they would lose.
    if (alone !== undefined && existsSync(file) && Object.hasOwn(object(readJson(file).mcpServers), alone)) {
      io.stderr.write(`You already have ${alone}. To start over, run ${CALLED} mcp remove ${alone}${local ? " -l" : ""} first.\n`);
      return 1;
    }
  }
  const { waiting, off, on } = isKnown ? projectChoices(io.cwd, home) : { waiting: [], off: [], on: [] };
  const held = waiting.length > 0 || off.length > 0;
  const hasProjectConfig = existsSync(projectConfig);

  // Never contact or start a project server without a yes on `login`.
  if (command === "login") {
    const target = rest.find((arg) => !arg.startsWith("-"));
    if (target && off.includes(target)) {
      io.stderr.write(`Switch ${visible(target)} on in /mcp before signing in.\n`);
      return 1;
    }
    if (target && waiting.includes(target)) {
      io.stderr.write(`Start ${CALLED} in this folder once and say yes to ${visible(target)} before signing in.\n`);
      return 1;
    }
  }

  const trustProject = isKnown && !held;
  const quiet = join(home, "quiet");
  const cwd = edits || trustProject ? io.cwd : quiet;
  if (cwd === quiet) mkdirSync(quiet, { recursive: true });
  // Pi can run commands in its configuration values. These fields are data here, just as in a chat.
  const servers = edits ? [] : loadMcpConfig({ cwd, agentDir, projectTrusted: trustProject }).servers;
  const unsafe = servers.find(runsSettings);
  const refuse = (name: string) => {
    io.stderr.write(`Use a value or an environment variable in ${visible(hide(name))}. I don't run commands in MCP settings.\n`);
    return 1;
  };
  if (unsafe) return refuse(unsafe.name);

  const isJson = command === "list" && rest.includes("--json");
  const bufferOut = edits || command === "list";
  const argsForPi = command === "add" ? ["add", ...withRobinClientName(rest)]
    : command === "list" && !isJson && !rest.length ? ["list", "--json"] : normalized;
  if (command === "list" && rest.length && !isJson) {
    io.stderr.write(`Use ${CALLED} mcp list or ${CALLED} mcp list --json.\n`);
    return 2;
  }
  const entries = servers.flatMap(({ config }) => "command" in config
    ? [{ command: config.command, args: config.args ?? [], envKeys: Object.keys(config.env ?? {}), hasCwd: !!config.cwd }]
    : []);
  const outLines: string[] = [];
  const exitCode = await withCliSpawnGuard({ entries, ...(trustProject ? {} : { quiet }) }, () =>
    readForFolder(cwd, trustProject, () => runMcpCommand(argsForPi, {
      cwd,
      agentDir,
      providerToken: async () => undefined,
      openUrl: (url) => void openBrowserUrl(url, io.env).catch(() => undefined),
      log(line) {
        if (bufferOut) outLines.push(line);
        else io.stdout.write(`${rewriteCliLine(line, hide)}\n`);
      },
      error: (line) => { io.stderr.write(`${rewriteCliLine(line, hide)}\n`); },
    })),
  );
  if (command === "login") tightenAuthFile(agentDir);

  if (edits && !exitCode) {
    // Pi has already parsed the flags, validated the name and written the server.
    const written = /^(?:Added|Replaced|Removed) (global|project) MCP server "([^"]+)"/.exec(outLines[0] ?? "");
    const name = written?.[2];
    if (!name) return 1;
    const shown = visible(hide(name));
    if (command === "remove") {
      io.stdout.write(`Removed ${shown}.\n`);
    } else if (local && (!isKnown || !projectChoices(io.cwd, home).on.includes(name))) {
      io.stdout.write(`Added ${shown}. Start ${CALLED} here once and say yes to ${shown}.\n`);
      if (known?.key && !personalValue(known.key.name)) io.stdout.write(`It needs a key in ${known.key.name}. Get one at ${known.key.from}\n`);
    } else if (known?.key) {
      io.stdout.write(personalValue(known.key.name)
        ? `Added ${shown}. It uses your key in ${known.key.name}.\n`
        : `Added ${shown}. It needs a key in ${known.key.name}. Get one at ${known.key.from}\n`);
    } else if (known?.open && !io.stdout.isTTY) {
      io.stdout.write(`Added ${shown}.\n`);
    } else if (flags.includes("--url")) {
      // A project with a server of the same name cannot take over a personal sign-in.
      const entry = loadMcpConfig({ cwd: io.cwd, agentDir, projectTrusted: local }).servers.find((server) =>
        server.name === name && server.scope === written?.[1]);
      if (!entry || !("url" in entry.config) || entry.config.url !== flags[flags.lastIndexOf("--url") + 1]) {
        io.stderr.write(`Check the address for ${shown} in mcp.json.\n`);
        return 1;
      }
      if (runsSettings(entry)) return refuse(name);
      await connectAdded(io, entry, agentDir, shown, hide);
    } else io.stdout.write(`Added ${shown}.\n`);
  } else if (command === "list" && outLines.length) {
    const rawJson = outLines.join("\n").trim();
    try {
      const parsed = JSON.parse(rawJson) as Listing;
      if (!isKnown && hasProjectConfig) {
        parsed.note = `${basename(io.cwd)}/.robincode/mcp.json is ignored until you start ${CALLED} in this folder and vouch for it.`;
      } else if (held) {
        delete parsed.note;
        parsed.servers = [
          ...(parsed.servers ?? []),
          ...waiting.map((name) => ({ name, scope: "project", source: projectConfig, enabled: true, state: "needs-yes", tools: [] })),
          ...off.map((name) => ({ name, scope: "project", source: projectConfig, enabled: false, state: "disabled", tools: [] })),
          ...on.map((name) => ({ name, scope: "project", source: projectConfig, enabled: true, state: "unchecked", tools: [] })),
        ];
      }
      if (isJson) {
        // A parser's diagnostic may quote the source file.
        parsed.errors = parsed.errors?.map((error) => typeof error === "string" ? rewriteCliLine(error, hide) : error);
        if (Array.isArray(parsed.servers)) parsed.servers = parsed.servers.map(projectJsonServer);
        io.stdout.write(`${JSON.stringify(sanitizeJsonValue(parsed, hide), null, 2)}\n`);
      } else for (const line of listRows(parsed, servers, hide, io.stdout.isTTY ? io.stdout.columns : undefined)) io.stdout.write(`${line}\n`);
    } catch {
      io.stderr.write("I couldn't read the server list. Check mcp.json.\n");
      return 1;
    }
  }
  return exitCode;
}
