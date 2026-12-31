/**
 * What the person has said I may do, in files: their own (`~/.robincode/permissions.json`), what they wrote for Claude Code and
 * for OpenCode, and what a project they know brings along. Here they are read and written. What a rule fits is in rules.ts.
 *
 * Another program's file may hold keys. Only the block about permissions is taken out of it, and nothing else is kept or named.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { relative, resolve } from "node:path";
import { isObject, type Json, object, visible } from "./claude.ts";
import { fits } from "./globs.ts";
import { lineOf, readLoose, removeIn, setIn, twiceIn } from "./jsonc.ts";
import { fromHome, real, within } from "./paths.ts";
import { alone, type AlwaysChange, clearKeptFor, counted, filesFor, forbids, isSame, keptAlways, ownFile, ownText, type RuleFile, sameCase, type Says, type ScriptChange, scriptMark, sourceTrails, trail, worktreeOf, writeRules, writtenBelow } from "./rule-files.ts";
import { folderOf } from "./trust.ts";

export type Effect = "allow" | "ask" | "deny";
/** One rule as it stands in a file. `where`: "here" is this project, "everywhere" the top of the person's own file; else whose file it is. */
export type Permit = { tool: string; pattern: string; effect: Effect; where: "here" | "everywhere" | { file: string; of: string } };

/** A rule as it is judged. `base`: the folder its paths count from. `at`: where it stands in the file. `asWritten`: its words in Claude Code's file. */
export type Entry = { tool: string; pattern: string; effect: Effect; base: string; at: (string | number)[]; isHere?: true; asWritten?: string };
/**
 * One file, its rules in the order in which the last one that fits counts. `isPerson`: the person's, so what it allows
 * counts. `style`: how its patterns are read.
 */
export type Source = { file: string; of?: "Claude Code" | "OpenCode" | "this project"; isPerson: boolean; style: "ours" | "claude"; fromSource?: string; entries: Entry[] };
/** What is wrong with a line of the person's own file, when it is not its effect. */
type Odd = "name" | "empty" | "projects" | "twice" | "claude";
/** A file that can't be read, or with a line what can't be followed there. `isHeld`: what it said before still counts. */
export type Trouble = { file: string; line?: number; isHeld?: true; is?: Odd };

/** `~/.robincode/permissions.json`, as it is shown. */
export const PERMISSIONS_FILE = "~/.robincode/permissions.json";
export { ownFile };

/** Other names for the same tool: OpenCode's newer ones, and those of the tools that all change files. */
const SAME: Record<string, string> = { shell: "bash", powershell: "bash", subagent: "task", agent: "task", write: "edit", multiedit: "edit", patch: "edit", apply_patch: "edit" };
const TOOLS = new Set(["bash", "read", "edit", "glob", "grep", "list", "webfetch", "websearch", "task", "external_directory", "connect", "send"]);
/** OpenCode has rules for these too. Here there is nothing they could be about. */
const PASSED = new Set(["question", "skill", "todowrite", "todoread", "lsp", "doom_loop", "codesearch"]);
const toolOf = (written: string): string => {
  const name = written.trim();
  const known = SAME[name.toLowerCase()] ?? name.toLowerCase();
  return TOOLS.has(known) || PASSED.has(known) ? known : name;
};
/** A tool of ours, one of an MCP server, whose name has its server in front, or a pattern for several. */
const isTool = (tool: string) => TOOLS.has(tool) || PASSED.has(tool) || /[_*?]|^(ls|find|helper)$/.test(tool);
const isEffect = (value: unknown): value is Effect => value === "allow" || value === "ask" || value === "deny";

/** A folder as it stands in the file, with the home folder written out. */
const placeOf = (written: string) => resolve(written.replace(/^(~|\$HOME)(?=$|[\\/])/, () => homedir()));
type Place = (string | number)[];
type Found = { entries: Entry[]; odd: { at: Place; is?: Odd }[] };

