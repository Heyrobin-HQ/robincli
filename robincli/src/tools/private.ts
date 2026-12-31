/**
 * Places on a computer that hold keys, sign-ins, passwords, money or a history of what was typed. Reading elsewhere is
 * free. These stay closed, and when the person has named one in the chat they are asked first: what they wrote may be a log
 * that somebody else's program printed.
 *
 * As in Claude Code, a link counts twice: a path is closed when it is private by its words or by where it leads. What the
 * person names counts by their words alone, so a link in a repository opens nothing.
 */
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { BUILTIN, pathsIn, type Ran, type Report } from "./bash.ts";
import { bashPath, standing } from "./bashpath.ts";
import { fits } from "./globs.ts";
import { SILENT } from "./homes.ts";
import { sought } from "./hosts.ts";
import { waysOut } from "./links.ts";
import { farOf, isThere, linksIn, plainly, projectRoot, real, within } from "./paths.ts";
import { landing, written } from "./places.ts";

/** Folders and files below somebody's home, with + for a space in a name. A folder counts with all that is in it. */
const PLACES = `
  .ssh .gnupg .aws .azure .config/gcloud .kube .docker/config.json .npmrc .netrc _netrc .pypirc .git-credentials .config/git/credentials .heyrobin
  .robincode/agent/auth.json .robincode/marks .robincode/prompts.jsonl .robincode/undo .robincode/agent/sessions
  .claude.json .claude/.credentials.json .codex/auth.json .local/share/opencode/auth.json .gemini/oauth_creds.json .qwen/oauth_creds.json .pi/agent/auth.json .omp/agent/auth.json .config/github-copilot .config/gh/hosts.yml .config/hub AppData/Roaming/GitHub+CLI
  .cargo/credentials .cargo/credentials.toml .gem/credentials .m2/settings.xml .terraform.d/credentials.tfrc.json .vault-token .pgpass .my.cnf .databrickscfg .s3cfg .boto .config/rclone .fly/config.yml
  .password-store .local/share/keyrings .config/op .config/Bitwarden .config/1Password Library/Keychains AppData/Local/1Password AppData/Roaming/Bitwarden AppData/Roaming/Microsoft/Credentials AppData/Local/Microsoft/Credentials AppData/Roaming/Microsoft/Protect AppData/Local/Microsoft/Vault Library/Application+Support/Bitwarden Library/Application+Support/1Password
  .config/solana .foundry/keystores .ethereum .bitcoin .electrum .config/Exodus AppData/Roaming/Ethereum AppData/Roaming/Bitcoin AppData/Roaming/Electrum AppData/Roaming/Exodus Library/Ethereum Library/Application+Support/Bitcoin Library/Application+Support/Exodus
  snap/firefox/common/.mozilla snap/chromium/common/chromium .var/app/org.mozilla.firefox .var/app/com.google.chrome .var/app/org.chromium.chromium .var/app/com.brave.browser .var/app/com.microsoft.edge .config/opera .thunderbird .local/share/kwalletd
  .mozilla .config/google-chrome .config/chromium .config/BraveSoftware .config/microsoft-edge .config/vivaldi AppData/Local/Google/Chrome AppData/Local/Chromium AppData/Local/BraveSoftware AppData/Local/Microsoft/Edge AppData/Roaming/Mozilla AppData/Roaming/Opera+Software
  Library/Safari Library/Cookies Library/Application+Support/Google/Chrome Library/Application+Support/Firefox Library/Application+Support/BraveSoftware Library/Application+Support/Microsoft+Edge Library/Application+Support/Arc
  .bash_history .zsh_history .zsh_sessions .python_history .node_repl_history .psql_history .mysql_history .sqlite_history .rediscli_history .local/share/fish/fish_history AppData/Roaming/Microsoft/Windows/PowerShell/PSReadLine
`.trim().split(/[ \n]+/).map((place) => place.replaceAll("+", " ")).map((place) => ({ place, names: place.toLowerCase().split("/") }));
const slash = (path: string) => path.replaceAll("\\", "/").toLowerCase().replace(/[. ]+(?=\/|$)/g, (end, at: number, all: string) => (/(^|\/)$/.test(all.slice(0, at)) ? end : ""));
/** The names of a path, one after the other, without a stream behind them. Two `**` in a row are one. */
const namesOf = (path: string): string[] => slash(path).split("/").map((name) => name.replace(/(?<=.):.+$/s, "")).filter((name, i, all) => name && !(name === "**" && all[i - 1] === "**"));
/** A name that can be any, as that of somebody below /home. */
const ANY = undefined;
type Names = readonly (string | undefined)[];
/** The homes of others, on this computer or in a Linux on it, which sees the disks of Windows below /mnt. */
const OTHERS: Names[] = [[], ["mnt", ANY], ["cygdrive", ANY]].flatMap((before) => [["root"], ["home", ANY], ["users", ANY]].map((home) => [...before, ...home]));
const isPattern = (path: string): boolean => /[*?]/.test(path);

/** `isDotted`: a star also finds names that begin with a dot, as in PowerShell and cmd, or in Bash when it is told so. */
const means = (part: string, name: string | undefined, isDotted: boolean): boolean => name === ANY || part === name || (isPattern(part) && (isDotted || part.startsWith(".") || !name.startsWith(".")) && fits(part, name, "anything"));
/** What is left of a path behind these names, in every way that a pattern can mean them. Name by name, as a shell does it, and `**` is any number of folders. */
function behind(path: readonly string[], names: Names, isDotted: boolean): string[][] {
  const [[part, ...rest], [name, ...others]] = [path, names];
  if (!names.length) return [[...path]];
  if (part === undefined) return [];
  if (part === "**") return [...behind(rest, names, isDotted), ...(means("*", name, isDotted) ? behind(path, others, isDotted) : [])];
  return means(part, name, isDotted) ? behind(rest, others, isDotted) : [];
}
/** Whether a path ends at one of these names or before them, so that all of them lie below it. */
const isAbove = (path: readonly string[], names: Names, isDotted: boolean): boolean => [...names, ANY].some((_, i) => behind(path, names.slice(0, i), isDotted).some((rest) => rest.every((part) => part === "**")));

