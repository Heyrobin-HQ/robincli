/**
 * Folders that came from the internet in this chat, cloned or unpacked, and what runs something in them. The person is asked
 * once per folder, unless they gave the address themselves (safety.ts). Looking at it stays free.
 */
import { readdirSync } from "node:fs";
import { basename, dirname, extname, relative, resolve } from "node:path";
import { BUILTIN, type Ran, type Report } from "./bash.ts";
import { behind, GIT_VALUES } from "./fetches.ts";
import { isLocal, isText } from "./hosts.ts";
import { cameFrom, carries, isFetched, keep, newlyKept, runsNet, startsNet, TAKES, whence } from "./net.ts";
import { look, real, within } from "./paths.ts";
import { looks } from "./reads.ts";

/** `whose`: the address without what says nothing, "github.com/x/y", or "" where nobody could see it. `of`: the folder that is asked about, "" for a file that was only fetched. `from`: the folder that it was taken out of, whose yes holds for it too. */
export type Brought = { path: string; whose: string; of: string; from?: string };
const known = new Map<string, Brought>();
/** What the chat doesn't keep yet (pi/guard.ts). */
let news: Brought[] = [];
const keyed = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
function bring(one: Brought): void {
  if (known.has(keyed(one.path))) return;
  known.set(keyed(one.path), one);
  news.push(one);
}
export const newlyBrought = (): Brought[] => [...newlyKept().map(([path, whose]) => ({ path, whose, of: "" })), ...news.splice(0)];
/** What a chat that is opened again had kept. */
export function recall(all: readonly Brought[]): void {
  for (const one of all) if (one.of) known.set(keyed(one.path), one);
    else keep(one.path, one.whose);
  newlyKept();
}

/** Whether something in this folder was cloned or unpacked in this chat, or all of it. */
export const holdsTheirs = (folder: string): boolean => [...known.values()].some(({ of }) => of !== "" && within(real(folder), real(of)));

/** Whether a file lies in what was cloned or unpacked in this chat. */
export const isTheirs = (path: string): boolean => [...known.values()].some(({ of }) => of !== "" && within(real(of), real(path)));

