/**
 * What came from the internet, and who would run it. A shell and every language take their orders from a text, from what
 * comes in, or from a file. Where that was brought by a program for the web, a stranger's script runs, and the person is
 * asked (safety.ts). bash.ts follows the words, and here stands what counts as brought.
 */
import { basename, extname, resolve } from "node:path";
import type { Ran } from "./bash.ts";
import { fits } from "./globs.ts";
import { isLocal, OPENS, web } from "./hosts.ts";

const FETCHES = /^(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|aria2c|fetch|http|https|xh)$/;
/** Programs that show names, sizes and numbers of files, or nothing at all. */
const NO_CONTENT = /^(ls|dir|stat|file|du|wc|test|\[|basename|dirname|realpath|readlink|md5sum|sha\d*sum|b2sum|cksum|chmod|chown|touch|mkdir|rm|rmdir|mv|cp|ln|echo|printf|which|type|git)$/;

/** Files that were fetched since we started, and what was made of them, each with its address. Whoever runs one runs a script from the internet, also a call later. */
const fetched = new Map<string, string>();
/** Those that the chat doesn't keep yet (brought.ts). */
const late: [path: string, whose: string][] = [];
const keyed = (path: string) => (process.platform === "win32" ? path.toLowerCase() : path);
export function keep(path: string, whose = ""): void {
  // `tee >(bash)` writes to a door that holds something else in the next line.
  if (/^(\w:)?[\\/]dev[\\/]fd[\\/]/.test(path)) return;
  if (!fetched.has(keyed(path)) || (whose && fetched.get(keyed(path)) !== whose)) late.push([path, whose]);
  fetched.set(keyed(path), whose);
}
export const newlyKept = (): [path: string, whose: string][] => late.splice(0);
/** The address of a fetched file, where anybody could see it. */
export const whence = (path: string): string | undefined => fetched.get(keyed(path)) || undefined;
export const isFetched = (path: string | undefined): boolean => path !== undefined && fetched.has(keyed(path));
/** Whether a pattern finds one of them, there already or not: `sh later*.sh`. A double star stands for folders at any depth. */
export function findsFetched(pattern: string): boolean {
  const plain = (path: string) => keyed(path).replaceAll("\\", "/");
  return [...fetched.keys()].some((path) => fits(plain(pattern), plain(path), "one folder"));
}

/** Programs that got something from the internet, as a word or as what comes in. */
const carriers = new WeakSet<Ran>();
export const carry = (ran: Ran): void => void carriers.add(ran);
export const carries = (ran: Ran): boolean => carriers.has(ran);

/** What stands behind an option, glued to it or as the next word. */
const behind = (args: readonly string[], option: RegExp) => args.flatMap((arg, i) => option.exec(arg)?.slice(1).map((glued) => glued || (args[i + 1] ?? "")) ?? []);
/** Whether curl and wget put it into a file there: `-` and `/dev/stdout` are none. */
export const isFile = (word: string): boolean => word !== "" && !/^-$|^\/dev\/(?!null$)|^\/proc\//.test(word);
/** What curl counts itself, and nothing that the other side has said. */
const COUNTS = /^(%\{(http_code|response_code|exitcode|num_\w+|size_\w+|speed_\w+|time_\w+)\}|[^%])*$/;
/** What sends curl elsewhere than its address says. */
const ELSEWHERE = /^(-[a-zA-Z]*[Kx]|--(config|\w*proxy|connect-to|resolve|socks\w*))/;
/** Whether this program fetches from the internet. This computer is none of it. */
export function goesOut({ name, args, exact }: Ran): boolean {
  if (!FETCHES.test(name)) return false;
  const hosts = args.flatMap((arg) => web([arg]));
  return !exact || !hosts.length || !hosts.every(isLocal) || args.some((arg) => ELSEWHERE.test(arg));
}
/** The address that these programs have something from: the last one they fetched, or that of a file. */
export const cameFrom = (ran: readonly Ran[]): string => ran.flatMap((each) => (goesOut(each) ? each.args.filter((arg) => /^\w+:\/\//.test(arg)) : [...each.paths, ...each.reads].flatMap((path) => whence(path) ?? []))).at(-1) ?? "";
/** Whether it prints what it gets there. */
function printsPage({ name, args }: Ran): boolean {
  if (name === "wget") {
    const into = behind(args, /^(?:-[a-zA-Z]*O|--output-document(?:=|$))(.*)$/s);
    return into.length > 0 && !into.every(isFile);
  }
  if (name !== "curl") return true;
  const saved = behind(args, /^(?:-[sSfLIkgvN46#]*o|--output(?:=|$))(.*)$/s).filter(isFile).length + args.filter((arg) => /^(-[sSfLIkgvN46#]*O|--remote-name)$/.test(arg)).length;
  if (saved < Math.max(1, args.filter((arg) => /^\w+:\/\//.test(arg)).length)) return true;
  return !behind(args, /^(?:-[sSfLIkgvN46#]*w|--write-out(?:=|$))(.*)$/s).every((format) => COUNTS.test(format)) || !behind(args, /^(?:-[sSfLIkgvN46#]*D|--dump-header(?:=|$))(.*)$/s).every(isFile);
}
/** Whether something that came from the internet can stand in what these programs print. */
export const printsNet = (ran: readonly Ran[]): boolean =>
  ran.some((each) => (FETCHES.test(each.name) ? goesOut(each) && printsPage(each) : /^(echo|printf)$/.test(each.name) ? carriers.has(each) : !NO_CONTENT.test(each.name) && (carriers.has(each) || [...each.paths, ...each.reads].some(isFetched))));
/** Whether what these programs write is made of it. A copy is, whatever it is called. */
export const makesNet = (ran: readonly Ran[]): boolean => printsNet(ran) || ran.some((each) => goesOut(each) || (/^(cp|mv|ln|install|rsync|dd)$/.test(each.name) && [...each.paths, ...each.touches].some(isFetched)));

const COMPILES = /^([\w-]+-)?(gcc|g\+\+|cc|c\+\+|clang(\+\+)?|tcc|rustc|ghc|swiftc|gfortran|nim|tsc|esbuild)([-\d.]*)$/;
/** What a compiler makes of a fetched file is as foreign: `gcc x.c && ./a.out`. */
export function compiled({ name, args, paths, at }: Ran): void {
  const source = paths.find(isFetched);
  if (at === undefined || source === undefined || !(COMPILES.test(name) || (name === "go" && args[0] === "build"))) return;
  const named = behind(args, /^(?:-o|--out(?:file|put|dir)?(?:=|$))(.*)$/s);
  const stem = basename(source, extname(source));
  for (const made of named.length ? named : ["a.out", "a", stem, `${stem}.o`, `${stem}.js`]) for (const end of ["", ".exe"]) keep(resolve(at, `${made}${end}`), whence(source));
}

/** Whoever takes orders: shells, languages and databases. */
export const TAKES = /^((ba|z|da|k|a|c|tc|fi)?sh|source|\.|cmd|powershell|pwsh|nu|xonsh|node(js)?|bun|deno|tsx|ts-node|python[\d.]*|pypy3?|py|ruby|perl|php|lua[\d.]*|luajit|osascript|[gmn]?awk|tclsh|wish|expect|rscript|r|julia|groovy|scala|swift|kotlin|java|jshell|go|elixir|iex|erl|escript|raku|racket|guile|sbcl|clisp|ocaml|octave|ghci|runghc|runhaskell|gdb|invoke-expression|psql|mysql|mariadb|sqlite3|mongosh|duckdb)$/;
const DATABASE = /^(psql|mysql|mariadb|sqlite3|mongosh|duckdb)$/;
/** Behind these stand the orders themselves, or the file with them. */
const TOLD = /^(-[a-zA-Z]*[cefpr]|--(eval|print|command|execute|expression|file|require|import|loader)|\/{1,2}[ck])$/i;
const TOLD_DATABASE = /^(-[a-zA-Z]*[cef]|--(command|execute|file|eval))$/;
/** What stands behind these is no file to run. */
const VALUED = /^(-[WXIMdC]|--(input-type|conditions|env-file|config|import-map))$/;
/** PowerShell takes its own cut short: `-ep Bypass`, `-w hidden`. */
const VALUED_POWERSHELL = /^-(ex\w*|ep|w\w*|v\w*|of?|out\w*|if|inp\w*|config\w*|custom\w*|settings\w*|psc\w*)$/i;
/** What a program is told instead of a file when it is to read what comes in. */
const STDIN = /^(-|\/dev\/(stdin|fd\/\d+)|\/proc\/(self|thread-self)\/fd\/\d+)$/;

/** A word of a command, and whether it came from the internet. */
type Said = { word: string; net: boolean };
/** Whether a program takes its orders from the internet. `isNet`: what comes in is from there. `isTheirs`: whether a file is. */
export function runsNet(name: string, all: readonly Said[], isNet: boolean, isTheirs: (word: string) => boolean): boolean {
  if (!TAKES.test(name)) return false;
  // `deno run -`, `go run a.go`, `deno eval TEXT`
  const [isEval, args] = [all[0]?.word === "eval", all.slice(/^(run|eval)$/.test(all[0]?.word ?? "") ? 1 : 0)];
  const isPowerShell = /^(powershell|pwsh)$/.test(name);
  // `pwsh -wd y -File run.ps1` runs y/run.ps1.
  const folder = isPowerShell ? args.find((_, i) => /^-(wd|wo\w*)$/i.test(args[i - 1]?.word ?? ""))?.word : undefined;
  if (folder !== undefined && isTheirs(folder)) return true;
  const comes = ({ word, net }: Said) => net || (STDIN.test(word) ? isNet : isTheirs(word) || (folder !== undefined && isTheirs(`${folder}/${word}`)));
  const isDatabase = DATABASE.test(name);
  const told = args.filter((_, i) => (isDatabase ? TOLD_DATABASE : TOLD).test(args[i - 1]?.word ?? ""));
  const isModule = ({ word }: Said, i: number) => args[i - 1]?.word === "-m" && isTheirs(`${word.replaceAll(".", "/")}.py`);
  if (told.some(comes) || args.some(isModule) || args.some(({ word, net }) => net && /^(-[a-zA-Z]|--[\w-]+=)/.test(word))) return true;
  const valued = isPowerShell ? VALUED_POWERSHELL : VALUED;
  const first = args.find(({ word }, i) => (!word.startsWith("-") || word === "-") && !valued.test(args[i - 1]?.word ?? ""));
  // What awk works on is data, and its first word is the text.
  if (/awk$/.test(name)) return !told.length && first?.net === true;
  if (isDatabase) return !told.length && (isNet || args.some(({ net }) => net));
  // What stands behind a module belongs to the module.
  if (first && (isEval || args[args.indexOf(first) - 1]?.word === "-m")) return first.net;
  return first ? comes(first) : isNet && !told.length;
}

/** What a program shows when it opens it. Anything else can start something. */
const SHOWN = /\.(png|jpe?g|gif|webp|avif|bmp|tiff?|heic|ico|svg|psd|pdf|csv|tsv|txt|md|log|json|ya?ml|toml|xml|html?|css|docx|xlsx|pptx|od[tsp]|rtf|epub|mp[34]|m4[av]|mov|mkv|webm|avi|wav|flac|og[gv]|srt|vtt|ttf|otf|woff2?|zip|7z|rar|tar|t?gz|xz|bz2)$/i;
/** Programs that install or run the files among their words, and where they do more than that, the word that says so. */
const STARTS: [name: RegExp, by?: RegExp][] = [
  [/^(msiexec|wscript|cscript|mshta|regedit|regsvr32|rundll32|installutil|mono|wine(64)?|installer|add-appx(provisioned)?package|import-module|ipmo|invoke-command|icm|start-job|start-threadjob)$/],
  [/^reg$/, /^import$/i],
  [/^[gn]?make$/, /^(-f|--(make)?file(=.*)?)$/],
  [/^(just|sed)$/, /^(-[nErsuz]*f|--(justfile|file)(=.*)?)$/],
  [/^dpkg$/, /^(-i|--(install|unpack))$/],
  [/^rpm$/, /^(-(?![a-zA-Z]*[qVeK])[a-zA-Z]*[iUF][a-zA-Z]*|--(install|upgrade|freshen|reinstall))$/],
  [/^pacman$/, /^(-[a-zA-Z]*U[a-zA-Z]*|--upgrade)$/],
  [/^(apt|apt-get|aptitude|dnf|yum|zypper|apk|snap|flatpak|brew|choco|winget|scoop|gem|luarocks|composer)$/, /^(install|reinstall|localinstall|add|in|try|run)$/],
  [/^(pip[\d.]*|pipx|uvx?|conda|mamba|poetry|pdm)$/, /^(install|add|run|tool|--with|--from|--spec)$/],
  [/^(npm|pnpm|yarn|bun)$/, /^(i|in|ins|install|add|exec|x|dlx|link|global)$/],
  [/^(npx|pnpx|bunx)$/],
  [/^(code|code-insiders|codium|cursor|windsurf)$/, /^--install-extension(=.*)?$/],
];
/** With these a plain word is the name of a package, and a file has a slash or such an ending. */
const PACKAGES = /^(npm|pnpm|yarn|bun|npx|pnpx|bunx|pip[\d.]*|pipx|uvx?|conda|mamba|poetry|pdm|gem|composer|luarocks|apt|apt-get|aptitude|dnf|yum|zypper|apk|snap|flatpak|brew|choco|winget|scoop)$/;
const PACKED = /[\\/]|\.(whl|t?gz|tar|zip|bz2|xz|deb|rpm|apk|gem|nupkg|snap|flatpak(ref)?|phar|rock)$/i;
/** Whether a file that was fetched is opened, installed or run by another program: `start x.exe`, `msiexec /i x.msi`, `pip install x.whl`. */
export function startsFetched(ran: readonly Ran[]): boolean {
  return ran.some((each) => {
    // `python -m pip install x.whl`
    const [name, args] = each.args[0] === "-m" ? [each.args[1] ?? "", each.args.slice(2)] : [each.name, each.args];
    if (PACKAGES.test(name) ? !args.some((arg) => PACKED.test(arg) && isFetched(resolve(each.at ?? "", arg.replace(/^file:/, "")))) : ![...each.paths, ...each.touches].some(isFetched)) return false;
    if (OPENS.test(name)) return [...each.paths, ...each.touches].some((path) => isFetched(path) && !SHOWN.test(path));
    return STARTS.some(([program, by]) => program.test(name) && (!by || args.some((arg) => by.test(arg))));
  });
}

/** Code that runs a text, and code that loads another file. */
const RUNS_TEXT = /(?<![.\w])(exec|eval|execfile|Function)\s*\(|\b(runpy|run_path|import_module|SourceFileLoader|instance_eval|class_eval|loadstring|runIn\w*Context)\b/;
const LOADS = /(?<![.\w])(?:require|require_once|include|include_once|import|load|loadfile|dofile|source)\s*\(?\s*(["'`])([^"'`\n]+)\1/g;
/** Whether code runs a file that was fetched: `exec(open('a').read())`. */
export const startsNet = (code: string, isTheirs: (word: string) => boolean): boolean =>
  [...(RUNS_TEXT.test(code) ? code.matchAll(/(["'`])([^"'`\n]+)\1/g) : code.matchAll(LOADS))].some(([, , word]) => isTheirs(word!));

/** The same for PowerShell, whose lines commands.ts reads: what it fetches into a file, and whether it runs such a file. */
export function startedNet(ran: readonly Ran[]): boolean {
  for (const { name, args, at } of ran) if (at !== undefined && FETCHES.test(name)) for (const file of behind(args, /^-o(?:u\w*)?$()/i)) if (file) keep(resolve(at, file));
  ran.forEach(compiled);
  return ran.some(({ program }) => isFetched(program)) || (ran.some(({ name }) => /^(iex|invoke-expression)$/.test(name)) && ran.some(({ paths }) => paths.some(isFetched)));
}
