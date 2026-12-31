/**
 * What a command would take for good, so that the question names what the person would miss. Git says it itself, in a dry run
 * with the same words, and folders are looked through. node_modules and the like can be made again, so nobody misses them.
 *
 * Nobody is asked only where it is known that nothing is lost: Git has it, /undo keeps all of it, it can be made again, or a
 * command of this chat made it. Asking starts nothing that the folder names (repo.ts). Where Git can't be asked, and where it
 * takes longer than a second, the question is the general one.
 */
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { lstat, open, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Wiped } from "./bash.ts";
import { checkedOut, isForced, overwrittenBranch, statusOf } from "./git.ts";
import { called, found as matching, lying } from "./links.ts";
import { farOf, look, projectRoot, real, within } from "./paths.ts";
import { askGit } from "./repo.ts";

/** One command that loses something: Git's words and where they run, or what is deleted. `ask`: the question when it can't be counted. */
export type Take = ({ git: string[]; at: string } | { wiped: Wiped[] }) & { ask: Risk };
/** A question about a loss, and what the button for it says. `kind`: what it is about, where the question also names what goes. */
export type Risk = { ask: string; yes: string; kind?: string };
/** Whole paths. `made`: folders and files that can be made again. `parts`: where something goes, and nobody can tell what. */
export type Lost = {
  files: Set<string>;
  made: Set<string>;
  changed: Set<string>;
  stashed: Set<string>;
  parts: Set<string>;
  /** What other files take the place of. */
  over: Set<string>;
  /** So many leave the branch, and its name when it isn't the current one. */
  commits?: number;
  branch?: string;
  /** Everything in the project goes, or Git's own folder with it. */
  whole?: "files" | "history";
  missing?: string;
};
const nothingLost = (): Lost => ({ files: new Set(), made: new Set(), changed: new Set(), stashed: new Set(), parts: new Set(), over: new Set() });
/** `held`: what /undo would bring back. `isOwn`: whether a command of this chat made this file. `longest`: how long to count. */
export type Where = { root: string; held: () => ReadonlySet<string> | Promise<ReadonlySet<string>>; isOwn: (path: string) => Promise<boolean>; longest: number };
type Counting = Where & { isOver: () => boolean };

/** Tests that compare whole sentences give a busy computer more time. */
export const LONGEST_MS = Number(process.env.ROBINCODE_COUNT_MS) || 1000;
const windows = process.platform === "win32";
/** Of a file over 5 MB /undo has no copy (held.ts). */
export function isTooLarge(path: string): boolean {
  const seen = look(path);
  return seen?.isFile() === true && seen.size > 5 * 1024 * 1024;
}
/** A path from this folder on, with slashes. Of 20,000 files `relative` alone would hold the screen for a moment. */
const from = (dir: string, path: string) => (path.startsWith(dir + sep) ? path.slice(dir.length + 1) : relative(dir, path)).replaceAll("\\", "/");

// --- what can be made again -----------------------------------------------------------------------------------------------
const INSTALLED = /^(node_modules|bower_components|\.venv|venv|__pycache__|\.(next|nuxt|svelte-kit|turbo|parcel-cache|cache|angular|vite|gradle|dart_tool|tox|nox|nyc_output|eggs|sass-cache|(pytest|mypy|ruff)_cache)|coverage|htmlcov|.+\.egg-info)$/;
/** What a build makes, where something stands beside it that builds. Elsewhere such a name can be anything. */
const BUILT = /^(dist|build|out|target|obj|vendor)$/;
const BUILDERS = ["package.json", "deno.json", "Cargo.toml", "go.mod", "pom.xml", "build.gradle", "build.gradle.kts", "CMakeLists.txt", "Makefile", "meson.build", "pyproject.toml", "setup.py", "composer.json", "Gemfile", "mix.exs", "pubspec.yaml"];
const LEFTOVER = /^(\.DS_Store|Thumbs\.db|\.(eslint|stylelint)cache|.+\.(pyc|pyo|tsbuildinfo))$/i;
/** Keys, sign-ins, databases, and the history of another repository. One of these is always named. */
const PRIVATE = /^(\.git|\.env(\.(?!example$|sample$|template$|dist$|defaults?$).+)?|\.dev\.vars|\.(npmrc|netrc|pypirc|pgpass|htpasswd|envrc)|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|sqlite3?|db3?|mdb|accdb|duckdb|sql|dump|tfstate|tfvars)|credentials(\.\w+)?|secrets?\.\w+|service-account.*\.json)$/i;

