/**
 * The parts of a person's Claude Code plugins that work here: skills, commands, agents and MCP servers. They are read where
 * Claude Code keeps them, by its own description (code.claude.com/docs/en/plugins, read on 2026-12-22). Hooks are counted
 * and not run. That Claude Code notes the version in use in installed_plugins.json was learned from pi-code 1.10.5
 * (licences/pi-code.txt).
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { type AgentFile, type ClaudeHome, type CommandFile, fingerprint, folders, isObject, type Json, markdownFiles, object, readAgent, type ReadHeader, readJson, readMarkdown, type Server } from "./claude.ts";
import { real, within } from "./commands.ts";

export type Plugin = {
  /** Its parts are called after it, as in `/name:command`. */
  name: string;
  root: string;
  /** Folders with a SKILL.md. */
  skills: string[];
  /** By the name behind the plugin's. `text`: written in the manifest instead of a file. */
  commands: Map<string, { path: string; text?: string; description?: string }>;
  agents: { path: string; under: string }[];
  /** As the plugin wrote them. `fill` puts the real paths in. */
  servers: [name: string, config: Json][];
  hooks: number;
  /** Fills `${CLAUDE_PLUGIN_ROOT}` and its kin. Undefined when a value is missing that only Claude Code can read. */
  fill: (text: string) => string | undefined;
};

const list = (value: unknown): unknown[] => (value === undefined ? [] : [value].flat());
const isFolder = (path: string) => existsSync(path) && statSync(path).isDirectory();
const slashes = (path: string) => path.replaceAll("\\", "/");

/** Every plugin that is on for this folder. Only what the person installed counts, and a project they vouch for can only switch one off. */
export function plugins(cwd: string, claude: ClaudeHome, env: NodeJS.ProcessEnv = process.env, isKnown = true): Plugin[] {
  const store = env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(claude.dir, "plugins");
  const here = folders(cwd);
  const mine = readJson(join(claude.dir, "settings.json"));
  const said = [mine, ...(isKnown ? here : []).flatMap((dir) => ["settings.json", "settings.local.json"].map((file) => readJson(join(dir, ".claude", file))))].map((settings) => object(settings.enabledPlugins));
  const markets = object(readJson(join(store, "known_marketplaces.json")));
  const read = new Map<string, Json[]>();
  /** What a marketplace says about its plugins. Such a file can list hundreds, so it is read once. */
  const offers = (market: string): Json[] => {
    const at = object(markets[market]).installLocation;
    if (!read.has(market)) read.set(market, typeof at === "string" ? list(readJson(join(at, ".claude-plugin/marketplace.json")).plugins).filter(isObject) : []);
    return read.get(market)!;
  };
  return Object.entries(object(readJson(join(store, "installed_plugins.json")).plugins)).flatMap(([id, installs]) => {
    const all = list(installs).filter((install): install is Json => isObject(install) && typeof install.installPath === "string" && isFolder(install.installPath));
    const isHere = ({ projectPath }: Json) => typeof projectPath === "string" && here.some((dir) => relative(dir, real(projectPath)) === "");
    const install = all.find(isHere) ?? all.find(({ scope }) => scope === undefined || scope === "user" || scope === "managed");
    if (!install || said.some((enabled) => enabled[id] === false)) return [];
    const at = id.lastIndexOf("@");
    const offered = offers(id.slice(at + 1)).find((entry) => entry.name === id.slice(0, at));
    // What a project switches on is one that Claude Code installed for this very project.
    const isOn = object(mine.enabledPlugins)[id] === true || (isHere(install) && said.some((enabled) => enabled[id] === true));
    const plugin = open(install.installPath as string, id, offered ?? {}, { store, project: here[0] ?? cwd, values: object(object(object(mine.pluginConfigs)[id]).options) });
    return plugin && (isOn || plugin.startsOn) ? [plugin] : [];
  });
}

type Around = { store: string; project: string; values: Json };

