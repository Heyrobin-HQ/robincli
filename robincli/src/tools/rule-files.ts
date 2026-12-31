/**
 * The files with rules as they lie on the disk, and which text of each one counts. A call of ours can change one in a way
 * that nobody has seen, so every file is looked at before a call and after it. What changed in between counts only once the
 * person says so. Until then the rules from before hold in every window, and `earlier-rules.json` remembers them.
 */
import { hash } from "node:crypto";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { writeWhole } from "../files.ts";
import { claudeHome, fingerprint, folders, inside, isObject, object } from "./claude.ts";
import { readLoose } from "./jsonc.ts";
import { inOneGo, isLink, isThere, real, within } from "./paths.ts";
import type { Source } from "./permissions.ts";
import { scriptsOf } from "./scripts.ts";
import { folderOf, keyOf, trusted } from "./trust.ts";

/** One file that can have rules. `base`: the folder its paths count from. `take`: the part of it that is about permissions. */
export type RuleFile = Omit<Source, "entries"> & { base: string; take: (value: unknown) => unknown };
/** What a file says. Of another program's file only the rules are kept, never the text. */
export type Says = { value: unknown; text?: string } | "none" | "unreadable";

export const ownFile = (): string => join(homedir(), ".robincode", "permissions.json");
const earlierFile = () => join(homedir(), ".robincode", "earlier-rules.json");
const keptFile = () => join(homedir(), ".robincode", "kept-rules.json");

export const sameCase = process.platform === "linux" ? (path: string) => path : (path: string) => path.toLowerCase();
export const isSame = (one: string, other: string) => sameCase(real(one)) === sameCase(real(other));

/** Resolves `path` below `root` without following links below `root`, or undefined if `path` does not sit under `root` as written. */
export function writtenBelow(path: string, root: string): string | undefined {
  const canon = real(root);
  for (let at = resolve(path), tail = ""; ; at = dirname(at)) {
    if (isSame(at, canon)) return join(canon, tail);
    if (dirname(at) === at) return undefined;
    tail = join(basename(at), tail);
  }
}

/** Folders from `root` down to `at`, by real path or as written without following links below `root`. */
export function trail(root: string, at: string, written = false): string[] {
  const start = written ? writtenBelow(at, root) : real(at);
  if (start === undefined) return [];
  const out: string[] = [];
  for (let dir = start; ; dir = dirname(dir)) {
    if (written || within(root, dir)) out.unshift(dir);
    if (isSame(root, dir) || dir === dirname(dir)) return out;
  }
}

export function worktreeReceiptPath(robinHome: string, tree: string): string {
  const key = hash("sha256", sameCase(tree), "hex");
  return join(robinHome, "worktrees", ".open", key);
}

function receiptSource(wtRoot: string, robinHome: string, worktrees: string): string | undefined {
  if (!within(worktrees, wtRoot) || isSame(worktrees, wtRoot)) return undefined;
  const rel = relative(worktrees, wtRoot);
  for (const candidate of new Set([join(robinHome, "worktrees", rel), wtRoot])) {
    const record = worktreeReceiptPath(robinHome, candidate);
    try {
      const info = lstatSync(record, { throwIfNoEntry: false });
      if (!info || !info.isFile() || info.nlink !== 1 || info.size > 16_384) continue;
      const saved: unknown = JSON.parse(readFileSync(record, "utf8"));
      if (!isObject(saved)) continue;
      if (typeof saved.checkout !== "string" || !isSame(saved.checkout, keyOf(candidate))) continue;
      if (typeof saved.source !== "string" || !saved.source) continue;
      return real(saved.source);
    } catch {
      continue;
    }
  }
  return undefined;
}

/** The worktree root and original project root when `cwd` lies inside a worktree RobinCLI made, or undefined. */
export function worktreeOf(cwd: string, robinHome = join(homedir(), ".robincode")): { root: string; source: string } | undefined {
  const worktrees = real(join(robinHome, "worktrees"));
  const root = folderOf(cwd);
  const direct = receiptSource(root, robinHome, worktrees);
  if (direct) return { root, source: direct };
  for (let dir = writtenBelow(cwd, worktrees); dir && !isSame(dir, worktrees) && dir !== dirname(dir); dir = dirname(dir)) {
    const source = isLink(dir) ? undefined : receiptSource(real(dir), robinHome, worktrees);
    if (source) return { root: real(dir), source };
  }
  return undefined;
}

