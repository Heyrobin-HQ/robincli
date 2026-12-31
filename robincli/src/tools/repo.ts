/**
 * The project's own Git, and the only way to it. A repository's settings can name programs for Git to start, and paths on
 * another computer for it to visit, and the repository can be a stranger's. So Git itself is asked first which settings
 * count here: only when all of them are known to start nothing is it asked anything else (`askGit`). What an agent's own
 * command would start is answered from the same list (`gitRuns`).
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, posix, resolve } from "node:path";
import { promisify } from "node:util";
import { computerOf, farOf, isLink, look, projectRoot, real, within } from "./paths.ts";

// --- what a setting does ------------------------------------------------------------------------------------------------------
const ANY = /./;
/** Settings that start nothing, by their section. What stands between section and name, such as a remote's, makes no difference. */
const HARMLESS: Record<string, RegExp> = {
  core: /^(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|precomposeunicode|autocrlf|eol|safecrlf|longpaths|abbrev|quotepath|untrackedcache|preloadindex|fscache|bigfilethreshold|compression|loosecompression|sparsecheckout|sparsecheckoutcone|splitindex|commitgraph|multipackindex|hidedotfiles|checkstat|trustctime|whitespace|commentchar|commentstring|protecthfs|protectntfs|sharedrepository|createobject|deltabasecachelimit|packedgitlimit|packedgitwindowsize|worktree|excludesfile|attributesfile)$/,
  remote: /^(url|pushurl|fetch|push|tagopt|mirror|prune|prunetags|promisor|partialclonefilter|gh-resolved|skipfetchall|skipdefaultupdate|pushdefault|followremotehead)$/,
  submodule: /^(url|active|branch|ignore|fetchrecursesubmodules|recurse|path|fetchjobs)$/,
  diff: /^(renames|renamelimit|algorithm|colormoved|colormovedws|noprefix|mnemonicprefix|context|interhunkcontext|indentheuristic|wserrorhighlight|xfuncname|wordregex|binary|statgraphwidth|relative|suppressblankempty|tool|guitool)$/,
  merge: /^(ff|conflictstyle|renames|renamelimit|log|stat|autostash|directoryrenames|verifysignatures|branchdesc|suppressdest|tool|guitool)$/,
  commit: /^(gpgsign|status|verbose|cleanup|template)$/, tag: /^(gpgsign|sort|forcesignannotated)$/, log: /^(date|decorate|abbrevcommit|follow|mailmap|graphcolors|diffmerges)$/,
  lfs: /^(repositoryformatversion|url|pushurl|access|locksverify|fetchinclude|fetchexclude|concurrenttransfers|allowincompletepush)$/,
  extensions: /^(noop|objectformat|compatobjectformat|partialclone|worktreeconfig|preciousobjects|relativeworktrees)$/,
  init: /^defaultbranch$/, credential: /^(username|usehttppath)$/, gpg: /^(format|mintrustlevel)$/, branch: ANY, user: ANY, author: ANY, committer: ANY, color: ANY, column: ANY, advice: ANY, pull: ANY, push: ANY, fetch: /^(prune|prunetags|fsckobjects|recursesubmodules|parallel|writecommitgraph|unpacklimit|output)$/, url: ANY, http: ANY,
  rebase: /^(autosquash|autostash|stat|updaterefs|rebasemerges|missingcommitscheck|abbreviatecommands|forkpoint)$/, rerere: ANY, status: ANY, gc: /^(auto|autodetach|autopacklimit|pruneexpire|worktreepruneexpire|reflogexpire|reflogexpireunreachable|packrefs|logexpiry|aggressivedepth|aggressivewindow)$/, pack: ANY, index: ANY, feature: ANY, i18n: ANY, blame: ANY, grep: ANY, apply: ANY, checkout: ANY, stash: ANY, transfer: ANY, receive: ANY, maintenance: ANY, worktree: ANY, gui: ANY, gitflow: ANY, github: ANY,
};
/** What `git lfs install --local` writes, letter by letter. The program is the person's own, and many projects have these. */
const LFS = new Set(["filter.lfs.clean=git-lfs clean -- %f", "filter.lfs.smudge=git-lfs smudge -- %f", "filter.lfs.process=git-lfs filter-process", "filter.lfs.required=true"]);
/** Settings about others. What address stands there is only visited by a fetch or a push. */
const OTHERS = /^(remote|branch|url|submodule|lfs)\./;
/** A path on another computer. Windows goes there to look, and signs in with the person's name. */
const isFar = (path: string) => /^["'\s]*[\\/](?:[\\/]|\?\?[\\/])./.test(path);

type Setting = { key: string; value: string; scope: string };

function startsNothing({ key, value }: Setting): boolean {
  const section = key.slice(0, key.indexOf("."));
  if (LFS.has(`${key}=${value}`)) return true;
  if (isFar(value) && !OTHERS.test(key)) return false;
  if (key === "core.fsmonitor") return /^(true|false)?$/i.test(value);
  if (key === "extensions.refstorage") return /^(files|reftable)$/i.test(value);
  if (section === "alias") return !value.trim().startsWith("!");
  return Object.hasOwn(HARMLESS, section) && HARMLESS[section]!.test(key.slice(key.lastIndexOf(".") + 1));
}

// --- before Git is started ----------------------------------------------------------------------------------------------------
/** What stands for a file that leads to another computer, or that is too long to be what it says. */
const FAR = "//far";
/** The files that say where a repository lies are one line long. More than this is no such file. */
const SHORT = 4096;
const LONG = 1024 * 1024;
/** Other places of objects that one repository may name. Git follows five of them in a row. */
const MOST_STORES = 20;
/** Settings whose path Git visits while it looks for the repository. All white space is gone from the text by then. */
const VISITS = /(?:worktree|path|file)=[\\/](?:[\\/]|\?\?)|refstorage=[a-z]*:/i;

/** A folder changes with every file in it, and those have marks of their own. */
const stampOf = (path: string): string => {
  const found = look(path);
  return found?.isFile() ? `${found.ctimeMs}:${found.size}:${found.ino}` : found ? "folder" : "";
};
/** What was looked at, and how it stood then. */
type Files = Map<string, string>;

/**
 * Whether the repository leads to another computer. Git would go there with its first step, so this is read without Git, in
 * every folder above, because Git goes on past a `.git` that is none.
 */
async function isAway(from: string, files: Files = new Map()): Promise<boolean> {
  if (computerOf(from) !== undefined) return true;
  /** Undefined when there is no such file. */
  const read = async (path: string, most = SHORT): Promise<string | undefined> => {
    files.set(path, stampOf(path));
    if (farOf(path) !== undefined) return FAR;
    const file = await open(path).catch(() => undefined);
    try {
      const { bytesRead, buffer } = (await file?.read(Buffer.alloc(most + 1), 0, most + 1)) ?? { bytesRead: 0, buffer: undefined };
      return bytesRead > most ? FAR : buffer?.toString("utf8", 0, bytesRead);
    } catch {
      return undefined;
    } finally {
      await file?.close();
    }
  };
  const stores = new Set<string>();
  const leadsAway = async (store: string): Promise<boolean> => {
    if (stores.has(store)) return false;
    if (stores.add(store).size > MOST_STORES) return true;
    for (const line of ((await read(join(store, "info/alternates"))) ?? "").split("\n")) {
      // In quotes a slash can be written as a number.
      if (isFar(line) || /^\s*"/.test(line)) return true;
      if (line.trim() && !line.startsWith("#") && (await leadsAway(resolve(store, line.trim())))) return true;
    }
    return false;
  };
  for (let dir = from; ; dir = dirname(dir)) {
    const link = (await read(join(dir, ".git")))?.replace(/^gitdir:\s*/, "").trim();
    if (link && isFar(link)) return true;
    // A folder can be a repository itself, without the name.
    for (const own of [link ? resolve(dir, link) : join(dir, ".git"), dir]) {
      const head = await read(join(own, "HEAD"));
      if (head === undefined) continue;
      if (head === FAR) return true;
      const common = ((await read(join(own, "commondir"))) ?? "").trim();
      if (isFar(common)) return true;
      const shared = resolve(own, common);
      if (await leadsAway(join(shared, "objects"))) return true;
      for (const folder of new Set([own, shared, join(shared, "objects"), join(shared, "refs")])) {
        const names = await readdir(folder, { withFileTypes: true }).catch(() => []);
        if (names.some((entry) => entry.isSymbolicLink() && farOf(join(folder, entry.name)) !== undefined)) return true;
      }
      for (const path of [join(shared, "config"), join(own, "config.worktree")]) {
        const text = (await read(path, LONG)) ?? "";
        if (isFar(text) || VISITS.test(text.replace(/\\\r?\n|["\s]/g, ""))) return true;
      }
    }
    if (dir === dirname(dir)) return false;
  }
}
/** What Pi looks for in a folder and in all above it before anybody is asked, the first two with what lies in them. */
const LOOKED_FOR = [".pi", ".agents", "AGENTS.override.md", "AGENTS.md", "CLAUDE.md"];
/** Whether opening this folder would already visit another computer: Pi looks for the branch and for instructions as soon as it starts. */
export async function leadsAway(folder: string): Promise<boolean> {
  const from = real(folder);
  if (await isAway(from)) return true;
  const isFarLink = (path: string) => isLink(path) && farOf(path) !== undefined;
  for (let dir = from; ; dir = dirname(dir)) {
    for (const path of LOOKED_FOR.map((name) => join(dir, name))) {
      if (isFarLink(path)) return true;
      for (const name of await readdir(path).catch(() => [])) if (isFarLink(join(path, name))) return true;
    }
    if (dir === dirname(dir)) return false;
  }
}

// --- asking Git ---------------------------------------------------------------------------------------------------------------
/** Milliseconds for each of the questions that come before the first real one. */
const PATIENCE = 3000;
/** Milliseconds after which a Git that failed or was too slow is tried again. */
export const AGAIN = 10_000;
/**
 * No hook, no program that watches files, no write to the index, no folder that is a repository without being called `.git`,
 * and no way to anybody else: not even for what a partial clone left out.
 */
const QUIET = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.quotePath=false", "-c", "protocol.allow=never", "-c", "safe.bareRepository=explicit", "--no-optional-locks", "--no-pager"];
const ALONE = { LC_ALL: "C", GIT_ALLOW_PROTOCOL: "none", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };

const run = async (git: string, at: string, args: string[], timeout: number, extraEnv?: NodeJS.ProcessEnv): Promise<string> =>
  (await promisify(execFile)(git, [...QUIET, ...args], { cwd: at, env: { ...process.env, ...extraEnv, ...ALONE }, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true })).stdout;

/** Where a Mac keeps the Git that comes with Apple's tools: those the person has chosen, then the usual places. */
const appleGits = () => [process.env.DEVELOPER_DIR, "/var/db/xcode_select_link", "/Library/Developer/CommandLineTools", "/Applications/Xcode.app/Contents/Developer"].flatMap((dir) => (dir ? [posix.join(dir, "usr/bin/git")] : []));
/** /usr/bin/git on a Mac only looks for the real one: slowly at first, and without Apple's tools it opens a window that offers them. */
export function gitBehind(path: string, isThere: (path: string) => boolean = existsSync): string | undefined {
  return path === "/usr/bin/git" ? appleGits().find((git) => isThere(git)) : path;
}

/** Git by its whole path. By its name alone Windows looks into the folder first, where a stranger can have put one. */
function gitFor(root: string): string | undefined {
  const isInside = (dir: string) => within(root, real(dir)) && !within(root, real(homedir()));
  const name = process.platform === "win32" ? "git.exe" : "git";
  return (process.env.PATH ?? "").split(delimiter).filter((dir) => isAbsolute(dir) && existsSync(join(dir, name)) && !isInside(dir)).map((dir) => (process.platform === "darwin" ? gitBehind(join(dir, name)) : join(dir, name))).find((path) => path !== undefined);
}
/** An older Git takes `safe.bareRepository` without a word and does not hold to it. */
const OLDEST = [2, 38] as const;
export function isOld(version: string): boolean {
  const [, major = 0, minor = 0] = (/(\d+)\.(\d+)/.exec(version) ?? []).map(Number);
  return major < OLDEST[0] || (major === OLDEST[0] && minor < OLDEST[1]);
}
const versions = new Map<string, Promise<string>>();

/** `yes`: Git may be asked here. `none`: there is no repository. `no`: it would start or visit something, or nobody can tell. */
type Answer = { verdict: "yes" | "none" | "no"; settings: Setting[]; git: string; own: string; shared: string; isSure: boolean };

async function find(at: string, files: Files): Promise<Answer> {
  // Before anything there is looked for.
  if (computerOf(at) !== undefined) return { verdict: "no", settings: [], git: "", own: "", shared: "", isSure: true };
  const root = projectRoot(at);
  const answer: Answer = { verdict: "no", settings: [], git: gitFor(root) ?? "", own: "", shared: "", isSure: true };
  if (!answer.git || (await isAway(at, files))) return answer;
  for (const path of [join(homedir(), ".gitconfig"), join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "git/config")]) files.set(path, stampOf(path));
  try {
    if (!versions.has(answer.git)) versions.set(answer.git, run(answer.git, at, ["--version"], PATIENCE));
    if (isOld(await versions.get(answer.git)!)) return answer;
    // The settings first, without the files they name: every other question would open those.
    const words = (await run(answer.git, at, ["config", "--list", "-z", "--show-scope", "--show-origin", "--no-includes"], PATIENCE)).split("\0");
    const origins = new Set<string>();
    for (let i = 0; i + 2 < words.length; i += 3) {
      const [scope, origin, [key = "", ...value]] = [words[i]!, words[i + 1]!, words[i + 2]!.split("\n")];
      answer.settings.push({ scope, key, value: value.join("\n") });
      if (scope === "local") origins.add(origin.replace(/^file:/, ""));
    }
    if (!answer.settings.every((setting) => !isTheirs(setting) || setting.key === HOOKS || startsNothing(setting))) return answer;
    const [top = "", own = "", shared = "", ...more] = (await run(answer.git, at, ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"], PATIENCE)).replace(/\r?\n$/, "").split(/\r?\n/);
    // On a busy computer Git can fail to open HEAD for a moment. Then it lists the settings as if there were no repository.
    const config = join(resolve(at, shared), "config");
    if (look(config)?.size && ![...origins].some((path) => real(resolve(top, path)) === real(config))) return { ...answer, isSure: false };
    // A setting can send Git to another folder, and then it talks about files that nobody meant.
    return { ...answer, own, shared: resolve(at, shared), verdict: top && !more.length && real(top) === root ? "yes" : "no" };
  } catch (error) {
    versions.delete(answer.git);
    const isThere = [...files].some(([path, stamp]) => stamp && basename(path) === "HEAD");
    const isNone = !isThere && /^fatal: not a git repository/m.test(String((error as { stderr?: string }).stderr));
    return { ...answer, verdict: isNone ? "none" : "no", isSure: isNone };
  }
}
const HOOKS = "core.hookspath";
const isTheirs = ({ scope }: Setting) => scope === "local" || scope === "worktree";

// --- what is remembered -------------------------------------------------------------------------------------------------------
/** Each folder's answer, as long as the files it hangs on stay as they are. */
type Known = { files: Files; until: number; answer?: Answer; coming: Promise<Answer> };
const known = new Map<string, Known>();
/** Folders that somebody wanted to know about who can't wait (askedFor). */
const wanted = new Set<string>();

/** Where a command would start that makes its folder first. */
function standing(folder: string): string {
  let at = real(folder);
  while (!look(at)?.isDirectory() && at !== dirname(at)) at = dirname(at);
  return at;
}
function remembered(at: string): Known | undefined {
  const found = known.get(at);
  return found && Date.now() < found.until && [...found.files].every(([path, stamp]) => stampOf(path) === stamp) ? found : undefined;
}

/** Whether Git may be asked in this folder, and what it says about its settings. */
export function mayAsk(folder: string): Promise<Answer> {
  const at = standing(folder);
  const before = remembered(at);
  if (before) return before.coming;
  const files: Files = new Map();
  const entry: Known = {
    files,
    until: Infinity,
    coming: find(at, files).then((answer) => {
      if (!answer.isSure) entry.until = Date.now() + AGAIN;
      return (entry.answer = answer);
    }),
  };
  known.set(at, entry);
  return entry.coming;
}

/** What Git answers. Undefined where it can't be asked, and when it takes longer than `ms`. */
export async function askGit(folder: string, args: string[], ms = 5000, extraEnv?: NodeJS.ProcessEnv): Promise<string | undefined> {
  const until = performance.now() + ms;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms)));
  const answer = await Promise.race([mayAsk(folder), late]);
  clearTimeout(timer);
  if (answer?.verdict !== "yes") return undefined;
  return run(answer.git, folder, args, Math.max(1, Math.round(until - performance.now())), extraEnv).catch(() => undefined);
}

/** The answer when there is one. If not, the folder is noted for `askAround`. */
function answerNow(folder: string): Answer | undefined {
  const at = standing(folder);
  const answer = remembered(at)?.answer;
  if (!answer) wanted.add(at);
  return answer;
}
/** Asks about every folder that a judgement hung on. False when it hung on none, and it stands. */
export async function askAround(): Promise<boolean> {
  const folders = [...wanted];
  wanted.clear();
  await Promise.all(folders.map(mayAsk));
  return folders.length > 0;
}

// --- what an agent's own Git command would do ---------------------------------------------------------------------------------
const REPOSITORY = 0o160000;
/** Whether an index names another repository. `hash`: the length of its hashes. Throws where it isn't built as Git builds it. */
function namesOther(index: Buffer, hash: number): boolean {
  // Version 4 cuts the names short, so the kind is looked for anywhere. A size or a hash can look like it, and then it counts.
  if (index.readUInt32BE(4) > 3) return index.includes(Buffer.from([0, 0, 0xe0, 0]));
  for (let left = index.readUInt32BE(8), at = 12; left > 0; left--) {
    if (index.readUInt32BE(at + 24) === REPOSITORY) return true;
    const marks = at + 40 + hash;
    const flags = index.readUInt16BE(marks);
    const name = marks + (flags & 0x4000 ? 4 : 2);
    // Git goes by the length that is written there, and only a name too long for it ends at the first zero.
    const end = (flags & 0xfff) < 0xfff ? name + (flags & 0xfff) : index.indexOf(0, name + 0xfff);
    if (end < 0 || index.indexOf(0, name) !== end) return true;
    // Behind each name stand one to eight zeros.
    at += Math.ceil((end + 1 - at) / 8) * 8;
  }
  return false;
}
/** Whether the index holds another repository, whose own settings Git follows too. */
function holdsOthers({ own, shared, settings }: Answer): boolean {
  const hash = settings.some(({ key, value }) => key === "extensions.objectformat" && value === "sha256") ? 32 : 20;
  try {
    const indexes = [join(own, "index"), ...[...new Set([own, shared])].flatMap((dir) => readdirSync(dir).filter((name) => name.startsWith("sharedindex.")).map((name) => join(dir, name)))];
    return indexes.some((path) => existsSync(path) && namesOther(readFileSync(path), hash));
  } catch {
    return true;
  }
}
/**
 * Whether Git, as an agent starts it, runs something that the repository around this folder names. It is the answer from
 * above, and besides that hooks and repositories inside this one, which only our own questions leave out. True as long as
 * nobody has asked (askAround).
 */
export function gitRuns(folder: string): boolean {
  const answer = answerNow(folder);
  if (answer?.verdict !== "yes") return answer?.verdict !== "none";
  if (answer.settings.some((setting) => isTheirs(setting) && setting.key === HOOKS) || holdsOthers(answer)) return true;
  try {
    return readdirSync(join(answer.shared, "hooks")).some((name) => !name.endsWith(".sample") && /^[\w-]+(\.exe)?$/.test(name));
  } catch {
    return false;
  }
}

/** The addresses of each remote, by its name. Undefined as long as nobody has asked (askAround). */
export function remotesOf(folder: string): Map<string, string[]> | undefined {
  const answer = answerNow(folder);
  if (!answer) return undefined;
  const remotes = new Map<string, string[]>();
  for (const { key, value } of answer.settings) {
    const [, name] = /^remote\.(.+)\.(?:push)?url$/s.exec(key) ?? [];
    if (name) remotes.set(name, [...(remotes.get(name) ?? []), value]);
  }
  return remotes;
}
/** What Git's settings call by a name of their own, by that name. `isWhole`: there are no others. Undefined where nobody can tell, or as long as nobody has asked (askAround). */
export function aliasesOf(folder: string): { names: Map<string, string>; isWhole: boolean } | undefined {
  const answer = answerNow(folder);
  if (!answer || (answer.verdict === "no" && !answer.settings.length)) return undefined;
  // A file that the settings take in was not opened.
  const isWhole = !answer.settings.some(({ key }) => /^include(if)?\./.test(key));
  const names = new Map(answer.settings.flatMap(({ key, value }) => { const [, name] = /^alias\.(.+?)(\.command)?$/is.exec(key) ?? []; return name ? [[name.toLowerCase(), value] as const] : []; }));
  return { names, isWhole };
}
