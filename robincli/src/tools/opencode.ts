/**
 * What a person or project brings from OpenCode (plus `~/.codex/AGENTS.md` and always-on `.cursor/rules/*.mdc`), turned into
 * the same shapes that `claude.ts` gives. OpenCode's v1 and v2 config formats follow its `packages/core/src/config` (MIT,
 * licences/opencode.txt).
 *
 * `opencode.json` can hold provider keys: only the named blocks are taken out and nothing of it is ever printed, not even in
 * an error. No address is fetched and no plugin or formatter is run.
 */
import { type Dirent, existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { type AgentFile, type CommandFile, fingerprint, projectServerPrint, folders, holdsKeys, inside, isObject, type Json, markdownFiles, PROJECT, type ReadHeader, readMarkdown, type Server, serverName } from "./claude.ts";
import { fits } from "./globs.ts";
import { readLoose } from "./jsonc.ts";
import { farOf, look, real } from "./paths.ts";
import { detectPastedSecrets } from "./secret-detect.ts";
import { isKeyName } from "./secret-names.ts";
import { folderOf } from "./trust.ts";

/** Maximum bytes of a config file we read, and of a `{file:path}` target. */
const MOST_CONFIG = 1_000_000;
const MOST_TEXT = 100_000;
const MOST_NAMES = 5000;
const MAX_BRACES = 16;

const WRITES = /^(Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell)\b/;
const ADDRESS = /^[a-z][a-z\d+.-]*:\/\//i;
const sameCase = process.platform === "linux" ? (path: string) => path : (path: string) => path.toLowerCase();

const string = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);
const isAddress = (value: string): boolean => ADDRESS.test(value.trim());

/** A model reference as written in frontmatter or OpenCode v1/v2 config, without `#variant`. */
export function modelSpec(value: unknown): string | undefined {
  if (typeof value === "string") {
    const clean = value.trim().split("#")[0]?.trim();
    return clean || undefined;
  }
  if (!isObject(value)) return undefined;
  const provider = string(value.providerID);
  const model = string(value.model)?.trim().split("#")[0]?.trim();
  if (!model) return undefined;
  return provider ? `${provider}/${model}` : model;
}

/** The person's OpenCode config directory (`~/.config/opencode` or `$XDG_CONFIG_HOME/opencode`). */
export function openCodeHome(home = homedir()): string {
  const config = real(home) === real(homedir()) ? process.env.XDG_CONFIG_HOME : undefined;
  return join(config || join(home, ".config"), "opencode");
}

/** The person's Codex folder (`~/.codex` or `$CODEX_HOME`). */
export function codexHome(home = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return real(home) === real(homedir()) && env.CODEX_HOME ? env.CODEX_HOME : join(home, ".codex");
}

type ConfigSource = { file: string; base: string; isPerson: boolean };

/** The person's own settings come first. Read the project's layers only in a known folder. */
function configSources(cwd: string, home: string, isKnown: boolean): ConfigSource[] {
  const project = folderOf(cwd, home);
  const own = openCodeHome(home);
  const names = ["opencode.json", "opencode.jsonc"];
  const configs = names.map((name) => ({ file: join(own, name), base: project, isPerson: true })).filter(({ file }) => existsSync(file));
  if (!isKnown) return configs;
  const seen = new Set(configs.map(({ file }) => sameCase(real(file))));
  // OpenCode applies the direct files from root to leaf, then the
  // .opencode directories in the same order. Keep each file's own base.
  const path = folders(cwd);
  for (const hidden of [false, true]) {
    for (const base of path) {
      const dir = hidden ? join(base, ".opencode") : base;
      for (const name of names) {
        const file = join(dir, name);
        if (farOf(file) !== undefined || !existsSync(file) || !inside(project, file) || holdsKeys(file)) continue;
        const key = sameCase(real(file));
        if (seen.has(key)) continue;
        seen.add(key);
        configs.push({ file, base, isPerson: false });
      }
    }
  }
  return configs;
}

function readSmallText(path: string, limit = MOST_TEXT): string | undefined {
  const info = look(path);
  if (!info?.isFile() || info.size > limit) return undefined;
  try {
    const text = readFileSync(path, "utf8").replace(/^\ufeff/, "");
    return text.includes("\0") ? undefined : text;
  } catch {
    return undefined;
  }
}

type RawCommand = { template: string; description?: string; model?: string; agent?: string };
type RawAgent = { description?: string; body?: string; model?: string; writes: boolean; hasWritesSpec: boolean; disabled?: boolean; hidden?: boolean };
type RawServer = { config: Json } | "disabled";
type ConfigBlocks = {
  instructions: string[];
  commands: Record<string, RawCommand>;
  agents: Record<string, RawAgent>;
  skills: string[];
  mcpTimeout?: number;
  servers: Record<string, RawServer>;
  hasUnsupported: boolean;
};

const positiveMs = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : undefined);

function timeoutMs(value: unknown): number | undefined {
  const bare = positiveMs(value);
  if (bare !== undefined) return bare;
  if (!isObject(value)) return undefined;
  return positiveMs(value.execution) ?? positiveMs(value.startup) ?? positiveMs(value.catalog);
}

/** Whether a `mcp.<key>` entry is a direct v1 server definition (even if named `"servers"` or `"timeout"`). */
const isDirectMcp = (value: unknown): value is Json => isObject(value) && (value.type === "local" || value.type === "remote");

