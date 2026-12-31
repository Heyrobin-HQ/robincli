/**
 * What only fetches: a command that takes an address and says nothing beside it. It is asked the way round of reads.ts. One
 * program of three passes with options from a short list, and all else counts as more. Two rules hang on it: what a page or a
 * search brought opens for this alone (web.ts), and a few places everybody builds from need no yes (safety.ts).
 */
import { resolve } from "node:path";
import type { Ran, Report } from "./bash.ts";
import type { Address } from "./hosts.ts";

/**
 * `follows`: the other side can send it on to another address. `tells`: a word goes along that the address doesn't show.
 * `makes`: what it puts down under a name of its own, "" where nobody can tell. What stands behind `-o` is read by bash.ts.
 */
export type Fetch = { follows: boolean; tells: boolean; makes: string[]; isPip?: boolean };

/** A word that nobody can tell stands as it was typed. In quotes it is one word all the same. */
const isOneWord = (word: string | undefined): word is string => word !== undefined && (!/[$`]/.test(word) || /^".*"$/s.test(word));
const isNumber = (word = "") => /^\d{1,4}$/.test(word);
/** What curl prints when it is done. The other side never sees it. It can come from a file, and go into one. */
const isFormat = (word: string | undefined) => /^(?!@)[^$`]+$/.test(word ?? "") && !/%output/i.test(word!);
/** Which kind of answer is wanted. In these letters no second line fits and no file. */
const isKind = (word = "") => /^Accept:[\w.+*/;=, -]{0,100}$/.test(word);

type Taken = { words: string[]; fetch: Fetch };
/** Where a file or a folder comes to lie. A drive's own folder, `C:x`, is known to Windows alone. */
const placed = (at: string | undefined, ...parts: string[]) => (at === undefined || parts.some((part) => /[$`"]|^[a-z]:(?![\\/])/i.test(part)) ? "" : resolve(at, ...parts));
/** The name that a download gets when nobody says one. */
const nameOf = (address: string) => address.replace(/^[a-z]+:\/\/[^/]*/i, "").replace(/[?#].*$/s, "").split("/").at(-1) || "index.html";
/** What the options leave over, or undefined when one of them isn't on the list. `takes`: what must stand behind one of them. */
function left(args: string[], alone: RegExp, takes: [option: RegExp, value: (word: string | undefined) => boolean][]): string[] | undefined {
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const [option, glued] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg];
    const value = takes.find(([each]) => each.test(option))?.[1];
    if (value ? !value(glued ?? args[++i]) : arg.startsWith("-") && !alone.test(arg)) return undefined;
    if (!value && !arg.startsWith("-")) words.push(arg);
  }
  return words;
}

function curl(args: string[], at?: string): Taken | undefined {
  const words = left(args, /^-([sSfLIO]+|[sSfLIO]*o[^$`]+|-compressed)$/, [[/^-[sSfLIO]*o$/, isOneWord], [/^(-[sSfLIO]*m|--(max-time|connect-timeout|retry))$/, isNumber], [/^(-[sSfLIO]*w|--write-out)$/, isFormat], [/^-[sSfLIO]*H$/, isKind]]);
  return words && { words, fetch: { follows: args.some((arg) => /^-[sSfIO]*L/.test(arg)), tells: args.some((arg) => /^-[sSfLIO]*H$/.test(arg)), makes: args.some((arg) => /^-[sSfLI]*O/.test(arg)) ? words.map((word) => placed(at, nameOf(word))) : [] } };
}
function wget(args: string[], at?: string): Taken | undefined {
  const words = left(args, /^-(q+|q*[OP][^$`]+)$/, [[/^-q*[OP]$/, isOneWord], [/^--(timeout|tries)$/, isNumber]]);
  const folder = args.flatMap((arg, i) => (/^-q*P$/.test(arg) ? (args[i + 1] ?? "") : (/^-q*P(.+)$/s.exec(arg)?.[1] ?? []))).at(-1);
  return words && { words, fetch: { follows: true, tells: false, makes: args.some((arg) => /^-q*O/.test(arg)) ? [] : words.map((word) => placed(at, folder ?? ".", nameOf(word))) } };
}
function git([verb = "", ...args]: string[], at?: string): Taken | undefined {
  if (/^(fetch|ls-remote)$/.test(verb)) return args.length === 1 && !args[0]!.startsWith("-") ? { words: args, fetch: { follows: true, tells: false, makes: [] } } : undefined;
  if (verb !== "clone") return undefined;
  const isPlain = (word: string | undefined) => word !== undefined && !/[$`]/.test(word);
  const words = left(args, /^(-q|--single-branch)$/, [[/^--depth$/, isNumber], [/^--(branch|filter)$/, isPlain]]);
  // The second one is the folder it goes into. A branch is asked for by its name, so the name goes along.
  if (!words?.length || words.length > 2 || !isOneWord(words[1] ?? "")) return undefined;
  const folder = words[1] ?? nameOf(words[0]!.replace(/\/+$/, "")).replace(/\.git$/, "");
  return { words: words.slice(0, 1), fetch: { follows: true, tells: args.some((arg) => /^--(branch|filter)(=|$)/.test(arg)), makes: [placed(at, folder)] } };
}
const PIP_ALONE = /^(-[qvU]+|--(quiet|verbose|upgrade|no-deps|no-cache-dir|pre|prefer-binary|require-hashes))$/;
const PIP_URL = /^(-i|--(index-url|extra-index-url))$/;
const PIP_SPEC = /^[\w][\w.-]*(?:\[[\w.,-]+\])?(?:[<>=!~]=?[\w.*+-]+(?:,[<>=!~]=?[\w.*+-]+)*)?$/;
const PIP_WEB = /^(?:git\+https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:@[\w.-]+)?|https:\/\/files\.pythonhosted\.org\/[\w./+-]+)$/i;
function pip(args: string[], ran: Ran): Taken | undefined {
  if (args[0] !== "install" || !ran.exact || ran.fed.length || meant(ran).some(({ host }) => !host)) return undefined;
  const urls: string[] = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i]!;
    const [option, glued] = arg.startsWith("--") && arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg];
    if (PIP_URL.test(option)) {
      const value = glued ?? args[++i];
      if (!value || !/^https:\/\/pypi\.org\/simple\/?$/i.test(value)) return undefined;
      urls.push(value);
    } else if (arg.startsWith("-")) {
      if (!PIP_ALONE.test(arg)) return undefined;
    } else if (PIP_WEB.test(arg)) {
      urls.push(arg);
    } else if (!PIP_SPEC.test(arg)) {
      return undefined;
    }
  }
  return urls.length ? { words: urls, fetch: { follows: true, tells: true, makes: [], isPip: true } } : undefined;
}
const PROGRAMS: Record<string, (args: string[], at?: string) => Taken | undefined> = { curl, wget, git };

