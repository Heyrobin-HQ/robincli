/**
 * Where a tool call writes. Most of the project is the agent's to change. A file outside it, inside .git or in the settings
 * of an agent is not: what stands there can run later, by itself, when nobody looks. Codex keeps .git and .agents closed
 * for the same reason, and Claude Code asks before them in every mode.
 */
import { readdirSync, readlinkSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { claudeHome } from "./claude.ts";
import type { Report } from "./commands.ts";
import { patchPaths } from "./patch.ts";
import { computerOf, deviceOf, farOf, isThere, ledBy, projectRoot, real, whole, within } from "./paths.ts";
import { personalFiles } from "./rule-files.ts";

type Kind = "outside" | "git" | "agents" | "disk" | "rules";
export type Spot = { path: string; kind: Kind };

const windows = process.platform === "win32";
/** What decides whether two names are the same on Windows and on a Mac: no letter case, nothing unseen, no dot or space at the end. */
const plain = (path: string) => path.replaceAll("\\", "/").toLowerCase().replace(/\p{Cf}/gu, "").replace(/[. ]+(?=\/|$)/g, (end, at: number, all: string) => (/(^|\/)$/.test(all.slice(0, at)) ? end : ""));
/** Other programs that put files where they are told, out of one that nobody has looked into. */
const UNPACKS = /^(tar|bsdtar|gtar|unzip|7z\w*|cpio|pax|expand-archive|jar|unrar)$/i;
const LINKS = /^(ln|link|mklink|new-item|ni|fsutil)$/i;
/** Programs that change permissions, ownership or attributes on a file, which can lock out rules. */
const RIGHTS = /^(chmod|chown|chgrp|chattr|setfacl|icacls|cacls|attrib|takeown|set-acl)$/i;
/** What a yes is kept under. On Linux, names that differ only in case are two files. */
const keyed = (path: string) => (process.platform === "linux" ? path : plain(path));
/** Settings that let an agent or an editor start programs by itself. RobinCLI has none in a project. */
const AGENTS = /\/(\.mcp\.json|\.vscode\/tasks\.json)$/;
/** Files that say what an agent may do: the person's own, and those of a project. Nobody but the person changes them, and no rule in them says otherwise. */
const RULES = /\/(\.robincode\/(permissions|earlier-rules|kept-rules)\.json|\.claude\/settings[^/]*\.json|opencode\.jsonc?)$/;
const RULE_FILES = [".robincode/permissions.json", "permissions.json", ".claude/settings.json", ".claude/settings.local.json", "settings.json", "settings.local.json", "opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"];

/** Where a write to `path` ends up: links followed, those to nowhere as well, and Windows' short names written out. What is on another computer isn't visited. */
export function landing(path: string): string {
  const far = farOf(path);
  if (far !== undefined) return far;
  for (let hops = 0, at = resolve(path); hops < 40; hops++) {
    let known = at;
    const rest: string[] = [];
    for (;;) {
      try {
        known = whole(known);
        break;
      } catch {
        if (known === dirname(known)) return at;
        rest.unshift(basename(known));
        known = dirname(known);
      }
    }
    const [next, ...others] = rest;
    if (next === undefined) return known;
    try {
      at = resolve(ledBy(known, readlinkSync(join(known, next))), ...others);
    } catch {
      return join(known, ...rest);
    }
  }
  return path;
}

/** The key that a yes to this file is kept under. */
export const keyOf = (file: string): string => keyed(landing(file));

/** Whether this is one of the person's files with rules under another name: a hard link to it. */
function isLinked(path: string): boolean {
  const own = (each: string) => statSync(each, { bigint: true, throwIfNoEntry: false });
  if (computerOf(path) !== undefined) return false;
  try {
    const file = own(path);
    return file !== undefined && file.nlink > 1n && personalFiles().some((each) => { const there = own(each); return there?.ino === file.ino && there.dev === file.dev; });
  } catch {
    return false;
  }
}
/** Whether `path` is one of the person's rule files, including under a custom CLAUDE_CONFIG_DIR. */
function isPersonalRule(path: string): boolean {
  const claude = landing(claudeHome().dir);
  if (keyed(dirname(path)) === keyed(claude) && /^settings[^/]*\.json$/i.test(basename(path))) return true;
  return personalFiles().some((each) => keyed(landing(each)) === keyed(path));
}
/** Rule files lying below `path`, when a folder such as `.claude` or `.robincode` is deleted or moved. */
function rulesUnder(path: string): string[] {
  const found = RULE_FILES.map((name) => join(path, name)).filter(isThere);
  for (const dir of [path, join(path, ".claude")]) {
    if (basename(plain(dir)) !== ".claude" || !isThere(dir)) continue;
    try {
      for (const name of readdirSync(dir)) if (/^settings[^/]*\.json$/i.test(name)) found.push(join(dir, name));
    } catch {
      // Not a directory or unreadable.
    }
  }
  return found;
}
/** The files with rules that a command links, locks out, or could unpack something over. */
function reachedBy({ ran }: Report, root: string): string[] {
  const files = personalFiles();
  return ran.flatMap(({ name, args, typed, paths, touches, at = "" }) => {
    // `mklink` is cmd's own, and stands in a word of it.
    const isLinking = LINKS.test(name) || (/^(cp|copy-item)$/i.test(name) && args.some((arg) => /^(-\w*l\w*|--link)$/.test(arg))) || /\bmklink\b/i.test(typed);
    const isRights = RIGHTS.test(name);
    if (!isLinking && !isRights && !UNPACKS.test(name)) return [];
    const named = [...args, ...typed.split(/[\s"']+/)].flatMap((word) => [word, word.replace(/^(-\w|--?[\w-]+[=:])/, "")]).map((word) => word.replace(/^(\$HOME|\$\{HOME\}|\$env:USERPROFILE|%USERPROFILE%)(?=[\\/]|$)/i, "~"));
    const places = [...new Set([...paths, ...touches, ...named.filter((word) => word && !/[\0\n]/.test(word)).map((word) => written(word, at || homedir()))])].map(landing);
    if (isLinking) return places.filter((place) => spotOf(place, root)?.kind === "rules");
    if (isRights) {
      const direct = places.filter((place) => spotOf(place, root)?.kind === "rules");
      const isDeep = args.some((arg) => /^(-[a-zA-Z]*R|--recursive|\/[ts])$/i.test(arg));
      const under = isDeep ? [...files.filter((file) => places.some((place) => within(place, landing(file)))), ...places.flatMap(rulesUnder)] : [];
      return [...direct, ...under];
    }
    if (/tar$/i.test(name) && !args.some((arg, i) => (i === 0 && /^\w*x/.test(arg)) || /^-\w*x|^--(extract|get)$/.test(arg))) return [];
    // What isn't told where to unpack does it here.
    return files.filter((file) => [...places, ...(at ? [real(at)] : [])].some((place) => within(place, landing(file))));
  });
}

/** Whether a folder is a repository's own, whatever it is called. */
const isGitFolder = (dir: string) => ["HEAD", "objects", "refs"].every((name) => isThere(join(dir, name)));
function inGit(path: string, root: string): boolean {
  // Some tools keep their checkouts inside .git. Who opened one works below it, and what is above doesn't count.
  const below = within(root, path) && isThere(join(root, ".git"));
  // `git~1` is the short name Windows gives it, which Git itself looks out for too.
  if (/(^|\/)(\.git|git~1)(\/|$)/.test(plain(below ? relative(root, path) : path))) return true;
  if (computerOf(path) !== undefined) return false;
  for (let dir = dirname(path); dir !== dirname(dir) && (!below || within(root, dir)); dir = dirname(dir)) if (isGitFolder(dir)) return true;
  return false;
}

/** Which of the places that need a yes this file is in, or undefined where the agent may write. */
export function spotOf(file: string, root: string): Spot | undefined {
  const path = landing(file);
  const devices = [file, path].map(deviceOf);
  if (devices.includes("stream")) return undefined;
  if (devices.includes("disk")) return { path: path.replace(/^[a-z]:(?=\\dev\\)/i, "").replace(/^\\dev\\.*/, (all) => all.replaceAll("\\", "/")), kind: "disk" };
  if (inGit(path, root)) return { path, kind: "git" };
  if (RULES.test(plain(path)) || isPersonalRule(path) || isLinked(path)) return { path, kind: "rules" };
  const home = real(homedir());
  // Who starts in the home folder has all of it as the project. What starts with a dot there is the computer's.
  const settings = within(root, home) && within(home, path) && /^(\.|AppData|Library)/i.test(relative(home, path));
  if (within(root, path) && !settings) return AGENTS.test(plain(path)) ? { path, kind: "agents" } : undefined;
  return [tmpdir(), "/tmp"].some((free) => within(real(free), path) || within(free, path)) ? undefined : { path, kind: "outside" };
}

/** A path as Pi's edit and write tools read it (utils/paths.js). test/places.test.ts compares the two. */
export function written(path: string, cwd: string): string {
  const drive = windows && !path.includes("\\") ? /^\/(?:mnt\/|cygdrive\/)?([a-z])(?:\/(.*))?$/i.exec(path) : null;
  if (drive) return resolve(`${drive[1]!.toUpperCase()}:/${drive[2] ?? ""}`);
  if (path === "~" || path.startsWith("~/") || (windows && path.startsWith("~\\"))) return join(homedir(), path.slice(1));
  return resolve(cwd, path.startsWith("file://") ? fileURLToPath(path) : path);
}

/** The spellings of a path that Pi tries where it only looks, in their order (core/tools/path-utils.js). test/places.test.ts compares the two. */
export const spellings = (path: string): string[] =>
  [path, path.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " ")].flatMap((given) => {
    const apart = given.normalize("NFD");
    return [given, given.replace(/ (AM|PM)\./gi, "\u202f$1."), apart, given.replace(/'/g, "\u2019"), apart.replace(/'/g, "\u2019")];
  });
/**
 * Pi's read, edit, grep, find and ls take another spelling where the one given isn't there, such as `’` for `'`. Here the call
 * gets the one they would take, before anybody judges it: what is judged is what is opened. Pi's write takes the name as it is
 * typed, and would put a twin beside the file that the model has read.
 */
export function respell(tool: string, input: Record<string, unknown>, cwd: string): void {
  if (!/^(read|edit|write|grep|find|ls)$/.test(tool) || typeof input.path !== "string") return;
  const given = input.path.startsWith("file://") ? fileURLToPath(input.path) : input.path;
  const taken = spellings(given).find((path) => {
    const at = written(path, cwd);
    return farOf(dirname(at)) !== undefined || isThere(at);
  });
  if (taken !== undefined && taken !== given) input.path = taken;
}

/**
 * A question about where something is written. `keys` is what a yes opens for the rest of the chat: the files it named and
 * nothing around them. `isOnce`: only this time, and `isLent`: until our own tool has written it. `outside`: what lies outside
 * the project, when that is all there is to ask about. With nobody there to answer, the model reads `why`, and the person `tell`.
 */
export type Place = { ask: string; yes: string; detail?: string; why: string; tell: string; keys: string[]; isOnce?: true; isLent?: true; outside?: string[] } | { never: string };

const WORDS: Record<Kind, { one: string; more: string; why: string }> = {
  outside: {
    one: "is outside the project",
    more: "are outside the project",
    why: "Write inside the project or in the system's temporary folder, or tell the user what to put there.",
  },
  git: {
    one: "is Git's own, and Git runs what it finds there",
    more: "are Git's own, and Git runs what it finds there",
    why: "Use a Git command for it, or tell the user what to put there.",
  },
  disk: {
    one: "is a disk, and what is on it is lost",
    more: "are disks, and what is on them is lost",
    why: "Tell the user which command writes it.",
  },
  agents: {
    one: "can start programs by itself",
    more: "can start programs by themselves",
    why: "Tell the user what to put there.",
  },
  rules: {
    one: "says what I may do",
    more: "say what I may do",
    why: "Tell the user what to put there.",
  },
};
/** The same for the model, who is the one that may. */
const toModel = (is: string) => is.replace("what I may do", "what you may do");
const NOBODY = "and nobody is asked for a yes in this mode";
const list = (names: string[]) => names.join(", ").replace(/, ([^,]*)$/, " and $1");

/** Every text in what a tool of an MCP server is given. */
const textsIn = (value: unknown): string[] => (typeof value === "string" ? [value] : typeof value === "object" && value !== null ? Object.values(value).flatMap(textsIn) : []);
function fileAt(text: string, cwd: string): string | undefined {
  if (!text || text.length > 4096 || /[\0\n]/.test(text)) return undefined;
  try {
    return written(text, cwd);
  } catch {
    // An address that is no file's.
    return undefined;
  }
}
const WRITERS = /^(edit|write|apply_patch)$/;
/** The files that a call of a tool for files names. */
export function filesOf(tool: string, input: Record<string, unknown>, cwd: string): string[] {
  if (tool === "apply_patch") return patchPaths(String(input.input)).map((path) => resolve(cwd, path));
  return /^(read|ls|grep|find|edit|write)$/.test(tool) ? [written(String(input.path ?? "."), cwd)] : [];
}

/** The question a call needs because of where it writes, or undefined when it needs none. `open`: what a yes has opened already. */
export function writing(tool: string, input: Record<string, unknown>, found: Report | undefined, cwd: string, root: string, open: ReadonlySet<string> = new Set(), mayWrite: (path: string) => boolean = () => false): Place | undefined {
  const { paths, settings } = found ? { paths: found.writes.map(({ path }) => path), settings: found.settings } : { paths: WRITERS.test(tool) ? filesOf(tool, input, cwd) : [], settings: [] };
  const reached = found ? reachedBy(found, root) : tool.startsWith("mcp__") ? textsIn(input).map((text) => fileAt(text, cwd)).filter((path) => path !== undefined && spotOf(path, root)?.kind === "rules").map((path) => path!) : [];
  // `.git::$INDEX_ALLOCATION` is .git, and `a.txt:b` hides text behind a file. `\\?\C:\a` is a plain path with a sign in front.
  const stream = windows ? paths.find((path) => /^.{2,}:/.test(path.replace(/^\\\\[?.]\\(?=[a-z]:)/i, ""))) : undefined;
  if (stream) return { never: `${stream} names a stream behind a file. Write to a file by its plain path.` };
  // Without its file a rule is gone as well.
  const away = [...(found?.wiped ?? []), ...(found?.moved ?? [])].flatMap(({ path }) => [path, ...rulesUnder(path)]).flatMap((path) => spotOf(path, root) ?? []).filter(({ kind }) => kind === "rules");
  const spots = new Map([...paths.flatMap((path) => spotOf(path, root) ?? []), ...away, ...reached.map((path): Spot => ({ path: landing(path), kind: "rules" }))].map((spot) => [keyed(spot.path), spot]));
  const closed = [...spots].filter(([key, spot]) => !open.has(key) && !(spot.kind === "outside" && mayWrite(spot.path)));
  const kind = closed[0]?.[1].kind;
  if (kind) {
    // One question at a time. What is there for another reason comes next.
    const same = closed.filter(([, spot]) => spot.kind === kind);
    const names = same.map(([, { path }]) => path);
    const { one, more, why } = WORDS[kind];
    const [is, it] = names.length > 1 ? [more, "They"] : [one, "It"];
    const place = { keys: same.map(([key]) => key), ...(kind === "disk" || kind === "rules" ? { isOnce: true as const } : {}), ...(kind === "rules" && !found ? { isLent: true as const } : {}), ...(kind === "outside" && same.length === closed.length ? { outside: names } : {}), why: `this writes ${list(names)}, which ${toModel(is)}, ${NOBODY}. ${why}`, tell: `I didn't write ${list(names)}: ${it.toLowerCase()} ${is}, and nobody was here to say yes.` };
    if (found) return { ask: `Shall I write to ${list(names)}? ${it} ${is}.`, yes: "Run it", ...place };
    const change = tool === "write" ? "write" : "change";
    const [what, yes] = names.length > 1 ? ["these files", "them"] : ["this file", "it"];
    return { ask: `Shall I ${change} ${what}? ${it} ${is}.`, yes: `${change === "write" ? "Write" : "Change"} ${yes}`, detail: names.join("\n"), ...place };
  }
  const setting = settings.find(({ key, value }) => !open.has(`${key}=${value}`));
  if (!setting) return undefined;
  const { key, value } = setting;
  return { ask: `Shall I set Git's ${key}? Git runs what it names.`, yes: "Run it", keys: [`${key}=${value}`], why: `this sets Git's ${key}, and Git runs what it names, ${NOBODY}. Tell the user what to set.`, tell: `I didn't set Git's ${key}: Git runs what it names, and nobody was here to say yes.` };
}

/**
 * The last look before a tool of ours writes, when the path is certain. The question comes before the call, so this finds
 * only what was read differently there, and then nothing is written.
 */
export function shut(path: string, cwd: string, open: ReadonlySet<string>, mayWrite: (path: string) => boolean = () => false): string | undefined {
  const spot = spotOf(path, projectRoot(cwd));
  return spot && !open.has(keyed(spot.path)) && !(spot.kind === "outside" && mayWrite(spot.path)) ? `Not run: this writes ${spot.path}, which ${toModel(WORDS[spot.kind].one)}, and the user was not asked about it. Name the file by that path.` : undefined;
}