/** Whether this folder, or this file, comes back by itself. */
export function canBeMade(path: string, isFolder: boolean): boolean {
  const name = basename(path);
  if (!isFolder) return LEFTOVER.test(name);
  if (INSTALLED.test(name)) return true;
  if (!BUILT.test(name) || !BUILDERS.some((file) => existsSync(join(dirname(path), file)))) return false;
  try {
    return !readdirSync(path).some((file) => PRIVATE.test(file));
  } catch {
    return false;
  }
}

/** What isn't there any more holds nothing. What can't be read holds something that nobody can name. */
const notHere = (error: NodeJS.ErrnoException): [] => {
  if (/^(ENOENT|ENOTDIR)$/.test(error.code ?? "")) return [];
  throw error;
};
/** Goes through a file or a folder. `isOver`: nobody waits for it any more. */
async function gather(path: string, isFolder: boolean, lost: Lost, isOver: () => boolean, root?: string): Promise<void> {
  if (canBeMade(path, isFolder)) return void lost.made.add(path);
  if (!isFolder || basename(path) === ".git" || (root !== undefined && /(^|\/)(\.git|git~1)(\/|$)/i.test(from(root, path)))) return void lost.files.add(path);
  if (isOver()) return;
  const entries = await readdir(path, { withFileTypes: true }).catch(notHere);
  // A `.git` that is a file only says where the history is.
  await Promise.all(entries.map((entry) => (entry.isSymbolicLink() || (entry.name === ".git" && entry.isFile()) ? undefined : gather(join(path, entry.name), entry.isDirectory(), lost, isOver, root))));
}
/** The folder above that can be made again, for a file that was named by itself. */
function madeAbove(path: string, root: string): string | undefined {
  for (let dir = dirname(path); dir !== root && within(root, dir); dir = dirname(dir)) if (canBeMade(dir, true)) return dir;
  return undefined;
}

// --- one command after the other -------------------------------------------------------------------------------------------
/** A name as Git prints it, which puts one with odd letters in quotes. */
function unquoted(name: string): string {
  if (!/^".*"$/s.test(name)) return name;
  const plain: Record<string, string> = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r" };
  return name.slice(1, -1).replace(/\\(?:([abtnvfr])|([0-7]{3})|(.))/gs, (_, letter?: string, octal?: string, other?: string) => (letter ? plain[letter]! : octal ? String.fromCharCode(Number.parseInt(octal, 8)) : other!));
}

/** The dry run of `git clean` with the same letters and patterns. `-q` would keep it from saying anything. */
export function dryRun(words: string[]): string[] | undefined {
  const [same, paths]: [string[], string[]] = [[], []];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    if (word === "--") {
      paths.push(...words.slice(i + 1));
      break;
    }
    const long = /^--(\w+)(?:=(.*))?$/s.exec(word);
    if (long) {
      if (long[1] === "force") same.push("-f");
      else if (long[1] === "exclude") same.push("-e", long[2] ?? words[++i] ?? "");
      else if (long[1] !== "quiet") return undefined;
    } else if (/^-./.test(word)) {
      for (let at = 1; at < word.length; at++) {
        const letter = word[at]!;
        if (letter === "e") {
          same.push("-e", word.slice(at + 1) || (words[++i] ?? ""));
          break;
        }
        if (/[dfxX]/.test(letter)) same.push(`-${letter}`);
        else if (letter !== "q") return undefined;
      }
    } else paths.push(word);
  }
  // A second -f takes other repositories in the folder too.
  return ["clean", "-n", ...(same.includes("-f") ? [] : ["-f"]), ...same, "--", ...paths];
}

async function cleans(words: string[], at: string, lost: Lost, { isOver, longest }: Counting, before: Lost): Promise<boolean> {
  // With other rules about what is ignored it takes other files.
  if ([...before.changed].some((path) => basename(path) === ".gitignore")) return false;
  const args = dryRun(words);
  const said = args && (await askGit(at, args, longest));
  if (said === undefined) return false;
  const names = said.split("\n").filter(Boolean).flatMap((line) => {
    const name = /^Would remove (.+)$/.exec(line)?.[1];
    return name === undefined ? [] : [unquoted(name)];
  });
  const root = projectRoot(at);
  await Promise.all(
    names.map((name) => {
      const path = resolve(at, name);
      // A link holds nothing itself.
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return undefined;
      const above = madeAbove(path, root);
      return above ? void lost.made.add(above) : gather(path, name.endsWith("/"), lost, isOver);
    }),
  );
  return true;
}