/** The rules of one block. `at`: where the block stands in its file. Lists come after what stands under names, and what is forbidden for good comes last. */
function entriesOf(block: unknown, base: string, at: Place): Found {
  const entries: Entry[] = [];
  const odd: Found["odd"] = [];
  const add = (name: string, pattern: string, effect: unknown, place: Place) => {
    const tool = toolOf(name);
    if (PASSED.has(tool)) return;
    if (!isEffect(effect)) odd.push({ at: place });
    else if (!isTool(tool)) odd.push({ at: place, is: "name" });
    else if (!pattern.trim()) odd.push({ at: place, is: "empty" });
    entries.push({ tool, pattern, effect: isEffect(effect) ? effect : "ask", base, at: place });
  };
  const within = (inner: unknown, place: Place) => {
    const found = entriesOf(inner, base, place);
    entries.push(...found.entries);
    odd.push(...found.odd);
  };
  if (Array.isArray(block)) {
    block.forEach((rule: unknown, i) => {
      const { action, resource = "*", effect } = object(rule);
      if (typeof action === "string" && typeof resource === "string") add(action, resource, effect, [...at, i]);
      else odd.push({ at: [...at, i] });
    });
  } else if (!isObject(block)) add("*", "*", block, at);
  else {
    // Only the person's own file has projects, and they are read by themselves.
    const { permissions, policies, projects: _, ...named } = block;
    for (const [tool, value] of Object.entries(named)) {
      const place = [...at, tool];
      // Whoever pastes a whole file of OpenCode's has more in it than rules.
      if ("permission" in block && tool !== "permission" && !isTool(toolOf(tool)) && !isEffect(value) && !(isObject(value) && Object.values(value).some(isEffect))) continue;
      if (tool.startsWith("$") || tool === "experimental") continue;
      if (tool === "permission") within(value, place);
      else if (isEffect(tool) && Array.isArray(value)) odd.push({ at: place, is: "claude" });
      else if (isObject(value)) for (const [pattern, effect] of Object.entries(value)) add(tool, pattern, effect, [...place, pattern]);
      else add(tool, "*", value, place);
    }
    if (permissions !== undefined) within(permissions, [...at, "permissions"]);
    if (Array.isArray(policies)) policies.forEach((policy, i) => { for (const { action, resource, effect } of [forbids(policy)].flat()) add(action, resource, effect, [...at, "policies", i]); });
  }
  return { entries, odd };
}

/** Where the rules stand in an object that may have them under `permission`. */
const inBlock = (value: unknown): Place => (isObject(value) && "permission" in value ? ["permission"] : []);

type Section = { key: string; folder: string };
type Worktree = { root: string; source: string };
const selfTrail = (root: string, at: string, written = false) => trail(root, at, written).map((dir) => ({ dir, base: dir }));

/** The keys under `projects` that mean a folder in `dirs`. Links below `root` keep their written path. */
function sectionsIn(value: unknown, root: string, dirs: readonly { dir: string; base: string }[]): Section[] {
  return Object.keys(object(object(value).projects)).flatMap((key) => {
    const placed = placeOf(key);
    const at = writtenBelow(placed, root) ?? real(placed);
    const match = dirs.find(({ dir }) => sameCase(at) === sameCase(dir));
    return match === undefined ? [] : [{ key, folder: match.base }];
  });
}

/** Entries from `sections` under `projects`, marked `isHere`. */
function sectionEntries(value: unknown, sections: readonly Section[]): Found {
  const entries: Entry[] = [];
  const odd: Found["odd"] = [];
  const projects = object(object(value).projects);
  for (const { key, folder } of sections) {
    const inner = entriesOf(projects[key], folder, ["projects", key]);
    entries.push(...inner.entries.map((entry) => ({ ...entry, isHere: true as const })));
    odd.push(...inner.odd);
  }
  return { entries, odd };
}

