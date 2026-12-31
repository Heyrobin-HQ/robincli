/**
 * What a person already has from Claude Code: instructions, commands, agents and MCP servers. The files are read where
 * they are and never written, and a file that holds credentials is never opened.
 *
 * A project may be a stranger's. Until the person vouches for it (trust.ts) nothing of it is taken here. After that it is
 * still text to read and never a permission: it names no file outside the project, its parts bear its name and never the
 * place of the person's own, and what it would start or send is asked about first (src/pi/claude.ts).
 */
import { createHash } from "node:crypto";
import { type Dirent, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { look, projectRoot, real, within } from "./paths.ts";
import { codexHome, cursorRuleFiles, isAlwaysApply, modelSpec, openCodeCommandsAndAgents, openCodeHome, openCodeInstructions, openCodeServers, openCodeSkillFolders } from "./opencode.ts";
import { folderOf } from "./trust.ts";

export type Json = Record<string, unknown>;
/** `whole`: all the text of a rule that is only announced. */
export type Doc = { path: string; content: string; whole?: string };
/** The YAML header of a Markdown file and the text below it. Throws on a header YAML refuses. */
export type ReadHeader = (raw: string) => { head: Json; body: string };
/** An agent that only reads, so it can work as a helper. `from`: the project it came with, when it isn't the person's own. */
export type AgentFile = { name: string; description: string; body: string; model?: string; from?: string };
/** Stands before the name of everything a project brings: `/project:ship`. */
export const PROJECT = "project";
/** `agent`: an agent that also writes. It works in this chat, as a command. */
export type CommandFile = {
  path: string;
  description?: string;
  agent: boolean;
  /** Written somewhere else than in a file of its own. */
  text?: string;
  /** Its name, when it is a skill. */
  skill?: string;
  /** The project it came with. Missing when it is the person's own. */
  from?: string;
  /** Model asked for by this command or agent, for that one message. */
  model?: string;
  /** OpenCode uses one-based positions, and the last position takes every remaining word. */
  openCode?: boolean;
  /** A named agent can own a command without becoming the agent for the rest of the chat. */
  using?: { instructions: string; readOnly: boolean };
  /** Puts a plugin's paths into its text. */
  fill?: (text: string) => string | undefined;
};

export type ClaudeHome = {
  home: string;
  /** Claude Code's own folder. */
  dir: string;
  /** Where it notes the MCP servers. The file also holds account details, which stay unread. */
  state: string;
};

export function claudeHome(env: NodeJS.ProcessEnv = process.env, home = homedir()): ClaudeHome {
  const own = env.CLAUDE_CONFIG_DIR;
  return { home, dir: own || join(home, ".claude"), state: join(own || home, ".claude.json") };
}

export const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
export const object = (value: unknown): Json => (isObject(value) ? value : {});

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8").replace(/^\ufeff/, "").replaceAll("\r\n", "\n");
  } catch {
    return undefined;
  }
}

export function readJson(path: string): Json {
  try {
    return object(JSON.parse(readText(path) ?? "{}"));
  } catch {
    return {};
  }
}

