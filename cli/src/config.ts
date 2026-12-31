/**
 * Settings, read in this order: a flag, then the environment, then ~/.heyrobin/config.json, then the defaults. The file
 * holds no secrets; credentials live in the OS store (credentials.ts). state.json keeps what the CLI notes for itself.
 */
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { EFFORTS, type Effort } from "./args.ts";
import type { Io } from "./io.ts";
import { CliError, EXIT } from "./output.ts";
import { fileInstall } from "./install.ts";
import { CHANNEL } from "./version.ts";

export const DEFAULT_SERVER = "https://heyrobin.si";
export const DEFAULT_MODEL = "auto";
export const DEFAULT_EFFORT: Effort = "medium";

export interface Config {
  server?: string;
  model?: string;
  privateModel?: string;
  effort?: Effort;
  web?: boolean;
  updateCheck?: boolean;
}

export const CONFIG_KEYS = {
  server: "The HeyRobin server, https (or http for this computer).",
  model: "The model for chat and one-shot answers, or auto.",
  privateModel: "The model --private uses when -m is not given.",
  effort: `How hard the agent works: ${EFFORTS.join(", ")}.`,
  web: "Web search and page reading in chat: true or false.",
  updateCheck: "Check for a new version once a day in a session: true or false.",
} as const;
export type ConfigKey = keyof typeof CONFIG_KEYS;

export function heyrobinHome(io: Pick<Io, "env">): string {
  return io.env.HEYROBIN_HOME || join(homedir(), ".heyrobin");
}

/** An origin the CLI may talk to: https, or http only for this computer. */
export function checkServer(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CliError(`${raw} is not a server address.`, EXIT.usage);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname.endsWith(".localhost");
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new CliError("The server must use https (http only for this computer).", EXIT.usage);
  if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash || url.username || url.password) throw new CliError("Give the server as an origin, such as https://heyrobin.si.", EXIT.usage);
  return url.origin;
}

export function checkConfigValue(key: ConfigKey, raw: string): string | boolean {
  if (key === "server") return checkServer(raw);
  if (key === "effort") {
    if (!(EFFORTS as readonly string[]).includes(raw)) throw new CliError(`effort takes ${EFFORTS.join(", ")}.`, EXIT.usage);
    return raw;
  }
  if (key === "web" || key === "updateCheck") {
    if (raw !== "true" && raw !== "false") throw new CliError(`${key} takes true or false.`, EXIT.usage);
    return raw === "true";
  }
  if (!/^[A-Za-z0-9._:/@+-]{1,160}$/.test(raw)) throw new CliError("That is not a model id. Run robin models to see them.", EXIT.usage);
  return raw;
}

async function readJsonFile(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError(`${path} is not valid JSON. Fix it or delete it.`, EXIT.usage);
  }
}

/** Writes owner-only, through a temporary file, so a crash never leaves half a file. */
export async function writePrivateFile(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, text, { mode: 0o600 });
  await chmod(temp, 0o600).catch(() => undefined);
  await rename(temp, path);
}

export function configPath(io: Pick<Io, "env">): string {
  return join(heyrobinHome(io), "config.json");
}

export async function readConfig(io: Pick<Io, "env">): Promise<Config> {
  const raw = await readJsonFile(configPath(io));
  if (raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) throw new CliError(`${configPath(io)} must hold a JSON object.`, EXIT.usage);
  const config: Config = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!Object.hasOwn(CONFIG_KEYS, key)) continue;
    try {
      const checked = checkConfigValue(key as ConfigKey, String(value));
      (config as Record<string, unknown>)[key] = checked;
    } catch (error) {
      throw new CliError(`In ${configPath(io)}: ${error instanceof Error ? error.message : String(error)}`, EXIT.usage);
    }
  }
  return config;
}

export async function writeConfig(io: Pick<Io, "env">, config: Config): Promise<void> {
  await writePrivateFile(configPath(io), `${JSON.stringify(config, null, 2)}\n`);
}

export interface State {
  lastUpdateCheck?: number;
  latestVersion?: string;
}

export async function readState(io: Pick<Io, "env">): Promise<State> {
  try {
    const raw = await readJsonFile(join(heyrobinHome(io), "state.json"));
    return raw && typeof raw === "object" ? (raw as State) : {};
  } catch {
    return {};
  }
}

export async function writeState(io: Pick<Io, "env">, state: State): Promise<void> {
  await writePrivateFile(join(heyrobinHome(io), "state.json"), `${JSON.stringify(state)}\n`);
}

export interface Settings {
  server: string;
  model: string;
  privateModel: string | null;
  effort: Effort;
  web: boolean;
  updateCheck: boolean;
}

/** Which server to talk to: a flag, the environment, the settings file, then heyrobin.si. */
export function resolveServer(io: Pick<Io, "env">, config: Config, flag?: string): string {
  return checkServer(flag ?? io.env.HEYROBIN_SERVER_URL ?? config.server ?? DEFAULT_SERVER);
}

export function resolveSettings(io: Pick<Io, "env">, config: Config, flags: { server?: string; model?: string; effort?: Effort; web: boolean }): Settings {
  const server = resolveServer(io, config, flags.server);
  const envModel = io.env.HEYROBIN_MODEL ? String(checkConfigValue("model", io.env.HEYROBIN_MODEL)) : undefined;
  return {
    server,
    model: flags.model ?? envModel ?? config.model ?? DEFAULT_MODEL,
    privateModel: config.privateModel ?? null,
    effort: flags.effort ?? config.effort ?? DEFAULT_EFFORT,
    web: flags.web && config.web !== false,
    updateCheck: (CHANNEL === "release" || fileInstall()) && config.updateCheck !== false && !io.env.HEYROBIN_NO_UPDATE_CHECK,
  };
}