/** Folder trails of the source project for `cwd` in a worktree, remapped to bases in the checkout. */
export function sourceTrails(cwd: string, { root: wtRoot, source }: { root: string; source: string }): { dir: string; base: string }[][] {
  const cwdReal = real(cwd);
  const cwdWritten = writtenBelow(cwd, wtRoot);
  const subs = new Set([within(wtRoot, cwdReal) ? relative(wtRoot, cwdReal) : undefined, cwdWritten === undefined ? undefined : relative(wtRoot, cwdWritten)].filter((s): s is string => s !== undefined));
  return [...subs].flatMap((sub) => {
    const at = join(source, sub);
    const remap = (dir: string) => join(wtRoot, relative(source, dir));
    const written = trail(source, at, true);
    const byReal = new Map(written.map((dir) => [sameCase(real(dir)), remap(dir)]));
    return [
      trail(source, at, false).map((dir) => ({ dir, base: byReal.get(sameCase(dir)) ?? remap(dir) })),
      written.map((dir) => ({ dir, base: remap(dir) })),
    ];
  });
}

/** The original project root when `cwd` lies inside a worktree RobinCLI made, or undefined. */
export const worktreeSource = (cwd: string, robinHome = join(homedir(), ".robincode")): string | undefined => worktreeOf(cwd, robinHome)?.source;

/** Whatever stands beside the rules in another program's file goes no further than this. Of its policies only what forbids a tool is a rule. */
function block(value: unknown): unknown {
  const { permission, permissions, policies, experimental } = object(value);
  const listed = [object(experimental).policies, policies].flatMap((each) => (Array.isArray(each) ? each : [])).flatMap((each: unknown) => forbids(each));
  return { ...(permission === undefined ? {} : { permission }), ...(permissions === undefined ? {} : { permissions }), ...(listed.length ? { policies: [{ permissions: listed }] } : {}) };
}
/** What one of OpenCode's policies forbids a tool, as rules. */
export function forbids(policy: unknown): { action: string; resource: string; effect: "deny" }[] {
  const { action, resource = "*", effect, permissions } = object(policy);
  const [, tool = "", pattern = "*"] = /^([^:]+)(?::(.*))?$/s.exec(String(resource)) ?? [];
  const own = action === "tool.use" && effect === "deny" ? [{ action: tool, resource: pattern, effect: "deny" as const }] : [];
  return [...own, ...(Array.isArray(permissions) ? permissions : []).flatMap((each: unknown) => {
    const rule = object(each);
    return rule.effect === "deny" && typeof rule.action === "string" ? [{ action: rule.action, resource: String(rule.resource ?? "*"), effect: "deny" as const }] : [];
  })];
}