const isEnabledOnlyMcp = (value: unknown): value is { enabled: boolean } =>
  isObject(value) && typeof value.enabled === "boolean" && value.type === undefined && value.command === undefined && value.url === undefined;

const normalizeAction = (action: string): string => (action === "write" || action === "patch" || action === "apply_patch" ? "edit" : action === "bash" ? "shell" : action);

/** Decides whether an OpenCode (or Claude-style) agent may write, from v1 `tools`/`permission` or v2 `permissions`. */
function agentWrites(entry: Json): { writes: boolean; hasWritesSpec: boolean } {
  const { tools, permission, permissions } = entry;
  // Claude-style `tools: "Read, Grep"` or `["Read", "Grep"]`.
  if (typeof tools === "string" || Array.isArray(tools)) {
    const list = [tools].flat().filter((each): each is string => typeof each === "string").join(",").split(",").map((each) => each.trim()).filter(Boolean);
    return { writes: list.some((tool) => WRITES.test(tool)), hasWritesSpec: true };
  }
  let edit: string | undefined;
  let shell: string | undefined;
  let hasSpec = false;
  const apply = (action: string, resource: string, effect: string) => {
    if (resource !== "*" && resource !== "**") return;
    const normalized = normalizeAction(action);
    if (normalized === "*" || normalized === "edit") edit = effect;
    if (normalized === "*" || normalized === "shell") shell = effect;
    if (normalized === "*" || normalized === "edit" || normalized === "shell") hasSpec = true;
  };
  if (isObject(tools)) {
    for (const [key, enabled] of Object.entries(tools)) {
      if (typeof enabled !== "boolean") continue;
      apply(key, "*", enabled ? "allow" : "deny");
    }
  }
  if (typeof permission === "string") apply("*", "*", permission);
  else if (isObject(permission)) {
    for (const [action, rule] of Object.entries(permission)) {
      if (typeof rule === "string") apply(action, "*", rule);
      else if (isObject(rule)) {
        for (const [resource, effect] of Object.entries(rule)) if (typeof effect === "string") apply(action, resource, effect);
      }
    }
  }
  if (Array.isArray(permissions)) {
    for (const item of permissions) {
      if (!isObject(item)) continue;
      const action = string(item.action);
      const effect = string(item.effect);
      const resource = typeof item.resource === "string" ? item.resource : "*";
      if (action && effect) apply(action, resource, effect);
    }
  }
  const readOnly = edit === "deny" && shell !== "allow";
  return { writes: !readOnly, hasWritesSpec: hasSpec };
}

/**
 * Resolves `{env:NAME}` and `{file:path}` in a server entry's string values in one pass, so substituted text can never
 * inject new tokens. `{env:NAME}` becomes `${NAME:-}` so `serverWords` names it without printing values and `readyServer`
 * fills it (or `""` when unset, matching OpenCode). `{file:path}` reads only inside the allowed folder.
 */
export function resolveServerValue(
  text: string,
  context: { configFile: string; openCodeDir: string; project: string; home: string; isPerson: boolean; isKnown: boolean; env: NodeJS.ProcessEnv },
  forPrompt?: (path: string) => boolean,
): string {
  if (!text.includes("{env:") && !text.includes("{file:")) return text;
  const { configFile, openCodeDir, project, home, isPerson, isKnown, env } = context;
  const configDir = dirname(configFile);
  // Environment values may go to a server the person chose. A prompt may only see plain text.
  const plain = (name: string) => {
    if (!/^[A-Za-z_]\w*$/.test(name) || isKeyName(name) || /(?:^|_)(?:AUTH|TOKEN|KEY|PASSWORD|CREDENTIALS?|SECRET)(?:_|$)/i.test(name)) return "";
    const value = env[name] ?? "";
    return value.length > 4096 || detectPastedSecrets(`${name}=${value}`).hasSecrets ? "" : value;
  };
  let remaining = MOST_TEXT;
  let files = 0;
  return text.replace(/\{file:((?:\{env:[^}]+\}|[^}])+)\}|\{env:([^}]+)\}/g, (_whole, rawPath?: string, envName?: string) => {
    if (forPrompt && envName !== undefined) return plain(envName);
    if (envName !== undefined) return /^[A-Za-z_]\w*$/.test(envName) ? `\${${envName}:-}` : "";
    if (rawPath === undefined) return "";
    if (remaining <= 0 || ++files > 32) return "";
    const withEnv = rawPath.replace(/\{env:([^}]+)\}/g, (_, inner: string) => plain(inner));
    const trimmed = withEnv.trim();
    if (!trimmed || isAddress(trimmed)) return "";
    const expanded = trimmed.startsWith("~/") ? join(home, trimmed.slice(2)) : trimmed;
    const resolved = resolve(configDir, expanded);
    if (farOf(resolved) !== undefined) return "";
    if (!(isPerson && inside(openCodeDir, resolved)) && !(isKnown && inside(project, resolved))) return "";
    if (holdsKeys(resolved) || /^(?:opencode\.jsonc?|auth\.json|credentials\.json|id_(?:rsa|ed25519)|.*\.(?:pem|key))$/i.test(basename(real(resolved)))) return "";
    if (forPrompt && !forPrompt(resolved)) return "";
    const content = readSmallText(resolved, remaining)?.trim() ?? "";
    remaining -= content.length;
    return forPrompt ? detectPastedSecrets(content).maskedText : content;
  });
}