/** `offered`: what the marketplace says about the plugin. It stands in for a missing manifest, or adds to it. */
function open(root: string, id: string, offered: Json, { store, project, values }: Around): (Plugin & { startsOn: boolean }) | undefined {
  const file = join(root, ".claude-plugin/plugin.json");
  const own = readJson(file);
  const manifest = existsSync(file) ? own : offered;
  const added = manifest === own ? offered : {};
  const base = real(root);
  const isIn = (path: string) => within(base, real(path));
  const inside = (value: unknown): string[] =>
    list(value).flatMap((path) => {
      if (typeof path !== "string" || !path.startsWith(".")) return [];
      const full = resolve(root, path);
      return existsSync(full) && isIn(full) ? [full] : [];
    });

  // One folder can hold the skills of several plugins. The marketplace then names those that belong to this one.
  const shares = offered.skills !== undefined && typeof offered.source === "string" && /^\.\/?$/.test(offered.source);
  const usual = shares || !isFolder(join(root, "skills")) ? [] : [join(root, "skills")];
  const named = inside([...list(manifest.skills), ...list(added.skills)]);
  const looked = usual.length || named.length || manifest.skills !== undefined ? [...usual, ...named] : [root];
  const skills = looked.flatMap((dir) => {
    if (existsSync(join(dir, "SKILL.md"))) return [dir];
    return looked[0] === root || !isFolder(dir) ? [] : readdirSync(dir).map((name) => join(dir, name)).filter((path) => existsSync(join(path, "SKILL.md")));
  });

  const commands: Plugin["commands"] = new Map();
  const addCommands = (value: unknown) => {
    if (isObject(value)) {
      for (const [name, { source, content, description }] of Object.entries(value).filter((entry): entry is [string, Json] => isObject(entry[1]))) {
        const about = typeof description === "string" ? { description } : {};
        if (typeof content === "string") commands.set(name, { path: root, text: content, ...about });
        for (const path of inside(source)) commands.set(name, { path, ...about });
      }
      return;
    }
    for (const path of inside(value)) {
      const files = isFolder(path) ? markdownFiles(path).filter(isIn) : [path];
      for (const each of files) commands.set((isFolder(path) ? relative(path, each) : basename(each)).replace(/\.md$/, "").replace(/[\\/]/g, ":"), { path: each });
    }
  };
  addCommands(manifest.commands ?? "./commands");
  addCommands(added.commands);

  const folder = join(root, "agents");
  const agents = manifest.agents === undefined ? markdownFiles(folder).filter(isIn).map((path) => ({ path, under: slashes(relative(folder, dirname(path))).replaceAll("/", ":") })) : [];
  agents.push(...inside([...list(manifest.agents), ...list(added.agents)]).map((path) => ({ path, under: "" })));

  // A plugin's own .mcp.json may leave the outer "mcpServers" away, and many do.
  const map = (value: unknown): Json => object(object(value).mcpServers ?? value);
  const servers = new Map<string, Json>();
  for (const value of ["./.mcp.json", ...list(manifest.mcpServers)]) {
    for (const config of isObject(value) ? [value] : inside(value).filter((path) => path.endsWith(".json")).map(readJson)) {
      // An address left empty is a place for the person to fill in.
      for (const [name, server] of Object.entries(map(config))) if (isObject(server) && server.url !== "") servers.set(name, server);
    }
  }
  const hooks = ["./hooks/hooks.json", ...list(manifest.hooks)].flatMap((value) => (isObject(value) ? [value] : inside(value).map(readJson))).map((value) => object(value.hooks ?? value));

  const known: Record<string, string> = { CLAUDE_PLUGIN_ROOT: slashes(root), CLAUDE_PLUGIN_DATA: slashes(join(store, "data", id.replace(/[^\w-]/g, "-"))), CLAUDE_PROJECT_DIR: slashes(project) };
  const fill = (text: string) => {
    let isWhole = true;
    const filled = text.replace(/\$\{(?:user_config\.(\w+)|(CLAUDE_\w+))\}/g, (whole: string, option?: string, name?: string) => {
      const value = option === undefined ? known[name ?? ""] : (values[option] ?? object(object(manifest.userConfig)[option]).default);
      if (value === undefined && option !== undefined) isWhole = false;
      return value === undefined ? whole : String(value);
    });
    return isWhole ? filled : undefined;
  };
  const name = typeof manifest.name === "string" ? manifest.name : id.slice(0, id.lastIndexOf("@"));
  return { name, root, skills, commands, agents, servers: [...servers], hooks: hooks.reduce((sum, events) => sum + Object.values(events).flat().length, 0), fill, startsOn: (offered.defaultEnabled ?? manifest.defaultEnabled) !== false };
}