/** `.*` finds `..` too, in Bash before 5.2 and in most other shells. What stands behind it then begins a folder higher. */
function climbed(path: string, most = 4): string[] {
  const parts = path.split(/[\\/]/);
  const i = parts.findIndex((part, i) => (i < parts.length - 1 ? isPattern(part) && means(part, "..", false) && part.startsWith(".") : part === ".*"));
  if (i < 0 || !most) return [];
  const [before, after] = [parts.slice(0, i).join(sep) + sep, parts.slice(i + 1)];
  return [join(before, "..", ...after), join(before, ...after)].flatMap((each) => [each, ...climbed(each, most - 1)]);
}
/** `l*` and then `/../a` with a link behind the star: `..` goes back from where the link leads, and not from here. */
function across(word: string, at: string): string[] {
  if (!/[*?][^\\/]*[\\/](?:.*[\\/])?\.\.(?:[\\/]|$)/.test(word)) return [];
  const first = word.search(/[^\\/]*[*?]/);
  return pathsOf([word.slice(0, first) || "."], at).slice(0, 1).flatMap((ground) => linksIn(`${ground}${sep}${word.slice(first)}`));
}

/** Our own home. It may be a link, and then its files have two names. Where it leads is looked up once. */
const homes = new Map<string, string[]>();
function ours(): string[] {
  const home = homedir();
  const known = homes.get(home) ?? [...new Set([home, real(home)])];
  homes.set(home, known);
  return known;
}

/**
 * What lies below /proc, on Linux and in the Bash of Windows. Every file of the computer is there a second time, behind
 * `self/cwd`, `self/root`, `self/fd` and `cygdrive`, and so is what programs were started with. So only these are open: the
 * system's own numbers, and of a program what `ps` shows. `NAMED`: what a program may see that opens nothing.
 */
const WHO = "[^/]+(?:/task(?:/[^/]+)?)?";
const OPEN_PROC = new RegExp(`^/proc(?:/(?:cpuinfo|meminfo|version|loadavg|uptime|stat|vmstat|mounts|filesystems|partitions|diskstats|swaps|cmdline|modules|devices|interrupts|softirqs|cgroups|slabinfo|buddyinfo|zoneinfo|schedstat|locks|crypto|misc|(?:net|driver|pressure)(?:/.*)?${process.platform === "win32" ? "" : "|sys(?:/.*)?"}|${WHO}/(?:cmdline|comm|stat|status|statm|limits|cgroup|mounts|mountinfo|maps|io|sched|schedstat|wchan|oom_\\w+|net(?:/.*)?)))?$`);
const NAMED_PROC = new RegExp(`^/proc(?:/${WHO}(?:/(?:cwd|root|exe|fd|ns|map_files|fd/[^/]+|ns/[^/]+)?)?)?/?$`);
/** `/pr*` can be /proc as well, where something stands behind it that is there. */
const PROC = /^\/(?:proc(?=\/|$)|[^/]*[*?][^/]*(?=\/(?:self|thread-self|cygdrive|registry\w*|sys|\d+|[^/]*[*?][^/]*)\/))/;
/** Such a path below /proc, or undefined. `isNamed`: the program only shows or tries the name. `isDeep`: it reads all that lies in there. */
function closedProc(path: string, isNamed = false, isDeep = false): string | undefined {
  const full = path.replaceAll("\\", "/").toLowerCase();
  const [start] = PROC.exec(full) ?? [];
  if (start === undefined || !means(start.slice(1), "proc", false)) return undefined;
  const plain = `/proc${full.slice(start.length)}`;
  return (OPEN_PROC.test(plain) && !(isDeep && plain === "/proc")) || (isNamed && NAMED_PROC.test(plain)) ? undefined : path;
}

/** Files that hold passwords or a key by what they are called, wherever they lie below a home. `*.k*` can mean one, and `*` says nothing. */
const isSafe = (name: string): boolean => {
  const end = /\.([^.]*)$/.exec(name)?.[1] ?? "";
  return /[a-z].*[a-z]/.test(end) && ["kdb", "kdbx", "keychain", "keychain-db", "ppk"].some((each) => means(end, each, false));
};
/** The private place a path is in, or can be in when it is a pattern. */
function placeOf(path: string, isDotted = false): string | undefined {
  const names = namesOf(path);
  // A disk or another computer can stand in front.
  const starts = [names, ...(/^[a-z]:/i.test(path) ? [names.slice(1)] : /^[\\/]{2}/.test(path) ? [names.slice(1), names.slice(2)] : [])];
  // What a pattern finds in our home is there, and in the home of somebody else a star alone says nothing.
  const all = [
    ...ours().flatMap((home) => behind(names, namesOf(home), isDotted).map((below) => ({ below, isMeant: (place: string) => !isPattern(path) || existsSync(join(home, place)) }))),
    ...starts.flatMap((start) => OTHERS.flatMap((home) => behind(start, home, isDotted))).map((below) => ({ below, isMeant: () => isDotted || !/^\*+$/.test(below[0] ?? "") })),
  ];
  for (const { below, isMeant } of all) {
    const found = PLACES.find((each) => behind(below, each.names, isDotted).length && isMeant(each.place));
    if (found) return found.place;
    if (below.length && isSafe(below.at(-1)!)) return below.join("/");
  }
  return undefined;
}
/** The homes of others that are there, for a Linux on Windows with those on its disks. They are looked for once. */
let neighbours: string[] | undefined;
const others = (): string[] => (neighbours ??= homesOn());
function homesOn(): string[] {
  const below = (folder: string): string[] => {
    try {
      return readdirSync(folder).map((each) => join(folder, each));
    } catch {
      return [];
    }
  };
  const disk = process.platform === "win32" ? `${process.env.SystemDrive ?? "C:"}\\` : "/";
  const disks = process.platform === "linux" ? below("/mnt").filter((each) => /^\/mnt\/[a-z]$/.test(each)) : [];
  return [join(disk, "root"), ...below(join(disk, "home")), ...[disk, ...disks].flatMap((each) => below(join(each, "Users")))];
}
/** Whether a folder has private places somewhere in it, such as the home folder itself, and which one that isn't open. */
function holdsSome(folder: string, isDotted = false, isOpen: (place: string) => boolean = () => false): string | undefined {
  const names = namesOf(folder);
  const inHome = (home: string): string | undefined => {
    const at = namesOf(home);
    const isAll = isAbove(names, at, isDotted);
    const below = isAll ? [] : behind(names, at, isDotted);
    return isAll || below.length ? PLACES.find(({ place, names }) => (isAll || below.some((rest) => isAbove(rest, names, isDotted))) && !isOpen(join(home, place)) && existsSync(join(home, place)))?.place : undefined;
  };
  for (const home of ours()) {
    const place = inHome(home);
    if (place) return `~/${place}`;
  }
  for (const home of others()) {
    const place = inHome(home);
    if (place) return join(home, place);
  }
  return undefined;
}