/**
 * Every file Git keeps, from the project's root, with its letter. Any other than H is a mark that the person can set
 * (`git update-index --skip-worktree`), and then Git doesn't say that the file was changed.
 */
async function inGit(at: string, paths: string[], timeout: number): Promise<{ name: string; letter: string }[] | undefined> {
  const found = await askGit(at, ["ls-files", "-v", "-z", "--full-name", "--", ...paths], timeout);
  return found?.split("\0").filter(Boolean).map((line) => ({ name: line.slice(2), letter: line[0]! }));
}

/** `git reset --hard`, `git checkout a.js`, `git checkout -f`, `git switch -f`, `git restore .`: what differs from the state they go back to. */
async function resets([verb, ...words]: string[], at: string, lost: Lost, { longest }: Counting): Promise<boolean> {
  const end = words.indexOf("--");
  const [flags, names] = [words.slice(0, end < 0 ? undefined : end).filter((word) => word.startsWith("-")), words.slice(0, end < 0 ? undefined : end).filter((word) => !word.startsWith("-"))];
  if (flags.some((flag) => !isForced(flag) && !/^(--hard|-q|--quiet|--staged|-S|--worktree|-W|--source=.+)$/.test(flag))) return false;
  const named = verb === "restore" ? (end >= 0 ? words.slice(end + 1) : names) : verb === "checkout" ? checkedOut(words, at) : [];
  const isAll = verb === "reset" || (!named.length && flags.some(isForced));
  const paths = isAll ? [] : named;
  if (!isAll && !paths.length) return false;
  // What waits for the next commit is lost only where the files go back further than to it.
  const hasSource = flags.some((flag) => flag.startsWith("--source=")) || (verb === "checkout" && names.length > (end < 0 ? paths.length : 0));
  const isFurther = isAll || hasSource || flags.some((flag) => /^(--staged|-S)$/.test(flag));
  const root = projectRoot(at);
  const [found, all] = await Promise.all([statusOf(at, ["-uno", "--", ...paths], longest), inGit(at, isAll ? [":/"] : paths, longest)]);
  // Of a marked file nobody can tell whether it was changed. Git writes over it, except over one it was told to skip, and
  // over that too where the files come from another commit.
  const isMarked = (letter: string) => /[a-z]/.test(letter) || (letter === "S" && hasSource);
  if (!found || !all || all.some(({ name, letter }) => isMarked(letter) && existsSync(join(root, name)))) return false;
  const changed = found.filter(({ letters }) => /[MTAU]/.test(isFurther ? letters : letters[1]!));
  for (const { name } of changed) lost.changed.add(join(root, name));
  const target = verb === "reset" ? names.find((name) => name !== "HEAD") : names[0];
  // With force another branch also writes over files that Git doesn't know.
  if (isAll && target !== undefined) {
    const [loose, there, off] = await Promise.all([askGit(at, ["ls-files", "-o", "-z", "--full-name", "--", ":/"], longest), askGit(at, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", target], longest), verb === "reset" ? askGit(at, ["rev-list", "--count", `${target}..HEAD`, "--"], longest) : "0"]);
    if (loose === undefined || there === undefined || off === undefined) return false;
    lost.commits = Number(off);
    const theirs = new Set(there.split("\0").map(key));
    for (const name of loose.split("\0").filter(Boolean)) if (theirs.has(key(name))) lost.over.add(join(root, name));
    // Where nothing was found that goes, the general question stands.
    if (verb === "reset" && !changed.length && !lost.commits && !lost.over.size) return false;
  }
  return true;
}

/** `git branch -f/-M/-C`, `git checkout -B`, `git switch -C`, `git reset --keep`: commits on the overwritten branch that nothing else holds. */
async function movesBranch(args: string[], at: string, lost: Lost, { longest }: Counting): Promise<boolean> {
  const over = overwrittenBranch(args);
  if (!over) return false;
  const current = (await askGit(at, ["branch", "--show-current"], longest))?.trim();
  if (current === undefined) return false;
  const branch = over.branch === "HEAD" ? current : over.branch;
  const [refSha, targetSha] = await Promise.all([
    branch ? askGit(at, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`], longest) : askGit(at, ["rev-parse", "--verify", "HEAD^{commit}"], longest),
    askGit(at, ["rev-parse", "--verify", "--end-of-options", `${over.target}^{commit}`], longest),
  ]);
  if (refSha === undefined) return false;
  const tip = refSha.trim();
  if (!tip) return true;
  const to = targetSha?.trim();
  if (!to) return false;
  if (tip === to) return true;
  const other = [to, ...(!over.movesHead && !current ? ["HEAD"] : []), "--tags", "--remotes", ...(branch ? [`--exclude=${branch.replace(/[*?[\\]/g, "\\$&")}`] : []), "--branches"];
  const off = await askGit(at, ["rev-list", "--count", tip, "--not", ...other], longest);
  if (off === undefined) return false;
  const count = Number(off.trim());
  if (count > 0) {
    lost.commits = count;
    if (branch && branch !== current) lost.branch = branch;
  }
  return true;
}

/** `git stash drop` and `git stash clear`. */
async function dropsStash([verb, ...words]: string[], at: string, lost: Lost, { longest }: Counting): Promise<boolean> {
  const [which = "0", ...more] = words.filter((word) => !/^(-q|--quiet)$/.test(word));
  const number = /^(?:stash@\{)?(\d+)\}?$/.exec(which)?.[1];
  if (number === undefined || more.length) return false;
  const all = (await askGit(at, ["stash", "list", "--format=%H"], longest))?.split("\n").filter(Boolean);
  const gone = verb === "clear" ? all : all?.slice(Number(number), Number(number) + 1);
  if (!gone || gone.length > MOST_STASHES) return false;
  const found = await Promise.all(gone.map(async (stash) => {
    const [changed, added] = await Promise.all([askGit(at, ["diff-tree", "-r", "-z", "--name-only", `${stash}^1`, stash], longest), askGit(at, ["ls-tree", "-r", "-z", "--name-only", "--full-tree", `${stash}^3`], longest)]);
    return changed === undefined ? undefined : `${changed}\0${added ?? ""}`.split("\0").filter(Boolean);
  }));
  if (found.includes(undefined)) return false;
  for (const name of found.flatMap((names) => names ?? [])) lost.stashed.add(join(projectRoot(at), name));
  return true;
}
const MOST_STASHES = 20;

/** Whether everything in the project goes. */
export const takesAll = ({ path, deep, names, some, tracked, over }: Wiped, root: string): boolean => deep && !names && !some && !tracked && !over && (path === root || path === join(root, "*"));
/** Whether a delete means this file, by its name or by that of a folder above it, and whether a copy finds it there. */
export function means({ path, names, deep, over }: Wiped): (file: string) => boolean {
  if (over && over !== true) return deep ? among(path, over) : () => true;
  const isMeant = called(names);
  return (file) => !names || (names.length > 0 && from(path, file).split("/").some(isMeant));
}

/** Whether another folder has a file under the same name. That one is read once, which bash.ts has done too to find that there is one. One on another computer can have them all. */
function among(path: string, other: string): (file: string) => boolean {
  if (farOf(other) !== undefined) return () => true;
  let names: Set<string> | undefined;
  return (file) => {
    names ??= new Set(readdirSync(other, { recursive: true, encoding: "utf8" }).map((name) => key(name.replaceAll("\\", "/"))));
    return names.has(key(from(path, file)));
  };
}
const PIECE = 1024 * 1024;
/** Whether two files hold the same, so that one in the place of the other takes nothing. */
async function isSame(one: string, other: string, isOver: () => boolean): Promise<boolean> {
  if (farOf(one) !== undefined) return false;
  const sizes = await Promise.all([one, other].map(async (path) => (await stat(path)).size));
  if (sizes[0] !== sizes[1]) return false;
  const files = await Promise.all([open(one), open(other)]);
  try {
    const [a, b] = [Buffer.alloc(PIECE), Buffer.alloc(PIECE)];
    for (let at = 0; at < sizes[0]!; at += PIECE) {
      if (isOver()) return false;
      const [first, second] = await Promise.all([files[0]!.read(a, 0, PIECE, at), files[1]!.read(b, 0, PIECE, at)]);
      if (first.bytesRead !== second.bytesRead || !a.subarray(0, first.bytesRead).equals(b.subarray(0, second.bytesRead))) return false;
    }
    return true;
  } finally {
    await Promise.all(files.map((file) => file.close()));
  }
}

/** The same name in Git and on the disk. */
const key = (path: string) => (windows ? path.toLowerCase() : path).normalize("NFC");

/** What is deleted or overwritten by its path, without what a command of this chat made, what /undo brings back and what Git has a copy of. */
async function wipes(wiped: Wiped[], lost: Lost, { root, held, isOwn, longest, isOver }: Counting): Promise<boolean> {
  const here = nothingLost();
  // Of these only some go, and the question says where they lie.
  const partly = new Map<string, string>();
  /** What goes also when Git doesn't know it. */
  const anyway = new Set<string>();
  const all = takesEach(wiped, root);
  /** What is only overwritten, and by which file. */
  const covered = new Map<string, string | true>();
  const history = new Set<string>();
  for (const each of [...wiped].sort((a, b) => Number(Boolean(b.over)) - Number(Boolean(a.over)))) {
    const isPart = Boolean(each.some ?? each.names);
    const isMeant = means(each);
    const isHistory = takesHistory(each, root);
    const found = nothingLost();
    for (const { at, isFolder } of await namedBy(each.path, root)) {
      if (isFolder && !each.deep && !isHistory) continue;
      const above = madeAbove(at, root);
      if (above) found.made.add(above);
      else await gather(at, isFolder, found, isOver, root);
    }
    for (const file of found.files) {
      if (!isMeant(file)) continue;
      if (isHistory) history.add(file);
      each.some ? partly.set(file, each.path) : here.files.add(file);
      each.over ? covered.set(file, each.deep && each.over !== true ? join(each.over, from(each.path, file)) : each.over) : covered.delete(file);
      if (!each.tracked) anyway.add(file);
    }
    if (!isPart && !each.over) for (const path of found.made) here.made.add(path);
    if (!found.files.size) continue;
    if (all.has(each)) lost.whole ??= "files";
    if (takesAll(each, root)) lost.whole = each.path === root ? "history" : (lost.whole ?? "files");
    if (each.deep && dirname(each.path) === root && /^\.[*?[]/.test(basename(each.path))) lost.whole = "history";
    if (each.missing !== undefined) lost.missing = each.missing;
  }
  for (const file of here.files) partly.delete(file);
  let left = [...here.files, ...partly.keys()];
  // Where all of the project goes, the person hears of it, except when nothing in it was there before.
  const kept = left.length && !lost.whole ? await held() : new Set<string>();
  left = left.filter((path) => history.has(path) || !kept.has(path));
  const own = await Promise.all(left.map(isOwn));
  left = left.filter((path, i) => history.has(path) || !own[i]);
  for (const path of left.filter((path) => covered.has(path))) {
    const by = covered.get(path)!;
    if (by !== true && (await isSame(by, path, isOver).catch(() => false))) left = left.filter((each) => each !== path);
  }
  if (lost.whole === "files" && !left.length) delete lost.whole;
  const isLost = (path: string, into: Set<string>) => void (partly.has(path) ? lost.parts.add(partly.get(path)!) : (into === lost.files && covered.has(path) ? lost.over : into).add(path));
  if (left.length && lost.whole !== "history" && existsSync(join(root, ".git"))) {
    const [tracked, changed] = await Promise.all([inGit(root, [], longest), statusOf(root, ["-uno"], longest)]);
    if (!tracked || !changed) return false;
    const copies = new Set(tracked.filter(({ letter }) => letter === "H").map(({ name }) => key(name)));
    const newer = new Set(changed.filter(({ letters }) => letters[1] !== " ").map(({ name }) => key(name)));
    for (const path of left) {
      const name = key(from(root, path));
      if (newer.has(name)) isLost(path, lost.changed);
      else if (!copies.has(name) && anyway.has(path)) isLost(path, lost.files);
    }
  } else for (const path of left) if (anyway.has(path)) isLost(path, lost.files);
  if (lost.files.size) for (const path of here.made) lost.made.add(path);
  return true;
}
/** What a path or a pattern stands for on the disk. A link holds nothing itself, and /undo puts it back. */
async function namedBy(path: string, root: string): Promise<{ at: string; isFolder: boolean }[]> {
  const found: { at: string; isFolder: boolean }[] = [];
  const { paths, isAll } = /[*?]/.test(path) ? matching(path, root) : { paths: [path], isAll: true };
  if (!isAll) throw new Error("Nobody can count that in time.");
  for (const each of paths) {
    const at = lying(resolve(each));
    const stats = within(root, at) ? await lstat(at).catch(() => undefined) : undefined;
    if (stats && !stats.isSymbolicLink()) found.push({ at, isFolder: stats.isDirectory() });
  }
  return found;
}

/** Everything the commands would take for good. `unsure`: those of which nobody can tell it in time. */
export async function lossOf(takes: readonly Take[], where: Where): Promise<{ lost: Lost; unsure: Take[] }> {
  const lost = nothingLost();
  const unsure: Take[] = [];
  let [over, done] = [false, 0];
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<void>((end) => (timer = setTimeout(() => end(void (over = true)), where.longest)));
  const counting = { ...where, isOver: () => over };
  /** What lies elsewhere is no loss of this project, so whoever would name it has misunderstood something. */
  const isHere = (all: Lost) => [all.files, all.made, all.changed, all.stashed, all.parts, all.over].every((paths) => [...paths].every((path) => path.startsWith(where.root + sep) || within(where.root, path)));
  const one = (take: Take, own: Lost): Promise<boolean> => {
    if ("wiped" in take) return wipes(take.wiped, own, counting);
    const [verb, ...words] = take.git;
    if (verb === "clean") return cleans(words, take.at, own, counting, lost);
    if (verb === "stash") return dropsStash(words, take.at, own, counting);
    if (verb === "branch" || (verb === "reset" && words.includes("--keep")) || ((verb === "checkout" || verb === "switch") && !words.some(isForced) && overwrittenBranch(take.git) !== undefined)) return movesBranch(take.git, take.at, own, counting);
    return resets(take.git, take.at, own, counting);
  };
  const count = async () => {
    for (const take of takes) {
      const own = nothingLost();
      const isKnown = await one(take, own).catch(() => false);
      if (over) return;
      if (isKnown && isHere(own)) {
        const hadCommits = Boolean(lost.commits);
        for (const [name, found] of Object.entries(own)) found instanceof Set ? found.forEach((path) => (lost[name as "files"]).add(path)) : Object.assign(lost, { [name]: typeof found === "number" ? found + (lost.commits ?? 0) : name === "branch" && hadCommits ? undefined : found });
      } else unsure.push(take);
      done++;
    }
  };
  try {
    await Promise.race([count(), late]);
    return { lost, unsure: [...unsure, ...takes.slice(done)] };
  } finally {
    clearTimeout(timer);
  }
}

// --- the sentence ---------------------------------------------------------------------------------------------------------
const LONGEST_NAME = 60;
const MOST_NAMES = 3;
const number = (count: number) => count.toLocaleString("en-US");
const joined = (all: string[]) => (all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)!}` : (all[0] ?? ""));
/** "a, b and 5 more". */
export const listOf = (names: string[]) => joined(names.length > MOST_NAMES ? [...names.slice(0, MOST_NAMES - 1), `${names.length - MOST_NAMES + 1} more`] : names);

/** A name as it is, or in quotes where it could be read as a part of the sentence. */
function shown(name: string): string {
  const short = name.length > LONGEST_NAME ? `…${name.slice(1 - LONGEST_NAME)}` : name;
  return /^[\p{L}\p{M}\p{N}…._@+~/-]+$/u.test(short) ? short : `"${short.replaceAll('"', "'")}"`;
}

/** "214 files in orders/, 61 in dist/ and .env": the folder with the most files first, and what is private in any case. */
function listed(paths: Iterable<string>, made: ReadonlySet<string>, cwd: string): string {
  const names = [...paths].map((path) => from(cwd, path)).sort();
  const secret = names.filter((name) => PRIVATE.test(basename(name)));
  const folders = new Map<string, string[]>();
  for (const name of names) {
    if (PRIVATE.test(basename(name))) continue;
    const first = /^((?:\.\.\/)*[^/]+)\//.exec(name)?.[1] ?? name;
    if (!folders.has(first)) folders.set(first, []);
    folders.get(first)!.push(name);
  }
  const groups = [...folders.values()].sort((a, b) => b.length - a.length);
  const isMany = secret.length > MOST_NAMES;
  const chosen = groups.splice(0, Math.max(1, MOST_NAMES - (isMany ? 1 : secret.length)));
  // One more file is said by its name.
  if (groups.length === 1 && groups[0]!.length === 1) chosen.push(...groups.splice(0));
  const said = chosen.map((group, i) => {
    if (group.length === 1) return shown(group[0]!);
    // As deep as all of them lie: web/uploads/ says more than web/.
    let [folder, last] = [dirname(group[0]!), group.at(-1)!];
    while (!last.startsWith(`${folder}/`)) folder = dirname(folder);
    return `${number(group.length)} ${i ? "" : "files "}in ${shown(`${folder}/`)}`;
  });
  const others = groups.reduce((sum, group) => sum + group.length, 0);
  const again = [...made].map((path) => shown(`${from(cwd, path)}${LEFTOVER.test(basename(path)) ? "" : "/"}`));
  return joined([
    ...said,
    ...(isMany ? [`${number(secret.length)} private files such as ${shown(secret[0]!)}`] : secret.map(shown)),
    ...(others ? [`${number(others)} more files`] : []),
    ...(again.length > 1 ? ["all build output"] : again),
  ]);
}

/** Why a command works in another folder than it says. */
const notThere = (missing: string | undefined): string => (missing === undefined ? "" : `There is no folder "${missing.replaceAll('"', "")}" here. `);

/** What is deleted as the command says it: "uploads/", or "files in uploads/" where only some of them go. */
function said({ path, names, some, over }: Wiped, cwd: string, root: string): string | undefined {
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (/[*?]/.test(path)) return shown(from(cwd, path));
  if (!stats?.isDirectory()) return stats && shown(from(cwd, path));
  const folder = path === root ? "this project" : path === cwd ? "this folder" : shown(`${from(cwd, path)}/`);
  return names || some || over ? `files in ${folder}` : folder;
}
/** The question about files that nobody can count, or undefined when nothing is there. */
export function deletes(wiped: readonly Wiped[], cwd: string, root: string): Risk | undefined {
  const all = wiped.find((each) => takesAll(each, root));
  if (all) return { ask: `${notThere(all.missing)}Shall I delete everything in this project? It can't be brought back.`, yes: "Delete it" };
  const [gone, over] = [false, true].map((isOver) => [...new Set(wiped.filter((each) => Boolean(each.over) === isOver).flatMap((each) => said(each, cwd, root) ?? []))]) as [string[], string[]];
  const names = [...gone, ...over];
  if (!names.length) return undefined;
  const it = names.length > 1 || /^files in |\*/.test(names[0]!) ? "them" : "it";
  const does = [...(gone.length ? [`delete ${listOf(gone)}`] : []), ...(over.length ? [`overwrite ${listOf(over)}`] : [])];
  return { ask: `${notThere(wiped[0]!.missing)}Shall I ${joined(does)}? I may not be able to bring ${it} back.`, yes: does.length > 1 ? "Run it" : `${over.length ? "Overwrite" : "Delete"} ${it}` };
}

/** Whether a path inside .git names a Git lock file (such as .git/index.lock). */
const isGitLock = (inside: string, path: string): boolean => /(^|\/)(\.git|git~1)\/.+\.lock$/i.test(inside) && !look(path)?.isDirectory();
/** Whether a folder is a bare Git repository of its own. */
const isGitFolder = (dir: string): boolean => ["HEAD", "objects", "refs"].every((name) => existsSync(join(dir, name)));
/** Whether a delete or move takes .git, anything inside .git other than a lock file, or a folder above .git. */
export function takesHistory({ path, deep, names, over, tracked }: Wiped, root: string): boolean {
  if (tracked) return false;
  const at = /[*?]/.test(path) ? path : real(path);
  if (madeAbove(at, root) || (deep && canBeMade(at, true))) return false;
  const inside = from(root, at);
  if (/(^|\/)(\.git|git~1)(\/|$)/i.test(inside)) {
    if (names) return names.length > 0 && !names.every((name) => /\.lock$/i.test(name));
    return !isGitLock(inside, at);
  }
  const parts = inside.split("/");
  const match = parts.findIndex((part) => /[*?]/.test(part) && part !== "*" && (part.startsWith(".") || parts[0] === part) && called([part], "i")(".git"));
  if (match >= 0) return !isGitLock(inside, at);
  if (names) return names.length > 0 && called(names)(".git");
  if (over) return over !== true && existsSync(join(over, ".git"));
  return deep && (at === root ? existsSync(join(root, ".git")) : existsSync(join(at, ".git")) || isGitFolder(at));
}
/** Whether patterns or several names together take everything that lies in the project, as `*` does. */
function takesEach(wiped: readonly Wiped[], root: string): Set<Wiped> {
  const taken = new Set<string>();
  const by = new Set(wiped.filter(({ path, names, some, over, tracked }) => !names && !some && !over && !tracked && dirname(path) === root));
  for (const { path, deep } of by) for (const at of /[*?]/.test(path) ? matching(path, root).paths : [path]) if (deep || !look(at)?.isDirectory()) taken.add(key(basename(at)));
  const all = by.size ? readdirSync(root).filter((name) => !name.startsWith(".")) : [];
  return all.length > 1 && all.every((name) => taken.has(key(name))) ? by : new Set();
}
/** The deletes that take the whole project or its Git history. They are asked about in every mode, and no rule answers for them. */
export function gravest(wiped: readonly Wiped[], root: string): Wiped[] {
  const each = takesEach(wiped, root);
  return wiped.filter((one) => takesAll(one, root) || each.has(one) || takesHistory(one, root));
}
/** What a delete is about, whatever the names are. */
export function kindsOf(wiped: readonly Wiped[], root: string): string[] {
  const grave = new Set(gravest(wiped, root));
  return wiped.map((one) => (grave.has(one) || one.path === root || /^(\*|\.\*|\*\*.*)$/i.test(from(root, one.path)) ? NO_RULE : "deletes"));
}
export const NO_RULE = "everything";

/** The question about it, or undefined when nothing would be missed. */
export function lossAsked(lost: Lost, cwd: string, root: string): Risk | undefined {
  const hasGit = existsSync(join(root, ".git"));
  const none = new Set<string>();
  const before = notThere(lost.missing);
  if (lost.whole === "history") return { ask: `${before}Shall I delete this whole project${hasGit ? ", its Git history too" : ""}? It can't be brought back.`, yes: "Delete it" };
  if (lost.whole) {
    const without = [...(lost.files.size ? [listed(lost.files, none, cwd)] : []), ...(lost.changed.size ? [`the changes to ${listed(lost.changed, none, cwd)}`] : [])].join(", nor of ");
    const copy = !hasGit ? "I can't bring it back." : without ? `Git has no copy of ${without}.` : "Git has a copy of it.";
    return { ask: `${before}Shall I delete everything in this project? ${copy}`, yes: "Delete it" };
  }
  const some = [...lost.parts].flatMap((path) => said({ path, deep: true, some: true }, cwd, root) ?? []);
  const isKnown = !some.length;
  const parts = [
    ...(lost.commits ? [`take ${number(lost.commits)} ${lost.commits > 1 ? "commits" : "commit"} off ${lost.branch ? shown(lost.branch) : "this branch"}`] : []),
    ...(lost.files.size || !isKnown ? [`delete ${joined([...(lost.files.size ? [listed(lost.files, lost.made, cwd)] : []), ...some])}`] : []),
    ...(lost.over.size ? [`overwrite ${listed(lost.over, none, cwd)}`] : []),
    ...(lost.changed.size ? [`throw away the changes to ${listed(lost.changed, none, cwd)}`] : []),
    ...(lost.stashed.size ? [`throw away the stashed changes to ${listed(lost.stashed, none, cwd)}`] : []),
  ];
  if (!parts.length) return undefined;
  const isOne = isKnown ? lost.files.size + lost.made.size + lost.over.size === 1 : some.length === 1 && !lost.files.size && !/^files in |\*/.test(some[0]!);
  const it = parts.length > 2 ? "any of it" : parts.length > 1 ? "either" : isOne ? "it" : "them";
  const why = !isKnown ? `I may not be able to bring ${parts.length > 1 ? "all of it" : it} back.` : lost.commits ? (parts.length === 1 ? "" : parts.length === 2 && lost.changed.size ? "The changes are in no commit." : "Git has no copy of the rest.") : parts.length === 1 && !lost.files.size && !lost.over.size ? "They are in no commit." : hasGit ? `Git has no copy of ${it}.` : `I can't bring ${it} back.`;
  return { ask: `${before}Shall I ${joined(parts)}? ${why}`.trimEnd(), yes: parts.length > 1 ? "Run it" : lost.commits ? `Take ${lost.commits > 1 ? "them" : "it"} off` : lost.files.size || !isKnown ? `Delete ${isOne ? "it" : "them"}` : lost.over.size ? `Overwrite ${isOne ? "it" : "them"}` : "Throw them away" };
}