/** Claude accepts headers that YAML refuses, such as `argument-hint: [days] or <version>`. Those are read line by line. */
export function readMarkdown(path: string, readHeader: ReadHeader): { head: Json; body: string } {
  const raw = readText(path) ?? "";
  try {
    const { head, body } = readHeader(raw);
    return { head, body: body.trim() };
  } catch {
    const [whole = "", header = ""] = /^---\n([\s\S]*?)\n---\n?/.exec(raw) ?? [];
    const lines = [...header.matchAll(/^([\w-]+):\s*(.*)$/gm)].map(([, key = "", value = ""]) => [key, value.replace(/^["']|["']$/g, "")]);
    return { head: Object.fromEntries(lines) as Json, body: raw.slice(whole.length).trim() };
  }
}

/** So many names are looked at. A folder that somebody else made can hold any number. */
const MOST_NAMES = 5000;
/**
 * The Markdown files in a folder, also through links, as in Claude Code. A link that leads out of `root` is named itself, and
 * nobody looks behind it. A folder that is none, or that can't be read, holds nothing.
 */
export function markdownFiles(dir: string, root?: string): string[] {
  const files: string[] = [];
  const open: string[] = [];
  /** Where links led already, so that a circle ends. */
  const known = new Set<string>();
  const follow = (path: string) => {
    const found = look(path);
    const isFolder = found?.isDirectory();
    if (isFolder && (root === undefined || inside(root, path))) {
      if (!known.has(real(path))) open.push(path);
      known.add(real(path));
    } else if (isFolder || (found?.isFile() && path.endsWith(".md"))) files.push(path);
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
      else if (entry.isFile() && entry.name.endsWith(".md")) files.push(path);
    }
  }
  return files;
}

/**
 * The project's folders from its root down to where the person is, by their real paths. Above a link, or a short name like
 * `SOMEBO~1`, the root would never come and every folder up to the drive would count.
 */
export function folders(cwd: string): string[] {
  const root = projectRoot(cwd);
  const out: string[] = [];
  for (let dir = real(cwd); ; dir = dirname(dir)) {
    out.unshift(dir);
    if (relative(root, dir) === "" || dir === dirname(dir)) return out;
  }
}

/** Its name is looked at first, because Windows signs in to a computer that a path only names. Then links are followed. */
export const inside = (root: string, path: string): boolean => within(root, path) && within(root, real(path));

/** Files that point at files that point at files are followed this far, as in Claude Code. */
const MAX_IMPORTS = 5;
/** A space in a name is written with a backslash before it. */
const IMPORT = /(?:^|\s)@((?:[A-Za-z]:\/)?(?:[\p{L}\p{M}\p{N}_.~/-]|\\ )*[\p{L}\p{M}\p{N}_])/gu;
/** Files made to hold keys. No project's text brings one in, whatever the key list makes of what is in it. */
export const HOLDS_KEYS = /^(?:\.env(?:\.(?!example$|sample$|template$|dist$).*)?|.*\.env|\.envrc)$/is;
/** By its own name, and by that of the file it is a link to. */
export const holdsKeys = (path: string): boolean => [path, real(path)].some((each) => HOLDS_KEYS.test(basename(each)));

/** A longer file is no instruction. What goes along with every message has to leave room for the chat. */
const MOST_TEXT = 100_000;
/** Why a file can't be brought in as text. */
function unfit(path: string): "long" | "noText" | undefined {
  if ((look(path)?.size ?? 0) > MOST_TEXT) return "long";
  return readText(path)?.includes("\0") ? "noText" : undefined;
}

/** A file that is there and was left out. `by`: the file that names it, or its own path. */
export type Left = { path: string; by: string; why: "outside" | "keys" | "rules" | "long" | "noText" };

/**
 * The instruction files, those Pi has `loaded` and the rest, and the files they point at with `@path`. Each text comes once,
 * the person's own first and then the nearer the later. Those in the person's own folders, which are Claude Code's and
 * `mine`, may point anywhere. Those of a project, and of a folder above it, stay in theirs. `mayRead` holds for all. `files`:
 * what lies in a folder nobody vouches for (`isKnown`). It is a file like any other, and nothing of it is in `docs`.
 */
export function instructions(cwd: string, claude: ClaudeHome, loaded: Doc[], readHeader: ReadHeader, { mine = [], mayRead = () => true, isKnown = () => true }: { mine?: string[]; mayRead?: (path: string) => boolean; isKnown?: (folder: string) => boolean } = {}): { docs: Doc[]; left: Left[]; files: string[] } {
  const project = folderOf(cwd, claude.home);
  const openCodeDir = openCodeHome(claude.home);
  const codexDir = codexHome(claude.home);
  const own = [claude.dir, openCodeDir, codexDir, ...mine].flatMap((dir) => [dir, real(dir)]);
  const at = ({ path }: Doc) => join(real(dirname(path)), basename(path));
  const isOwn = (dir: string) => own.some((folder) => within(folder, dir));
  const placeOf = (dir: string) => (within(project, dir) ? project : folderOf(dir, claude.home));
  const left = new Map<string, Left>();
  const leave = (path: string, by: string, why: Left["why"]) => void (left.has(path) || left.set(path, { path, by, why }));
  const files = new Set<string>();
  /** Whether the file `by` may bring in `path`. Judged by where `by` is named, so that a link never makes it the person's own. */
  const isOpen = (path: string, by = path) => {
    const dir = dirname(by);
    if (isOwn(dir)) return true;
    const folder = placeOf(dir);
    if (!isKnown(folder)) {
      files.add(path);
      return false;
    }
    const why = !inside(folder, path) ? "outside" : holdsKeys(path) ? "keys" : undefined;
    if (why) leave(path, by, why);
    return !why;
  };
  const isFit = (path: string, by = path) => {
    const why = unfit(path);
    if (why) leave(path, by, why);
    return !why;
  };
  const out = loaded.filter((doc) => isOpen(at(doc)) && isFit(at(doc)));
  /** How near the folder lies whose text is read: 0 for the person's own, and more for each one further down. */
  let near = 0;
  const places = new Map(out.map((doc) => [doc, isOwn(dirname(at(doc))) ? 0 : dirname(at(doc)).length]));
  const seen = new Set(out.map((doc) => real(doc.path).toLowerCase()));
  const texts = new Set(out.map((doc) => doc.content.trim()));
  const follow = (path: string, body: string, depth: number) => {
    if (depth > MAX_IMPORTS) return;
    for (const [, named = ""] of body.replace(/```[\s\S]*?```|`[^`\n]*`/g, "").matchAll(IMPORT)) {
      const target = named.replaceAll("\\ ", " ");
      const to = target.startsWith("~/") ? join(claude.home, target.slice(2)) : resolve(dirname(path), target);
      if (!look(to)?.isFile() || !isOpen(to, path)) continue;
      if (mayRead(to)) take(to, depth, path);
      else leave(to, path, "rules");
    }
  };
  const take = (path: string, depth = 0, by = path, always = false) => {
    const key = real(path).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    if (!isFit(path, by)) return;
    const { head, body } = readMarkdown(path, readHeader);
    if (!body || texts.has(body)) return;
    texts.add(body);
    // A rule for some files only is announced, and read when such a file is about to change.
    const only = always ? undefined : (head.paths ?? head.globs);
    const doc = { path, content: only ? `Read this file before you change ${[only].flat().join(", ")}.` : body, ...(only ? { whole: body } : {}) };
    out.push(doc);
    places.set(doc, near);
    if (!only) follow(path, body, depth + 1);
  };
  const add = (path: string, by = path) => {
    if (look(path) && isOpen(path, by)) take(path, 0, by);
  };
  const addCursorRule = (path: string) => {
    if (!look(path) || !isOpen(path)) return;
    if (!mayRead(path)) return leave(path, path, "rules");
    if (!isFit(path)) return;
    const { head } = readMarkdown(path, readHeader);
    if (isAlwaysApply(head)) take(path, 0, path, true);
  };
  // Pi takes such a file in the place of the one beside it.
  const replaced = loaded.map(at).filter((path) => basename(path) === "AGENTS.override.md").map((path) => join(dirname(path), "AGENTS.md"));
  add(join(claude.dir, "CLAUDE.md"));
  for (const path of markdownFiles(join(claude.dir, "rules"))) add(path);
  const fromOpenCode = openCodeInstructions(cwd, claude.home, isKnown(project));
  for (const { path, by } of fromOpenCode.own) {
    if (by !== path && !mayRead(path)) leave(path, by, "rules");
    else add(path, by);
  }
  for (const dir of folders(cwd)) {
    near = dir.length;
    for (const path of ["AGENTS.md", "CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md"].map((name) => join(dir, name))) if (!replaced.includes(path)) add(path);
    for (const path of markdownFiles(join(dir, ".claude/rules"), placeOf(dir))) add(path);
    for (const path of cursorRuleFiles(join(dir, ".cursor/rules"), placeOf(dir))) addCursorRule(path);
  }
  for (const item of fromOpenCode.project) {
    near = item.near;
    if (item.blocked) leave(item.path, item.by, item.blocked);
    else if (!mayRead(item.path)) leave(item.path, item.by, "rules");
    else add(item.path, item.by);
  }
  for (const doc of loaded.filter((each) => out.includes(each))) {
    near = places.get(doc) ?? 0;
    follow(at(doc), doc.content, 1);
  }
  return { docs: out.toSorted((a, b) => (places.get(a) ?? 0) - (places.get(b) ?? 0)), left: [...left.values()], files: [...files] };
}

const WRITES = /^(Edit|Write|MultiEdit|NotebookEdit|Bash|PowerShell)\b/;
const string = (value: unknown) => (typeof value === "string" && value ? value : undefined);

/** An agent's file, and whether it may change something. One without a description is none. */
export function readAgent(path: string, readHeader: ReadHeader): { head: Json; body: string; description: string; writes: boolean; model?: string } | undefined {
  const { head, body } = readMarkdown(path, readHeader);
  const description = string(head.description);
  // Without a list an agent may use every tool.
  const tools = [head.tools ?? "Bash"].flat().join(",").split(",").map((tool) => tool.trim());
  const model = modelSpec(head.model);
  return description === undefined ? undefined : { head, body, description, writes: tools.some((tool) => WRITES.test(tool)), ...(model ? { model } : {}) };
}

/** The person's commands and agents, and with `isKnown` those of the project under its own name, so none takes the place of another. */
export function commandsAndAgents(cwd: string, claude: ClaudeHome, readHeader: ReadHeader, isKnown = true, mayRead?: (path: string) => boolean): { commands: Map<string, CommandFile>; agents: AgentFile[] } {
  const commands = new Map<string, CommandFile>();
  const agents = new Map<string, AgentFile>();
  const project = folderOf(cwd, claude.home);
  // Who works in the home folder has the personal ones there as well.
  const theirs = isKnown ? folders(cwd).map((dir) => join(dir, ".claude")).filter((dir) => real(dir) !== real(claude.dir)) : [];
  for (const base of [claude.dir, ...theirs]) {
    const isOwn = base === claude.dir;
    const from = isOwn ? {} : { from: project };
    const call = (name: string) => (isOwn ? name : `${PROJECT}:${name}`);
    const files = (dir: string) => (isOwn ? markdownFiles(dir) : markdownFiles(dir, project).filter((path) => inside(project, path) && !holdsKeys(path)));
    const dir = join(base, "commands");
    for (const path of files(dir)) {
      const name = relative(dir, path).replace(/\.md$/, "").replace(/[\\/]/g, ":");
      const { head } = readMarkdown(path, readHeader);
      const description = string(head.description);
      const model = modelSpec(head.model);
      commands.set(call(name), { path, agent: false, ...from, ...(description ? { description } : {}), ...(model ? { model } : {}) });
    }
    const agentDir = join(base, "agents");
    for (const path of files(agentDir)) {
      const agent = readAgent(path, readHeader);
      if (!agent) continue;
      const name = string(agent.head.name) ?? relative(agentDir, path).replace(/\.md$/, "").replace(/[\\/]/g, ":");
      const { description, body, writes, model } = agent;
      if (writes) commands.set(call(name), { path, description, agent: true, ...(model ? { model } : {}), ...from });
      else agents.set(call(name), { name: call(name), description, body, ...(model ? { model } : {}), ...from });
    }
  }
  // Claude Code comes before OpenCode when both define the same name.
  const fromOpenCode = openCodeCommandsAndAgents(cwd, claude.home, readHeader, isKnown, process.env, mayRead);
  for (const [name, command] of fromOpenCode.commands) if (!commands.has(name)) commands.set(name, command);
  for (const agent of fromOpenCode.agents) if (!agents.has(agent.name)) agents.set(agent.name, agent);
  return { commands, agents: [...agents.values()] };
}

/** The folders with skills that a project brings along. */
export function skillFolders(cwd: string, claude: ClaudeHome, oc = openCodeSkillFolders(cwd, claude.home, true)): string[] {
  const project = folderOf(cwd, claude.home);
  const own = [join(claude.dir, "skills"), join(claude.home, ".agents/skills"), ...oc.personal].map(real);
  const all = [
    ...folders(cwd).flatMap((dir) => [join(dir, ".claude/skills"), join(dir, ".agents/skills")]).filter((dir) => existsSync(dir) && !own.includes(real(dir)) && inside(project, dir)),
    ...oc.project,
  ];
  const seen = new Set<string>();
  const keyOf = process.platform === "linux" ? real : (dir: string) => real(dir).toLowerCase();
  return all.filter((dir) => {
    const key = keyOf(dir);
    return !seen.has(key) && Boolean(seen.add(key));
  });
}

/**
 * `print` is a fingerprint of the name and everything about how it starts, so an old yes never covers a new command. For a
 * server that came with a project its folder counts too, and what is in the files it names there: `node ./server.js` is
 * another program in every folder, and after every change to that file.
 */
export type Server = {
  /** As it was written. What may start is what serverConfig makes of it. */
  config: Json;
  from: "Claude Code" | "OpenCode" | "this project";
  print: string;
  /** What the person calls it, when its name here is a longer one. */
  label?: string;
  /** Where the project's file lies that names it. It starts there. */
  folder?: string;
  /** Written in Pi's mcp.json form (seconds for timeout, optional exposure/enabled). */
  pi?: true;
};

export const fingerprint = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 16);

/** What starts when a folder is named to Node, Python and their kin. */
const MAINS = ["package.json", "index.js", "index.mjs", "index.cjs", "index.ts", "__main__.py", "main.py"];
const MOST = 20 * 1024 * 1024;
/** The content of every file in the project that an entry names, as one number each. */
export function filesOf(config: Json, dir: string, project: string): string[] {
  const words = [config.command, ...[config.args ?? []].flat(), config.cwd].filter((word) => typeof word === "string");
  const named = words.flatMap((word) => [word, word.slice(word.indexOf("=") + 1)]).flatMap((word) => {
    const path = resolve(dir, word);
    return [path, ...MAINS.map((name) => join(path, name))];
  });
  return [...new Set(named)].filter((path) => inside(project, path)).flatMap((path) => {
    try {
      const { size, mtimeMs } = statSync(path);
      if (!statSync(path).isFile()) return [];
      // Nobody writes a program this long. Then the time of its last change has to do.
      return [`${relative(project, path)} ${size > MOST ? `${size} ${mtimeMs}` : createHash("sha256").update(readFileSync(path)).digest("hex")}`];
    } catch {
      return [];
    }
  });
}

/** Fingerprint of a project MCP server entry, covering its folder, full config and any project files it names. */
export const projectServerPrint = (folder: string, project: string, name: string, config: Json): string => fingerprint([folder, name, config, filesOf(config, folder, project)]);

/** The name a server goes by. Pi takes no other signs in it. */
export const serverName = (name: string): string => name.replace(/[^\w-]/g, "-");

export function mcpServers(cwd: string, claude: ClaudeHome, isKnown = true): Map<string, Server> {
  const out = new Map<string, Server>();
  const project = folderOf(cwd, claude.home);
  const hasName = (name: string, onlyPersonal = false) => [...out].some(([other, server]) => (!onlyPersonal || server.from !== "this project") && serverName(other) === serverName(name));
  const add = (all: unknown, from: Server["from"], folder?: string, pi?: true) => {
    for (const [name, config] of Object.entries(object(all))) {
      if (!isObject(config)) continue;
      if (pi && ((config.command === undefined && config.url === undefined && config.type === undefined) || config.enabled === false)) continue;
      const print = folder === undefined ? fingerprint([name, config]) : projectServerPrint(folder, project, name, config);
      // One of the project's never takes the place of the person's own, and no name twice.
      const isTaken = folder !== undefined && hasName(name, true);
      out.set(isTaken ? `${PROJECT}_${name}` : name, { config, from, print, ...(folder === undefined ? {} : { folder }), ...(pi ? { pi } : {}) });
    }
  };
  const { mcpServers: personal, projects } = readJson(claude.state);
  const here = folders(cwd);
  add(personal, "Claude Code");
  // Claude Code notes a project under the path it was opened with.
  const known = new Set([...here, resolve(cwd)].map((dir) => dir.toLowerCase()));
  for (const [path, settings] of Object.entries(object(projects))) {
    if (known.has(resolve(path).toLowerCase())) add(object(settings).mcpServers, "Claude Code");
  }
  const fromOpenCode = openCodeServers(cwd, claude.home, isKnown);
  for (const [name, server] of fromOpenCode) {
    if (server.from !== "this project" && !hasName(name)) out.set(name, server);
  }
  if (isKnown) {
    for (const dir of here) {
      add(readJson(join(dir, ".mcp.json")).mcpServers, "this project", dir);
      add(readJson(join(dir, ".robincode/mcp.json")).mcpServers, "this project", dir, true);
    }
    for (const [name, server] of fromOpenCode) {
      if (server.from !== "this project") continue;
      const key = hasName(name, true) ? `${PROJECT}_${name}` : name;
      if (!hasName(key)) out.set(key, server);
    }
  }
  return out;
}

/**
 * What of a server's entry counts here. To Pi an entry can say more than to Claude Code: `auth` sends a provider's sign-in
 * along, `$NAME` is filled in like `${NAME}`, and a value that begins with `!` is run. Nobody who reads the file for Claude
 * Code would expect that, so it means nothing here either.
 */
export function serverConfig({ type, command, args, cwd, env, url, headers, timeout, oauth }: Json): Json {
  const literal = (value: unknown) => (typeof value === "string" ? value.replace(/\$(?!\{[A-Za-z_]\w*\})/g, "$$$$").replace(/^!/, "$$!") : value);
  const each = (values: unknown) => (isObject(values) ? Object.fromEntries(Object.entries(values).map(([name, value]) => [name, literal(value)])) : values);
  const signIn = isObject(oauth) && oauth.clientSecret !== undefined ? { ...oauth, clientSecret: literal(oauth.clientSecret) } : oauth;
  return Object.fromEntries(Object.entries({ type, command, args, cwd, env: each(env), url, headers: each(headers), timeout, oauth: signIn }).filter(([, value]) => value !== undefined));
}

/** A stranger's words in a question or a note. Line breaks and letters nobody sees are written out, so nothing hides or passes for something else. */
export const visible = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (letter) => `\\u{${letter.codePointAt(0)!.toString(16)}}`);

/** All that a server would start, get or be sent. `needs`: the names of what it gets out of the person's environment. */
export function serverWords(config: Json): { start: string; more: string[]; needs: string[] } {
  const { command, args, url, env, headers, type: _type, timeout: _timeout, ...rest } = config;
  const text = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
  const word = (value: unknown) => (/[\s"]|^$/.test(text(value)) ? `"${text(value).replaceAll('"', '\\"')}"` : text(value));
  const pairs = (values: unknown, sign: string) => Object.entries(object(values)).map(([name, value]) => visible(`  ${name}${sign}${text(value)}`));
  const known = Object.entries(rest).filter(([name]) => name in serverConfig(config)).map(([name, value]) => visible(`  ${name}: ${text(value)}`));
  const filled = [command, ...[args ?? []].flat(), url, rest.cwd, ...[env, headers, rest.oauth].flatMap((values) => Object.values(object(values)))].flatMap((value) => [...String(value).matchAll(/\$\{([A-Za-z_]\w*)(?::-[^}]*)?\}/g)]);
  return {
    start: visible([command, ...[args ?? []].flat(), url].filter((value) => value !== undefined).map(word).join(" ")),
    more: [...pairs(env, "="), ...pairs(headers, ": "), ...known],
    needs: [...new Set(filled.map(([, name = ""]) => name))],
  };
}

/**
 * Skills that Claude Code takes and Pi doesn't: YAML refuses their header, as in `argument-hint: [issue] [branch]`, or they
 * have no description. Then the first line of the text is one. `dirs`: the folders with a SKILL.md in them.
 */
export function mendedSkills(dirs: string[], readHeader: ReadHeader): { name: string; description: string; filePath: string; disableModelInvocation: boolean }[] {
  const isFine = (path: string) => {
    try {
      return string(readHeader(readText(path) ?? "").head.description)?.trim();
    } catch {
      return false;
    }
  };
  return dirs.map((dir) => join(dir, "SKILL.md")).filter((path) => look(path)?.isFile() && !isFine(path)).flatMap((filePath) => {
    const { head, body } = readMarkdown(filePath, readHeader);
    const description = string(head.description) ?? /\S.*/.exec(body.replace(/^[#\s]+/, ""))?.[0];
    return description === undefined ? [] : [{ name: string(head.name) ?? basename(dirname(filePath)), description, filePath, disableModelInvocation: String(head["disable-model-invocation"]) === "true" }];
  });
}

/** The folders in a folder of skills. */
export function eachSkill(dir: string): string[] {
  try {
    return readdirSync(dir).slice(0, MOST_NAMES).map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/** How many hooks are set up here. RobinCLI does not run them, and says so. */
export function countHooks(cwd: string, claude: ClaudeHome, isKnown = true): number {
  const files = [claude.dir, ...(isKnown ? folders(cwd).map((dir) => join(dir, ".claude")) : [])].flatMap((dir) => [join(dir, "settings.json"), join(dir, "settings.local.json")]);
  return [...new Set(files)].flatMap((file) => Object.values(object(readJson(file).hooks)).flat()).length;
}

/** `!`command`` at the start of a line or behind a space, and a block of them that begins with ```!. */
const COMMAND = /(?<=^|\s)!`([^`]+)`|^```!\s*\n([\s\S]*?)\n```/gm;
/** `names`: what the text calls its arguments. `known`: what stands for `${CLAUDE_SKILL_DIR}` and its kin. `ends`: words that no place takes are put at the end. */
export type Filling = { mayRead?: (path: string) => boolean; names?: string[]; known?: Record<string, string>; ends?: boolean; openCode?: boolean };

/**
 * Fills the arguments, the commands and `@file` in the text of a command or a skill, as Claude Code does. `run` gets all its
 * commands at once. Claude Code counts from `$0` now. A text from before that begins with `$1`, and nobody would leave
 * their first word out, so one without a `$0` is counted from 1.
 */
export async function fillCommand(body: string, args: string, cwd: string, run: (lines: string[]) => Promise<string[]>, { mayRead = () => true, names = [], known = {}, ends = true, openCode = false }: Filling = {}): Promise<string> {
  const words = [...args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
  let last = 0;
  if (openCode) for (const [, position] of body.matchAll(/\$([1-9]\d*)/g)) last = Math.max(last, Number(position));
  const first = names.length || /\$(?:0(?!\d)|ARGUMENTS\[)/.test(body) ? 0 : 1;
  const place = new RegExp(String.raw`(\\*)\$(?:ARGUMENTS\[(\d+)\]|(ARGUMENTS)|(\d+)${names.map((name) => `|(${name})\\b`).join("")})`, "g");
  let isTaken = openCode && (last > 0 || body.includes("$ARGUMENTS"));
  const fill = openCode ? (text: string) => text.replace(/\$(?:ARGUMENTS|([1-9]\d*))/g, (_, index: string | undefined) => {
    if (!index) return args;
    const n = Number(index);
    return n === last ? words.slice(n - 1).join(" ") : words[n - 1] ?? "";
  }) : (text: string) => text.replace(place, (whole: string, slashes: string, at: string | undefined, all: string | undefined, nth: string | undefined, ...rest: unknown[]) => {
    // One backslash keeps the sign as it is. Two are two backslashes.
    if (slashes.length === 1) return whole.slice(1);
    const named = names.findIndex((_, i) => rest[i] !== undefined);
    const word = all ? args : named >= 0 ? (words[named] ?? "") : words[at === undefined ? Number(nth) - first : Number(at)];
    // A place that nobody gave a word for stays, because "$5" can be a price.
    if (word === undefined) return whole;
    isTaken ||= Boolean(args);
    return slashes + word;
  }).replace(/\$\{(CLAUDE_\w+)\}/g, (whole, name: string) => known[name] ?? whole);
  // The commands are cut out before the arguments go in, so an argument can never add a command.
  const found = [...body.matchAll(COMMAND)];
  const lines = found.map((each) => fill(each[1] ?? each[2] ?? ""));
  const printed = lines.length ? await run(lines) : [];
  const ats = found.map(({ index, 0: whole }) => [index, index + whole.length] as const);
  const between = [0, ...ats.map(([, end]) => end)].map((start, i) => body.slice(start, ats[i]?.[0]));
  const filled = between.map((text, i) => withFiles(fill(text), cwd, mayRead) + (printed[i] ?? "")).join("");
  return isTaken || !args || !ends ? filled : `${filled}\n\n${openCode ? "" : "ARGUMENTS: "}${args}`;
}

function withFiles(text: string, cwd: string, mayRead: (path: string) => boolean): string {
  return text.replace(/(^|\s)@([\w./-]+\.\w+)/g, (all: string, gap: string, path: string) => {
    const full = resolve(real(cwd), path);
    const file = mayRead(full) && !unfit(full) ? readText(full) : undefined;
    return file === undefined ? all : `${gap}\n<file path="${path}">\n${file}\n</file>`;
  });
}