/**
 * Whether a link below a folder leads to a private place or to another computer, for a program that gets whatever lies in
 * there. True as well where there is too much to look at.
 */
export function hides(folder: string): boolean {
  const ways = waysOut(folder);
  return !ways || ways.some((path) => farOf(path) !== undefined || closedProc(path) !== undefined || placeOf(path) !== undefined || holdsSome(path) !== undefined);
}

/** What the person has written about, and what they said yes to, as keys of what is open in a chat. */
const NAMED = "named ";
const AGREED = "read ";
/** The private places in the person's own words, by their path or as `.ssh/config`. */
export function namedIn(text: string, cwd: string): string[] {
  const words = new Set([...text.split(/[\s"'`()<>|;,]+/), ...[...text.matchAll(/"([^"\n]+)"|'([^'\n]+)'|`([^`\n]+)`/g)].map(([, a, b, c]) => a ?? b ?? c!)]);
  return [...words].flatMap((word) => {
    const path = word.replace(/^@/, "").replace(/[.!?:]+$/, "");
    if (!/[\\/.]/.test(path) || path.length > 300) return [];
    return [cwd, homedir()].flatMap((base) => {
      try {
        // Not where it leads: `linkdir/id_rsa` names nothing private.
        const found = written(path, base);
        return placeOf(found) ? [NAMED + found] : [];
      } catch {
        return [];
      }
    });
  });
}

/** Programs that show names or sizes and nothing else. In a private place even those stay closed. */
const NAMES = /^(ls|ll|dir|vdir|eza|exa|lsd|gci|get-childitem|gi|get-item|du|dust|ncdu|df|duf|stat|file|find|fd|fdfind|tree|wc|cloc|tokei|lsof|findmnt|getfacl)$/;
/** Programs that open the files they are given and no folder, that take their words as text, or that show something to the person alone. Of PowerShell what gets, sets and moves things: a folder is only a name to it. */
const FLAT = /^(cat|tac|head|tail|less|more|nl|rev|cut|paste|join|tr|sort|uniq|comm|cmp|fold|fmt|column|expand|od|xxd|hexdump|strings|base(32|64)|b2sum|md5sum|sha\d*sum|cksum|sum|awk|gawk|mawk|nawk|sed|jq|yq|gc|type|mv|move|mi|ren|rename|curl|wget|https?|xh|gh|glab|unzip|gunzip|unxz|expr|seq|sleep|true|false|date|uname|whoami|id|env|printenv|ps|kill|pkill|killall|which|where|man|clear|history|source|\.|code|cursor|subl|open|xdg-open|wslview|explorer|start|ii|if|for|foreach|while|switch|return|throw|param|(get|set|test|join|split|resolve|convert|write|out|new|remove|rename|move|clear|push|pop|where|select|sort|measure|foreach|format|group|start|stop|wait|show|add|unblock|expand|enter|exit)-(?!string|archive)\w+)$/;
/** Programs that leave out folders unless they are told to go through them. */
const TOLD = /^(grep|egrep|fgrep|zgrep|cp|scp|copy-item|cpi)$/;
const TELLS = /^-[^-]*[rRad]|^--(rec|arc|deref|dir)/i;
/** The same, and when they are given no folder they take the one they stand in. */
const BY_THEMSELVES = /^(rg|ag|ack)$/;
/** Programs that copy. The last word is where to. */
const COPIES = /^(cp|scp|rsync|ln|install|ditto|copy|copy-item|cpi|xcopy|robocopy)$/;
/** Programs that work for a project, and the words behind which they are told where it lies. */
const WORKS = /^(make|gmake|ninja|cmake|npm|pnpm|yarn|bun|npx|cargo|go|uv|poetry|pdm|just|task|rake|terraform|tofu|mvn|gradle|gradlew|dotnet|composer|bundle|nx|turbo|tox|nox|pytest)$/;
const GOES = /^(-[a-zA-Z]*C|-{1,2}(directory|prefix|cwd|chdir|dir|project|project-directory|working-directory|rootdir))$/;
/** Words behind which stands what a program makes, and behind which a lone `/` is the beginning of an address. */
const MAKES = /^-{0,2}(out|output|out-?(dir|file|path)|output-?(dir|directory|file|path|folder)|dest(ination|inationpath|dir)?|target-?(dir|directory)|install-dir|directory-prefix|(exec-)?prefix)$/i;
const ADDRESS = /^-{1,2}(base(-?(path|href|url))?|public-?(path|url)|url|uri|href|route|path|path-?prefix|root-?path|endpoint|raw)$/i;
/** Programs with a computer of their own inside. What they run in there finds nothing of this one, except what is given to it. */
const BOXES = /^(docker|podman|nerdctl|docker-compose|kubectl|oc|adb)$/;
const GIVES = /^(-[a-zA-Z]*v|--volume|--mount|--build-context|--env-file)$/;

/** `docker run -itv../home:/x`: the folder stands glued to the options. */
const glued = (arg: string): string[] => /^-[a-zA-Z]*?v=?([~$./\\].*|[a-zA-Z]:[\\/].*)$/s.exec(arg)?.slice(1) ?? [];

/** What stands behind an option, glued to it or as the next word. */
const valuesOf = (args: readonly string[], option: RegExp): string[] => args.flatMap((arg, i) => (option.test(arg) ? [arg.replace(option, "") || (args[i + 1] ?? "")] : []));
/** `{a,b}`, which curl takes apart by itself. What is too much to look at one by one can be anything. */
function apart(words: readonly string[]): string[] {
  const inner = /\{([^{}]*)\}/;
  const counts = words.map((word) => (/[{}]/.test(word.replace(/\{[^{}]*\}/g, "")) ? Infinity : [...word.matchAll(/\{([^{}]*)\}/g)].reduce((all, [, inside]) => all * inside!.split(",").length, 1)));
  if (counts.reduce((all, count) => all + count - 1, 0) > 200) return [join(homedir(), "**", ".*")];
  let all = [...words];
  while (all.some((word) => inner.test(word))) all = all.flatMap((word) => inner.exec(word)?.[1]!.split(",").map((one) => word.replace(inner, () => one)) ?? [word]);
  return all;
}
/** The path in an address: `file:/a`, `file:///a` and `file://localhost/a`, with `%2e` for a dot and without what stands behind `?` or `#`. */
const pathIn = (address: string): string[] =>
  [address, address.replace(/[?#].*$/s, "")].map((word) => word.replace(/^file:(?:\/\/(?:localhost(?=\/)|127\.0\.0\.1(?=\/))?)?(?:[\\/]*(?=[a-z]:))?/i, "").replace(/%([\da-f]{2})/gi, (_, sign: string) => String.fromCharCode(parseInt(sign, 16))));
/** The words of curl and its like that name a file they send or show, read as these programs read them. */
function sent({ name, args }: Ran): string[] {
  // `x@file`, `x=@file` and `x:=@file`. gh cuts a label off, `file#label`.
  if (/^(wget|gh|glab|https?|xh)$/.test(name)) return args.flatMap((arg) => [...(/^(?:--?[\w-]+=)?[^\s@<\/"'{}]*[@<](\S.*)$/s.exec(arg)?.slice(1) ?? []), ...(name === "gh" && /^[^-#][^#]*#/.test(arg) ? [arg.replace(/#.*$/s, "")] : [])]);
  if (name !== "curl") return [];
  // `-F 'a=@b;type=c'`, `-F 'a=<b'`, `-F 'a=@b,c'` and `-F 'a=b;headers=@c'`. A name can hold any sign but the first `=`.
  const forms = valuesOf(args, /^(-[a-zA-Z]*?F|--form(=|$))/).flatMap((form) => {
    const value = form.replace(/^[^=]*=/s, "");
    return /^\s*[@<]|headers=\s*[@<]/.test(value) ? [value, ...value.split(/[;,]/)].map((part) => part.replace(/^\s*(headers=)?\s*[@<]?\s*/, "").replaceAll('"', "").trim()) : [];
  });
  const named = valuesOf(args, /^--(data-urlencode|url-query|variable)(=|$)/).flatMap((word) => /^[^=@]*@(.*)$/s.exec(word)?.slice(1) ?? []);
  const plain = valuesOf(args, /^(-[a-zA-Z]*?[dHw]|--(data|data-ascii|data-binary|json|header|proxy-header|write-out)(=|$))(?=@|$)/).flatMap((word) => (word.startsWith("@") ? [word.slice(1)] : []));
  const whole = valuesOf(args, /^(-[a-zA-Z]*?[Kb]|--(config|cookie)(=|$))/);
  const addresses = [...args, ...valuesOf(args, /^--(url|expand-url)(=|$)/)].filter((word) => /^file:/i.test(word));
  return [...forms, ...named, ...plain, ...whole, ...apart(valuesOf(args, /^(-[a-zA-Z]*?T|--upload-file(=|$))/)), ...apart(addresses).flatMap(pathIn)].filter(Boolean);
}
/** The folders one gets by going up from here, and where a line of PowerShell takes one, `(Split-Path $PWD) + "\\a"`, the paths it makes with them. */
function climbs(line: string, cwd: string): string[] {
  if (!/split-path(?![^;|\n)]*-leaf)|getdirectoryname|\.parent\b|(join-path|get-item|gi|resolve-path|rvpa|convert-path)\s+["']?\.\./i.test(line)) return [];
  const above = (path: string): string[] => (resolve(path, "..") === path ? [path] : [resolve(path, ".."), ...above(resolve(path, ".."))]);
  const ends = [...line.matchAll(/["']([^"'\n]+)["']|[\w)}]([\\/][^\s"'`;|(){}+]+)/g)].flatMap(([, quoted, bare]) => (quoted ?? bare!).split(/\)|\$\{?\w+\}?/).map((end) => end.replace(/^[\\/]+/, "")).filter((end) => end && !/[:$]/.test(end)));
  return [...new Set([...above(cwd), ...above(homedir())])].flatMap((folder) => ends.map((end) => join(folder, end)));
}
/** `gci x -Name | % { gc "x\$_" }`: the names of a list, or of a loop, in a path of PowerShell. */
function inTurn(line: string, args: readonly string[], at: string | undefined): string[] {
  const names = ["_", "psitem", ...[...line.matchAll(/\bforeach\s*\(\s*\$(\w+)\s+in\b/gi)].map(([, name]) => name!)].join("|");
  const turn = new RegExp(`(?<=[\\\\/])(\\$\\(\\s*\\$(${names})\\b[^)]*\\)|\\$\\{?(${names})\\b\\}?)`, "gi");
  return pathsOf(args.flatMap((arg) => (arg.search(turn) < 0 ? [] : [arg.replace(turn, "*")])), at);
}

/** Programs that read the files they are given and no folder, and those that only make, take away or build something. */
const READS = /^(cat|tac|head|tail|less|more|nl|rev|cut|od|xxd|hexdump|strings|base(32|64)|cp|scp|[ef]?grep|rg|curl|sed|[gmn]?awk|jq|openssl)$/;
const MAKES_ONLY = /^(rm|rmdir|unlink|trash|mkdir|touch|chmod|chown)$/;
/** Programs that print where files lie, however deep and with a dot before their names. */
const finds = (name: string, args: readonly string[]): boolean =>
  name === "git" ? args.some((arg) => /^ls-(files|tree)$/.test(arg)) : /^(ls|ll|dir|vdir|eza|exa|lsd)$/.test(name) ? args.some((arg) => /^-[a-zA-Z]*[aAfR]|^--(all|almost-all|recursive)$/.test(arg)) : NAMES.test(name) || args.includes("--files") || onlyNames(name, args);
/**
 * Where such a search began, when a path is made of what it found: `$(dirname $f)/a` is `a` in any folder below, also in one
 * with a dot, which a star of the shell leaves out. A folder that is there by its own name was written so.
 */
const foundBelow = (path: string, starts: readonly string[]): string[] =>
  starts.filter((start) => {
    const [first = "", ...more] = within(start, path) ? relative(start, path).split(sep) : [];
    return first !== "" && (isPattern(first) || !more.length || !isThere(join(start, first)));
  });

/** Whether `grep` or `rg` is told to show names or numbers only. Behind `-e` or `--include` stands no option, and behind `--` none does. */
function onlyNames(name: string, args: readonly string[]): boolean {
  if (!/^(grep|egrep|fgrep|rg|ag)$/.test(name)) return false;
  const all = args.includes("--") ? args.slice(0, args.indexOf("--")) : args;
  const takes = name === "rg" ? /^-[a-zA-Z0-9]*[efgtTmMABCjrE]$|^--[^=]+$/ : /^-[a-zA-Z0-9]*[efmABCdD]$|^--[^=]+$/;
  return all.some((arg, i) => /^-[a-zA-Z]*[lLcq][a-zA-Z]*$|^--(files|count|quiet|files-with-matches|files-without-match)$/.test(arg) && !takes.test(all[i - 1] ?? ""));
}

/** The paths in some words of a command, as bash.ts finds them, and as PowerShell writes the home folder. */
const pathsOf = (words: readonly string[], at: string | undefined): string[] =>
  words
    .map((word) => word.replace(/^~(?=[\\/]|$)|\$\{?(?:env:)?(?:home|userprofile)\}?(?=[\\/]|$)|%userprofile%/i, () => homedir()))
    .flatMap((word) => [...pathsIn(word).map((part) => bashPath(part, at === undefined ? undefined : standing(at))), ...(at === undefined || word.startsWith("-") ? [] : [resolve(at, word)])])
    .flatMap((path) => path ?? []);

/**
 * Git shows what it keeps, and that is the project. It takes a whole folder when it adds or stashes, and it shows one when it
 * compares files that it doesn't keep, which it also does by itself for a path outside the repository.
 */
function byGit({ args: all, at: from, set, touches }: Ran): string[] {
  const args = [...all];
  let at = from;
  const trees = set.flatMap((text) => /^GIT_WORK_TREE=(.+)$/s.exec(text)?.[1] ?? []);
  // `git -C ~ add -A`: before its word stands where it works, and which folder counts as its own.
  while (args[0]?.startsWith("-")) {
    const [option = "", inside] = args.shift()!.split(/=(.*)/s);
    const value = inside ?? (/^(-[Cc]|--(git-dir|work-tree|namespace|exec-path|super-prefix|config-env))$/.test(option) ? args.shift() : undefined) ?? "";
    if (option === "-C") at = pathsOf([value], at)[0];
    if (option === "--work-tree") trees.push(value);
    if (option === "-c") trees.push(.../^core\.worktree=(.+)$/is.exec(value)?.slice(1) ?? []);
  }
  const [verb = "", ...rest] = args;
  const has = (pattern: RegExp) => rest.some((arg) => pattern.test(arg));
  const words = rest.filter((arg) => !arg.startsWith("-"));
  // That setting counts from the folder `.git`.
  const own = [...pathsOf(trees, at), ...(at === undefined ? [] : trees.map((tree) => resolve(at, ".git", tree)))];
  if (verb === "config") return has(/^core\.worktree$/i) ? [...pathsOf(words.slice(-1), at), ...(at === undefined ? [] : [resolve(at, ".git", words.at(-1)!)])] : [];
  const given = [...pathsOf(rest, at), ...(at === undefined ? touches : [])];
  const here = at === undefined ? [] : [at];
  if (/^(add|stage)$/.test(verb)) return [...own, ...given, ...(has(/^(-[a-zA-Z]*A|--all|--no-ignore-removal|:\/.*)$/) ? here.map(projectRoot) : [])];
  if (verb === "stash") return has(/^(-[a-z]*[ua][a-z]*|--all|--inc.*)$/) ? [...own, ...here.map(projectRoot)] : [];
  if (/^diff(tool)?$/.test(verb)) return given;
  if (verb === "grep") return has(/^--(no-in|untr)/) ? [...given, ...here] : [];
  return /^(clone|fetch|pull)$/.test(verb) ? pathsOf(words.slice(0, 1), at) : [];
}

/** The words that `grep` or `rg` looks for, where it is certain which ones these are. A word can also stand glued to `-e`, or behind `--`. */
const lookedFor = (ran: Ran): string[] => (ran.args.some((arg) => /^(-e|--regexp)$/.test(arg)) || !ran.args.some((arg) => /^--$|^-[^-]*[ef]|^--(reg|file)/.test(arg)) ? sought(ran) : []);

/**
 * The folders of which a program gets what is in the files. A program nobody knows gets it from every folder that it is
 * given. What is left out is known to show only names, to open no folder, or to be told with that word where it works, where
 * something is to go or what it looks for. `piped`: what was listed before it.
 */
function entered(ran: Ran, piped: readonly string[]): string[] {
  const { name, args, at, touches, stdin } = ran;
  if (name === "git") return byGit(ran);
  // `foreach ($a in ls x)`, `watch -n 1 ls x`, `wsl ls x`: another program stands behind it.
  const inner = /^\$/.test(name) && /^in$/i.test(args[0] ?? "") ? 1 : /^(watch|wsl)$/.test(name) ? args.findIndex((arg, i) => !arg.startsWith("-") && !/^-[ndu]$/.test(args[i - 1] ?? "")) : -1;
  if (inner >= 0) return entered({ ...ran, name: args[inner]!, args: args.slice(inner + 1) }, piped);
  // `Start-Process tar "cf x.tar $HOME"`: its words can stand in one text. Only the options are PowerShell's own.
  if (/^(start-process|saps|start)$/.test(name)) {
    const [program, ...words] = args.filter((arg, i) => !/^-[a-z]{4,}$/i.test(arg) && !/^-wo/i.test(args[i - 1] ?? "")).flatMap((arg) => arg.split(/[\s,]+/));
    if (!program || !words.length) return [];
    const paths = pathsOf(words, at);
    return [...paths.filter((path) => placeOf(path) !== undefined), ...entered({ ...ran, name: program.toLowerCase().replace(/\.exe$/, ""), args: words, touches: paths }, piped)];
  }
  if (SILENT.test(name) || NAMES.test(name) || BUILTIN.test(name) || FLAT.test(name) || onlyNames(name, args)) return [];
  // The text behind it stands in the report for itself. In PowerShell `$a = "x"` and `$a -eq "x"` look like a program.
  if (/^(sh|bash|zsh|dash|ksh|ash|cmd|powershell|pwsh)$/.test(name) && args.some((arg) => /^(-\w*c|\/{1,2}[ck]|-co\w*)$/i.test(arg))) return [];
  if (/^([-+*/%]?=|-[ci]?(replace|match|split|join|eq|ne|like|contains|in))$/i.test(args[0] ?? "")) return [];
  // `npm config set prefix ~` only writes that down. An archive is unpacked there, or its list is shown.
  if (WORKS.test(name) && args[0] === "config") return [];
  const options = args.filter((arg, i) => !i || arg.startsWith("-"));
  if (/^(bsd)?tar$/.test(name) && options.some((arg) => /^-?[a-zA-Z]*[xt]|^--(ext|get|list)/.test(arg)) && !options.some((arg) => /^-?[a-zA-Z]*[cruA]|^--(cr|ap|up|con|cat)/.test(arg))) return [];
  if (/^7z\w*$/.test(name) && /^[xelt]$/.test(args[0] ?? "")) return [];
  if (TOLD.test(name) && !args.some((arg) => TELLS.test(arg))) return [];

  // `/e` is an option for these. As the only word before another one it can be a disk.
  const isSwitch = (arg: string) => /^(robocopy|xcopy|forfiles|findstr)$/.test(name) && /^\/{1,2}[a-z][\w:+-]*$/i.test(arg);
  const plain = args.filter((arg) => !arg.startsWith("-"));
  const words = plain.filter((arg) => !isSwitch(arg)).length > 1 ? plain.filter((arg) => !isSwitch(arg)) : plain;
  const last = COPIES.test(name) && words.length > 1 && !args.some((arg) => /^-dest|^--tar/i.test(arg) || (/^(cp|ln|install)$/.test(name) && /^-[a-zA-Z]*t$/.test(arg))) ? args.lastIndexOf(name === "robocopy" ? words[1]! : words.at(-1)!) : -1;
  const isInside = BOXES.test(name) && !(/^(kubectl|oc)$/.test(name) && args[0] === "create") && /^(exec|run|create|shell)$/.test((args[0] === "compose" ? args.slice(1) : args).find((arg) => !arg.startsWith("-")) ?? "");
  const looked = lookedFor(ran);
  const isApart = (arg: string, i: number): boolean => {
    const [key = "", value = arg] = /^([\w-]+)=(.*)$/s.exec(arg)?.slice(1) ?? [!arg.startsWith("-") && args[i - 1]?.startsWith("-") ? args[i - 1] : ""];
    if (isInside) return !GIVES.test(args[i - 1] ?? "") && !GIVES.test(key) && !glued(arg).length;
    if (looked.includes(arg)) return looked.splice(looked.indexOf(arg), 1).length > 0;
    return i === last || MAKES.test(key) || (value === "/" && ADDRESS.test(key)) || ((WORKS.test(name) || BOXES.test(name)) && GOES.test(key)) || (key === "--root" && [name, ...args].includes("vitest")) || (isSwitch(arg) && !words.includes(arg)) || (/^(perl|ruby)$/.test(name) && /^-F/.test(arg));
  };
  const isLeftOut = args.map(isApart);
  const [left, kept] = [true, false].map((is) => new Set(pathsOf(args.filter((_, i) => isLeftOut[i] === is), at).map(slash)));
  const given = [...touches.filter((path) => !left!.has(slash(path)) || kept!.has(slash(path))), ...(isInside ? pathsOf([...args.flatMap(glued), ...valuesOf(args, GIVES)].map((word) => word.replaceAll('"', "")), at) : [])];
  // `cd ~ && grep -r x`: without a folder it takes the one it stands in.
  const isHere = (/grep$/.test(name) || BY_THEMSELVES.test(name) ? stdin !== "pipe" : /^(7z\w*|serve|http-server|live-server)$/.test(name) || args.some((arg) => /^(http\.server|simplehttpserver)$/i.test(arg))) && !given.some((path) => farOf(path) !== undefined || isThere(path));
  // `find ~ | tar cT -`: it reads in the pipe which files to take.
  const isListed = stdin === "pipe" && (/^(cpio|pax)$/.test(name) || args.some((arg) => /^-?[a-zA-Z]*T$|^--files-from|^-@$/.test(arg)));
  return [...given, ...(isHere && at !== undefined ? [at] : []), ...(isListed ? piped : [])];
}

/** `path`: closed until the person says yes, and they have named it. `reason`: closed. */
export type Closed = { path: string; key: string } | { reason: string };
/**
 * What keeps a call from reading what it wants to, or undefined. Links, short names, `..`, addresses and patterns are
 * followed to where they lead. `open` holds what the person has named (namedIn) and agreed to.
 */
export function secluded(tool: string, input: Record<string, unknown>, found: Report | undefined, cwd: string, root: string, open: ReadonlySet<string> = new Set()): Closed | undefined {
  const keys = (kind: string) => [...open].flatMap((key) => (key.startsWith(kind) ? [key.slice(kind.length)] : []));
  const [named, agreed] = [keys(NAMED), keys(AGREED)];
  const isIn = (all: string[], ...paths: string[]) => paths.some((path) => all.some((each) => within(each, path) || within(landing(each), path)));
  // Whoever opens such a folder as the project has named it.
  const isOwn = (path: string) => placeOf(root) !== undefined && within(root, path);
  /** Where a path leads. A line names the same one more than once. */
  const seen = new Map<string, string>();
  const led = (path: string): string => {
    const known = seen.get(path) ?? landing(path);
    seen.set(path, known);
    return known;
  };
  type Asked = { path: string; isDeep?: boolean; isNamed?: boolean; isDotted?: boolean };
  /** What there is to say about a path, by its words and by where it leads. `asWritten`: what a yes to the same word was kept under. */
  const judged = ({ isDeep = false, isNamed = false, isDotted = false }: Asked, path: string, there: string, asWritten = there): Closed | undefined => {
    // A link can lead to /proc. Those of the system do as well, to what the program itself was given.
    const proc = [path, ...(/^\/(proc\/|dev\/(std(in|out|err)|fd(\/\d+)?)$)/.test(path) ? [] : [there])].find((each) => closedProc(each, isNamed && !isDeep, isDeep));
    if (proc) return isIn(agreed, proc) ? undefined : isIn(named, proc) ? { path: proc, key: AGREED + proc } : { reason: `${proc} can be any file on this computer, or show what programs were started with, so it stays closed. Name the file itself by its own path.` };
    if (placeOf(there, isDotted) || placeOf(path, isDotted)) {
      if (isIn(agreed, there, path, asWritten) || isOwn(there)) return undefined;
      return isIn(named, there, path) ? { path: there, key: AGREED + there } : { reason: `${there} is private, so it stays closed unless the user names that path in the chat.` };
    }
    const place = isDeep ? holdsSome(there, isDotted, (each) => isIn(agreed, each)) : undefined;
    return place ? { reason: `${there} has private places in it, such as ${place}. Work in a narrower folder.` } : undefined;
  };
  const all = <T>(items: T[], one: (item: T) => Closed | undefined): Closed | undefined => {
    // What is closed for good comes before a question.
    const closed = items.flatMap((item) => one(item) ?? []);
    return closed.find((each) => "reason" in each) ?? closed[0];
  };
  const look = (asked: Asked): Closed | undefined => {
    const given = plainly(asked.path);
    // `[s]` in a pattern can be any sign, as far as this goes. Where a pattern leads nobody knows, so it counts by what it can mean.
    const path = given.replace(/\[[^\]\\/]+\]/g, "?");
    const first = path.search(/[^\\/]*[*?]/);
    const byName = judged(asked, given, led(given));
    if (first < 0) return byName;
    // In quotes, and for our own tools, such a name is one like any other: `app/[slug]`.
    return all([byName, judged(asked, path, join(led(path.slice(0, first)), path.slice(first)), led(given))], (each) => each);
  };
  if (found) {
    // `ps e` shows what programs were started with, as /proc/…/environ does.
    if (process.platform === "linux" && found.ran.some(({ name, args }) => name === "ps" && /^[a-z]*e[a-z]*$/.test(args[0] ?? ""))) return { reason: "What programs were started with, keys too, is private, so it stays closed. Run ps without the e." };
    // What finds names with a dot by a star: Windows' own shells and programs, and Bash when it is told so.
    const isDotted = tool === "powershell" || /\b(dotglob|GLOBIGNORE)\b/.test(String(input.command)) || found.ran.some(({ name }) => /^(powershell|pwsh|cmd|findstr|xcopy|robocopy)$/.test(name));
    const starters = new Set(found.ran.map(({ from }) => from));
    /** Where a `cd` with a pattern can have gone, and what was listed, by the commands before. */
    let gone: string[] = [];
    const listed: string[] = [];
    /** Where a search for files began that can have found private ones, and `cd $(dirname $f)` with one of them: from where, and what it says itself. */
    const starts = new Set<string>();
    let below: { from: string[]; to: string[] } = { from: [], to: [] };
    const isReadFound = /<\s*["']?(`|\$\(|\$\{?(?!HOME\b)\w)/.test(String(input.command));
    const isChanged = found.ran.some(({ name }) => /^([gmn]?awk|sed|perl)$/.test(name));
    const stands = new Set([cwd, ...found.ran.flatMap(({ at }) => at ?? [])]);
    const crossed = [...found.ran.flatMap(({ args, at }) => (at === undefined ? [] : args.flatMap((arg) => across(arg, at)))), ...[...String(input.command).matchAll(/<\s*([^\s<>|;&()"']+)/g)].flatMap(([, word]) => [...stands].flatMap((at) => across(word!, at)))];
    // `'work/../.npmrc'` is `.npmrc` in the folder where the command stands.
    const namedInCode = found.code.flatMap((code) => [...code.matchAll(/(?<=(["'`]))(?!\w{2,}:)[^"'`\n]+(?=\1)/g)]).flatMap(([path]) => path === "~" ? homedir() : /(^|[\\/])\.\.([\\/]|$)/.test(path) ? [...stands].map((at) => resolve(at, path)) : []);
    return all(
      [
        ...found.ran.flatMap((ran): Asked[] => {
          const { name, args, at, deep, reads } = ran;
          const isGo = /^(cd|chdir|pushd|sl|set-location|push-location)$/.test(name);
          // `cd ../h*; cat .npmrc`: nobody knows where that is, but it is in one that the pattern can mean.
          const near = at !== undefined ? [] : args.filter((arg) => !/^-|^([a-z]:)?[\\/]|^~/i.test(arg)).flatMap((arg) => gone.map((folder) => join(folder, arg)));
          if (isGo) gone = [...ran.touches, ...near].filter(isPattern);
          // `grep "/proc\|/sys"` looks for these words, and a text with spaces in it that echo prints is no path either.
          const bare = (word: string) => word.replace(/[\\/]+/g, "/").replace(/\/$/, "");
          const words = sought(ran).map(bare);
          const touches = [...ran.touches, ...near].filter((path) => !closedProc(path) || !(words.includes(bare(path)) || (/^(echo|printf)$/.test(name) && /\s/.test(path))));
          // `echo ~/.ssh/*` prints the names in there, and where `cd ~/.s*` goes nobody can follow.
          const takes = !SILENT.test(name) ? touches : /^(echo|printf)$/.test(name) ? touches.filter(isPattern) : isGo ? touches.filter((path) => closedProc(path) || isPattern(path)) : [];
          const isShown = SILENT.test(name) || NAMES.test(name) || onlyNames(name, args);
          const isNamed = (SILENT.test(name) && !isGo) || /^(ls|stat|dir|find|du)$/.test(name);
          // What starts another program, and a function of this line: what they do stands in the report for itself.
          const isStarter = (starters.has(ran) && name !== "git") || (ran.from === undefined && new RegExp(`(^|[\\s;&(])${name.replace(/\W/g, "\\$&")}\\s*\\(\\)|\\bfunction\\s+${name.replace(/\W/g, "\\$&")}\\b`).test(String(input.command)));
          const into = isStarter ? [] : entered({ ...ran, touches }, listed);
          // `ls ~ | sed 's#^#~/#' | xargs cat`: a program that reads no folder is given one that was listed, so what it gets are the names in there.
          if (isChanged && READS.test(name)) into.push(...touches.filter((path) => listed.includes(path)));
          if (NAMES.test(name) || /^(echo|printf)$/.test(name)) listed.push(...touches);
          const many = ran.many ?? [];
          if (isGo) below = { from: many.flatMap((path) => (starts.has(path) ? [path] : foundBelow(path, [...starts]))), to: many };
          const isBelow = READS.test(name) && (at === undefined || below.to.includes(at));
          const scattered = isStarter || isShown || name === "git" || WORKS.test(name) || MAKES_ONLY.test(name) ? [] : [...many.flatMap((path) => foundBelow(path, [...starts])), ...(isBelow && args.some((arg) => !/^-|^([a-z]:)?[\\/]|^~/i.test(arg)) ? below.from : [])];
          if (isReadFound) scattered.push(...reads.flatMap((path) => foundBelow(path, [...starts])));
          if (finds(name, args)) for (const path of new Set([...touches, ...(at === undefined ? [] : [at])])) if (!isPattern(path) && holdsSome(led(path), true)) starts.add(path);
          return [
            ...takes.map((path) => ({ path, isNamed, isDotted: isDotted && !isShown })),
            ...[...reads, ...pathsOf([...new Set(sent(ran))], at), ...(tool === "powershell" && !isShown ? inTurn(String(input.command), args, at) : [])].map((path) => ({ path, isDotted })),
            ...[...new Set([...into, ...scattered, ...(isShown || (name === "git" && !into.length) ? [] : deep)])].map((path) => ({ path, isDeep: true, isDotted })),
          ];
        }),
        // Code can only name such a place as well, and some calls take a whole folder.
        ...[...found.quoted, ...namedInCode, ...crossed].map((path) => ({ path, isNamed: true, isDeep: found.code.some((code) => /\b(make_archive|copytree|cp_r|cpSync|fs(\.promises)?\.cp)\b/.test(code)) })),
        ...(tool === "powershell" ? climbs(String(input.command), cwd).map((path) => ({ path, isNamed: true })) : []),
        // What .NET lists is only names, unless the line reads files as well.
        ...pathsOf([...String(input.command).matchAll(/::(CreateFromDirectory|(?:Get|Enumerate)F\w+)\(\s*["']?([^,"')]+)/gi)].flatMap(([, call, folder]) => (/^c/i.test(call!) || /\b(gc|cat|type|cp|copy(-item)?|sls|get-content|select-string|(open)?read\w*)\b/i.test(String(input.command)) ? folder! : [])), cwd).map((path) => ({ path, isDeep: true })),
      ],
      // A pattern goes through links as well. Below /proc its words say enough (closedProc), and `/proc/mounts` is a link there.
      (asked) => all([asked.path, ...(/^\/proc\//.test(asked.path) ? [] : [...linksIn(asked.path), ...climbed(asked.path)])], (path) => look({ ...asked, path })),
    );
  }
  if (!/^(read|grep|find|ls)$/.test(tool)) return undefined;
  return look({ path: written(String(input.path ?? "."), cwd), isDeep: tool === "grep" });
}