function translateServer(
  entry: Json,
  defaultTimeout: number | undefined,
  sub: (text: string) => string,
): Json | undefined {
  const timeout = timeoutMs(entry.timeout) ?? defaultTimeout;
  const mapStrings = (value: unknown): Record<string, string> | undefined => {
    if (!isObject(value)) return undefined;
    const pairs = Object.entries(value).flatMap(([key, val]): [string, string][] => (typeof val === "string" ? [[key, sub(val)]] : []));
    return pairs.length ? Object.fromEntries(pairs) : undefined;
  };
  if (entry.type === "local") {
    if (!Array.isArray(entry.command)) return undefined;
    const words = entry.command.filter((part): part is string => typeof part === "string").map(sub);
    if (!words.length || !words[0]) return undefined;
    const [command, ...args] = words;
    const cwd = typeof entry.cwd === "string" ? sub(entry.cwd) : undefined;
    const env = mapStrings(entry.environment);
    return {
      type: "stdio",
      command,
      ...(args.length ? { args } : {}),
      ...(cwd ? { cwd } : {}),
      ...(env ? { env } : {}),
      ...(timeout !== undefined ? { timeout } : {}),
    };
  }
  if (entry.type === "remote") {
    const rawUrl = string(entry.url);
    if (!rawUrl) return undefined;
    const url = sub(rawUrl);
    if (!url) return undefined;
    const headers = mapStrings(entry.headers);
    let oauth: Json | undefined;
    if (isObject(entry.oauth)) {
      const pick = (a: string, b: string) => {
        const raw = string(entry.oauth && (entry.oauth as Json)[a]) ?? string(entry.oauth && (entry.oauth as Json)[b]);
        return raw ? sub(raw) : undefined;
      };
      const port = positiveMs((entry.oauth as Json).callback_port) ?? positiveMs((entry.oauth as Json).callbackPort);
      const mapped = Object.fromEntries(
        Object.entries({
          clientId: pick("client_id", "clientId"),
          clientSecret: pick("client_secret", "clientSecret"),
          scope: typeof entry.oauth.scope === "string" ? sub(entry.oauth.scope) : undefined,
          callbackPort: port && port <= 65535 && !entry.oauth.redirect_uri && !entry.oauth.redirectUri ? port : undefined,
          callbackUrl: pick("redirect_uri", "redirectUri"),
          authServerMetadataUrl: pick("auth_server_metadata_url", "authServerMetadataUrl"),
        }).filter(([, value]) => value !== undefined),
      );
      if (Object.keys(mapped).length) oauth = mapped;
    }
    return {
      type: "http",
      url,
      ...(headers ? { headers } : {}),
      ...(oauth ? { oauth } : {}),
      ...(timeout !== undefined ? { timeout } : {}),
    };
  }
  return undefined;
}

/** Reads one `opencode.json(c)` and returns ONLY the named blocks, never retaining provider keys or printing errors. */
function readConfig(
  source: ConfigSource,
  context: { openCodeDir: string; project: string; home: string; isKnown: boolean; env: NodeJS.ProcessEnv },
  withServers = false,
  mayReadPrompt?: (path: string) => boolean,
): ConfigBlocks | undefined {
  const text = readSmallText(source.file, MOST_CONFIG);
  if (text === undefined) return undefined;
  const parsed = readLoose(text);
  if (!parsed || !isObject(parsed.value)) return undefined;
  const raw = parsed.value;
  const prompt = (body: string | undefined) => body && mayReadPrompt
    ? resolveServerValue(body, { ...context, configFile: source.file, isPerson: source.isPerson }, mayReadPrompt)
    : body;

  const instructions = Array.isArray(raw.instructions)
    ? raw.instructions.filter((each): each is string => typeof each === "string" && each.trim().length > 0 && !isAddress(each))
    : [];

  const commands: Record<string, RawCommand> = Object.create(null);
  const takeCommands = (map: unknown) => {
    if (!isObject(map)) return;
    for (const [name, value] of Object.entries(map)) {
      if (!isObject(value)) continue;
      const template = prompt(string(value.template));
      if (!template) continue;
      const description = string(value.description);
      const model = modelSpec(value.model);
      const agent = string(value.agent);
      commands[name] = { template, ...(agent ? { agent } : {}), ...(description ? { description } : {}), ...(model ? { model } : {}) };
    }
  };
  takeCommands(raw.command);
  takeCommands(raw.commands);

  const agents: Record<string, RawAgent> = Object.create(null);
  const takeAgents = (map: unknown) => {
    if (!isObject(map)) return;
    for (const [name, value] of Object.entries(map)) {
      if (!isObject(value)) continue;
      const description = string(value.description);
      const body = prompt(string(value.system) ?? string(value.prompt));
      const model = modelSpec(value.model);
      const disabled = typeof value.disabled === "boolean" ? value.disabled : typeof value.disable === "boolean" ? value.disable : undefined;
      const { writes, hasWritesSpec } = agentWrites(value);
      const prev = agents[name];
      agents[name] = {
        ...(prev?.description || description ? { description: description ?? prev?.description } : {}),
        ...(prev?.body || body ? { body: body ?? prev?.body } : {}),
        ...(prev?.model || model ? { model: model ?? prev?.model } : {}),
        writes: hasWritesSpec ? writes : (prev?.writes ?? true),
        hasWritesSpec: hasWritesSpec || Boolean(prev?.hasWritesSpec),
        ...(disabled !== undefined ? { disabled } : prev?.disabled !== undefined ? { disabled: prev.disabled } : {}),
        hidden: typeof value.hidden === "boolean" ? value.hidden : prev?.hidden,
      };
    }
  };
  takeAgents(raw.agent);
  takeAgents(raw.mode);
  takeAgents(raw.agents);

  const skills: string[] = [];
  if (Array.isArray(raw.skills)) {
    for (const item of raw.skills) if (typeof item === "string" && item.trim() && !isAddress(item)) skills.push(item);
  } else if (isObject(raw.skills) && Array.isArray(raw.skills.paths)) {
    for (const item of raw.skills.paths) if (typeof item === "string" && item.trim() && !isAddress(item)) skills.push(item);
  }

  let mcpTimeout = isObject(raw.experimental) ? positiveMs(raw.experimental.mcp_timeout) : undefined;
  const servers: Record<string, RawServer> = Object.create(null);
  if (withServers && isObject(raw.mcp)) {
    if (!isDirectMcp(raw.mcp.timeout)) mcpTimeout = timeoutMs(raw.mcp.timeout) ?? mcpTimeout;
    const sub = (value: string) => resolveServerValue(value, { ...context, configFile: source.file, isPerson: source.isPerson });
    const takeServer = (name: string, value: unknown) => {
      if (isEnabledOnlyMcp(value)) {
        if (!value.enabled) servers[name] = "disabled";
        return;
      }
      if (!isDirectMcp(value)) return;
      if (value.disabled === true || value.enabled === false) {
        servers[name] = "disabled";
        return;
      }
      const config = translateServer(value, mcpTimeout, sub);
      if (config) servers[name] = { config };
    };
    for (const [name, value] of Object.entries(raw.mcp)) {
      if ((name === "servers" || name === "timeout") && !isDirectMcp(value)) continue;
      takeServer(name, value);
    }
    if (isObject(raw.mcp.servers) && !isDirectMcp(raw.mcp.servers)) {
      for (const [name, value] of Object.entries(raw.mcp.servers)) takeServer(name, value);
    }
  }

  const hasPluginList = (Array.isArray(raw.plugin) && raw.plugin.length > 0) || (Array.isArray(raw.plugins) && raw.plugins.length > 0);
  const hasFormatter = raw.formatter === true || (isObject(raw.formatter) && Object.values(raw.formatter).some((entry) => isObject(entry) && entry.disabled !== true));

  return { instructions, commands, agents, skills, ...(mcpTimeout !== undefined ? { mcpTimeout } : {}), servers, hasUnsupported: hasPluginList || hasFormatter };
}