const both = (dir: string) => ["opencode.json", "opencode.jsonc"].map((name) => join(dir, name));
const personal = (): Omit<RuleFile, "base">[] => [
  { file: ownFile(), isPerson: true, style: "ours", take: (value) => value },
  { file: join(claudeHome().dir, "settings.json"), of: "Claude Code", isPerson: true, style: "claude", take: (value) => object(value).permissions },
  ...both(join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")).map((file) => ({ file, of: "OpenCode", isPerson: true, style: "ours", take: block }) as const),
];
/** The person's own files with rules, whichever folder they are in. */
export const personalFiles = (): string[] => [...personal().map(({ file }) => file), earlierFile(), keptFile()];

const projectFiles = (dir: string, base: string, fromSource?: string): RuleFile[] => {
  const theirs = { of: "this project" as const, isPerson: false, ...(fromSource ? { fromSource } : {}) };
  return [
    { ...theirs, file: join(dir, ".robincode", "permissions.json"), style: "ours", base, take: (value) => value },
    ...["settings.json", "settings.local.json"].map((name): RuleFile => ({ ...theirs, file: join(dir, ".claude", name), style: "claude", base, take: (value) => object(value).permissions })),
    ...[...both(dir), ...both(join(dir, ".opencode"))].map((file): RuleFile => ({ ...theirs, file, style: "ours", base, take: block })),
  ];
};

/** The files that can have rules for this folder. The person's come first. */
export const filesFor = (cwd: string, wt?: ReturnType<typeof worktreeOf>): RuleFile[] => inOneGo(() => lookedUp(cwd, wt ?? worktreeOf(cwd)));
function lookedUp(cwd: string, wt: ReturnType<typeof worktreeOf>): RuleFile[] {
  const root = folderOf(cwd);
  const all: RuleFile[] = [
    ...personal().map((each) => ({ ...each, base: root })),
    ...folders(cwd).filter(trusted).flatMap((base) => projectFiles(base, base)),
  ];
  if (wt && !isSame(wt.source, wt.root)) {
    if (!within(wt.root, real(cwd))) {
      all.push(...trail(wt.root, cwd, true).filter((dir) => isThere(dir) && inside(wt.root, dir) && trusted(dir)).flatMap((dir) => projectFiles(real(dir), dir)));
    }
    const sourceDirs = new Map<string, [string, string]>();
    for (const { dir, base } of sourceTrails(cwd, wt).flat()) {
      if (!isThere(dir) || !inside(wt.source, dir) || !trusted(dir)) continue;
      const realDir = real(dir);
      sourceDirs.set(`${sameCase(realDir)}\0${sameCase(base)}`, [realDir, base]);
    }
    all.push(...[...sourceDirs.values()].flatMap(([dir, base]) => projectFiles(dir, base, wt.source)));
  }
  const seen = new Set<string>();
  return all.filter(({ file, base }, i) => {
    if (i > 0 && isSame(file, ownFile())) return false;
    const key = `${sameCase(real(file))}\0${sameCase(base)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** What the file on the disk says. */
function onDisk({ file, of, take }: Pick<RuleFile, "file" | "of" | "take">): Says {
  let text: string;
  try {
    text = readFileSync(file, "utf8").replace(/^\ufeff/, "");
  } catch (error) {
    return /^(ENOENT|ENOTDIR)$/.test((error as NodeJS.ErrnoException).code ?? "") ? "none" : "unreadable";
  }
  const read = readLoose(text);
  if (!read || !(isObject(read.value) || (of === undefined && (typeof read.value === "string" || Array.isArray(read.value))))) return "unreadable";
  return { value: take(read.value) ?? {}, ...(of === undefined ? { text } : {}) };
}
const markOf = (says: Says): string => (typeof says === "string" ? says : fingerprint(says.value));

/** A file whose text on the disk, known by its mark, doesn't count, and what holds in its place. `isAnswered`: the person has said so. */
type Earlier = { refused: string; says: Exclude<Says, "unreadable">; isAnswered?: true };
function earlier(): Record<string, Earlier> {
  try {
    return object(JSON.parse(readFileSync(earlierFile(), "utf8"))) as Record<string, Earlier>;
  } catch {
    return {};
  }
}
function remember(file: string, entry: Earlier | undefined): void {
  const { [file]: old, ...others } = earlier();
  if (!old && !entry) return;
  const next = `${JSON.stringify(entry ? { ...others, [file]: entry } : others, null, 2)}\n`;
  try {
    writeWhole(earlierFile(), next);
    if (earlierSeen !== undefined) earlierSeen = next;
  } catch {
    // This window still knows it.
  }
}

/** What each file said when a call of ours began, and the mark of the text that was last seen on the disk. Empty until a call runs. */
const watched = new Map<string, { says: Says; mark: string }>();
/** The exact text of `earlier-rules.json` as we last read or wrote it, null when it wasn't there, undefined while not watching. */
let earlierSeen: string | null | undefined;
/** What could be read last of each file. It keeps holding while somebody is in the middle of writing one. */
const lastGood = new Map<string, Says>();

function readEarlierRaw(): string | null | "unreadable" {
  try {
    return readFileSync(earlierFile(), "utf8");
  } catch (error) {
    return /^(ENOENT|ENOTDIR)$/.test((error as NodeJS.ErrnoException).code ?? "") ? null : "unreadable";
  }
}
function restoreEarlier(): void {
  if (earlierSeen === undefined || readEarlierRaw() === earlierSeen) return;
  try {
    if (earlierSeen === null) rmSync(earlierFile(), { recursive: true, force: true });
    else {
      if (statSync(earlierFile(), { throwIfNoEntry: false })?.isDirectory()) rmSync(earlierFile(), { recursive: true, force: true });
      writeWhole(earlierFile(), earlierSeen);
    }
  } catch {
    // Keep holding in memory.
  }
}

/** The writes behind Keep and Forget, in order, the scripts the person actually saw, and entries written by `Always`. */
type KeptState = { edges: [string, string][]; scripts: Record<string, string>; always?: Record<string, [string, string][]> };
const isPairs = (value: unknown): value is [string, string][] => Array.isArray(value) && value.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((item) => typeof item === "string"));
function readKept(): KeptState | undefined {
  try {
    const data: unknown = JSON.parse(readFileSync(keptFile(), "utf8"));
    if (!isObject(data)) return;
    const { edges = [], scripts = {}, always = {} } = data;
    if (!isPairs(edges) || !isObject(scripts) || !Object.values(scripts).every((item) => typeof item === "string")) return;
    if (!isObject(always) || !Object.values(always).every(isPairs)) return;
    return { edges, scripts: scripts as Record<string, string>, always: always as Record<string, [string, string][]> };
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { edges: [], scripts: {}, always: {} } : undefined;
  }
}
function writeKept({ edges, scripts, always }: KeptState): void {
  writeWhole(keptFile(), `${JSON.stringify({ edges, scripts, ...(always && Object.keys(always).length ? { always } : {}) }, null, 2)}\n`);
}
/** Only a continuous sequence ending in the latest write counts. A past choice may since have been forgotten. */
function isKeptTransition(from: string, to: string): boolean {
  if (from === to) return true;
  const edges = readKept()?.edges ?? [];
  for (let i = edges.length - 1; i >= 0; i--) {
    const [before, after] = edges[i]!;
    if (after !== to) break;
    if (before === from) return true;
    to = before;
  }
  return false;
}

const MANAGER = /^(npm|pnpm|yarn|bun)\s/i;
const folderKey = (dir: string) => sameCase(real(dir));
const underKey = (candidate: string, rootKey: string) => candidate === rootKey || candidate.startsWith(`${rootKey}${sep}`);
const scriptKey = (cwd: string, pattern: string) => `${folderKey(folderOf(cwd))}\0${pattern}`;
/** A different package in the same repository can have a script with the same name. */
export function scriptMark(pattern: string, at: string): string | undefined {
  if (!MANAGER.test(pattern)) return;
  const [manager = "", ...rest] = pattern.trim().replace(/\s+\*$/, "").split(/\s+/);
  const found = scriptsOf(at, manager.toLowerCase(), rest);
  if (!found.length) return;
  return fingerprint([sameCase(real(found[0]!.dir)), ...found.map(({ title, text }) => [title, text])]);
}
export type ScriptChange = { cwd: string; pattern: string; mark?: string };
export type AlwaysChange = { kind: "add" | "remove"; cwd: string; tool: string; pattern: string } | { kind: "clear"; folder: string };
function pruneKept(state: KeptState, folder: string): { next: KeptState; changed: boolean } {
  const key = folderKey(folder);
  const always = Object.fromEntries(Object.entries(state.always ?? {}).filter(([k]) => !underKey(k, key)));
  const scripts = Object.fromEntries(Object.entries(state.scripts).filter(([k]) => !underKey(k.split("\0", 1)[0] ?? "", key)));
  const changed = Object.keys(always).length !== Object.keys(state.always ?? {}).length || Object.keys(scripts).length !== Object.keys(state.scripts).length;
  return { next: { edges: state.edges, scripts, always }, changed };
}
/** Entries written by `Always` for `folder` (or below it). */
export function keptAlways(folder: string): [string, string][] {
  const key = folderKey(folder);
  return Object.entries(readKept()?.always ?? {}).filter(([each]) => underKey(each, key)).flatMap(([, list]) => list);
}
/** Clears recorded `Always` entries and script bindings for `folder` without rewriting `permissions.json`. */
export function clearKeptFor(folder: string): boolean {
  const state = readKept();
  if (!state) return false;
  const { next, changed } = pruneKept(state, folder);
  if (changed) writeKept(next);
  return changed;
}
/** A rule kept for a script stops answering if the script changes or disappears. */
export function scriptMatches(cwd: string, pattern: string, at = cwd): boolean {
  if (!MANAGER.test(pattern)) return true;
  const state = readKept();
  if (!state) return false;
  const saved = state.scripts[scriptKey(cwd, pattern)];
  return saved === undefined || saved === scriptMark(pattern, at);
}

/** What counts of a file. `isHeld`: it can't be read now, and this is what it said before. */
export function counted(kind: RuleFile, disk = onDisk(kind)): { says: Says; isHeld?: true } {
  const { file } = kind;
  const seen = watched.get(file);
  const mark = markOf(disk);
  if (disk !== "unreadable") {
    let says: Says = disk;
    if (seen) says = seen.mark === mark && typeof disk === "object" && seen.mark === markOf(seen.says) ? disk : seen.says;
    else {
      const held = earlier()[file];
      if (held) {
        // Put back to what it said before: the refusal is settled. Any other text stays refused until the person says yes.
        if (mark === markOf(held.says)) remember(file, undefined);
        else says = held.says;
      }
    }
    lastGood.set(file, says);
    return { says };
  }
  const good = lastGood.get(file);
  return good === undefined || good === "none" ? { says: disk } : { says: good, isHeld: true };
}

/** A call begins. From now on no file with rules loosens without a word, and `earlier-rules.json` stays ours. */
export function watch(cwd: string): void {
  if (earlierSeen === undefined) {
    const raw = readEarlierRaw();
    earlierSeen = raw === "unreadable" ? null : raw;
  }
  for (const kind of filesFor(cwd)) {
    if (watched.has(kind.file)) continue;
    const disk = onDisk(kind);
    watched.set(kind.file, { says: counted(kind, disk).says, mark: markOf(disk) });
  }
}
/** Whether this window has started watching rule files. */
export const isWatching = (): boolean => watched.size > 0;
/** Stops watching, for a fresh window in tests. */
export function unwatch(): void {
  watched.clear();
  earlierSeen = undefined;
}

/** Looks whether a file has changed since the call began. `isAgreed`: the person said yes to a change of this one. `isLooser`: whether the change opens something. */
export function lookAgain(cwd: string, isAgreed: (file: string) => boolean, isLooser: (kind: RuleFile, before: Says, after: Says) => boolean = () => true): void {
  restoreEarlier();
  for (const kind of filesFor(cwd)) {
    const seen = watched.get(kind.file);
    const disk = onDisk(kind);
    const mark = markOf(disk);
    if (!seen || disk === "unreadable" || mark === seen.mark) continue;
    // Somebody put it back, was let, wrote it through another window's keep/forget, or only made the rules stricter.
    const isOwnWrite = kind.of === undefined && isKeptTransition(markOf(seen.says), mark);
    if (mark === markOf(seen.says) || isAgreed(kind.file) || isOwnWrite || !isLooser(kind, seen.says, disk)) accept(kind.file, disk);
    else {
      watched.set(kind.file, { ...seen, mark });
      remember(kind.file, { refused: mark, says: seen.says === "unreadable" ? "none" : seen.says });
    }
  }
}
function accept(file: string, disk: Says): void {
  if (watched.has(file)) watched.set(file, { says: disk, mark: markOf(disk) });
  remember(file, undefined);
}

/** The files whose new rules wait for a word of the person. */
export function waiting(cwd: string): { kind: RuleFile; before: Says; after: Says }[] {
  const all = earlier();
  return filesFor(cwd).flatMap((kind) => {
    const held = all[kind.file];
    const after = held ? onDisk(kind) : undefined;
    if (!held || !after || after === "unreadable") return [];
    const mark = markOf(after);
    if (mark === markOf(held.says)) return [];
    return !held.isAnswered || mark !== held.refused ? [{ kind, before: held.says, after }] : [];
  });
}
/** The person's answer. The earlier rules go back into their own file, and another program's file stays as it is. */
export function answer(kind: RuleFile, doesCount: boolean): void {
  const held = earlier()[kind.file];
  if (!held) return;
  const disk = onDisk(kind);
  if (doesCount) accept(kind.file, disk);
  else if (kind.of === undefined) writeRules(held.says === "none" ? "{}\n" : (held.says.text ?? ""));
  else remember(kind.file, { ...held, refused: markOf(disk), isAnswered: true });
}

/** The text of the person's own file that counts, or undefined when it can't be read. */
export function ownText(): string | undefined {
  const kind: RuleFile = { ...personal()[0]!, base: "" };
  const disk = onDisk(kind);
  if (disk === "unreadable") return undefined;
  // Another window may have saved a rule between our question and our turn with the lock.
  const prior = watched.get(kind.file);
  if (prior && prior.mark !== markOf(disk) && isKeptTransition(markOf(prior.says), markOf(disk))) accept(kind.file, disk);
  const { says } = counted(kind, disk);
  return says === "none" ? "{}\n" : says === "unreadable" ? undefined : says.text;
}
/** Writes the person's own file. `isMarked`: written by `keep` or `forget`, so another window recognises it. */
export function writeRules(text: string, isMarked = false, script?: ScriptChange, alwaysChange?: AlwaysChange): void {
  const file = ownFile();
  const prev = isMarked ? markOf(onDisk({ file, take: (value) => value })) : undefined;
  let mark = "";
  try {
    mark = readFileSync(file, "utf8").startsWith("\ufeff") ? "\ufeff" : "";
  } catch {
    // Not there yet.
  }
  const next: Says = { value: readLoose(text)?.value ?? {}, text };
  const state = isMarked ? readKept() : undefined;
  if (isMarked && !state) throw new Error("I couldn't read the saved rules.");
  if (state && prev !== undefined) {
    const edges = prev === markOf(next) ? state.edges : [...state.edges, [prev, markOf(next)] as [string, string]].slice(-64);
    if (alwaysChange?.kind === "clear") writeKept({ ...pruneKept(state, alwaysChange.folder).next, edges });
    else {
      const scripts = { ...state.scripts };
      if (script) {
        const key = scriptKey(script.cwd, script.pattern);
        if (script.mark === undefined) delete scripts[key];
        else scripts[key] = script.mark;
      }
      const always: Record<string, [string, string][]> = { ...state.always };
      if (alwaysChange) {
        const key = folderKey(folderOf(alwaysChange.cwd));
        const list = (always[key] ?? []).filter(([t, p]) => !(t === alwaysChange.tool && p === alwaysChange.pattern));
        if (alwaysChange.kind === "add") list.push([alwaysChange.tool, alwaysChange.pattern]);
        if (list.length) always[key] = list;
        else delete always[key];
      }
      // Save the script binding first. A full disk must never turn a one-time choice into an unbound allow.
      writeKept({ edges, scripts, always });
    }
  }
  try {
    writeWhole(file, mark + text);
  } catch (error) {
    if (state) writeKept(state);
    throw error;
  }
  accept(file, next);
}

const LOCK_MS = 3000;
function abandoned(lock: string): boolean {
  const info = statSync(lock, { throwIfNoEntry: false });
  if (!info?.isFile() || Date.now() - info.mtimeMs <= LOCK_MS || info.size > 16) return false;
  const pid = Number(readFileSync(lock, "utf8"));
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}
/** One window at a time changes the file, so that no rule is written over by another one. */
export function alone(change: () => boolean, file = ownFile()): boolean {
  const lock = `${file}.lock`;
  try {
    mkdirSync(dirname(lock), { recursive: true });
  } catch {
    return false;
  }
  let held: number | undefined;
  for (const from = Date.now(); held === undefined; ) {
    try {
      held = openSync(lock, "wx");
    } catch (error) {
      // A busy window can take longer than the timeout. It must not lose the lock.
      if (Date.now() - from > 2 * LOCK_MS || !/^(EEXIST|EPERM|EACCES|EBUSY)$/.test((error as NodeJS.ErrnoException).code ?? "")) return false;
      try {
        if (abandoned(lock)) rmSync(lock, { force: true });
      } catch {
        // The other window can be releasing the lock at this moment.
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
  try {
    try {
      writeFileSync(held, String(process.pid));
    } catch {
      return false;
    }
    return change();
  } finally {
    closeSync(held);
    try {
      rmSync(lock, { force: true });
    } catch {
      // A later writer can clear the stale lock.
    }
  }
}