/** The person's own file: what holds everywhere, then what holds for this checkout. */
function ownEntries(value: unknown, cwd: string, wt?: Worktree): Found {
  const root = folderOf(cwd);
  const all = entriesOf(value, root, []);
  const list = wt && !isSame(wt.source, wt.root)
    ? [...(within(wt.root, real(cwd)) ? sectionsIn(value, wt.root, selfTrail(wt.root, cwd)) : []), ...sectionsIn(value, wt.root, selfTrail(wt.root, cwd, true))]
    : sectionsIn(value, root, selfTrail(root, cwd));
  const seen = new Set<string>();
  const inner = sectionEntries(value, list.filter(({ key }) => !seen.has(key) && Boolean(seen.add(key))));
  return { entries: [...all.entries, ...inner.entries], odd: [...all.odd, ...inner.odd] };
}

/**
 * Claude Code sorts by effect and not by place: deny, then ask, then allow, and of each the first that fits. Turned round,
 * that is a list in which the last one counts.
 */
function claudeEntries(value: unknown, base: string): Entry[] {
  return (["allow", "ask", "deny"] as const).flatMap((effect) => {
    const listed = object(value)[effect];
    return (Array.isArray(listed) ? listed : [])
      .flatMap((text: unknown, i) => {
        const [, tool, pattern = "*"] = /^([^\s()]+)(?:\((.*)\))?$/s.exec(String(text).trim()) ?? [];
        return tool ? [{ tool, pattern, effect, base, at: ["permissions", effect, i], asWritten: String(text) }] : [];
      })
      .reverse();
  });
}

/** The Source(s) built from one file. In a second checkout, `projects[source]` becomes its own Source(s) with `fromSource`. */
function sourcesOf({ file, of, isPerson, style, base, fromSource }: RuleFile, value: unknown, cwd: string, wt = worktreeOf(cwd)): { list: Source[]; odd: Found["odd"] } {
  if (style === "claude") return { list: [{ file, ...(of ? { of } : {}), isPerson, style, ...(fromSource ? { fromSource } : {}), entries: claudeEntries(value, base) }], odd: [] };
  if (of !== undefined) {
    const { entries, odd } = entriesOf(value, base, []);
    return { list: [{ file, of, isPerson, style, ...(fromSource ? { fromSource } : {}), entries }], odd };
  }
  const own = ownEntries(value, cwd, wt);
  const odd = [...own.odd];
  const oddSeen = new Set(odd.map(({ at }) => JSON.stringify(at)));
  const fromSrc: Source[] = [];
  if (wt && !isSame(wt.source, wt.root)) {
    const seen = new Set<string>();
    const groups: [string, Section[]][] = sourceTrails(cwd, wt)
      .map((dirs) => sectionsIn(value, wt.source, dirs))
      .filter((list) => {
        const sig = list.map((s) => `${s.key}\0${sameCase(s.folder)}`).join("\n");
        return list.length > 0 && !seen.has(sig) && Boolean(seen.add(sig));
      })
      .map((list) => [wt.source, list]);
    if (!within(wt.root, real(cwd))) {
      const root = folderOf(cwd);
      const ext = sectionsIn(value, root, selfTrail(root, cwd));
      if (ext.length) groups.push([root, ext]);
    }
    for (const [origin, sections] of groups) {
      const inner = sectionEntries(value, sections);
      fromSrc.push({ file, isPerson: true, style: "ours", fromSource: origin, entries: inner.entries });
      for (const item of inner.odd) {
        const sig = JSON.stringify(item.at);
        if (!oddSeen.has(sig) && oddSeen.add(sig)) odd.push(item);
      }
    }
  }
  return { list: [{ file, isPerson, style, entries: own.entries }, ...fromSrc], odd };
}