/** What may stand in front of it: programs that start another one as it is. `xargs` fills it in, and `env X=1` sets something for it. */
const isStartedPlain = ({ from }: Ran): boolean => !from || (/^(timeout|time|nohup|nice|ionice|stdbuf|command|sudo)$/.test(from.name) && !from.set.length && !from.args.some((arg) => /^[a-z_]\w*=/i.test(arg)) && isStartedPlain(from));

/**
 * The addresses of a command that only fetches them, whole. Undefined when it could do more. Each has to stand in the line as
 * it is, so nothing in it was put there by a variable, a loop or another command.
 */
export function onlyFetches(ran: Ran, line: string): Taken | undefined {
  if (ran.program || ran.set.length || !isStartedPlain(ran)) return undefined;
  const isPip = /^pip[\d.]*$/.test(ran.name);
  const pyPip = /^(python[\d.]*|py)$/.test(ran.name) && ran.args[0] === "-m" && /^pip[\d.]*$/.test(ran.args[1] ?? "");
  const taken = isPip ? pip(ran.args, ran) : pyPip ? pip(ran.args.slice(2), ran) : Object.hasOwn(PROGRAMS, ran.name) ? PROGRAMS[ran.name]!(ran.args, ran.at) : undefined;
  return taken?.words.length && taken.words.every((word) => /^[^\s$`"'\\]+$/.test(word) && line.includes(word)) ? taken : undefined;
}

/**
 * Whether a line sets something that the programs in it hear of, such as a proxy or the folder where their settings lie, or
 * gives one of their names to something else.
 */
export function setsForAll({ ran }: Report, line: string): boolean {
  // The shell on Windows has them in capitals.
  const heard = new Set(["HOME", "PATH", ...Object.keys(process.env).flatMap((name) => [name, name.toUpperCase()])]);
  const isSet = ({ name, args }: Ran) =>
    (/^(export|declare|typeset|source|\.|eval|setx|alias|shopt|hash|enable|set-alias|new-alias|sal|nal|set-item|new-item)$/.test(name) && args.length > 0) ||
    (name === "set" && args.some((arg) => /^-\w*a/.test(arg))) ||
    (/^(read|printf|mapfile|readarray|getopts)$/.test(name) && args.some((arg) => heard.has(arg)));
  return ran.some(isSet) || /\$env:\w+\s*=|PSDefaultParameterValues/i.test(line) || [...line.matchAll(/(?<![\w$./?&=#%-])([a-z_]\w*)\+?=|\b(?:for|select)\s+(\w+)/gi)].some(([, set, each]) => heard.has((set ?? each)!));
}

/**
 * The setting under `http.` that a line gives Git, `http.userAgent`. Git takes it along to every address from then on, also in
 * a call later. Git reads options up to the first word that is none, so whatever stands behind the key is its value.
 */
export function setsHttp({ ran }: Report): string | undefined {
  const parted = (words: string[]) => {
    const at = words.findIndex((word, i) => !word.startsWith("-") && !/^(-f|--(file|blob|type|default|comment|value))$/.test(words[i - 1] ?? ""));
    return at < 0 ? { options: words, rest: [] } : { options: words.slice(0, at), rest: words.slice(at) };
  };
  for (const { name, args } of ran) {
    if (name !== "git" || args[0] !== "config") continue;
    const { options, rest } = parted(args.slice(1));
    const [verb = ""] = rest;
    if (options.some((each) => /^(-l|-e|--(get[\w-]*|unset[\w-]*|list|edit|remove-section))$/.test(each)) || /^(get|unset|list|edit|remove-section)$/.test(verb)) continue;
    const [first = "", second] = /^(set|rename-section)$/.test(verb) ? parted(rest.slice(1)).rest : rest;
    const set = second === undefined ? undefined : verb === "rename-section" || options.includes("--rename-section") ? second : first;
    if (set !== undefined && /^http(\.|$)/i.test(set)) return set;
  }
  return undefined;
}

/**
 * Where code and packages come from. Each stands for itself and for nothing below it, and none of them fetches what somebody
 * tells it to: a proxy, an archive or a translator would carry what stands in the address to whoever it names.
 */
const PLACES = new Set(["github.com", "api.github.com", "raw.githubusercontent.com", "codeload.github.com", "pypi.org", "files.pythonhosted.org", "registry.npmjs.org", "crates.io", "static.crates.io", "index.crates.io", "deb.debian.org", "archive.ubuntu.com"]);
/** These send on to computers of their own alone (GitHub assets, npm and PyPI packages). Nobody sees that before the run, so of the others it isn't said. */
const SENDS_ON_TO_ITS_OWN = new Set(["github.com", "api.github.com", "codeload.github.com", "pypi.org", "files.pythonhosted.org", "registry.npmjs.org"]);
const LONGEST = 200;
/** Whether a command only fetches this from one of the places. */
export function isPlace({ whole, fetch }: Address): boolean {
  const [, host = "", rest = ""] = (fetch?.isPip ? /^(?:git\+)?https:\/\/([a-z\d.-]+)(\/[^\s\\]*)?$/i : /^https:\/\/([a-z\d.-]+)(\/[^\s\\]*)?$/i).exec(whole) ?? [];
  const name = host.toLowerCase();
  return fetch !== undefined && PLACES.has(name) && rest.length <= LONGEST && (!fetch.follows || SENDS_ON_TO_ITS_OWN.has(name));
}

/** Whether a file names one of them, as an address to build from: `git+https://github.com/a/b`. */
export const isFromPlace = (word: string): boolean => PLACES.has(/^(?:git\+)?https:\/\/([a-z\d.-]+)(?=[/#]|$)/i.exec(word)?.[1]?.toLowerCase() ?? "");

/** Names that are kept free for examples and tests. Nobody who could read anything stands behind them. */
export const isReserved = (host: string): boolean => /(^|\.)example\.(com|net|org)$|\.(test|invalid)$/i.test(host);

// --- words that are an address ----------------------------------------------------------------------------------------------
/** What an option of Git's takes, so that it isn't read as the address. */
export const GIT_VALUES = /^(-[bojutmsX]|--(branch|origin|upload-pack|reference|reference-if-able|separate-git-dir|depth|deepen|jobs|template|config|filter|shallow-since|shallow-exclude|server-option|bundle-uri|ref-format|revision|refmap|negotiation-tip|name|sort|exec|strategy|strategy-option))$/;
/** What an option of a package manager takes that is no address. */
const VALUES = /^(-[tdwCj]|--(target|dest|prefix|root|cache-dir|python|python-version|platform|workspace|dir|cwd|filter|tag|otp|loglevel|group|extra|features|bin|jobs|implementation|abi|registry|index-url|extra-index-url|proxy))$/;
/** `docker run` has more options that take something than others. */
const DOCKER_ALONE = /^(-[itdPq]+|--(rm|init|privileged|detach|interactive|tty|read-only|quiet|publish-all|no-healthcheck|oom-kill-disable|sig-proxy|disable-content-trust)|--[\w-]+=.*)$/s;
export const behind = (args: string[], takes: (option: string) => boolean): string[] => args.filter((arg, i) => !/^-./.test(arg) && !takes(args[i - 1] ?? ""));

const PACKAGES = /^(npm|pnpm|yarn|bun|npx|bunx|pnpx)$/;
/** Where a setting of Git's sends it. */
const GIT_WAY = /proxy|url|insteadof/i;
/** What stands behind an option or a setting that is told an address: `--registry X`, `-c http.proxy=X`, `npm config set registry X`. */
function pointed({ name, args }: Ran): string[] {
  const own = name === "git" ? /^--remote$/ : PACKAGES.test(name) ? /^(--(registry|proxy|https-proxy|package))$/ : name === "uvx" ? /^--(from|with|index-url|extra-index-url|index|default-index)$/ : /^(pip[\d.]*|pipx|uv)$/.test(name) ? /^(-[if]|--(index-url|extra-index-url|find-links|proxy|index|default-index))$/ : undefined;
  if (!own) return [];
  const behind = args.flatMap((arg, i) => (own.test(args[i - 1] ?? "") ? [arg] : arg.startsWith("--") && own.test(arg.split("=")[0]!) ? [arg.slice(arg.indexOf("=") + 1)].filter((value) => value !== arg) : []));
  const at = args.indexOf("config");
  if (name === "git") return [...behind, ...args.filter((arg, i) => args[i - 1] === "-c" && GIT_WAY.test(arg)), ...(at >= 0 && GIT_WAY.test(args.slice(at).join(" ")) ? args.slice(at + 1).filter((arg) => !arg.startsWith("-")) : [])];
  return [...behind, ...(at >= 0 && /registry|proxy|index-url|find-links/.test(args.slice(at).join(" ")) ? args.slice(at + 1) : [])];
}
/** The words that name what a command gets: the address for Git, and what is installed for a package manager. Undefined for all others. */
function wanted(ran: Ran): string[] | undefined {
  const module = /^(python[\d.]*|py)$/.test(ran.name) ? ran.args.indexOf("-m") + 1 : 0;
  if (module) return /^(pip|pipx|uv)$/.test(ran.args[module] ?? "") ? wanted({ ...ran, name: ran.args[module]!, args: ran.args.slice(module + 1) }) : undefined;
  const { name, args } = ran;
  // Options can stand before the verb. Git's stand there too, but then the command comes a second time without them.
  const at = name === "git" ? 0 : Math.max(0, args.findIndex((arg, i) => !arg.startsWith("-") && !VALUES.test(args[i - 1] ?? "")));
  const [verb = "", ...rest] = args.slice(at);
  const of = (from: string[]) => behind(from, (option) => VALUES.test(option));
  if (name === "git") {
    const words = behind(rest, (option) => GIT_VALUES.test(option));
    // Without one a clone does nothing, so a variable is empty as far as we can see.
    if (verb === "clone" && !words.length && !rest.some((arg) => /^(-h|--help)$/.test(arg))) return [""];
    if (/^(clone|fetch|pull|ls-remote)$/.test(verb)) return words.slice(0, 1);
    if (verb === "remote" && /^(add|set-url)$/.test(words[0] ?? "")) return words.slice(2, 3);
    return verb === "submodule" && words[0] === "add" ? words.slice(1, 2) : undefined;
  }
  if (PACKAGES.test(name) && !name.endsWith("x")) return /^(install|i|add|in|isntall)$/.test(verb) || (name === "npm" && /^(view|info|show|v|pack)$/.test(verb)) ? of(rest) : /^(exec|x|dlx)$/.test(verb) ? of(rest).slice(0, 1) : undefined;
  if (/^(npx|bunx|pnpx|uvx)$/.test(name)) return of(args).slice(0, 1);
  if (/^pip[\d.]*$|^pipx$/.test(name)) return /^(install|download|wheel|run|inject)$/.test(verb) ? of(rest) : undefined;
  if (name === "uv") return verb === "add" ? of(rest) : /^(pip|tool)$/.test(verb) && /^(install|run)$/.test(rest[0] ?? "") ? of(rest.slice(1)) : undefined;
  if (name === "cargo") return /^(install|add)$/.test(verb) ? of(rest) : undefined;
  if (name === "go") return /^(install|get)$/.test(verb) ? of(rest) : undefined;
  if (/^(docker|podman|nerdctl)$/.test(name)) return verb === "pull" ? behind(rest, (option) => option === "--platform").slice(0, 1) : /^(run|create)$/.test(verb) ? behind(rest, (option) => /^-/.test(option) && !DOCKER_ALONE.test(option)).slice(0, 1) : undefined;
  return undefined;
}

/** The short ways in which npm and its like name a repository. Two names with a slash between them are one on GitHub. */
const SHORT: Record<string, string> = { github: "github.com", gitlab: "gitlab.com", bitbucket: "bitbucket.org", gist: "gist.github.com" };
/** What stands for an address in the words of Git and of the package managers: "" where nobody can tell it. */
export function meant(ran: Ran): Address[] {
  // A version that nobody can tell is no address: `torch==$V`.
  const isTold = (word: string) => word !== "" && (!/[$`]|^(\{\}|what it gets)$/.test(word) || /^["']?[\w.-]+(\[[\w,]*\])?[=<>~!]=/.test(word));
  const unseen = pointed(ran).filter((word) => !isTold(word)).map((whole) => ({ host: "", whole }));
  return [...unseen, ...(wanted(ran) ?? []).flatMap((word): Address[] => {
    if (!isTold(word)) return [{ host: "", whole: word }];
    // `me@box:path`, and with two letters at least, because one is a drive.
    const box = ran.name === "git" ? /^(?:[\w.-]+@)?([\w-]{2,}):(?!\/\/)/.exec(word)?.[1] : undefined;
    if (box) return [{ host: box.toLowerCase(), whole: word }];
    if (!PACKAGES.test(ran.name)) return [];
    const by = /^(?:@?[\w./-]+@)?(github|gitlab|bitbucket|gist):/.exec(word)?.[1] ?? (/^[\w-][\w.-]*\/[\w.-]+(#.*)?$/.test(word) ? "github" : undefined);
    return by ? [{ host: SHORT[by]!, whole: word }] : [];
  })];
}
