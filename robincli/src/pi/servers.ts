/**
 * How the MCP servers start. Pi hands each of them all of its own environment and has no word against that in an entry,
 * and on Windows its library takes a program from the current folder before one on the PATH. So a server gets a whole
 * path, and it is met once more where it starts: what it finds is the short list our command line gives its servers
 * (cli/src/mcp/client.ts) and what its entry names.
 */
import childProcess from "node:child_process";
import { lstatSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { serverEnv } from "../../../cli/src/mcp/client.ts";
import { onPath } from "../../../cli/src/programs.ts";
import { isObject, type Json, object, serverConfig } from "../tools/claude.ts";
import { personalValue } from "../tools/secret-names.ts";

/** Marks a server for `spawn`, and says which variables its entry names. */
const MARK = "ROBIN_SERVER";

/** Imported definitions belong to the other program or the project. Their switch belongs to this person.
 * Use the same fingerprint as the consent question, so the name alone never authorizes a different command. */
export function importedSwitch(home: string, print: string) {
  const dir = join(home, "mcp-off");
  const path = join(dir, print);
  const off = () => {
    const folder = lstatSync(dir, { throwIfNoEntry: false });
    if (folder && !folder.isDirectory()) throw new Error("I couldn't read the MCP switches.");
    return !!folder && !!lstatSync(path, { throwIfNoEntry: false });
  };
  return {
    off,
    set(enabled: boolean) {
      if (enabled === !off()) return;
      if (enabled) unlinkSync(path);
      else {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(path, "", { flag: "wx", mode: 0o600 });
      }
    },
  };
}
/** Pi-only fields that `serverConfig` leaves out for Claude Code files, kept for RobinCLI's own `mcp.json`. */
const PI_FIELDS = ["enabled", "exposure", "toolExposure", "description", "protocol"] as const;

type CliGuard = {
  /** Configured stdio servers, matched to their declared env keys and explicit cwd. */
  entries: readonly { command: string; args: readonly string[]; envKeys: readonly string[]; hasCwd: boolean }[];
  /** Empty folder used when the current folder isn't known and a server names no cwd. */
  quiet?: string;
};

let cliGuard: CliGuard | undefined;
let isMet = false;

const expandHome = (value: string) => (value === "~" ? homedir() : value.startsWith("~/") || (process.platform === "win32" && value.startsWith("~\\")) ? join(homedir(), value.slice(2)) : value);

function meet(): void {
  if (isMet) return;
  isMet = true;
  const { spawn } = childProcess;
  childProcess.spawn = function (this: unknown, ...call: Parameters<typeof spawn>) {
    const options = (call.length >= 2 && typeof call.at(-1) === "object" && call.at(-1) !== null ? call.at(-1) : undefined) as (childProcess.SpawnOptions & { env?: NodeJS.ProcessEnv }) | undefined;
    const names = options?.env?.[MARK];
    if (!cliGuard && names !== undefined) {
      const own = Object.fromEntries(names.split("\n").filter(Boolean).map((name) => [name, options!.env![name] ?? ""]));
      return Reflect.apply(spawn, this, [...call.slice(0, -1), { ...options, env: serverEnv(options!.env!, own) }]);
    }
    if (cliGuard && options) {
      const command = String(call[0]);
      const args = Array.isArray(call[1]) ? call[1].map(String) : [];
      // StdioTransport spawns MCP servers with windowsHide: true and piped stdio; taskkill uses stdio: "ignore".
      if (options.windowsHide === true && Array.isArray(options.stdio) && options.env) {
        const matchCmd = () =>
          cliGuard!.entries.find((entry) => entry.command === command && entry.args.length === args.length && entry.args.every((arg, i) => arg === args[i])) ??
          (/^cmd(\.exe)?$/i.test(command.split(/[\\/]/).at(-1) ?? "") ? cliGuard!.entries.find((entry) => args.at(-1)?.includes(entry.command)) : undefined);
        const matched = matchCmd();
        let nextCommand = command;
        if (process.platform === "win32" && !/[\\/]/.test(command) && !/^cmd(\.exe)?$/i.test(command)) {
          const found = onPath(command);
          if (!found) throw Object.assign(new Error(`There is no ${command} on the PATH.`), { code: "ENOENT" });
          nextCommand = found;
        }
        const own = Object.fromEntries((matched?.envKeys ?? []).filter((key) => options.env![key] !== undefined).map((key) => [key, options.env![key]!]));
        const nextCwd = cliGuard.quiet && !matched?.hasCwd ? (mkdirSync(cliGuard.quiet, { recursive: true }), cliGuard.quiet) : options.cwd;
        const nextOptions = { ...options, ...(nextCwd === undefined ? {} : { cwd: nextCwd }), env: serverEnv(options.env, own) };
        const nextCall = Array.isArray(call[1]) ? [nextCommand, call[1], nextOptions] : [nextCommand, nextOptions];
        return Reflect.apply(spawn, this, nextCall);
      }
    }
    return Reflect.apply(spawn, this, call);
  } as typeof spawn;
  syncBuiltinESMExports();
}

/** Applies the same environment stripping, Windows PATH resolution, and quiet cwd while `pi mcp` CLI runs. */
export async function withCliSpawnGuard<T>(guard: CliGuard, run: () => Promise<T>): Promise<T> {
  meet();
  const previous = cliGuard;
  cliGuard = { ...guard, entries: guard.entries.map((entry) => ({ ...entry, command: expandHome(entry.command), args: entry.args.map(expandHome) })) };
  try {
    return await run();
  } finally {
    cliGuard = previous;
  }
}

/** A server that wants a sign-in shows who asks. Without a name Pi signs up as itself, with its own website. */
function named(config: Json): Json {
  const oauth = object(config.oauth);
  // With an id of its own nothing signs up, and "cimd" is somebody's wish for Pi's published name.
  if (typeof config.url !== "string" || oauth.clientName !== undefined || oauth.clientId !== undefined || oauth.clientRegistration === "cimd") return config;
  return { ...config, oauth: { ...oauth, clientName: "RobinCLI" } };
}

/**
 * Claude Code's `${NAME}` and `${NAME:-default}`. Pi knows only the first, and only in env and headers, so those keep it.
 * A name nobody has a value for stays as written.
 */
function filledIn(written: Json, isOwn: boolean): Json {
  const value = (name: string) => process.env[name] || (isOwn ? personalValue(name) : undefined);
  const word = (text: unknown) => (typeof text === "string" ? text.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}/g, (whole, name: string, other?: string) => value(name) ?? other ?? whole) : text);
  const defaults = (values: unknown) =>
    isObject(values) ? Object.fromEntries(Object.entries(values).map(([key, text]) => [key, typeof text === "string" ? text.replace(/\$\{([A-Za-z_]\w*):-([^}]*)\}/g, (_, name: string, other: string) => value(name) ?? other) : text])) : values;
  const { command, args, url, cwd, env, headers, oauth, ...rest } = written;
  const signIn = isObject(oauth)
    ? Object.fromEntries(Object.entries(oauth).map(([key, text]) => [key, key === "clientSecret" ? (typeof text === "string" ? text.replace(/\$\{([A-Za-z_]\w*):-([^}]*)\}/g, (_, name: string, other: string) => value(name) ?? other) : text) : word(text)]))
    : oauth;
  const all = { ...rest, command: word(command), args: Array.isArray(args) ? args.map(word) : args, url: word(url), cwd: word(cwd), env: defaults(env), headers: defaults(headers), oauth: signIn };
  return Object.fromEntries(Object.entries(all).filter(([, text]) => text !== undefined));
}