/** Every file with rules for this folder, read anew, and what is wrong in them. */
export function sources(cwd: string, wt = worktreeOf(cwd)): { sources: Source[]; troubles: Trouble[] } {
  const troubles: Trouble[] = [];
  const all = filesFor(cwd, wt).flatMap((kind): Source[] => {
    const { says, isHeld } = counted(kind);
    if (isHeld || says === "unreadable") troubles.push({ file: kind.file, ...(isHeld ? { isHeld } : {}) });
    if (typeof says === "string") return [];
    const { list, odd } = sourcesOf(kind, says.value, cwd, wt);
    if (!isHeld) troubles.push(...oddLines(kind, says, odd));
    return list;
  });
  return { sources: all, troubles };
}
/** The lines that say nothing I can follow. In another program's file only an effect that is none: its other words may mean something there. */
function oddLines({ file, of }: RuleFile, { value, text }: Exclude<Says, string>, odd: Found["odd"]): Trouble[] {
  if (of !== undefined || text === undefined) {
    const all = odd.filter(({ is }) => !is);
    // The text is looked at for its lines and not kept.
    const whole = all.length ? readFileSync(file, "utf8") : "";
    return all.map(({ at }) => ({ file, line: lineOf(whole, at) ?? 1 }));
  }
  const { projects } = object(value);
  const all: Found["odd"] = [...odd, ...(projects === undefined || isObject(projects) ? [] : [{ at: ["projects"], is: "projects" as const }])];
  return [...all.map(({ at, is }) => ({ file, line: lineOf(text, at) ?? 1, ...(is ? { is } : {}) })), ...twiceIn(text).map((line) => ({ file, line, is: "twice" as const }))];
}

const entrySig = ({ tool, pattern, effect, at }: Entry) => `${tool}\0${pattern}\0${effect}\0${JSON.stringify(at)}`;

/** How the rules of a file differ from those before, for the question whether they count. */
export function difference(kind: RuleFile, before: Says, after: Says, cwd: string): string[] {
  const lines = (says: Says) => {
    if (typeof says === "string") return [];
    const seen = new Set<string>();
    return sourcesOf(kind, says.value, cwd).list.flatMap(({ fromSource, entries }) =>
      entries.filter((entry) => !fromSource || (!seen.has(entrySig(entry)) && Boolean(seen.add(entrySig(entry))))),
    ).map(({ tool, pattern, effect, asWritten }) => `${effect} ${asWritten ?? `${tool} ${pattern}`}`);
  };
  const [old, now] = [lines(before), lines(after)];
  return [...now.filter((rule) => !old.includes(rule)).map((rule) => `new: ${rule}`), ...old.filter((rule) => !now.includes(rule)).map((rule) => `gone: ${rule}`)].map(visible);
}

const RANK: Record<Effect, number> = { allow: 0, ask: 1, deny: 2 };
/** Whether `after` can allow more, or ask less, than `before`: a new allow, a gone deny or ask, or a looser rule moved behind a stricter one. */
export function opensUp(kind: RuleFile, before: Says, after: Says, cwd: string): boolean {
  const list = (says: Says) => (typeof says === "string" ? [] : sourcesOf(kind, says.value, cwd).list);
  const [oldAll, nowAll] = [list(before), list(after)];
  const id = ({ tool, pattern, isHere }: Entry) => `${tool}\0${pattern}\0${isHere ? 1 : 0}`;
  const key = (entry: Entry) => `${entry.effect}\0${id(entry)}`;
  for (let k = 0; k < Math.max(oldAll.length, nowAll.length); k++) {
    const [old, now] = [oldAll[k]?.entries ?? [], nowAll[k]?.entries ?? []];
    const [had, has] = [new Set(old.map(key)), new Set(now.map(key))];
    if (now.some((entry) => entry.effect === "allow" && !had.has(key(entry)))) return true;
    if (old.some((entry) => entry.effect === "deny" && !has.has(`deny\0${id(entry)}`))) return true;
    if (old.some((entry) => entry.effect === "ask" && !has.has(`ask\0${id(entry)}`) && !has.has(`deny\0${id(entry)}`))) return true;
    if (kind.style === "claude") continue;
    const pairs = (entries: Entry[]) => {
      const out = new Set<string>();
      entries.forEach((a, i) => {
        for (let j = i + 1; j < entries.length; j++) if (RANK[a.effect] > RANK[entries[j]!.effect]) out.add(`${id(a)}\0${key(entries[j]!)}`);
      });
      return out;
    };
    const beforePairs = pairs(old);
    for (const pair of pairs(now)) if (!beforePairs.has(pair)) return true;
  }
  return false;
}

