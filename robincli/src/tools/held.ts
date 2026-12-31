/**
 * What files held before a shell command, so that undo can bring back what the command changed. Claude and GPT change files
 * with sed, perl or a short script as readily as with a tool, and nearly always the command names the files, a folder or a
 * pattern. Those are read before it runs. Files that the chat has met before are looked at too, which is a stat for each:
 * their content was read ahead, while the model was thinking.
 *
 * What a command deletes is read as the guard sees it go (bash.ts), so nobody is asked about a delete that undo takes back.
 *
 * Not held: what lies in node_modules, in .git or in what a build makes, unless the command names the file itself, files
 * over 5 MB, folders with more than 500 files where the command only changes something, more than 5,000 files or 200 MB
 * where it deletes them, and whatever nobody has named. What went without a copy is noted with its number (`Missed`), so
 * that nobody is told that all is as it was.
 *
 * Only a file that the command itself names as the one it writes counts as the command's work, and undo takes that back at
 * once. What merely lies in a folder, comes out of another program or changed late may be the person's, and they are asked.
 * So they are where the file says that it was somebody else: after a copy it doesn't hold what the other file held, Git has
 * it otherwise, or it changed more often than the command writes it. What may never have run, behind `||`, in an `if` or
 * behind a test, only counts when the file holds what it writes.
 */