/** Whose something is, in as few words as say it. A project on GitHub is the same by all of its addresses. */
export function whoseIs(address: string): string {
  const plain = address.replace(/^[a-z][\w+.-]*:\/\//i, "").replace(/^[^@/\s]*@/, "").replace(/[?#].*$/s, "").replace(/^([\w.-]+):(?!\d+(\/|$))/, "$1/").replace(/\/+$/, "").replace(/\.git$/, "");
  const [host = "", ...rest] = plain.split("/");
  const name = host.toLowerCase();
  if (/^((www|codeload|raw|api)\.)?github(usercontent)?\.com$/.test(name)) return ["github.com", ...(rest[0] === "repos" ? rest.slice(1) : rest).slice(0, 2)].join("/");
  return [name, ...rest].join("/").slice(0, 80);
}
/** Whether the person has written this address themselves, or a page below it. */
export const isTyped = (whose: string, typed: readonly string[]): boolean =>
  whose !== "" && typed.some((text) => text.split(/[\s"'`<>()[\]]+/).some((word) => `${whoseIs(word.replace(/[.,;:!?]+$/, ""))}/`.toLowerCase().startsWith(`${whose.toLowerCase()}/`)));
/** What the folder is called in a question. */
export const calledHere = ({ of }: Brought, root: string): string => (within(root, of) ? (relative(root, of) || basename(root)).replaceAll("\\", "/") : of);

// --- what a line brings -----------------------------------------------------------------------------------------------------
type Lands = { whose: string; into: string; isFolder: boolean; isBeside?: true; from?: string };
/** What a yes for something else covers it with. */
const outOf = (one: Brought | undefined) => (one?.of ? { from: one.from ?? one.of } : {});
const after = (args: readonly string[], option: RegExp): string | undefined => {
  for (const [i, arg] of args.entries()) {
    const [, glued] = option.exec(arg) ?? [];
    if (glued !== undefined) return glued || args[i + 1];
  }
  return undefined;
};
/** Where a command puts something from the internet. `isFolder`: that folder is all theirs. `isBeside`: it makes one in there, and nobody can tell its name. */
function landsOf(ran: Ran, all: readonly Ran[], code: readonly string[]): Lands | undefined {
  const { name, args, at = "", paths, touches } = ran;
  const there = (word = ".") => resolve(at, word);
  const cloned = (address: string | undefined, folder: string | undefined): Lands | undefined => {
    if (!address || /^(\.{0,2}[\\/]|~|[a-z]:[\\/]|file:)/i.test(address)) return undefined;
    const isSeen = !/[$`]/.test(address);
    const whose = isSeen ? whoseIs(address) : "";
    if (isSeen && (!/[:/]/.test(address) || isLocal(whose.split("/")[0]!.replace(/:\d+$/, "")))) return undefined;
    if (!isSeen && folder === undefined) return { whose, into: there(), isFolder: false, isBeside: true };
    return { whose, into: there(folder ?? basename(address.replace(/\/+$/, "").replace(/\.git$/, "").replace(/^.*:/, ""))), isFolder: true };
  };
  if (/^(git|hg)$/.test(name) && args[0] === "clone") return cloned(...(behind(args.slice(1), (option) => GIT_VALUES.test(option)).slice(0, 2) as [string?, string?]));
  if (name === "git" && args[0] === "submodule" && args[1] === "add") return cloned(...(behind(args.slice(2), (option) => GIT_VALUES.test(option)).slice(0, 2) as [string?, string?]));
  const short = name === "gh" && args[0] === "repo" && args[1] === "clone" ? args.slice(2) : /^(degit|tiged|giget)$/.test(name) ? args : undefined;
  if (short) {
    const [project = "", folder] = short.filter((arg) => !arg.startsWith("-"));
    const path = project.replace(/^(github|gh):/, "").replace(/#.*$/, "");
    return cloned(/^[\w.-]+\/[\w.-]+$/.test(path) ? `github.com/${path}` : path, folder);
  }
  if (name === "gh" && args[0] === "release" && args[1] === "download") {
    const project = after(args, /^(?:-R|--repo(?:=|$))(.*)$/s);
    return { whose: project ? whoseIs(/^[\w.-]+\/[\w.-]+$/.test(project) ? `github.com/${project}` : project) : "", into: there(after(args, /^(?:-D|--dir(?:=|$))(.*)$/s) ?? dirname(after(args, /^(?:-O|--output(?:=|$))(.*)$/s) ?? "x")), isFolder: false };
  }
  // An archive that was fetched, or that comes in from there.
  const opened = /^(python[\d.]*|py)$/.test(name) ? [...args, ...code].filter((text) => /extractall|unpack_archive/.test(text)).flatMap((text) => [...text.matchAll(/(["'])([^"'\n]+)\1/g)].map(([, , word]) => there(word))) : [];
  const files = [...paths, ...touches, ...opened];
  if (!carries(ran) && !files.some((path) => isFetched(path) || folderOf(path))) return undefined;
  const from = files.map((path) => whence(path) ?? folderOf(path)?.whose).find(Boolean) ?? cameFrom(all);
  const unpacked = (folder: string | undefined): Lands => ({ whose: from && whoseIs(from), into: there(folder), isFolder: false, ...outOf(files.map(folderOf).find(Boolean)) });
  const [first = ""] = args;
  if (/^(bsd|g)?tar$/.test(name)) return /^-?[a-zA-Z]*x/.test(first) || args.some((arg) => /^(-[a-zA-Z]*x[a-zA-Z]*|--extract|--get)$/.test(arg)) ? unpacked(after(args, /^(?:-C|--directory(?:=|$)|--cd(?:=|$))(.*)$/s)) : undefined;
  if (name === "unzip") return args.some((arg) => /^-[a-zA-Z]*[lptvZ]/.test(arg)) ? undefined : unpacked(after(args, /^-d(.*)$/s));
  if (/^7z[az]?$/.test(name)) return /^[xe]$/.test(first) ? unpacked(after(args, /^-o(.+)$/s)) : undefined;
  if (/^(unar|dpkg-source|cabextract)$/.test(name)) return unpacked(undefined);
  if (name === "expand-archive") return unpacked(after(args, /^-dest\w*(?::(.*)|$)/is) ?? args.filter((arg) => !arg.startsWith("-"))[1]);
  if (opened.length) return unpacked(undefined);
  // What is taken out of such a folder is as foreign elsewhere.
  if (/^(cp|mv|ln|rsync|copy-item|move-item)$/.test(name) && paths.length > 1) {
    const to = paths.at(-1)!;
    const sources = paths.slice(0, -1);
    if (folderOf(to) || !sources.some((path) => folderOf(path))) return undefined;
    const isMany = args.some((arg) => /[*?]/.test(arg)) || /\/$/.test(args.filter((arg) => !arg.startsWith("-"))[0] ?? "");
    const isThere = look(to)?.isDirectory() === true;
    const source = sources.find((path) => folderOf(path))!;
    return { whose: whoseIs(from), ...outOf(folderOf(source)), ...(isThere && !isMany ? { into: resolve(to, basename(source)), isFolder: true } : { into: to, isFolder: !isThere }) };
  }
  return undefined;
}

/** A folder that something was unpacked into beside what was there. Whatever is new in it after that line is theirs. */
type Waits = { into: string; whose: string; before: ReadonlySet<string>; from?: string };
let waiting: { line: string; all: Waits[] } = { line: "", all: [] };
const inside = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};
/** What has come since the line before. `line`: the one that is judged now, whose own things aren't there yet. `isOver`: nothing more comes. */
export function arrived(line?: string, isOver = false): void {
  if (line === waiting.line) return;
  // What goes on in the background is not there yet, so it is waited for.
  waiting.all = waiting.all.filter(({ into, whose, before, from }) => {
    const fresh = inside(into).filter((name) => !before.has(name));
    for (const name of fresh) bring({ path: resolve(into, name), whose, of: fresh.length > 1 ? into : resolve(into, name), ...(from ? { from } : {}) });
    return !fresh.length && !isOver;
  });
  if (line !== undefined) waiting.line = line;
}

const folderOf = (path: string | undefined): Brought | undefined => {
  if (path === undefined || !known.size) return undefined;
  for (let at = path; ; at = dirname(at)) {
    const found = known.get(keyed(at));
    if (found) return found;
    if (dirname(at) === at) return undefined;
  }
};

// --- what a line runs -------------------------------------------------------------------------------------------------------
/** Programs that only move files around, pack or fetch them. Git runs nothing of a folder that it cloned. */
const HANDLES = /^(ffmpeg|ffprobe|magick|identify|code|rm|rmdir|mkdir|mktemp|touch|chmod|chown|cp|mv|ln|install|(bsd|g)?tar|unzip|zip|7z[az]?|unar|g(un)?zip|zcat|(un)?xz|xzcat|b(un)?zip2|(un)?zstd|cabextract|dpkg-source|dd|rsync|truncate|shred|curl|wget|iwr|irm|invoke-(webrequest|restmethod)|aria2c|fetch|https?|xh|gh|hg|md5sum|sha\d*sum|shasum|b2sum|cksum|base64|xxd|od|hexdump|strings|nm|objdump|readelf|size|patch|iconv|dos2unix|expand-archive|copy-item|move-item|remove-item|new-item|get-\w+|set-content|add-content|out-\w+|write-\w+|gc|gci|gi|sls|start-bitstransfer|select-\w+|where-object|foreach-object|test-path|join-path|resolve-path|unblock-file|cloc|tokei|scc|bat|batcat|glow|eza|exa|lsd|hexyl|env|sudo|doas|time|timeout|nohup|nice|ionice|stdbuf|command|builtin|exec|xargs|parallel|flock|setsid|ssh|scp|ps|pgrep|pkill|killall|lsof|ss|netstat)$/;
/** These work on the whole computer, or on what stands among their words. Where they are started doesn't matter to them. */
const ANYWHERE = /^(apt(-get)?|dpkg|brew|dnf|yum|apk|pacman|choco|winget|scoop|systemctl|service|pip[\d.]*|pipx|kubectl)$/;
/** With these a plain word is the name of a package, and a folder has a slash or stands behind an option. */
const BY_NAME = /^(npm|npx|pnpm|pnpx|yarn|bunx|uvx|gem|composer|apt(-get)?|dpkg|brew|dnf|yum|apk|pacman|choco|winget|scoop|pip[\d.]*|pipx)$/;
const BUILDS = /^(build|buildx|bake|compose|stack)$/;
const isAnywhere = ({ name, args }: Ran) => ANYWHERE.test(name) || (/^(docker|podman|nerdctl)$/.test(name) && !args.some((arg) => BUILDS.test(arg)));
const ASKS_ITSELF = /^(--?v(ersion)?|-V+|--help|-h|-\?|version|help)$/;
/** Modules of Python's own that take nothing from the folder they are started in. */
const PLAIN_MODULE = /^(json\.tool|venv|zipfile|tarfile|http\.server|py_compile|base64|site|sysconfig)$/;
/** What Python itself brings. */
const OWN = /^(__future__|abc|argparse|array|ast|asyncio|base64|binascii|bisect|bz2|codecs|collections|concurrent|configparser|contextlib|copy|csv|ctypes|dataclasses|datetime|decimal|difflib|email|enum|errno|filecmp|fnmatch|fractions|functools|getpass|glob|gzip|hashlib|heapq|hmac|html|http|importlib|inspect|io|ipaddress|itertools|json|locale|logging|lzma|math|mimetypes|multiprocessing|operator|os|pathlib|pickle|platform|pprint|queue|random|re|secrets|select|shlex|shutil|signal|socket|sqlite3|ssl|stat|statistics|string|struct|subprocess|sys|sysconfig|tarfile|tempfile|textwrap|threading|time|timeit|tomllib|traceback|types|typing|unicodedata|unittest|urllib|uuid|warnings|weakref|xml|zipfile|zlib)$/;
/** The modules that Python's code loads by a name alone, without the usual ones of Python's own. */
const imports = (code: string) =>
  [...code.matchAll(/(?:^|;)[^\S\n]*(?:from\s+([\w.]+)\s+import\b|import\s+([\w., ]+))/gm)]
    .flatMap(([, from, plain]) => (from ?? plain)!.split(",").map((one) => one.trim().split(/[.\s]/)[0]!))
    .filter((one) => one && !OWN.test(one));
/** Behind these stands code, not a file. A shell's `-e` is something else. */
const CODE = /^(-[a-zA-Z]*[ceE]|-p|--(eval|print|command|execute))$/;
const CODE_POWERSHELL = /^-(c(om\w*)?|e(c|nc?\w*)?)$/i;
const SHELL = /^((ba|z|da|k|a|c|tc|fi)?sh|source|\.)$/;

/** The folders that a line runs something of, each as it was brought. */
export function runsTheirs(found: Report, line: string): Brought[] {
  arrived(line);
  const { ran } = found;
  const hits: Brought[] = [];
  /** Folders that stand in the way of a name that this line itself brings into a folder which was there before. */
  const now: Waits[] = [];
  const theirs = (path: string | undefined): Brought | undefined => {
    const there = folderOf(path);
    if (there || path === undefined) return there;
    const wait = now.find(({ into }) => within(into, path) && path !== into);
    if (!wait) return undefined;
    const top = path.slice(wait.into.length).split(/[\\/]/).find(Boolean)!;
    return wait.before.has(top) ? undefined : { path: resolve(wait.into, top), whose: wait.whose, of: resolve(wait.into, top), ...(wait.from ? { from: wait.from } : {}) };
  };
  let isLost: Brought | undefined;
  /** Whose the files are that a program names. A package that is installed by its name is no file. */
  const named = ({ name, args, at, paths, touches, reads }: Ran, as = name) => {
    const isPath = (word: string, i: number) => (/[\\/]|^\.{1,2}(\[|$)/.test(word) && !/:\/\//.test(word)) || /^(-[a-z]*[rcefC]|--(requirement|constraint|editable|file\w*|prefix|cwd|dir))$/.test(args[i - 1] ?? "");
    return (BY_NAME.test(as) && at !== undefined ? [...args.filter(isPath).map((word) => resolve(at, word.replace(/\[.*$/, ""))), ...reads] : [...paths, ...touches, ...reads]).map(theirs).find(Boolean);
  };
  for (const [i, each] of ran.entries()) {
    const { name, args, at, program, paths, reads, stdin, isTheirs } = each;
    const hit = (one: Brought | undefined) => one && !hits.includes(one) && hits.push(one);
    // `-OutFile x` behind a bracket of PowerShell's is no program.
    if (!isTheirs && !name.startsWith("-")) {
      const isLanguage = TAKES.test(name);
      // `sh -c "$(cat y/run.sh)"`, `eval "$(cat y/env)"`, `. <(cat y/env)`
      const text = each.fed.length ? ran.slice(0, i).flatMap((other) => [...other.paths, ...other.reads]).map(theirs).find(Boolean) : undefined;
      const isIn = theirs(at) ?? (at === undefined ? isLost : undefined);
      const file = (word: string) => theirs(at === undefined ? undefined : resolve(at, word)) ?? (at === undefined && !/^([\\/]|[a-z]:)/i.test(word) ? isLost : undefined);
      if (program) hit(theirs(program));
      else if (/^\.{1,2}[\\/]/.test(each.typed)) hit(isLost);
      if (name === "eval") hit(text);
      else if (isLanguage) {
        let last: Brought | undefined;
        const texts = args.filter((_, at) => (SHELL.test(name) ? /^-[a-zA-Z]*c$/ : /^(powershell|pwsh)$/.test(name) ? CODE_POWERSHELL : CODE).test(args[at - 1] ?? ""));
        const module = args.find((_, i) => args[i - 1] === "-m");
        const isFile = (word: string) => !texts.includes(word) && word !== `${module?.replaceAll(".", "/")}.py` && (last = file(word)) !== undefined;
        // What an earlier command printed out of it, and what stands behind `<`.
        const input = stdin === "none" ? undefined : (reads.map(theirs).find(Boolean) ?? (stdin === "pipe" ? ran.slice(0, i).flatMap((other) => other.paths).map(theirs).find(Boolean) : undefined));
        if (runsNet(name, args.map((word) => ({ word, net: text !== undefined && (each.fed.includes(word) || word.startsWith("/dev/fd/")) })), input !== undefined, isFile)) hit(last ?? input ?? text);
        if (module && !PLAIN_MODULE.test(module)) hit((ANYWHERE.test(module) ? undefined : isIn) ?? named(each, module));
        const code = [...args, ...found.code].filter((word) => /[\s;(]/.test(word));
        if (code.some((word) => startsNet(word, isFile))) hit(last);
        // What isn't cloned yet can hold anything.
        if (isIn && at !== undefined && /^py/.test(name) && code.some((word) => imports(word).some((one) => !look(at) || look(resolve(at, one)) || look(resolve(at, `${one}.py`))))) hit(isIn);
      } else if (!(isText(name) || BUILTIN.test(name) || HANDLES.test(name) || looks(name, args) || (args.length > 0 && args.every((arg) => ASKS_ITSELF.test(arg))))) hit((isAnywhere(each) ? undefined : isIn) ?? named(each));
    }
    // `cat y/run.sh > a.sh`, `cat y/run.sh | tee a.sh`
    for (const { by, paths: into } of found.put ?? []) {
      if (by.at(-1) !== each) continue;
      const source = [...by, ...(stdin === "pipe" ? ran.slice(0, i) : [])].flatMap((one) => [...one.paths, ...one.reads]).filter((path) => !into.includes(path)).map(theirs).find(Boolean);
      if (source) for (const path of into) if (!folderOf(path) && !path.startsWith("/dev/")) bring({ path, whose: source.whose, of: path, ...outOf(source) });
    }
    // What was packed alone comes out under its name without the ending.
    if (/^(g(un)?zip|(un)?xz|b(un)?zip2|(un)?zstd)$/.test(name)) for (const path of paths) if (isFetched(path)) keep(path.slice(0, path.length - extname(path).length), whence(path));
    const lands = landsOf(each, ran.slice(0, i + 1), found.code);
    if (!lands) continue;
    const before = inside(lands.into);
    const from = lands.from ? { from: lands.from } : {};
    // An empty folder is all theirs then. The project itself is, too, when it was empty.
    if (lands.isFolder || (!before.length && !lands.isBeside)) bring({ path: lands.into, whose: lands.whose, of: lands.into, ...from });
    else now.push({ into: lands.into, whose: lands.whose, before: new Set(before), ...from });
    isLost = { path: lands.into, whose: lands.whose, of: lands.into, ...from };
  }
  if (now.length) waiting = { line, all: [...waiting.all.filter(({ into }) => !now.some((one) => one.into === into)), ...now] };
  return hits;
}