/** Nothing but stars, also as the name of a computer or a folder. For commands only `*`, `?` and blanks count as everything. */
export const isStar = (pattern: string, tool?: string): boolean => {
  if (tool !== undefined && fits(toolOf(tool), "bash", "anything")) return /^[*?\s]*\*[*?\s]*$/.test(pattern);
  return /^(\w*\*?:\/\/)?[*?\s./]*$/.test(pattern) && /[*?]/.test(pattern);
};
/** Whether a rule is about everything that one of our tools does. To allow that takes back a question of its own file, and says nothing about what a tool can do. */
export const isCatchAll = ({ tool, pattern }: Pick<Entry, "tool" | "pattern">): boolean => isStar(pattern, tool) && [...TOOLS].some((each) => fits(toolOf(tool), each, "anything"));

/** A rule out of Claude Code's file in our words: `Bash(git push:*)` is a rule for the command `git push *`. */
export function inOurWords(tool: string, pattern: string): { tool: string; pattern: string } {
  const name = tool.startsWith("mcp__") ? tool : toolOf(tool === "WebFetch" ? "webfetch" : tool);
  return { tool: name, pattern: name === "bash" ? pattern.replace(/:\*$/, " *") : name === "webfetch" ? pattern.replace(/^domain:/, "") : pattern };
}

/** Every rule that counts in this folder, in the order of the file. */
export function permits(cwd: string): Permit[] {
  const seen = new Set<string>();
  /** A second checkout has the project's rule files as well. What stands in both is said once. */
  const here = new Set<string>();
  const ruleSig = ({ tool, pattern, effect }: Entry) => `${tool}\0${pattern}\0${effect}`;
  return sources(cwd).sources.flatMap(({ file, of, isPerson, style, fromSource, entries }) =>
    entries
      // What a project allows, and a word for everything in another file, change nothing outside their own file.
      .filter((entry) => {
        if (entry.effect === "allow" && (fromSource || (of !== undefined && (!isPerson || isCatchAll(entry))))) return false;
        if (of === "this project" && !fromSource) here.add(ruleSig(entry));
        if (of === "this project" && fromSource && here.has(ruleSig(entry))) return false;
        return !(fromSource && of === undefined) || (!seen.has(entrySig(entry)) && Boolean(seen.add(entrySig(entry))));
      })
      .map(({ tool, pattern, effect, isHere }): Permit => {
        const words = style === "claude" ? inOurWords(tool, pattern) : { tool, pattern };
        const shown = of === undefined ? words : { tool: visible(words.tool), pattern: visible(words.pattern) };
        const where: Permit["where"] =
          fromSource !== undefined ? { file: of === undefined ? PERMISSIONS_FILE : fromHome(file), of: visible(fromHome(fromSource)) }
            : of === undefined ? (isHere ? "here" : "everywhere")
              : { file: isPerson ? fromHome(file) : relative(folderOf(cwd), file).replaceAll("\\", "/"), of };
        return { ...shown, effect, where };
      }),
  );
}

function writeOwn(text: string, script?: ScriptChange, alwaysChange?: AlwaysChange): boolean {
  try {
    writeRules(text, true, script, alwaysChange);
    return true;
  } catch {
    return false;
  }
}
/** The rules of one place in a text of the person's file. */
const placed = (text: string, cwd: string, where: Permit["where"]): Entry[] => {
  const read = readLoose(text);
  return read ? ownEntries(read.value, cwd).entries.filter((entry) => (entry.isHere ? "here" : "everywhere") === where) : [];
};