/** What the plugins add to the person's commands and agents. Skills are among the commands, because each answers to its name. */
export function pluginCommands(all: readonly Plugin[], readHeader: ReadHeader): { commands: Map<string, CommandFile>; agents: AgentFile[] } {
  const commands = new Map<string, CommandFile>();
  const agents: AgentFile[] = [];
  const words = (value: unknown) => (typeof value === "string" && value ? { description: value } : {});
  for (const { name: plugin, skills, commands: own, agents: files, fill } of all) {
    for (const [name, { path, text, description }] of own) {
      const about = words(description ?? (text === undefined ? readMarkdown(path, readHeader).head.description : undefined));
      commands.set(`${plugin}:${name}`, { path, agent: false, fill, ...about, ...(text === undefined ? {} : { text }) });
    }
    for (const dir of skills) {
      const path = join(dir, "SKILL.md");
      const { head } = readMarkdown(path, readHeader);
      const name = typeof head.name === "string" ? head.name : basename(dir);
      commands.set(`${plugin}:${name}`, { path, agent: false, skill: name, fill, ...words(head.description) });
    }
    for (const { path, under } of files) {
      const agent = readAgent(path, readHeader);
      if (!agent) continue;
      const { head, body, description, writes, model } = agent;
      const name = [plugin, under, typeof head.name === "string" ? head.name : basename(path, ".md")].filter(Boolean).join(":");
      if (writes) commands.set(name, { path, description, agent: true, ...(model ? { model } : {}), fill });
      else agents.push({ name, description, body: fill(body) ?? body, ...(model ? { model } : {}) });
    }
  }
  return { commands, agents };
}

/** The plugins' MCP servers that aren't among the person's own already. One that needs a value only Claude Code can read is left out. */
export function pluginServers(all: readonly Plugin[], known: ReadonlyMap<string, Server>, env: NodeJS.ProcessEnv = process.env): Map<string, Server> {
  const startsAs = ({ url, command, args }: Json) => JSON.stringify(typeof url === "string" ? url : [command, args ?? []]);
  const taken = new Set([...known.values()].map(({ config }) => startsAs(config)));
  const out = new Map<string, Server>();
  for (const plugin of all) {
    for (const [label, wrote] of plugin.servers) {
      const config = serverOf(plugin, wrote, env);
      if (!config || taken.has(startsAs(config))) continue;
      taken.add(startsAs(config));
      // Claude Code's name for it, so the person's rules for its tools hold here too. The print is of what the plugin
      // wrote: its folder is another one after every update, and that is no reason to ask again.
      out.set(`plugin_${plugin.name}_${label}`.replace(/[^\w-]/g, "_"), { config, label, from: "Claude Code", print: fingerprint([plugin.name, label, wrote]) });
    }
  }
  return out;
}

/** A server's settings with everything filled in, ready to start. Undefined when a value is missing. */
function serverOf({ fill }: Plugin, config: Json, env: NodeJS.ProcessEnv = process.env): Json | undefined {
  const deep = (value: unknown): unknown => {
    if (typeof value === "string") {
      const filled = fill(value);
      if (filled === undefined) throw new Error("missing");
      // `${NAME:-default}` is Claude Code's. Pi knows `${NAME}`.
      return filled.replace(/\$\{(\w+):-([^}]*)\}/g, (_, name: string, other: string) => env[name] || other);
    }
    if (Array.isArray(value)) return value.map(deep);
    return isObject(value) ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, deep(inner)])) : value;
  };
  try {
    const whole = deep(config) as Json;
    if (typeof whole.command !== "string") return whole;
    const paths = Object.fromEntries(["CLAUDE_PLUGIN_ROOT", "CLAUDE_PLUGIN_DATA", "CLAUDE_PROJECT_DIR"].map((name) => [name, fill(`\${${name}}`)]));
    return { ...whole, env: { ...paths, ...object(whole.env) } };
  } catch {
    return undefined;
  }
}

/** Letters of one agent's description, and of the whole list. It goes out with every request, and some plugins bring twenty. */
const PER_AGENT = 160;
const ALL_AGENTS = 2_400;

export function agentList(agents: readonly AgentFile[]): string {
  // Whose they are is said, because a project's description is written by whoever wrote the project.
  const groups: [string, readonly AgentFile[]][] = [["The user's own agents, for the helper tool:", agents.filter(({ from }) => from === undefined)], ["This project's agents, for the helper tool:", agents.filter(({ from }) => from !== undefined)]];
  const inGroups = (list: (group: readonly AgentFile[]) => string) => groups.filter(([, group]) => group.length).map(([head, group]) => `${head}\n${list(group)}`).join("\n");
  const about = (text: string) => {
    const first = /^.*?[.!?](?=\s|$)/.exec(text.replace(/\s+/g, " ").trim())?.[0] ?? text.replace(/\s+/g, " ").trim();
    return first.length > PER_AGENT ? `${first.slice(0, PER_AGENT - 1).trimEnd()}…` : first;
  };
  const full = inGroups((group) => group.map(({ name, description }) => `- ${name}: ${about(description)}`).join("\n"));
  if (full.length <= ALL_AGENTS) return full;
  const names = inGroups((group) => group.map(({ name }) => name).join(", "));
  return names.length <= ALL_AGENTS ? names : names.slice(0, names.lastIndexOf(",", ALL_AGENTS));
}