/**
 * The entry as Pi gets it. `isOwn`: from the person's own settings, so a key it names is theirs to give also where the
 * environment is without them. `quiet`: a folder with nothing in it, for one of theirs in a folder nobody vouches for:
 * npx would take a program from there. `folder`: of the project's
 * file that names it. `pi`: already in Pi's mcp.json shape (timeout in seconds, enabled/exposure kept). Throws when the program is not there.
 */
export function readyServer(written: Json, { isOwn, quiet, folder, pi = false }: { isOwn: boolean; quiet?: string; folder?: string; pi?: boolean }): Json {
  const filled = filledIn(written, isOwn);
  const extra = pi ? Object.fromEntries(PI_FIELDS.flatMap((key) => (filled[key] === undefined ? [] : [[key, filled[key]]]))) : {};
  const config = { ...extra, ...serverConfig(filled) };
  // Claude Code writes milliseconds, Pi counts seconds.
  if (!pi && typeof config.timeout === "number") config.timeout = Math.ceil(config.timeout / 1000);
  const fill = (values: unknown) =>
    Object.fromEntries(Object.entries(object(values)).map(([key, value]) => {
      if (!isOwn || typeof value !== "string") return [key, value];
      const replaced = value.replace(/\$\{([A-Za-z_]\w*)\}/g, (whole, name: string) => (process.env[name] === undefined ? personalValue(name)?.replaceAll("$", "$$$$") : undefined) ?? whole);
      return [key, replaced.replace(/^!/, "$!")];
    }));
  if (typeof config.command !== "string") return named({ ...config, ...(config.headers === undefined ? {} : { headers: fill(config.headers) }) });
  return stdioServer({ ...config, env: fill(config.env) }, quiet, folder);
}

/** Editors hand us fully resolved values. No config file or variable expansion is needed for those. */
export function stdioServer(config: Json, quiet?: string, folder?: string): Json {
  meet();
  let { command } = config as { command: string };
  if (process.platform === "win32" && !/[\\/]/.test(command)) {
    const path = onPath(command);
    if (!path) throw new Error(`There is no ${command} on the PATH.`);
    command = path;
  }
  return { ...config, command, ...(folder ? { cwd: resolve(folder, typeof config.cwd === "string" ? config.cwd : ".") } : quiet && config.cwd === undefined ? { cwd: quiet } : {}), env: { ...object(config.env), [MARK]: Object.keys(object(config.env)).join("\n") } };
}