/** Expand a small list, stopping before a large product of groups can consume the turn. */
function expandBraces(pattern: string): string[] {
  let values = [pattern];
  for (let depth = 0; depth < MAX_BRACES; depth++) {
    const next: string[] = [];
    let changed = false;
    for (const value of values) {
      const match = /\{([^{}]+)\}/.exec(value);
      if (!match) next.push(value);
      else {
        changed = true;
        for (const part of match[1]!.split(",", MAX_BRACES)) {
          next.push(value.slice(0, match.index) + part + value.slice(match.index + match[0].length));
          if (next.length === MAX_BRACES) break;
        }
      }
      if (next.length === MAX_BRACES) break;
    }
    values = next;
    if (!changed) break;
  }
  return values;
}

/** Finds files matching a literal path or glob pattern, bounded by `MOST_NAMES` and optional `rootLimit`. */
function matchPattern(
  rawPattern: string,
  baseDir: string,
  home: string,
  rootLimit?: string,
): { matched: string[]; blocked?: { path: string; why: "outside" | "keys" } } {
  const normalized = rawPattern.trim().replaceAll("\\", "/");
  if (!normalized || isAddress(normalized)) return { matched: [] };
  const expanded = normalized.startsWith("~/") ? join(home, normalized.slice(2)).replaceAll("\\", "/") : normalized;
  const hasGlob = /[*?{\[]/.test(expanded);
  if (!hasGlob) {
    const full = resolve(baseDir, expanded);
    if (farOf(full) !== undefined) return { matched: [] };
    if (holdsKeys(full)) return { matched: [], blocked: { path: full, why: "keys" } };
    if (rootLimit !== undefined) {
      if (!inside(rootLimit, full)) return { matched: [], blocked: { path: full, why: "outside" } };
    }
    return look(full)?.isFile() ? { matched: [full] } : { matched: [] };
  }

  const results = new Set<string>();
  let blocked: { path: string; why: "outside" | "keys" } | undefined;
  for (const variant of expandBraces(expanded)) {
    const isAbs = isAbsolute(variant) || /^[a-z]:\//i.test(variant);
    const segments = variant.replace(/^\.\//, "").split("/");
    const firstWild = segments.findIndex((seg) => /[*?\[]/.test(seg));
    const staticPart = firstWild < 0 ? posix.dirname(variant) : firstWild === 0 ? (isAbs ? segments[0] || "/" : ".") : segments.slice(0, firstWild).join("/") || "/";
    const relPattern = firstWild < 0 ? posix.basename(variant) : segments.slice(firstWild).join("/");
    const staticDir = isAbs ? resolve(staticPart.endsWith(":") ? `${staticPart}/` : staticPart) : resolve(baseDir, staticPart);
    if (farOf(staticDir) !== undefined) continue;
    if (rootLimit !== undefined && !inside(rootLimit, staticDir)) {
      blocked ??= { path: staticDir, why: "outside" };
      continue;
    }
    if (!look(staticDir)?.isDirectory()) continue;
    const wantsDeep = relPattern.includes("**");
    const maxDepth = wantsDeep ? Infinity : relPattern.split("/").length - 1;
    const queue: { dir: string; depth: number }[] = [{ dir: staticDir, depth: 0 }];
    const visited = new Set<string>([sameCase(real(staticDir))]);
    let left = MOST_NAMES;
    for (const item of queue) {
      let entries: Dirent[] = [];
      try {
        entries = readdirSync(item.dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (left-- <= 0) break;
        if (entry.name === ".git" || entry.name === "node_modules") continue;
        const full = join(item.dir, entry.name);
        const info = entry.isSymbolicLink() ? look(full) : undefined;
        const isDir = entry.isSymbolicLink() ? info?.isDirectory() : entry.isDirectory();
        const isFile = entry.isSymbolicLink() ? info?.isFile() : entry.isFile();
        if (isDir) {
          if (item.depth < maxDepth && (rootLimit === undefined || inside(rootLimit, full))) {
            const key = sameCase(real(full));
            if (!visited.has(key)) {
              visited.add(key);
              queue.push({ dir: full, depth: item.depth + 1 });
            }
          }
          continue;
        }
        if (!isFile) continue;
        const rel = relative(staticDir, full).replaceAll("\\", "/");
        if (!(relPattern.includes("[") ? posix.matchesGlob(rel, relPattern) : fits(relPattern, rel, "one folder"))) continue;
        if (holdsKeys(full)) {
          blocked ??= { path: full, why: "keys" };
          continue;
        }
        if (rootLimit !== undefined) {
          if (!inside(rootLimit, full)) {
            blocked ??= { path: full, why: "outside" };
            continue;
          }
        }
        results.add(full);
      }
      if (left <= 0) break;
    }
  }
  return { matched: [...results].sort(), ...(blocked ? { blocked } : {}) };
}

export type OpenCodeInstruction = { path: string; by: string; near: number; blocked?: "outside" | "keys" };

/** Instruction files from OpenCode (`~/.config/opencode/AGENTS.md`, `instructions` globs) and `~/.codex/AGENTS.md`. */
export function openCodeInstructions(
  cwd: string,
  home = homedir(),
  isKnown = true,
  env: NodeJS.ProcessEnv = process.env,
): { own: { path: string; by: string }[]; project: OpenCodeInstruction[] } {
  const openCodeDir = openCodeHome(home);
  const codexDir = codexHome(home, env);
  const project = folderOf(cwd, home);
  const own: { path: string; by: string }[] = [];
  const projectDocs: OpenCodeInstruction[] = [];

  for (const path of [join(openCodeDir, "AGENTS.md"), join(codexDir, "AGENTS.md")]) {
    if (look(path)?.isFile()) own.push({ path, by: path });
  }

  for (const source of configSources(cwd, home, isKnown)) {
    const blocks = readConfig(source, { openCodeDir, project, home, isKnown, env });
    if (!blocks) continue;
    for (const pattern of blocks.instructions) {
      if (source.isPerson) {
        const trimmed = pattern.trim();
        const isPersonalPath = trimmed.startsWith("~/") || isAbsolute(trimmed) || /^[a-z]:[\\/]/i.test(trimmed);
        if (isPersonalPath) {
          for (const path of matchPattern(trimmed, openCodeDir, home).matched) own.push({ path, by: source.file });
        } else {
          const inOwn = matchPattern(trimmed, openCodeDir, home).matched;
          for (const path of inOwn) own.push({ path, by: source.file });
          if (isKnown) {
            for (const dir of folders(cwd)) {
              const { matched, blocked } = matchPattern(trimmed, dir, home, project);
              for (const path of matched) projectDocs.push({ path, by: source.file, near: dir.length });
              if (blocked) projectDocs.push({ path: blocked.path, by: source.file, near: dir.length, blocked: blocked.why });
            }
          }
        }
      } else {
        // A relative pattern also names instructions in a package below the file that declared it.
        const bases = isAbsolute(pattern) || pattern.startsWith("~/") ? [source.base] : folders(cwd);
        for (const dir of bases) {
          const { matched, blocked } = matchPattern(pattern, dir, home, project);
          for (const path of matched) projectDocs.push({ path, by: source.file, near: dir.length });
          if (blocked) projectDocs.push({ path: blocked.path, by: source.file, near: dir.length, blocked: blocked.why });
        }
      }
    }
  }
  return { own, project: projectDocs };
}

/** `.mdc` files inside `.cursor/rules`, bounded and symlink-safe like `markdownFiles`. */
export function cursorRuleFiles(dir: string, root?: string): string[] {
  const files: string[] = [];
  const open: string[] = [];
  const known = new Set<string>();
  const follow = (path: string) => {
    const found = look(path);
    const isFolder = found?.isDirectory();
    if (isFolder && (root === undefined || inside(root, path))) {
      const key = sameCase(real(path));
      if (!known.has(key)) open.push(path);
      known.add(key);
    } else if (isFolder || (found?.isFile() && path.endsWith(".mdc"))) files.push(path);
  };
  follow(dir);
  let left = MOST_NAMES;
  for (const at of open) {
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      // Not ours to read.
    }
    for (const entry of entries) {
      if (left-- <= 0) return files;
      const path = join(at, entry.name);
      if (entry.isSymbolicLink()) follow(path);
      else if (entry.isDirectory()) open.push(path);
      else if (entry.isFile() && entry.name.endsWith(".mdc")) files.push(path);
    }
  }
  return files;
}

/** Whether a `.cursor/rules/*.mdc` frontmatter explicitly sets `alwaysApply: true`. */
export const isAlwaysApply = (head: Json): boolean => head.alwaysApply === true || (typeof head.alwaysApply === "string" && head.alwaysApply.trim().toLowerCase() === "true");

/** Sanitizes unquoted colons or leading bracket tags in frontmatter lines so nested YAML (like `permissions:`) still parses. */
function sanitizeFrontmatter(raw: string): string {
  const match = /^---\n([\s\S]*?)\n---/.exec(raw);
  if (!match) return raw;
  const fixed = match[1]!.split("\n").flatMap((line) => {
    if (!line.trim() || line.trim().startsWith("#") || /^\s+/.test(line)) return [line];
    const entry = /^([a-zA-Z_][\w.-]*)\s*:\s*(.*)$/.exec(line);
    if (!entry) return [line];
    const value = entry[2]!.trim();
    if (!value || value.startsWith('"') || value.startsWith("'")) return [line];
    if (value.startsWith("[") || value.startsWith("{")) return /[\]}]\s*$/.test(value) ? [line] : [`${entry[1]}: |-`, `  ${value}`];
    if (!value.includes(":")) return [line];
    return [`${entry[1]}: |-`, `  ${value}`];
  });
  return raw.replace(match[1]!, () => fixed.join("\n"));
}

/** Reads an OpenCode Markdown file, retrying with sanitized frontmatter before falling back to line-by-line parsing. */
function readOpenCodeMarkdown(path: string, readHeader: ReadHeader): { head: Json; body: string } {
  const raw = readSmallText(path, MOST_TEXT);
  if (raw === undefined) return { head: {}, body: "" };
  const text = raw.replaceAll("\r\n", "\n");
  try {
    const { head, body } = readHeader(text);
    return { head, body: body.trim() };
  } catch {
    try {
      const { head, body } = readHeader(sanitizeFrontmatter(text));
      return { head, body: body.trim() };
    } catch {
      return readMarkdown(path, readHeader);
    }
  }
}

/** OpenCode accepts a loose .md at the top, or a SKILL.md in a subfolder at any depth. */
export function openCodeSkills(dirs: string[], readHeader: ReadHeader, root?: string) {
  return dirs.flatMap((dir) => markdownFiles(dir, root).sort().flatMap((filePath) => {
    if (farOf(filePath) !== undefined || holdsKeys(filePath) || (root && !inside(root, filePath))) return [];
    const leaf = basename(filePath);
    const top = dirname(filePath) === dir && leaf !== "SKILL.md";
    if (!top && leaf !== "SKILL.md") return [];
    const { head, body } = readOpenCodeMarkdown(filePath, readHeader);
    if (!body) return [];
    // The filename (or the folder holding SKILL.md) is the command. Frontmatter names are display text.
    const name = top ? basename(leaf, ".md") : basename(dirname(filePath));
    const label = string(head.name);
    const description = [label && label !== name ? label : "", string(head.description)].filter(Boolean).join(". ") || name;
    const auto = isObject(head.metadata) ? head.metadata["opencode/autoinvoke"] : undefined;
    const disableModelInvocation = auto !== undefined ? String(auto) === "false" : String(head["disable-model-invocation"]) === "true";
    return [{ name, description, filePath, disableModelInvocation }];
  }));
}

/** Commands and agents from OpenCode configs (`command(s)`, `agent(s)`, `mode`) and folders (`.opencode/command(s)`, `agent(s)`, `mode(s)`). */
export function openCodeCommandsAndAgents(
  cwd: string,
  home: string,
  readHeader: ReadHeader,
  isKnown = true,
  env: NodeJS.ProcessEnv = process.env,
  mayRead: (path: string) => boolean = () => true,
): { commands: Map<string, CommandFile>; agents: AgentFile[] } {
  const openCodeDir = openCodeHome(home);
  const project = folderOf(cwd, home);
  const commands = new Map<string, CommandFile>();
  const agents = new Map<string, AgentFile>();

  const projectBases = isKnown
    ? folders(cwd).map((dir) => join(dir, ".opencode")).filter((dir) => sameCase(real(dir)) !== sameCase(real(openCodeDir)))
    : [];
  const configs = configSources(cwd, home, isKnown);

  const loadScope = (isOwn: boolean) => {
    const from = isOwn ? {} : { from: project };
    const call = (name: string) => (isOwn ? name : `${PROJECT}:${name}`);
    const bases = isOwn ? [openCodeDir] : projectBases;
    const filesIn = (dir: string) => (isOwn ? markdownFiles(dir) : markdownFiles(dir, project).filter((path) => inside(project, path) && !holdsKeys(path)));

    // Track merged agents within this scope so a later layer can override fields or disable an earlier one.
    const scopeAgents = new Map<string, RawAgent & { path: string; text?: string }>();

    const using = new Map<string, string>();
    const fromConfig = (source: ConfigSource) => {
      const blocks = readConfig(source, { openCodeDir, project, home, isKnown, env }, false, mayRead);
      if (!blocks) return;
      for (const [name, entry] of Object.entries(blocks.commands)) {
        if (entry.agent) using.set(call(name), entry.agent);
        else using.delete(call(name));
        commands.set(call(name), {
          path: source.file,
          text: entry.template,
          agent: false,
          openCode: true,
          ...from,
          ...(entry.description ? { description: entry.description } : {}),
          ...(entry.model ? { model: entry.model } : {}),
        });
      }
      for (const [name, entry] of Object.entries(blocks.agents)) {
        const prev = scopeAgents.get(name);
        const body = entry.body ?? prev?.body;
        const description = entry.description ?? prev?.description;
        const model = entry.model ?? prev?.model;
        const writes = entry.hasWritesSpec ? entry.writes : (prev?.writes ?? true);
        const disabled = entry.disabled ?? prev?.disabled;
        scopeAgents.set(name, {
          path: entry.body !== undefined ? source.file : (prev?.path ?? source.file),
          ...(entry.body !== undefined ? { text: entry.body } : prev?.text !== undefined ? { text: prev.text } : {}),
          ...(description ? { description } : {}),
          ...(body !== undefined ? { body } : {}),
          ...(model ? { model } : {}),
          writes,
          hasWritesSpec: entry.hasWritesSpec || Boolean(prev?.hasWritesSpec),
          hidden: entry.hidden ?? prev?.hidden,
          ...(disabled !== undefined ? { disabled } : {}),
        });
      }
    };

    // Each directory’s Markdown settings take precedence over its JSON settings. Read the folders (`command`/`commands`, `agent`/`agents`, `mode`/`modes`).
    const fromDirectory = (base: string) => {
      for (const sub of ["command", "commands"]) {
        const dir = join(base, sub);
        for (const path of filesIn(dir).sort()) {
          const name = relative(dir, path).replace(/\.md$/, "").replace(/[\\/]/g, ":");
          const { head } = readOpenCodeMarkdown(path, readHeader);
          const named = string(head.agent);
          if (named) using.set(call(name), named);
          else using.delete(call(name));
          const description = string(head.description);
          const model = modelSpec(head.model);
          commands.set(call(name), { path, agent: false, openCode: true, ...from, ...(description ? { description } : {}), ...(model ? { model } : {}) });
        }
      }
      for (const sub of ["agent", "agents", "mode", "modes"]) {
        const dir = join(base, sub);
        for (const path of filesIn(dir).sort()) {
          const { head, body } = readOpenCodeMarkdown(path, readHeader);
          const name = string(head.name) ?? relative(dir, path).replace(/\.md$/, "").replace(/[\\/]/g, ":");
          const description = string(head.description);
          const model = modelSpec(head.model);
          const disabled = typeof head.disabled === "boolean" ? head.disabled : typeof head.disable === "boolean" ? head.disable : undefined;
          const { writes, hasWritesSpec } = agentWrites(head);
          const earlier = scopeAgents.get(name);
          scopeAgents.set(name, {
            path, body,
            ...(description ?? earlier?.description ? { description: (description ?? earlier?.description)! } : {}),
            ...(model ?? earlier?.model ? { model: (model ?? earlier?.model)! } : {}),
            writes: hasWritesSpec ? writes : earlier?.writes ?? writes,
            hasWritesSpec: hasWritesSpec || !!earlier?.hasWritesSpec,
            hidden: typeof head.hidden === "boolean" ? head.hidden : earlier?.hidden,
            ...(disabled !== undefined ? { disabled } : earlier?.disabled !== undefined ? { disabled: earlier.disabled } : {}),
          });
        }
      }
    };

    const sources = configs.filter(({ isPerson }) => isPerson === isOwn);
    for (const source of sources) {
      if (isOwn || dirname(source.file) === source.base) fromConfig(source);
    }
    for (const base of bases) {
      if (!isOwn) for (const source of sources) if (dirname(source.file) === base) fromConfig(source);
      fromDirectory(base);
    }
    for (const [command, name] of using) {
      const agent = scopeAgents.get(name);
      const entry = commands.get(command);
      if (!entry || !agent || agent.disabled) continue;
      if (!entry.model && agent.model) entry.model = agent.model;
      if (agent.body || !agent.writes) entry.using = { instructions: agent.body ?? "", readOnly: !agent.writes };
    }

    for (const [name, agent] of scopeAgents) {
      // An explicit command can still name a hidden agent. It has no listing of its own.
      if (agent.disabled || agent.hidden) continue;
      const description = agent.description ?? name;
      // Built-in overrides in opencode.json (e.g. changing only `model` on `build`) carry no prompt body.
      if (!agent.body && /^opencode\.jsonc?$/.test(basename(agent.path))) continue;
      const called = call(name);
      if (agent.writes) {
        commands.set(called, {
          path: agent.path,
          description,
          agent: true,
          ...(agent.text !== undefined ? { text: agent.text } : {}),
          ...(agent.model ? { model: agent.model } : {}),
          ...from,
        });
      } else {
        agents.set(called, {
          name: called,
          description,
          body: agent.body ?? "",
          ...(agent.model ? { model: agent.model } : {}),
          ...from,
        });
      }
    }
  };

  loadScope(true);
  if (isKnown) loadScope(false);
  return { commands, agents: [...agents.values()] };
}

/** Local skill directories from OpenCode (`~/.config/opencode/skill(s)`, `.opencode/skill(s)`, and local `skills` entries). */
export function openCodeSkillFolders(
  cwd: string,
  home = homedir(),
  isKnown = true,
  env: NodeJS.ProcessEnv = process.env,
): { personal: string[]; project: string[] } {
  const openCodeDir = openCodeHome(home);
  const project = folderOf(cwd, home);
  const personal: string[] = [];
  const personalSeen = new Set<string>();
  const addPersonal = (dir: string) => {
    if (farOf(dir) !== undefined || !look(dir)?.isDirectory()) return;
    const key = sameCase(real(dir));
    if (personalSeen.has(key)) return;
    personalSeen.add(key);
    personal.push(dir);
  };
  for (const sub of ["skill", "skills"]) addPersonal(join(openCodeDir, sub));

  const projectDirs: string[] = [];
  const projectSeen = new Set<string>();
  const addProject = (dir: string) => {
    if (farOf(dir) !== undefined || !existsSync(dir) || !look(dir)?.isDirectory() || !inside(project, dir) || holdsKeys(dir)) return;
    const key = sameCase(real(dir));
    if (personalSeen.has(key) || projectSeen.has(key)) return;
    projectSeen.add(key);
    projectDirs.push(dir);
  };

  if (isKnown) {
    for (const dir of folders(cwd)) {
      if (sameCase(real(join(dir, ".opencode"))) === sameCase(real(openCodeDir))) continue;
      for (const sub of ["skill", "skills"]) addProject(join(dir, ".opencode", sub));
    }
  }

  for (const source of configSources(cwd, home, isKnown)) {
    const blocks = readConfig(source, { openCodeDir, project, home, isKnown, env });
    if (!blocks) continue;
    for (const rawPath of blocks.skills) {
      const trimmed = rawPath.trim();
      if (!trimmed || isAddress(trimmed)) continue;
      const expanded = trimmed.startsWith("~/") ? join(home, trimmed.slice(2)) : trimmed;
      if (source.isPerson) {
        const resolved = isAbsolute(expanded) ? expanded : resolve(openCodeDir, expanded);
        addPersonal(resolved);
        if (isKnown && !isAbsolute(expanded)) addProject(resolve(cwd, expanded));
      } else {
        addProject(resolve(cwd, expanded));
        if (source.base !== cwd) addProject(resolve(source.base, expanded));
      }
    }
  }

  return { personal: personal.reverse(), project: projectDirs.reverse() };
}

/** MCP servers from OpenCode v1 (`mcp.<name>`) and v2 (`mcp.servers.<name>`), in `claude.ts`'s `Server` shape. */
export function openCodeServers(
  cwd: string,
  home = homedir(),
  isKnown = true,
  env: NodeJS.ProcessEnv = process.env,
): Map<string, Server> {
  const openCodeDir = openCodeHome(home);
  const project = folderOf(cwd, home);
  const personal = new Map<string, Json>();
  const theirs = new Map<string, { config: Json; folder: string }>();
  let timeout: number | undefined;
  for (const source of configSources(cwd, home, isKnown)) {
    const blocks = readConfig(source, { openCodeDir, project, home, isKnown, env }, true);
    timeout = blocks?.mcpTimeout ?? timeout;
    if (!blocks) continue;
    for (const [name, entry] of Object.entries(blocks.servers)) {
      if (source.isPerson) {
        if (entry === "disabled") personal.delete(name);
        else personal.set(name, entry.config);
      } else {
        if (entry === "disabled") theirs.delete(name);
        else theirs.set(name, { config: entry.config, folder: source.base });
      }
    }
  }

  const out = new Map<string, Server>();
  for (const [name, config] of personal) {
    if (config.timeout === undefined && timeout !== undefined) config.timeout = timeout;
    out.set(name, { config, from: "OpenCode", print: fingerprint([name, config]) });
  }
  for (const [name, { config, folder }] of theirs) {
    if (config.timeout === undefined && timeout !== undefined) config.timeout = timeout;
    const print = projectServerPrint(folder, project, name, config);
    const isTaken = [...out].some(([other, server]) => server.from !== "this project" && serverName(other) === serverName(name));
    out.set(isTaken ? `${PROJECT}_${name}` : name, { config, from: "this project", print, folder });
  }
  return out;
}

/** Whether a folder holds at least one non-hidden entry. */
function hasFiles(dir: string, root?: string): boolean {
  if (root !== undefined && !inside(root, dir)) return false;
  if (!look(dir)?.isDirectory()) return false;
  try {
    return readdirSync(dir, { withFileTypes: true }).some((entry) => !entry.name.startsWith("."));
  } catch {
    return false;
  }
}

/** Whether the personal or project OpenCode setup configures plugins or formatters, which RobinCLI does not run. */
export function openCodeUnsupported(
  cwd: string,
  home = homedir(),
  isKnown = true,
  env: NodeJS.ProcessEnv = process.env,
): { personal: boolean; project: boolean } {
  const openCodeDir = openCodeHome(home);
  const project = folderOf(cwd, home);
  let personal = hasFiles(join(openCodeDir, "plugin")) || hasFiles(join(openCodeDir, "plugins"));
  let projectHas = false;

  if (isKnown) {
    for (const dir of folders(cwd)) {
      if (sameCase(real(join(dir, ".opencode"))) === sameCase(real(openCodeDir))) continue;
      if (hasFiles(join(dir, ".opencode", "plugin"), project) || hasFiles(join(dir, ".opencode", "plugins"), project)) projectHas = true;
    }
  }

  for (const source of configSources(cwd, home, isKnown)) {
    const blocks = readConfig(source, { openCodeDir, project, home, isKnown, env });
    if (!blocks?.hasUnsupported) continue;
    if (source.isPerson) personal = true;
    else projectHas = true;
  }

  return { personal, project: projectHas };
}