/** Puts a rule last where it belongs, or changes the effect of the one with this tool, pattern and place. False when the file can't be written. */
export const keep = (cwd: string, permit: Kept): boolean => alone(() => put(cwd, permit));
type Kept = Omit<Permit, "where"> & { where: "here" | "everywhere"; script?: string };
function put(cwd: string, permit: Kept): boolean {
  const own = ownText();
  if (own === undefined) return false;
  const { pattern, effect, where } = permit;
  const tool = toolOf(permit.tool);
  const isIt = (entry: Entry) => entry.tool === tool && entry.pattern === pattern;
  const there = placed(own, cwd, where).findLast(isIt);
  const alwaysChange: AlwaysChange | undefined = where !== "here" ? undefined : effect === "allow" ? (there?.effect === "allow" ? undefined : { kind: "add", cwd, tool, pattern }) : { kind: "remove", cwd, tool, pattern };
  const save = (text: string): boolean => {
    const script = where === "here" && tool === "bash" ? { cwd, pattern, mark: effect === "allow" ? permit.script ?? scriptMark(pattern, cwd) : undefined } : undefined;
    return writeOwn(text, script, alwaysChange);
  };
  /** Whether this is what the file now says about it. A later rule can say otherwise. */
  const says = (text: string | undefined): text is string => {
    const last = text === undefined ? undefined : placed(text, cwd, where).findLast((entry) => fits(entry.tool, tool, "anything") && (entry.pattern === pattern || fits(entry.pattern, pattern, "anything")));
    return last?.effect === effect;
  };
  if (there) {
    const isListed = typeof there.at.at(-1) === "number";
    const changed = setIn(own, isListed ? [...there.at, "effect"] : there.at, effect);
    if (says(changed)) return save(changed);
  }
  const bare = without(own, cwd, where, isIt);
  const value = readLoose(bare)?.value;
  if (typeof value === "string" || Array.isArray(value)) {
    const root = folderOf(cwd);
    const base: Record<string, unknown> = typeof value === "string" ? { "*": value } : { permissions: value };
    const next =
      where === "here"
        ? { ...base, projects: { [fromHome(root)]: { [tool]: { [pattern]: effect } } } }
        : Array.isArray(value)
          ? [...value, { action: tool, resource: pattern, effect }]
          : { ...base, [tool]: { [pattern]: effect } };
    const text = `${JSON.stringify(next, null, 2)}\n`;
    return says(text) && save(text);
  }
  if (!isObject(value)) return save(own);
  const root = folderOf(cwd);
  const key = sectionsIn(value, root, [{ dir: root, base: root }]).at(-1)?.key ?? fromHome(root);
  const section = where === "here" ? ["projects", key] : [];
  const kept = where === "here" ? object(value.projects)[key] : value;
  const next = under(bare, kept, section, tool, pattern, effect);
  if (says(next)) return save(next);
  const listed = inList(bare, kept, section, { action: tool, resource: pattern, effect });
  return says(listed) && save(listed);
}

/** The rule under its tool's name. */
function under(text: string, kept: unknown, section: string[], tool: string, pattern: string, effect: Effect): string | undefined {
  if (typeof kept === "string") return setIn(text, section, { "*": kept, [tool]: { [pattern]: effect } });
  const path = [...section, ...inBlock(kept)];
  const block = inBlock(kept).length ? object(kept).permission : (kept ?? {});
  if (typeof block === "string") return setIn(text, path, { "*": block, [tool]: { [pattern]: effect } });
  if (!isObject(block)) return undefined;
  const name = Object.keys(block).findLast((each) => each !== "permissions" && each !== "projects" && toolOf(each) === tool) ?? tool;
  const word = block[name];
  // Written shortly, `"edit": "ask"` stands for everything.
  if (word !== undefined && !isObject(word)) return setIn(text, [...path, name], { "*": word, [pattern]: effect });
  return setIn(text, [...path, name, pattern], effect);
}

/** The rule in the list that comes after all names, for where a later name says otherwise. */
function inList(text: string, kept: unknown, section: string[], rule: Json): string | undefined {
  const { permissions } = object(kept);
  if (Array.isArray(permissions)) return setIn(text, [...section, "permissions", permissions.length], rule);
  return permissions === undefined ? setIn(text, [...section, "permissions"], [rule]) : undefined;
}