import { lstatSync, readFileSync, readlinkSync, type Stats, statSync } from "node:fs";
import { lstat, open, readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { forEachChild, parse, type SyntaxNode } from "unbash";
import type { Wiped, Written } from "./bash.ts";
import { look as report, onlyReads, projectRoot, type Ran, type Shell } from "./commands.ts";
import { sideBySide } from "./gate.ts";
import { statusOf } from "./git.ts";
import { farPath, namedHosts } from "./hosts.ts";
import { digest, type Kept, missingFolder } from "./journal.ts";
import { type Found as Finds, found, isWide, lying } from "./links.ts";
import { canBeMade, means } from "./loss.ts";
import { farOf, isLink, look as lookHere, memo, real, within } from "./paths.ts";
import { written } from "./places.ts";

const LARGEST = 5 * 1024 * 1024;
const MOST_BYTES = 50 * 1024 * 1024;
/**
 * What one command may delete and undo is still sure to have. To read 5,000 small files takes a busy disk about a second,
 * which is what the guard has for its question (loss.ts) and what the delete itself takes. The journal holds 500 MB
 * (journal.ts), and older chats need room there.
 */
const MOST_DELETED = 5000;
const MOST_AT_ONCE = 200 * 1024 * 1024;
/** So many files are counted by their names, to say how many went, and so many names are gone through for that. */
const MOST_COUNTED = 20_000;
const MOST_NAMES = 100_000;
/** Files that are looked at around every command that may write. */
const MOST_KNOWN = 200;
/** Files of one folder, when the command says that it changes files, and when it doesn't. */
const MOST_IN_FOLDER = [500, 200] as const;
/** Files read while a command waits, when it doesn't say that it changes files. The others are read ahead for the next time. */
const FEW = 10;
/** Of so many files each is named. */
const FEW_NAMED = 5;
/** A command that changes the file it names does so at once. What changes later may be the person's work. */
const SOON_MS = 3000;
/** And in one go. After a pause like this it may be somebody else, and so it may where nobody looked for as long. */
const PAUSE_MS = 500;
/** So long Git may think about whether it has a file as it stands. */
const GIT_MS = 1000;
/** The clock of a disk is not finer than this. */
const TICK_MS = 100;

const NEVER = /[\\/](node_modules|\.git)([\\/]|$)/i;
const MADE = new Set(["node_modules", ".git", "dist", "build", "out", "target", "coverage", ".next", ".nuxt", ".cache", ".venv", "venv", "__pycache__", "vendor"]);

/** What says in a command, or in a script it runs, that it changes files. */
const SAYS = new RegExp(
  [
    String.raw`\b(sed|perl|ruby)\b[^|;&\n]*\s(-[a-zA-Z]*i|--in-place)`,
    String.raw`\b(awk|gawk)\b[^|;&\n]*\binplace\b`,
    String.raw`writeFile|appendFile|createWriteStream|copyFile|rename(Sync)?\(|unlink|rmSync|File\.write|write_text|write_bytes|shutil\.|os\.(remove|rename|replace)\(`,
    String.raw`\bopen\([^)\n]*,\s*(mode\s*=\s*)?["'][rbt]*[wax+]`,
    String.raw`\s(--write|--fix|-w)\b`,
    String.raw`\b(Set-Content|Add-Content|Out-File|Copy-Item|Move-Item|Remove-Item|Rename-Item|New-Item)\b`,
    String.raw`(^|[\s;&|(])(rm|mv|cp|tee|patch|truncate|dos2unix|unix2dos|install|ln|rsync|unzip|tar)\s`,
    String.raw`\bgit\b[^|;&\n]*\s(checkout|restore|reset|stash|apply|am|merge|rebase|pull|switch|revert|cherry-pick|rm|mv|clean)\b`,
    String.raw`(^|[^=<>-])>{1,2}(?![>&=]|\s*\d+\b)`,
  ].join("|"),
  "m",
);
/** Output that goes nowhere, or into the other output. */
const NOWHERE = /[\d&]?>{1,2}\s*(\/dev\/null|&\d|NUL\b|\$null)/gi;
/** Commands of Git that go to another state of the whole project. Git is the way back from those. */
const MOVES = /^(checkout|switch|merge|rebase|pull|reset|stash|cherry-pick|revert|am|bisect)$/;
/** Those that change files of which Git may know nothing. */
const CHANGES = /^(apply|restore|rm|mv|clean)$/;
const SCRIPT = /\b(?:python3?|py|node|bun|tsx|bash|sh|perl|ruby|pwsh|powershell)(?:\.exe)?\s+(?:-\w+\s+)*["']?([\w@.~:/\\-]+\.(?:py|[cm]?js|ts|sh|bash|pl|rb|ps1))\b/g;

/**
 * What undo can't take back: a file, a whole folder, or `count` files of a folder. `lost`: nobody has a copy of it. `spare`:
 * it can be made again, or only lies elsewhere now. `new`: it wasn't there before, and it stays.
 */
export type Missed = { path: string; count?: number; isMore?: true; kind: "lost" | "spare" | "new" };
/**
 * `sure`: the command named this file itself as the one it writes. The others only changed while it ran, by whomever.
 * `isBlind`: it has changed what a pattern finds, and that was more than anybody could look at.
 */
export type Found = { sure: Kept[]; unsure: Kept[]; missed: Missed[]; isBlind?: true };
type Copy = { stamp: string; data: Buffer; mode: number; owner: { uid: number; gid: number } };

/** Whether a command says that it changes files, other than by what a program does behind its name. */
export const saysItWrites = (text: string): boolean => SAYS.test(text.replace(NOWHERE, " "));

/** Programs that run nothing of what stands in a file. */
const HARMLESS = new Set("cat tee echo printf mkdir cd ls chmod touch head tail wc grep sed sort uniq cut tr diff cmp stat rm mv cp ln test [ true false : pwd set export git".split(" "));
/**
 * A command without the texts that it only writes down, in here-documents for cat and tee. They name nothing that it changes.
 * Where another program starts in the same line, that may run what was written, and then every word counts.
 */
export function withoutTexts(command: string): string {
  if (!command.includes("<<")) return command;
  const bodies: { pos: number; end: number }[] = [];
  let isHarmless = true;
  const go = (node: SyntaxNode): void => {
    if (node.type === "Command" && node.name) {
      isHarmless &&= HARMLESS.has(node.name.value);
      if (/^(cat|tee)$/.test(node.name.value)) for (const each of node.redirects) if (each.type === "HereDoc") bodies.push(each.body);
    }
    forEachChild(node, go);
  };
  try {
    const script = parse(command);
    if (script.errors?.length) return command;
    go(script);
  } catch {
    return command;
  }
  return isHarmless ? bodies.sort((a, b) => b.pos - a.pos).reduce((text, { pos, end }) => text.slice(0, pos) + text.slice(end), command) : command;
}

/** The part of a command up to the end of its first program that takes its time. Whether the rest is ever reached nobody knows. */
function untilSlow(command: string): string {
  const isSlow = (node: SyntaxNode): boolean => {
    let found = node.type === "Command" && node.name !== undefined && !isQuick(node.name.value) && !(node.name.value === "git" && !/^git\s+(clone|commit|fetch|pull|push|submodule)\b/.test(command.slice(node.pos, node.end)));
    forEachChild(node, (child) => void (found ||= isSlow(child)));
    return found;
  };
  const endOf = (node: SyntaxNode): number => {
    let end = node.end;
    forEachChild(node, (child) => void (end = Math.max(end, endOf(child))));
    return end;
  };
  const go = (node: SyntaxNode): number | undefined => {
    if (!/^(?:Script|Statement|AndOr)$/.test(node.type)) return isSlow(node) ? endOf(node) : undefined;
    let end: number | undefined;
    forEachChild(node, (child) => void (end ??= go(child)));
    return end;
  };
  try {
    return command.slice(0, go(parse(command)));
  } catch {
    return command;
  }
}

/** What a command writes word for word: what `echo` and `printf` say, and the texts of here-documents. */
function textsIn(command: string): Buffer[] {
  const texts: string[] = [];
  const go = (node: SyntaxNode): void => {
    if (node.type === "Command" && /^(echo|printf)$/.test(node.name?.value ?? "")) {
      const words = node.args.map((word) => (word.type === "Word" && (word.parts ?? []).every((part) => part.type === "Literal" || part.type === "SingleQuoted" || (part.type === "DoubleQuoted" && part.parts.every(({ type }) => type === "Literal"))) ? word.value : undefined));
      const flags = node.name!.value === "echo" ? words.slice(0, Math.max(0, words.findIndex((word) => !/^-[neE]+$/.test(word ?? "")))).join("") : "";
      const [form = "", ...rest] = flags ? words.slice(flags.split("-").length - 1) : words;
      const spelled = (text: string) => text.replace(/\\([nrt\\])/g, (_, sign: string) => ({ n: "\n", r: "\r", t: "\t" })[sign] ?? "\\");
      if (words.includes(undefined)) return;
      if (node.name!.value === "echo") texts.push((flags.includes("e") ? spelled : String)([form, ...rest].join(" ")) + (flags.includes("n") ? "" : "\n"));
      else if (/^[^%]*(%s[^%]*)?$/.test(form)) texts.push((form.includes("%s") ? (rest.length ? rest : [""]) : [""]).map((word) => spelled(form).replace("%s", () => word!)).join(""));
    }
    if (node.type === "HereDoc") texts.push(node.body.text);
    forEachChild(node, go);
  };
  try {
    go(parse(command));
  } catch {
    // Then nothing is known word for word.
  }
  return texts.map((text) => Buffer.from(text));
}
/** Whether a file holds only what these texts say, one behind the other, alone or behind what it held before. */
function isSaid(texts: Buffer[], was: Buffer | undefined, now: Buffer): boolean {
  const begins = (all: Buffer, text: Buffer) => all.subarray(0, text.length).equals(text);
  let rest = was && begins(now, was) ? now.subarray(was.length) : now;
  const all = rest.length;
  for (const text of texts) if (begins(rest, text)) rest = rest.subarray(text.length);
  return all > 0 && !rest.length;
}

/** Whether a program is done at once, as one is that only tells a name or the time. Git isn't, when it goes to another computer. */
const isQuick = (name: string) => (HARMLESS.has(name) && name !== "git") || /^(exit|awk|jq|date|basename|dirname|realpath|readlink|mktemp|id|whoami|hostname|uname|nproc|seq)$|^(get|select|write|out|sort|format|measure|where|foreach|convert\w*)-\w+$/i.test(name);
/**
 * The files that a command prints into until it ends, by their whole path: another of the same name is another file. When something longer follows, as in `cat > a.js <<EOF`
 * and then the tests, the file is written long before that, and whoever saves it meanwhile is somebody else.
 */
function printedLast(command: string, cwd: string): Set<string> {
  const names = new Set<string>();
  const { bases } = meant(command, cwd);
  const isLong = (node: SyntaxNode): boolean => {
    let found = node.type === "Command" && node.name !== undefined && !isQuick(node.name.value);
    forEachChild(node, (child) => void (found ||= isLong(child)));
    return found;
  };
  const go = (node: SyntaxNode, isLast: boolean): void => {
    if (isLast && (node.type === "Command" || node.type === "Redirected")) for (const each of node.redirects) if (each.type === "Redirect" && each.target) for (const base of bases) names.add(plain(itself(at(each.target.text.replace(/["']/g, ""), base))));
    const isAtOnce = node.type === "Command" || node.type === "Pipeline" || node.type === "Redirected";
    const parts: { part: SyntaxNode; isSlow: boolean; goesOn: boolean }[] = [];
    forEachChild(node, (part) => {
      const isSlow = isLong(part);
      parts.push({ part, isSlow, goesOn: isSlow && part.type === "Statement" && part.background === true });
    });
    // What runs in the background goes on to the end, and then nothing beside it is the last.
    for (const [i, { part, goesOn }] of parts.entries()) go(part, isLast && (isAtOnce || goesOn || !parts.some((other, j) => (j > i ? other.isSlow : j < i && other.goesOn))));
  };
  try {
    const script = parse(command);
    // What can't be read, such as much of PowerShell, prints into nothing for certain.
    if (!script.errors?.length) go(script, true);
  } catch {
    // The same.
  }
  return names;
}

/** What a path leads to, wherever that is. Before the guard has let a command through, `lookHere` does it, which goes to no other computer. */
const look = (path: string) => {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch {
    // Such as a name that is no name on this system.
    return undefined;
  }
};
/** A link by itself, not what it leads to. */
function linkAt(path: string): { path: string; to: string; isFolder: boolean } | undefined {
  try {
    return lstatSync(path).isSymbolicLink() ? { path, to: readlinkSync(path), isFolder: look(path)?.isDirectory() ?? false } : undefined;
  } catch {
    return undefined;
  }
}
/** One name for each file that is there, however a command gets to it. */
const itself = (path: string) => (lookHere(path) ? lying(path) : path);
/** Outside Linux, names that differ only in case are the same folder. */
const plain = (path: string) => (process.platform === "linux" ? path : path.toLowerCase());
/** What stays the same of a file that only moves to another folder. */
const luggage = (path: string, { mtimeMs, size }: Stats) => `${basename(path)} ${mtimeMs} ${size}`;
const copyOf = (data: Buffer, seen: Stats): Copy => ({ stamp: stampOf(seen), data, mode: seen.mode & 0o777, owner: { uid: seen.uid, gid: seen.gid } });
/** By the clock of the disk. A program can give a file any other time, but not this one. */
const changedAt = ({ mtimeMs, ctimeMs }: Stats) => Math.max(mtimeMs, ctimeMs);
const stampOf = ({ mtimeMs, ctimeMs, size }: { mtimeMs: number; ctimeMs: number; size: number }) => `${mtimeMs} ${ctimeMs} ${size}`;

/** `made`: folders that were left out, because they can be made again. `isAll`: false when there are more files than were asked for. */
type Below = { files: string[]; made: string[]; isAll: boolean };
export const isBuilt = (path: string): boolean => MADE.has(basename(path));
/** The files below a folder. `isMade` says which folders are left out. */
export async function below(folder: string, most: number, isMeant: (path: string) => boolean = () => true, isMade = isBuilt, withLinks = false): Promise<Below> {
  const [files, made]: [string[], string[]] = [[], []];
  let looked = 0;
  for (let open = [folder]; open.length; ) {
    const read = await sideBySide(open, (dir) => (looked > MOST_NAMES ? Promise.resolve([]) : readdir(dir, { withFileTypes: true }).then((entries) => ((looked += entries.length), entries), () => [])));
    const next: string[] = [];
    for (const [i, entries] of read.entries()) {
      for (const entry of entries) {
        const path = join(open[i]!, entry.name);
        if (entry.isDirectory()) (isMade(path) ? made : next).push(path);
        else if ((entry.isFile() || (withLinks && entry.isSymbolicLink())) && isMeant(path)) files.push(path);
      }
    }
    if (files.length > most || looked > MOST_NAMES) return { files: files.slice(0, most), made, isAll: false };
    open = next;
  }
  return { files, made, isAll: true };
}

/** Whether Git goes to another state. A new branch where one stands and a look at a list change no file, and with a path it is about that one. */
function moves({ name, args: [verb = "", ...words], at: folder }: Ran, cwd: string): boolean {
  if (name !== "git" || !MOVES.test(verb)) return false;
  const rest = words.filter((word) => !word.startsWith("-"));
  if (words.some((word) => /^(-[bBcC]|--(create|force-create|orphan))$/.test(word))) return rest.length > 1;
  if (verb === "checkout") return !rest.some((word) => lookHere(at(word, folder ?? cwd)));
  return !(/^(stash|bisect)$/.test(verb) && /^(list|show|log)$/.test(rest[0] ?? ""));
}
/** Those of the files that Git has as they stand now. None, where it can't be asked. `isPicked`: it does too when that isn't the last commit, but what was picked for the next. */
async function inGit(root: string, paths: string[], isPicked = false, ms?: number): Promise<Set<string>> {
  const names = new Map(paths.filter((path) => within(root, path)).map((path) => [relative(root, path).replaceAll("\\", "/"), path]));
  const others = names.size ? await statusOf(root, ["--ignored", "--untracked-files=all", "--", ...[...names.keys()].map((name) => `:(literal)${name}`)], ms) : [];
  for (const { name, letters } of others ?? []) if (!isPicked || letters[1] !== " ") for (const each of names.keys()) if (each === name || (name.endsWith("/") && each.startsWith(name))) names.delete(each);
  return new Set(others ? names.values() : []);
}

/** Many files as a folder with their number, and a few by their names. `cut`: folders that have more than were counted. */
export function gathered(paths: Iterable<string>, root: string, kind: Missed["kind"], cut: readonly string[] = []): Missed[] {
  const groups = new Map<string, string[]>();
  for (const path of new Set(paths)) {
    const first = /^[^\\/]+(?=[\\/])/.exec(relative(root, path))?.[0] ?? "";
    if (!groups.has(first)) groups.set(first, []);
    groups.get(first)!.push(path);
  }
  return [...groups.values()].flatMap((all): Missed[] => {
    if (all.length <= FEW_NAMED) return all.map((path) => ({ path, kind }));
    let folder = dirname(all[0]!);
    for (const path of all) while (!path.startsWith(folder.endsWith(sep) ? folder : folder + sep)) folder = dirname(folder);
    const isMore = cut.some((path) => within(folder, path) || within(path, folder));
    return [{ path: folder, count: all.length, ...(isMore ? { isMore } : {}), kind }];
  });
}

/** Every full path that the words of a command can mean. Most of them are none, and a stat tells. */
function meant(text: string, cwd: string): { paths: Set<string>; globs: Set<string>; bases: Set<string> } {
  const bases = [cwd];
  for (const [, a, b, c] of text.matchAll(/\b(?:cd|pushd|-C|--prefix)\s+(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|"']+))/g)) bases.push(at(a ?? b ?? c!, bases.at(-1)!));
  const words = new Set(text.split(/[\s"'`()<>|;&=,[\]{}]+/).filter((word) => word && !word.startsWith("-") && !/[$*?]|^\.\.?\/?$|^\/\w?$|:\/\/|^[\\/]{2}/.test(word)));
  for (const [, a, b, c] of text.matchAll(/"([^"\n]{1,200})"|'([^'\n]{1,200})'|`([^`\n]{1,200})`/g)) if (/[^\s] [^\s]/.test(a ?? b ?? c!) && !/[$*?;|<>]/.test(a ?? b ?? c!)) words.add(a ?? b ?? c!);
  if (/(^|\s)\.\/?(\s|$)|\bxargs\b|-exec\b/.test(text)) words.add(".");
  const globs = new Set([...text.matchAll(/(?:^|[\s"'=])([\w@.~:/\\-]*[*?{][\w@.~:/\\*?{},-]*)(?=$|[\s"';)])/g)].map(([, glob]) => glob!));
  const unique = [...new Set(bases)].slice(0, 4);
  return {
    paths: new Set([...words].slice(0, 300).flatMap((word) => unique.map((base) => at(word, base)))),
    globs: new Set([...globs].slice(0, 20).flatMap((glob) => unique.map((base) => at(glob, base)))),
    bases: new Set(unique),
  };
}
/** A path as a shell reads it. On Windows, Git's Bash has the temporary folder under /tmp. */
function at(word: string, base: string): string {
  if (process.platform === "win32" && word.startsWith("/tmp/")) return join(tmpdir(), word.slice(5));
  try {
    return written(word, base);
  } catch {
    return resolve(base, word);
  }
}
/** So many patterns one with braces stands for. */
const MOST_SPELLED = 40;
/** What a pattern finds, `{a,b}` in it too. What is made is left out, and not where the whole project lies in a folder that is called so. */
function matches(glob: string, root: string): Finds {
  let all = [glob];
  for (let braces; (braces = /\{([^{}]*,[^{}]*)\}/.exec(all[0]!)) && all.length < MOST_SPELLED; ) all = all.flatMap((each) => braces![1]!.split(",").map((part) => each.replace(braces![0], () => part)));
  const each = all.map((pattern) => found(pattern, root, (name) => MADE.has(name)));
  return { paths: each.flatMap(({ paths }) => paths), isAll: each.every(({ isAll }) => isAll) };
}

/**
 * What the words of a command name: files, those of folders and patterns too, and paths where nothing is yet. Of a folder
 * with more than `most` files only their names are noted, and only when `isCounting`. `isAll`: false where a pattern can
 * mean more than was found in time.
 */
async function named(text: string, cwd: string, root: string, most: number, isCounting: boolean, mayLook: (path: string) => boolean): Promise<{ files: Set<string>; folders: Map<string, Below>; absent: string[]; isAll: boolean }> {
  const files = new Set<string>();
  const folders = new Map<string, Below>();
  const absent: string[] = [];
  const { paths, globs, bases } = meant(text, cwd);
  for (const typed of paths) {
    if (NEVER.test(typed) || !mayLook(typed)) continue;
    const path = itself(typed);
    const found = look(path);
    if (found?.isFile()) files.add(path);
    else if (found?.isDirectory()) {
      if (isWide(path, root)) continue;
      // Where a command only works in a folder, Git knows more, and nobody misses what can be made again.
      const isCounted = isCounting && !bases.has(typed) && !isLeftOut(path);
      // Its files by where they really lie, so that each has one name.
      const inside = await below(real(path), isCounted ? MOST_COUNTED : most);
      if (inside.files.length <= most && inside.isAll) for (const file of inside.files) files.add(file);
      else if (!isCounted) continue;
      folders.set(path, inside);
    } else if (!found && /^[\w@.~:/\\ -]+$/.test(path)) absent.push(path);
  }
  const finds = [...globs].map((glob) => matches(glob, root));
  const folderOf = memo(real);
  const isFar = memo((folder) => farOf(folder) !== undefined);
  for (const { paths } of finds) {
    for (const found of paths.slice(0, most)) {
      const path = join(folderOf(dirname(found)), basename(found));
      if (!NEVER.test(path) && !isFar(dirname(path)) && (isLink(path) ? lookHere(path) : look(path))?.isFile()) files.add(path);
    }
  }
  return { files, folders, absent, isAll: finds.every(({ isAll }) => isAll) };
}

/** Folders below another one that are never kept with it. */
const isLeftOut = (path: string) => NEVER.test(path) || canBeMade(path, true);
/** What a command takes from its place. `files`: as many as undo keeps. `over`: where there are more. `made`: folders nobody keeps. `cut`: see `gathered`. */
type Gone = { files: Set<string>; over: Set<string>; made: Set<string>; cut: string[] };
async function taken(wiped: readonly Wiped[], root: string): Promise<Gone> {
  const gone: Gone = { files: new Set(), over: new Set(), made: new Set(), cut: [] };
  const folderOf = memo(real);
  const isFar = memo((folder) => farOf(folder) !== undefined);
  for (const each of wiped) {
    const isMeant = means(each);
    const own: string[] = [];
    let isAll = true;
    const all = !/[*?]/.test(each.path) ? { paths: [each.path], isAll } : each.path.includes("**") ? matches(each.path, root) : found(each.path, root);
    if (!all.isAll) (isAll = false), gone.cut.push(each.path.replace(/[\\/]*[^\\/]*[*?].*$/s, ""));
    // What a star finds has its name from the folder already, and of 5,000 files that saves half a second.
    for (const path of all.paths.map(/[*?]/.test(basename(each.path)) ? (path) => join(folderOf(dirname(path)), basename(path)) : itself)) {
      if (isFar(dirname(path))) continue;
      const isALink = isLink(path);
      const seen = isALink ? lookHere(path) : look(path);
      if (NEVER.test(path)) seen && gone.made.add(path);
      else if (isALink || seen?.isFile()) isMeant(path) && own.push(path);
      else if (seen?.isDirectory() && each.deep) {
        const isMade = canBeMade(path, true);
        const inside = await below(path, isMade ? MOST_IN_FOLDER[0] : MOST_COUNTED, isMeant, isLeftOut, true);
        for (const folder of inside.made) gone.made.add(folder);
        if (isMade && !inside.isAll) gone.made.add(path);
        else for (const file of inside.files) own.push(file);
        if (!isMade && !inside.isAll) (isAll = false), gone.cut.push(path);
      }
    }
    // All of it comes back or none. Half a folder helps nobody.
    const isKept = isAll && new Set([...gone.files, ...own]).size <= MOST_DELETED;
    for (const path of own) (isKept ? gone.files : gone.over).add(path);
  }
  for (const path of gone.files) gone.over.delete(path);
  return gone;
}
/** Those of the files that are small enough and for which there is room, with what the disk says of them. `ask`: with `lstat` nobody goes behind a link. */
async function roomFor(paths: Iterable<string>, ask: (path: string) => Promise<Stats> = stat): Promise<{ path: string; seen: Stats }[]> {
  const all = await sideBySide([...paths], async (path) => ({ path, seen: await ask(path).catch(() => undefined) }));
  let room = MOST_AT_ONCE;
  return all.flatMap(({ path, seen }) => {
    if (!seen?.isFile() || seen.size > LARGEST || seen.size > room) return [];
    room -= seen.size;
    return [{ path, seen }];
  });
}
/** Whether a copy of it can be made. A file without read rights, or one that another program has locked, can still be deleted. */
async function opens(path: string): Promise<boolean> {
  try {
    const file = await open(path, "r");
    try {
      // Windows locks a part of a file, and says so only to whoever reads it.
      await file.read(Buffer.alloc(1), 0, 1, 0);
      return true;
    } finally {
      await file.close();
    }
  } catch {
    return false;
  }
}
/** The files that /undo brings back when this command deletes them. */
export async function holds(command: string, cwd: string, shell: Shell = "bash"): Promise<Set<string>> {
  const root = projectRoot(cwd);
  const { files } = await taken(report(command, cwd, root, shell).wiped, root);
  const kept = await sideBySide(await roomFor(files, lstat), async ({ path }) => ((await opens(path)) ? [path] : []));
  return new Set(kept.flat());
}

/**
 * How the files that a command names change while it begins, over all the looks at it. That a change is the command's own
 * is only certain when it came soon and in one go, no more often than the command writes, and somebody was looking.
 * Whenever this comes too late, because the computer is busy, it isn't, and the person is asked.
 */
export class Beginning {
  /** What is already counted of the same command, whose looks overlap. */
  readonly told = new Set<string>();
  /** What the first look has read of the files that the command deletes. Nobody was asked about those, so they come back also when it is slow. */
  readonly copies = new Map<string, Copy>();
  /** When it began. */
  at = 0;
  private readonly files = new Map<string, { stamp: string; text: string; seen: number; changed?: number; times: number; isOne: boolean }>();
  private timer: NodeJS.Timeout | undefined;

  start(paths: Iterable<string>): void {
    this.at ||= Date.now();
    for (const path of paths) if (!this.files.has(path)) this.files.set(path, { stamp: "", text: "", seen: Infinity, times: 0, isOne: true });
    this.look();
    this.next();
  }
  private next(): void {
    this.stop();
    const from = Date.now();
    if (!this.files.size || from > this.at + SOON_MS) return;
    this.look();
    // So many files that a look takes long leave the rest of the program its time.
    this.timer = setTimeout(() => this.next(), Math.max(TICK_MS, 4 * (Date.now() - from))).unref();
  }
  stop(): void {
    clearTimeout(this.timer);
  }
  look(): void {
    for (const [path, file] of this.files) {
      const now = Date.now();
      const found = look(path);
      const stamp = found ? stampOf(found) : "none";
      const changed = found && changedAt(found);
      // One that is empty or away for a moment is only on its way, and a time that is set afterwards changes no text.
      const text = found?.size ? `${found.mtimeMs} ${found.size}` : file.text;
      if (file.seen !== Infinity && text !== file.text) file.times++;
      file.text = text;
      if (file.seen !== Infinity && stamp !== file.stamp) {
        if (now - file.seen > PAUSE_MS || (file.changed !== undefined && changed !== undefined && changed - file.changed > PAUSE_MS)) file.isOne = false;
        file.changed = changed;
      }
      Object.assign(file, { stamp, seen: now });
    }
  }
  /** `most`: as often as the command writes it. */
  isOne(path: string, now: Stats, most = Infinity): boolean {
    const changed = changedAt(now);
    const file = this.files.get(path);
    return file?.isOne === true && file.times <= most && changed >= this.at - TICK_MS && changed <= this.at + SOON_MS;
  }
}

export class Held {
  private readonly copies = new Map<string, Copy>();
  private bytes = 0;
  /** Files the chat has met, the newest last. */
  private readonly known = new Set<string>();
  private reading: Promise<void> | undefined;
  /** Files and folders that commands of this chat named and that came while they ran, and when each command ran. */
  private readonly made = new Set<string>();
  private spans: { from: number; to: number }[] = [];
  /** How long Git may think about one command. */
  private readonly patience: number;

  constructor(patience = GIT_MS) {
    this.patience = patience;
  }

  /** Whether a command of this chat made this file, and nobody has touched it since. */
  async isOwn(path: string): Promise<boolean> {
    let isInside = this.made.has(path);
    for (let dir = dirname(path); this.made.size && !isInside && dir !== dirname(dir); dir = dirname(dir)) isInside = this.made.has(dir);
    const found = isInside ? await lstat(path).catch(() => undefined) : undefined;
    const isTheirs = (time: number) => this.spans.some(({ from, to }) => time >= from - TICK_MS && time <= to + TICK_MS);
    return found !== undefined && isTheirs(found.birthtimeMs) && isTheirs(found.ctimeMs);
  }
  /** Another chat begins. */
  forget(): void {
    this.made.clear();
    this.spans = [];
  }

  /** The chat has come across these files. They are read ahead, and nobody has to wait for it. */
  meet(paths: Iterable<string>): Promise<void> {
    for (const path of paths) {
      if (NEVER.test(path)) continue;
      this.known.delete(path);
      this.known.add(path);
    }
    for (const path of this.known) {
      if (this.known.size <= MOST_KNOWN) break;
      this.known.delete(path);
      this.drop(path);
    }
    return (this.reading ??= this.readAhead().finally(() => (this.reading = undefined)));
  }

  private async readAhead(): Promise<void> {
    // The call this comes from goes on first.
    await new Promise((done) => setImmediate(done));
    // There is room for the newest of them. Older copies go, and no file is read that would only push another out again.
    let room = MOST_BYTES;
    const wanted = new Map<string, Stats | undefined>();
    for (const path of [...this.known].reverse()) {
      const held = this.copies.get(path);
      const seen = held ? undefined : await stat(path).catch(() => undefined);
      const size = held ? held.data.length : seen?.isFile() && seen.size <= LARGEST ? seen.size : undefined;
      if (size === undefined || size > room) continue;
      room -= size;
      wanted.set(path, seen);
    }
    for (const path of this.copies.keys()) if (this.known.has(path) && !wanted.has(path)) this.drop(path);
    for (const [path, seen] of wanted) if (seen) await this.copy(path, seen);
  }
  /** Reads a file while others are read too. Undefined when it can't be read, or changed meanwhile. */
  private async copy(path: string, seen: Stats): Promise<Copy | undefined> {
    const known = this.copies.get(path);
    if (known?.stamp === stampOf(seen)) return known;
    const data = await readFile(path).catch(() => undefined);
    const after = data && (await stat(path).catch(() => undefined));
    if (!after || stampOf(after) !== stampOf(seen)) return undefined;
    const copy = copyOf(data, after);
    this.keep(path, copy);
    return copy;
  }

  private drop(path: string): void {
    this.bytes -= this.copies.get(path)?.data.length ?? 0;
    this.copies.delete(path);
  }
  private keep(path: string, copy: Copy): boolean {
    this.drop(path);
    if (copy.data.length > MOST_BYTES) return false;
    // The oldest copies make room. The file that was read last is the one most likely to be changed next.
    for (const [old] of this.copies) {
      if (this.bytes + copy.data.length <= MOST_BYTES) break;
      this.drop(old);
    }
    this.copies.set(path, copy);
    this.bytes += copy.data.length;
    return true;
  }
  private read(path: string): Copy | undefined {
    try {
      const seen = statSync(path);
      const copy = copyOf(readFileSync(path), seen);
      this.keep(path, copy);
      return copy;
    } catch {
      return undefined;
    }
  }

  /**
   * Call it before a command runs, and what it returns when the command has ended. `isLong`: it goes on in the background
   * while others work, so only the files it names itself are its own. `beginning`: one for all looks at the same command.
   */
  async watch(command: string, cwd: string, shell: Shell = "bash", isLong = false, beginning = new Beginning()): Promise<() => Promise<Found>> {
    const line = shell === "bash" ? withoutTexts(command) : command;
    let text = line;
    const root = projectRoot(cwd);
    // Of a word that is only text nobody was asked whether to go to the computer that it leads to.
    let asked: Set<string> | undefined;
    const mayLook = (path: string) => farOf(path) === undefined || farPath(path).some(({ host }) => (asked ??= new Set(namedHosts(report(command, cwd, root, shell)).map((each) => each.host))).has(host));
    for (const [, script] of line.matchAll(SCRIPT)) {
      const path = at(script!, cwd);
      const found = mayLook(path) ? look(path) : undefined;
      if (found?.isFile() && found.size < 100_000) text += `\n${readFileSync(path, "utf8")}`;
    }
    if (onlyReads(command, shell)) {
      setImmediate(() => void named(text, cwd, root, MOST_IN_FOLDER[1], false, mayLook).then(({ files }) => this.meet(files)).catch(() => undefined));
      return async () => ({ sure: [], unsure: [], missed: [] });
    }
    const says = saysItWrites(text);
    const { files, folders, absent, isAll } = await named(text, cwd, root, MOST_IN_FOLDER[says ? 0 : 1], says && !isLong, mayLook);
    const { touched, wiped, moved: away, doubt, ...found } = report(command, cwd, root, shell);
    // A pattern that a text only mentions has changed nothing.
    const isBlind = !isAll && doubt !== undefined;
    const writes = found.writes.map((each): Written => ({ ...each, path: itself(each.path), ...(Array.isArray(each.of) ? { of: each.of.map((from) => from && itself(from)) } : {}) }));
    const [gone, left] = [await taken(wiped, root), await taken(isLong ? [] : away, root)];
    // What goes in the background is only counted, but for what was read before the command began.
    for (const path of isLong ? gone.files : []) if (!beginning.copies.has(path)) gone.files.delete(path), gone.over.add(path);
    const own = (path: string) => !NEVER.test(path);
    const last = printedLast(command, cwd);
    const printed = new Set(found.writes.filter(({ path, by }) => by === "redirect" && last.has(plain(itself(path)))).map(({ path }) => itself(path)));
    /** What the command does to each file that it names. */
    const doings = Map.groupBy([...writes.filter(({ named }) => named), ...touched.map((each): Written => ({ ...each, path: itself(each.path), by: "program", named: true }))], ({ path }) => path);
    const targets = new Set(doings.keys());
    const head = shell === "bash" ? untilSlow(command) : command;
    const first = head.length === command.length ? undefined : report(head, cwd, root, shell);
    /** Those that it comes to at once. */
    const early = first ? new Set([...first.writes.map(({ path }) => itself(path)), ...first.touched.map(({ path }) => itself(path))].filter((path) => targets.has(path))) : new Set(targets);
    const isMoving = found.ran.some((ran) => moves(ran, cwd));
    const isOnlyMoving = isMoving && !writes.length && !touched.length && found.ran.every((ran) => (ran.name === "git" ? !CHANGES.test(ran.args[0] ?? "") : onlyReads(ran.typed, shell)));
    const mentioned = new Set([...gone.files, ...left.files, ...files, ...targets, ...writes.map(({ path }) => path).filter(own), ...absent]);
    const linkOf = memo(linkAt);
    const folderOf = memo(real);
    const links = new Map([...mentioned, ...folders.keys()].flatMap((path) => linkOf(path) ?? []).map((link) => [link.path, link] as const));
    // Whoever writes through a link writes the file behind it.
    for (const { path } of links.values()) {
      const there = real(path);
      if (targets.has(path)) targets.add(there), doings.set(there, [...(doings.get(there) ?? []), ...doings.get(path)!]);
      if (early.has(path)) early.add(there);
      mentioned.add(there);
    }

    /** `none`: a file of which there is no copy. */
    const before = new Map<string, Copy | "none" | { missing: string | undefined }>();
    /** The files that this command takes elsewhere, to know them again there. */
    const travelling = new Set<string>();
    let room = says ? Infinity : FEW;
    const watched = new Set(isLong ? [...targets, ...writes.map(({ path }) => path).filter(own), ...gone.files] : [...mentioned, ...this.known]);
    // Where each stands and what is a link already, so that a link which the command puts there is never followed.
    const stood = new Map([...watched, ...folders.keys(), ...links.keys()].map((path) => [path, folderOf(dirname(path))]));
    const wasTo = new Map([...stood.keys()].flatMap((path) => linkOf(path) ?? []).map((link) => [link.path, link]));
    // Read side by side, those first that go for good. Whatever changes until all are read is read once more below.
    const wanted = new Set(isLong ? [...watched].filter((path) => !gone.files.has(path)) : [...gone.files, ...left.files, ...(says ? mentioned : [])]);
    const ready = new Map((await sideBySide(await roomFor(wanted), async ({ path, seen }) => [path, await this.copy(path, seen)] as const)).filter(([, copy]) => copy));
    for (const path of watched) {
      const found = look(path);
      if (!found) {
        if (mentioned.has(path)) before.set(path, { missing: missingFolder(path) });
        continue;
      }
      if (!found.isFile()) continue;
      if (left.files.has(path)) travelling.add(luggage(path, found));
      const copy = ready.get(path) ?? this.copies.get(path) ?? beginning.copies.get(path);
      if (copy?.stamp === stampOf(found)) before.set(path, copy);
      else if (found.size > LARGEST || (wanted.has(path) && !ready.has(path))) before.set(path, "none");
      // One the person has changed since, or one that is new to us.
      else if (copy || (mentioned.has(path) && room-- > 0)) before.set(path, this.read(path) ?? "none");
    }
    // Reading takes its time, and somebody may have saved one of them since.
    for (const [path, copy] of before) {
      const found = typeof copy === "object" && "stamp" in copy ? look(path) : undefined;
      if (found?.isFile() && stampOf(found) !== (copy as Copy).stamp) before.set(path, this.read(path) ?? "none");
    }
    for (const path of isLong ? [] : gone.files) {
      const copy = before.get(path);
      if (typeof copy === "object" && "stamp" in copy) beginning.copies.set(path, copy);
    }
    const uncopied = new Map([...before].filter(([, held]) => held === "none").map(([path]) => [path, look(path)]));
    beginning.start(early);
    const began = beginning.at;

    return async () => {
      beginning.look();
      if (!isLong) beginning.stop();
      const found: Found = { sure: [], unsure: [], missed: [], ...(isBlind ? { isBlind } : {}) };
      const looked = new Set<string>();
      const [lost, spare, came] = [new Set<string>(), new Set<string>(), new Set<string>()];
      const cut = [...gone.cut, ...left.cut];
      /** What moved is somewhere else now. */
      const isMoved = (path: string) => (left.files.has(path) || left.over.has(path)) && !gone.files.has(path) && !gone.over.has(path);
      const miss = (path: string) => void (isMoved(path) ? spare : lost).add(path);
      const reads: { kept: Kept; was: Copy | null; now: Stats; isOpen: boolean }[] = [];
      let [many, much] = [MOST_DELETED, MOST_AT_ONCE];
      const folderNow = memo(real);
      const add = (path: string, was: Copy | null, made?: string) => {
        // A new file can be named by itself and by its folder. A link has its own turn.
        if (looked.has(path) || links.has(path)) return;
        // Behind a link that is gone, the files are still where they were.
        if ([...links.keys()].some((link) => path.startsWith(link + sep) && !linkAt(link))) return;
        looked.add(path);
        const now = look(path);
        if (now && !now.isFile()) return;
        if (now && was?.stamp === stampOf(now)) return;
        if (!now && !was) return;
        // To bring back a file that is gone overwrites nobody's work.
        const all = doings.get(path) ?? [];
        const hasCome = now !== undefined && !was && travelling.has(luggage(path, now));
        const isSure = now ? hasCome || (all.length > 0 && (printed.has(path) || beginning.isOne(path, now, all.every(({ once }) => once) ? all.length : Infinity))) : mentioned.has(path);
        // Another branch, a stash: Git has both states, and one file of the old one would only be in the way.
        if (!isSure && isOnlyMoving) return;
        if (now && (now.size > LARGEST || (!was && (many-- <= 0 || (much -= now.size) < 0)))) return void (was ? miss(path) : came.add(path));
        if (!now) this.drop(path);
        const kept: Kept = { path, before: was, after: null, ...(made ? { made } : {}) };
        found[isSure ? "sure" : "unsure"].push(kept);
        // What certainly runs and can write anything has only the clock. All else has to stand in the file.
        if (now) reads.push({ kept, was, now, isOpen: isSure && !hasCome && !all.some(({ perhaps, of }) => !perhaps && !of) });
      };
      /** Of a folder that is gone, nobody has to look for each file. */
      const isFolderThere = memo((folder: string) => look(folder) !== undefined);
      const isThere = (path: string) => isFolderThere(dirname(path)) && (look(path) ?? linkAt(path)) !== undefined;
      /** Where it stood, by its own name: not where a link there now would lead. */
      const place = (path: string) => join(stood.get(path) ?? folderNow(dirname(path)), basename(path));
      /** A link which the command put there. What it leads to was never the command's to change. */
      const newLink = (path: string) => {
        const link = links.has(path) ? undefined : linkAt(path);
        return link && link.to !== wasTo.get(path)?.to ? link : undefined;
      };
      /** A link stands on the way to its folder now, so the same name is another place. */
      const moved = (path: string) => stood.has(path) && plain(folderNow(dirname(path))) !== plain(stood.get(path)!);
      const relinked = (path: string, was: Copy | null, to: string) => {
        if (looked.has(path)) return;
        looked.add(path);
        const old = wasTo.get(path);
        found.sure.push({ path, real: place(path), before: old ? { link: old.to, isFolder: old.isFolder } : was, after: null, linked: to });
      };
      if (!isLong) {
        this.spans.push({ from: began, to: Date.now() });
        // Behind a link that the command put there, nothing is the chat's own.
        for (const [path, held] of before) if (typeof held === "object" && "missing" in held && look(path) && !newLink(held.missing ?? path) && !moved(path)) this.made.add(held.missing ?? path);
      }
      /** What is new in a folder, when undo can take that much away again. Folders that can be made again stay, and are named. */
      const fresh = async (folder: string, old: ReadonlySet<string> = new Set()) => {
        const inside = await below(folder, MOST_COUNTED);
        for (const made of inside.made) if (!old.has(made)) came.add(made);
        const all = inside.files.filter((file) => !old.has(file) && !before.has(file));
        if (inside.isAll && all.length <= many) return all;
        for (const file of all) came.add(file);
        if (!inside.isAll) cut.push(folder);
        return [];
      };
      for (const [path, held] of before) {
        const link = newLink(path);
        if (link || moved(path)) {
          if (held === "none") miss(path);
          else if (link) relinked(path, "missing" in held ? null : held, link.to);
          // Gone from where it stood, and undo takes the link away before it writes there.
          else if (!("missing" in held) && !look(place(path))) found.sure.push({ path, real: place(path), before: held, after: null });
          continue;
        }
        if (held === "none") {
          const now = look(path);
          const then = uncopied.get(path);
          if (!now || !then || stampOf(now) !== stampOf(then)) miss(path);
        } else if ("missing" in held) {
          if (!look(path)?.isDirectory()) add(path, null, held.missing);
          else for (const file of await fresh(path)) mentioned.add(file), add(file, null, held.missing ?? path);
        } else add(path, held);
      }
      for (const { path, to, isFolder } of links.values()) {
        const link = linkAt(path);
        if (link?.to === to) continue;
        // It leads elsewhere now. Undo turns it back and leaves both files alone.
        if (link) {
          found.sure.push({ path, real: place(path), before: { link: to, isFolder }, after: null, linked: link.to });
          continue;
        }
        const now = look(path);
        const copy = now?.isFile() && now.size <= LARGEST ? this.read(path) : undefined;
        if (now && !copy) continue;
        // Whoever saved a file in its place later may be the person.
        found[now && !beginning.isOne(path, now) ? "unsure" : "sure"].push({ path, before: { link: to, isFolder }, after: copy ? { sha: digest(copy.data), size: copy.data.length, mode: copy.mode } : null });
      }
      // What is new in a folder that the command named.
      for (const [folder, old] of isLong ? [] : folders) {
        const link = newLink(folder);
        if (link) relinked(folder, null, link.to);
        if (link || moved(folder)) continue;
        const known = new Set([...old.files, ...old.made]);
        if (old.isAll) for (const file of await fresh(real(folder), known)) mentioned.add(file), add(file, null);
        // Too many for a copy of each, so only their names say what went. Of another branch Git has both states.
        if (old.isAll ? old.files.length > MOST_IN_FOLDER[0] : !look(folder)) for (const file of isMoving ? [] : old.files) if (!before.has(file) && !isThere(file)) miss(file);
        if (!old.isAll && !look(folder)) cut.push(folder);
      }
      for (const file of [...gone.over, ...left.over]) if (!isThere(file)) miss(file);
      /** What a file held that the command copied, before and now. Undefined when the command made it itself and it is gone. */
      const heldBy = async (path: string, seen = new Set<string>()): Promise<Buffer[] | undefined> => {
        if (seen.has(path)) return [];
        seen.add(path);
        const [was, now] = [before.get(path), look(path)];
        const here = now?.isFile() && now.size <= LARGEST ? await this.copy(path, now) : undefined;
        const all = [was, here].flatMap((copy) => (typeof copy === "object" && "data" in copy ? [copy.data] : []));
        for (const { of } of writes.filter((each) => each.path === path)) {
          const more = Array.isArray(of) ? await Promise.all(of.map((from) => heldBy(from, seen))) : now ? [] : [undefined];
          if (more.includes(undefined)) return undefined;
          all.push(...(more as Buffer[][]).flat());
        }
        return all;
      };
      const said = shell === "bash" ? textsIn(command) : [];
      /** Whether a file holds what the command wrote there. "git": Git knows. */
      const fits = async ({ path }: Kept, was: Copy | null, { data }: Copy): Promise<boolean | "git"> => {
        const all = doings.get(path)!;
        for (const { of, perhaps } of all) {
          const held = Array.isArray(of) ? await Promise.all(of.map((from) => heldBy(from))) : [];
          if (held.some((each) => (each ? each.some((text) => text.equals(data)) : !perhaps))) return true;
        }
        return (all.some(({ by }) => by === "redirect") && isSaid(said, was?.data, data)) || (all.some(({ of }) => of === "git") && "git");
      };
      const same = new Set<Kept>();
      const [doubted, asked]: [Set<Kept>, Kept[]] = [new Set(), []];
      const asWritten = new Set<Kept>();
      const texts = new Set([...command.matchAll(/<<\s*["'\\]?(\w+)\b[^\n]*\n([^]*?\n)\1(?=\n|$)/g)].map(([, , body]) => body));
      await sideBySide(reads, async ({ kept, was, now, isOpen }) => {
        const copy = await this.copy(kept.path, now);
        // It still holds what the command wrote there, word for word, so nobody has worked on it since.
        if (copy && targets.has(kept.path) && texts.has(copy.data.toString())) asWritten.add(kept);
        if (copy) kept.after = { sha: digest(copy.data), size: copy.data.length, mode: copy.mode };
        else if (was) miss(kept.path);
        if (!copy || (was && was.mode === copy.mode && was.data.equals(copy.data))) return void same.add(kept);
        const answer = !isOpen || (await fits(kept, was, copy));
        if (answer === "git") asked.push(kept);
        else if (!answer) doubted.add(kept);
      });
      for (const [folder, all] of Map.groupBy(asked, ({ path }) => projectRoot(dirname(path)))) {
        const known = await inGit(folder, all.map(({ path }) => path), true, this.patience);
        for (const kept of all) if (!known.has(kept.path)) doubted.add(kept);
      }
      found.unsure.push(...doubted);
      found.sure = found.sure.filter((kept) => !doubted.has(kept));
      // Of a file that Git has as it stands now, it has the other state as well.
      const theirs = isMoving ? await inGit(real(root), found.unsure.filter(({ after }) => after).map(({ path }) => path)) : new Set();
      found.unsure = found.unsure.filter(({ path }) => !theirs.has(path));
      for (const kept of found.unsure) if (asWritten.has(kept)) found.sure.push(kept);
      found.unsure = found.unsure.filter((kept) => !asWritten.has(kept));
      for (const kind of ["sure", "unsure"] as const) found[kind] = found[kind].filter((kept) => !same.has(kept));
      const made = [...gone.made, ...left.made].filter((path) => !look(path));
      const news = (paths: ReadonlySet<string>) => [...paths].filter((path) => !beginning.told.has(path) && beginning.told.add(path));
      found.missed = [
        ...gathered(news(lost), root, "lost", cut),
        ...gathered(news(spare), root, "spare", cut),
        ...made.map((path): Missed => ({ path, kind: basename(path) === ".git" && !left.made.has(path) ? "lost" : "spare" })),
        ...gathered(news(came), root, "new", cut),
      ];
      void this.meet([...mentioned].filter((path) => look(path)?.isFile()).slice(-MOST_KNOWN));
      return found;
    };
  }
}