function without(text: string, cwd: string, where: Permit["where"], isIt: (entry: Entry) => boolean): string {
  // From the last one on, so the places of the others stay right.
  for (const { at } of placed(text, cwd, where).filter(isIt).reverse()) text = removeIn(text, at);
  return text;
}

export const forget = (cwd: string, permit: Permit): boolean => alone(() => takeOut(cwd, permit));
function takeOut(cwd: string, permit: Permit): boolean {
  const own = typeof permit.where === "string" ? ownText() : undefined;
  if (own === undefined) return false;
  const tool = toolOf(permit.tool);
  const isIt = (entry: Entry) => entry.tool === tool && entry.pattern === permit.pattern && entry.effect === permit.effect;
  const text = without(own, cwd, permit.where, isIt);
  if (placed(text, cwd, permit.where).some(isIt) || text === own) return false;
  const alwaysChange: AlwaysChange | undefined = permit.where === "here" ? { kind: "remove", cwd, tool, pattern: permit.pattern } : undefined;
  return writeOwn(text, permit.where === "here" && tool === "bash" ? { cwd, pattern: permit.pattern } : undefined, alwaysChange);
}

/** Removes entries that `Always` wrote for `path`, keeping hand-written rules and comments intact. */
export const forgetFor = (path: string): boolean => alone(() => clearAlwaysFor(path));
function clearAlwaysFor(path: string): boolean {
  const recorded = keptAlways(path);
  const own = recorded.length ? ownText() : undefined;
  const value = own !== undefined ? readLoose(own)?.value : undefined;
  if (!isObject(value)) {
    if (!recorded.length || own !== undefined) clearKeptFor(path);
    return false;
  }
  const wanted = new Set(recorded.map(([tool, pattern]) => `${toolOf(tool)}\0${pattern}`));
  const target = real(path);
  const hits = Object.entries(object(value.projects)).flatMap(([key, block]) => {
    const place = real(placeOf(key));
    return isSame(place, target) || within(sameCase(target), sameCase(place))
      ? entriesOf(block, place, ["projects", key]).entries.filter((entry) => entry.effect === "allow" && wanted.has(`${entry.tool}\0${entry.pattern}`))
      : [];
  });
  const text = hits.reverse().reduce((cur, { at }) => removeIn(cur, at), own!);
  if (text === own) {
    clearKeptFor(path);
    return false;
  }
  return writeOwn(text, undefined, { kind: "clear", folder: path });
}

/** What was typed in the room: "git push *" is a command, "edit *.lock" a rule for files. */
export function readTyped(text: string): { tool: string; pattern: string } | undefined {
  const typed = text.trim();
  if (!typed || /[\r\n]/.test(typed)) return undefined;
  const [, claudes, inside] = /^([A-Z]\w*|mcp__[\w*-]+)\((.*)\)$/.exec(typed) ?? [];
  if (claudes && inside?.trim()) return inOurWords(claudes, inside.trim());
  if (/^mcp__[\w*-]+$/.test(typed)) return { tool: typed, pattern: "*" };
  const [, first = "", more = ""] = /^(\S+)\s*(.*)$/.exec(typed)!;
  const tool = toolOf(first);
  if (tool === "*") return { tool: "bash", pattern: typed.replace(/\s+/g, " ") };
  if (!TOOLS.has(tool)) return PASSED.has(tool) && !more ? undefined : command(typed);
  const pattern = tool === "connect" || tool === "send" ? more.replace(/^to(\s+|$)/i, "") : more;
  if (!pattern) return undefined;
  if (tool === "bash") return command(pattern);
  if (tool === "connect" || tool === "send") return { tool, pattern: (URL.parse(pattern)?.hostname || pattern).toLowerCase() };
  return { tool, pattern };
}
/** `git push` is every push, whatever follows it. */
const command = (typed: string) => {
  const words = typed.replace(/\s+/g, " ");
  return { tool: "bash", pattern: words.includes("*") ? words : `${words} *` };
};
