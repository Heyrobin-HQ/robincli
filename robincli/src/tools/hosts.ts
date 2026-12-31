/** Which computers a command names in its own words, and what a program for the web gets as its address. */
import { basename, resolve } from "node:path";
import type { Ran, Report } from "./bash.ts";
import { type Fetch, meant, onlyFetches, setsForAll } from "./fetches.ts";
import { joined } from "./homes.ts";
import { computerOf, farOf, isNew, linksIn, look } from "./paths.ts";

const words = (text: string) => new Set(text.split(/\s+/));

/** This computer, by all its names. */
export const isLocal = (host: string): boolean => /^(localhost|127\.[\d.]+|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|[\w.-]+\.localhost)$/i.test(host);

/** The computer that an address names, or undefined when a word is none. */
export function hostOf(word: string): string | undefined {
  const url = /^[\w+.-]+:\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/?#\s]+)/.exec(word)?.[1];
  // `me@host:path`, and with two letters at least, because one is a drive.
  return url ?? /^(?:[\w.-]+@)?([\w.-]{2,}):(?![\\/]{2})\S*$/.exec(word)?.[1] ?? /^(?:[\w.-]+@)([\w.-]+)$/.exec(word)?.[1];
}
/** The addresses among the words of a program for the web. One without `https://` counts where there is none with it. */
export function web(args: string[]): string[] {
  const full = args.flatMap((arg) => /^[\w+.-]+:\/\/(?:[^@/\s]*@)?(\[[^\]]+\]|[^:/?#\s]+)/.exec(arg)?.[1] ?? []);
  const plain = args.filter((arg, i) => !arg.startsWith("-") && !/^--?[\w-]+$/.test(args[i - 1] ?? "")).flatMap((arg) => /^([\w-]+(?:\.[\w-]+)*\.[a-z]{2,}|localhost|\d+(?:\.\d+){3})(?::\d+)?(?:[/?].*)?$/i.exec(arg)?.[1] ?? []);
  const last = /^([\w-]+(?:\.[\w-]+)*\.[a-z]{2,})(?::\d+)?(?:[/?].*)?$/i.exec(args.at(-1) ?? "")?.[1];
  return [...new Set(full.length ? full : plain.length ? plain : last ? [last] : [])];
}

/** `whole`: the address as it stands there. A host that nobody can see is "". `fetch`: the command does nothing but fetch it. */
export type Address = { host: string; whole: string; fetch?: Fetch };

/** Programs for which an address is only text. Every other one may go there. */
const TEXT = words("echo printf cat head tail less more grep egrep fgrep zgrep rg ag ack ls dir tree stat file du df wc sort uniq cut tr nl tac diff cmp comm basename dirname realpath readlink which where type test [ true false : sleep seq jq yq sed tee mkdir touch rm rmdir cp mv ln chmod find fd date cd pushd popd write-output write-host set-content add-content out-file select-string sls get-content gc");
export const isText = (program: string): boolean => TEXT.has(program) || program === "git";
const GIT_TEXT = /^(add|commit|tag|notes|status|log|diff|show|grep|blame|branch|checkout|switch|merge|rebase|reset|restore|stash|apply|am|cherry-pick|revert)$/;
/** Programs that go to a computer whose name stands there without anything around it. */
const BARE = /^(curl|wget|https?|xh|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|ssh|sftp|mosh|telnet|ftp|lftp|tftp|nc|ncat|netcat|ping|traceroute|dig|nslookup|host|whois|lynx|links|w3m|aria2c|test-netconnection|resolve-dnsname|getent|tracert|tracepath|mtr|nmap|ssh-keyscan|ssh-copy-id|rsh|rlogin)$/;
/** Those of them that go to every word they are given. */
const SEVERAL = /^(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|aria2c|lynx|links|w3m)$/;
/** An option or a setting that is told a computer: `-h db.x.com`, `--proxy=x.com`, `GH_HOST=x.com`. */
const HOSTLY = /^-(h|cn)$|(host(name)?|computer(name)?|server|endpoint|proxy|registry|url|addr(ess)?|domain)$/i;
/** What stands behind these is a file, a text or a number. */
const LOCAL = /^(-[a-zA-Z]*[oOPwiFcDKETbuAHdeQm]|--(output(-\w+)*|directory-prefix|write-out|cacert|capath|cert|key|cookie-jar|dump-header|config|input-file|user|range|interface))$/;
/** Words behind these are what is sent or said, and no address. */
const SAID = /^(--(data(-\w+)*|json|header|user-agent|referer|form(-string)?|user|cookie|message|body|title|notes|description)|-m|-[Mm]ethod|-([Bb]ody|[Hh]eaders|[Uu]ser[Aa]gent|[Cc]ontent[Tt]ype))$/;
const SAID_CURL = /^-[dHAeFub]/;
/** Whether what stands behind this word is only said. */
export const isSaid = (before = ""): boolean => SAID.test(before) || SAID_CURL.test(before) || /^-[bt]$/.test(before);
/** Endings of files, where a name with dots is more likely one of these than a computer. */
const FILE = /\.(tsx?|jsx?|[mc][jt]s|py|rb|rs|go|java|kt|[ch]|cc|cpp|hpp|cs|php|pl|sh|ps1|bat|cmd|md|txt|json|ya?ml|toml|html?|s?css|vue|svelte|sql|lock|log|xml|csv|ini|cfg|conf|zip|t?gz|tar|png|jpe?g|gif|svg|pdf|exe|dll|so|out|bin|dat|db|wasm|map|avi|mov|mp[34]|mkv|wav|webp|ico|ttf|woff2?|onnx|parquet|np[yz]|h5|ipynb|lua|swift|proto|graphql|patch|diff)$/i;
const NAME = "(?:[a-z0-9-]+\\.)+[a-z][a-z0-9-]*[a-z0-9]";

/** More files that are made to be opened or handed on. */
const MADE = /\.(docx?|xls[xm]?|pptx?|od[tsp]|rtf|epub|tiff?|bmp|heic|m4[av]|flac|og[gv]|webm|sln|\w+proj|msi|lnk|url|cpl|msc|7z|rar|xz|zst|bz2|jar|war|whl|deb|rpm|dmg|iso|apk|img|elf|crt|pem|key|cer|p12|csr|tex|bib|bak|orig|tmp|env|local|config|service|dsc|spec)$/i;
/** Endings of files that are endings of computers too. */
const BOTH = /\.(py|rs|java|cc|pl|sh|md|so|zip|map)$/i;
/**
 * Programs for which a name with dots is code, a package, a setting or a file, and no computer. For every other one it is a
 * computer, because nobody knows all that go to one by its bare name.
 */
const OTHERWISE = /^(git|go|gofmt|javac?|jar|kotlinc?|scalac?|mvnw?|gradlew?|dotnet|nuget|msbuild|cargo|rustc|gcc|g\+\+|cc|clang(\+\+)?|make|cmake|ld|npm|pnpm|yarn|pip3?|uv|poetry|uvicorn|gunicorn|celery|flask|gem|bundle|composer|apt(-get)?|brew|conda|pod|helm|kubectl|systemctl|journalctl|defaults|adb|xcodebuild|swift|tsc|pgrep|pkill|killall|export|set|unset|alias|new-object|add-type|(import|install|update|remove|uninstall|get)-module|install-package|get-command|get-help|man|(new|get|remove|copy|move|rename|clear)-item(property)?|gi|ri|ni|cpi|mi|del|test-path|(resolve|join|split)-path|gci|get-childitem|(select|where|foreach|sort|measure|group)-object|convert(to|from)-\w+)$/;
/** Programs whose first word is a file or a module of their own. */
const RUNS = /^((ba|z|da|k)?sh|node|deno|bun|tsx|ts-node|python[\d.]*|py|ruby|perl|php|lua|rscript|julia|elixir|jest|vitest|pytest)$/;
/** Programs that open whatever they are given, an address as well as a file. What stands behind a browser is one of the two. */
export const OPENS = /^(start|start-process|saps|explorer|open|open-cli|xdg-open|gio|wslview|cygstart|gnome-open|kde-open5?|invoke-item|ii|rundll32|webbrowser|sensible-browser|(x-)?www-browser|google[ -]chrome([ -]\w+)*|chrome|chromium(-browser)?|msedge|microsoft[ -]edge([ -]\w+)*|firefox|brave([ -]browser)?|opera|vivaldi|safari|iexplore|librewolf)$/;
/** A name with dots that stands for itself, also behind `/v:`, `me@` or `--at=`: with two of them, or with one for what only opens. */
const DOTTED = { two: /(?<![\p{L}\p{N}_.$[/\\%~-])((?:[\p{L}\p{N}_-]+\.)+[\p{L}\p{N}-]+\.\p{L}[\p{L}\p{N}-]*[\p{L}\p{N}])\.?(?![\p{L}\p{N}_.\\([{=*-])/giu, one: /(?<![\p{L}\p{N}_.$[/\\%~-])((?:[\p{L}\p{N}_-]+\.)*[\p{L}\p{N}-]+\.\p{L}[\p{L}\p{N}-]*[\p{L}\p{N}])\.?(?![\p{L}\p{N}_.\\([{=*-])/giu };

/** The computers that stand among a command's words by a name alone. What is a file here, or ends as one does, is none. */
function bareIn({ name, args, at }: Pick<Ran, "name" | "args" | "at">): Address[] {
  const isOpening = OPENS.test(name);
  if (OTHERWISE.test(name) || (RUNS.test(name) && args.some((arg, i) => args[i - 1] === "-m" && /^(unittest|pytest|nose2?|coverage|doctest|pdb)$/.test(arg)))) return [];
  const own = RUNS.test(name) ? args.findIndex((arg) => !arg.startsWith("-")) : -1;
  return args.flatMap((arg, i): Address[] => {
    if (i === own || SAID.test(args[i - 1] ?? "") || args[i - 1] === "-m") return [];
    // `Start-Process chrome "--new-window x.com"`. Else a word with a space in it is text.
    const words = isOpening && i ? arg.split(/[\s,]+/) : isOpening || !/\s/.test(arg) ? [arg] : [];
    return words.flatMap((word) => {
      const plain = word.replace(/[。．｡]/g, ".").replace(/^["']|["']$/g, "").replace(/^(https?|ftp):(?!\/\/)[\\/]*/i, "");
      const isPath = /^(\.{0,2}[\\/](?![a-z]+:)|~|[a-z]:[\\/])/i.test(plain);
      const path = at === undefined ? undefined : resolve(at, plain);
      if (isPath || /:\/\//.test(plain) || (path !== undefined && look(path) && (isOpening || !isNew(path)))) return [];
      const hosts = [...plain.matchAll(isOpening ? DOTTED.one : DOTTED.two)].map(([, host = ""]) => host.toLowerCase()).filter((host) => BOTH.test(host) || (!FILE.test(host) && !MADE.test(host)));
      // What another command prints can be any address, and `$(x).a.com` names its end.
      const hidden = isOpening && !hosts.length && (/^["']?(\$|`|\{\})/.test(word) || word === "what it gets") ? [/[)}\w`]\.((?:[\w-]+\.)+[a-z][\w-]+)$/i.exec(plain)?.[1] ?? ""] : [];
      return [...hosts, ...hidden].map((host) => ({ host, whole: word }));
    });
  });
}

/** What a word names that is a computer's name and nothing else. */
const alone = (word: string): Address[] => {
  const host = new RegExp(`^(?:[\\w.-]+@)?(${NAME})(?::\\d+)?(?:/\\S*)?$`, "i").exec(word)?.[1];
  return host && !FILE.test(host) ? [{ host: host.toLowerCase(), whole: word }] : [];
};
/** The computers that a command's options and settings are told. */
const told = (args: readonly string[]): Address[] =>
  args.flatMap((arg, i) => {
    const [, key = "", value = ""] = /^-{0,2}([\w.-]+)=(.+)$/s.exec(arg) ?? [];
    return key ? (HOSTLY.test(key) ? alone(value) : []) : HOSTLY.test(args[i - 1] ?? "") ? alone(arg) : [];
  });

/** Programs where `host:path` names another computer without a port number. */
const COPIES = /^(scp|rsync|sftp|rclone|git)$/;
/** What a word names, wherever it stands in it. `isBare`: a name with dots is one without more around it. `isCopy`: `name:word` counts without a port number. */
function namedIn(text: string, isBare = false, isCopy = false): Address[] {
  // What another command prints is nobody's to see. A name behind it is: `$(cat a).x.com`.
  const plain = text.replace(/\$\([^()]*\)|\$\{[^{}]*\}|`[^`]*`|\$\w+|\$/g, "\0");
  const found: Address[] = [];
  const add = (host: string, whole: string) => {
    const seen = host.replace(/^.*\0\.?/s, "").replace(/\.$/, "").toLowerCase();
    // A number that a command prints stands as 0 (bash.ts).
    found.push({ host: seen !== "0" && (seen.includes(".") || !host.includes("\0")) ? seen : "", whole });
  };
  for (const [whole, scheme, host = ""] of plain.matchAll(/([a-z][a-z0-9+.-]*):\/\/(?:[^@/\s"'`]*@)?(\[[^\]\s]+\]|[^:/?#\s"'`<>()\\,;|{}]*)[^\s"'`<>\\|]*/gi)) {
    if (/^(s3|gs)$/i.test(scheme!)) found.push({ host: `${scheme!.toLowerCase()}://${host}`, whole });
    else if (/^file$/i.test(scheme!)) found.push(...(host.includes("\0") ? [] : farPath(`//${host}/`)));
    // `sqlite:///a.db` names no computer, and `https:///a.com` does.
    else if (!/^(data|jar|about|memory|chrome|edge|brave|devtools)$/i.test(scheme!) && (host || /^(https?|wss?|ftp)$/i.test(scheme!) || !/^[^:]*:\/\/\//.test(whole))) add(host, whole);
  }
  const rest = plain.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`]*/gi, " ");
  for (const [whole, ip] of rest.matchAll(/(?<![\w.])(\d{1,3}(?:\.\d{1,3}){3})(?![\w.])/g)) if (ip!.split(".").every((part) => Number(part) < 256)) add(ip!, whole);
  for (const [whole, host] of rest.matchAll(new RegExp(`(?<![\\w./-])(?:[\\w.-]+@)?(${NAME}):(?:\\d{1,5}\\b${isCopy ? "|[^\\s:]|$" : ""})`, "gi"))) if (!FILE.test(host!)) add(host!, whole);
  for (const [whole, host] of rest.matchAll(new RegExp(`(?<=^|=)(${NAME})(?::\\d+)?/\\S*$`, "gi"))) if (!FILE.test(host!)) add(host!, whole);
  if (isBare) for (const [whole, host] of rest.matchAll(new RegExp(`(?<![\\w-])(?:[\\w.-]+@|\\0\\.)?(${NAME})\\.?(?![\\w.])`, "gi"))) add(host!, whole);
  if (isBare && /^(?:[\w.-]+@)?(localhost|\[::1\])(?=[:/]|$)/i.test(rest)) found.push({ host: "localhost", whole: rest });
  return found;
}

/** Code with what only is text in it taken out, such as a test that a script writes. */
export const bare = (code: string) => code.replace(/'''[\s\S]*?'''|"""[\s\S]*?"""/g, "''");
/** What code has in it when it goes somewhere by a name alone, without `https://` in front. */
const DIALS = /sock|connect|webbrowser|startfile|Process\]::Start|\.Application\b|WScript\.Shell|\bPing\b|gethostby|getaddrinfo|dns|ssh|smtp|imap|pop3|ftp|telnet|\bhost(name)?['"]?\s*[:=]|lookup|['"](node:)?(net|tls|dgram)['"]|\bnet\.|\btls\./i;
/** A program for the web in a line that code starts, `system("curl x.com")` or `run(["curl", "x.com"])`. */
const STARTS = /(?:^|["'`;|&(\s])(curl|wget|ssh|scp|nc|ncat|netcat|telnet|dig|nslookup|iwr|irm)(?=["'`\s])/;
/** What code opens with another program: `system("start x.com")`, `run(["open", "x.com"])`. What is only printed opens nothing. */
function openedInCode(text: string): Address[] {
  if (!/\b(system|popen|exec\w*|spawn\w*|run|call|check_\w+)\s*\(/i.test(text)) return [];
  return [...text.matchAll(/(["'`])([^"'`\n]{1,300})\1/g)].flatMap(({ 0: all, 2: inside = "", index }) => {
    const [program = "", ...args] = inside.trim().split(/\s+/);
    const name = basename(program.replaceAll("\\", "/")).toLowerCase().replace(/\.exe$/, "");
    if (!OPENS.test(name) || /\b(print\w*|log|info|warn\w*|error|write\w*|echo|test|it|describe|expect|assert\w*)\s*\([^()\n]*$/i.test(text.slice(0, index))) return [];
    const next = args.length ? "" : /^(?:[\s,[]*(["'`])[^"'`\n]*\1)*/.exec(text.slice(index + all.length))![0];
    return bareIn({ name, args: [...args, ...[...next.matchAll(/(["'`])([^"'`\n]*)\1/g)].map(([, , each]) => each!)] });
  });
}
/** `isDialling`: it goes to whatever it is given, also to a name alone (dotnet.ts). */
export function namedInCode(code: string, isDialling = false): Address[] {
  const text = bare(joined(code));
  const quoted = [...text.matchAll(/(["'`])([^"'`\n]{1,300})\1/g)].map(([, , inside]) => inside!);
  const full = namedIn(text).filter(({ whole }) => whole.includes("://"));
  full.push(...openedInCode(text));
  const isStarting = STARTS.test(text);
  if (!isStarting && !isDialling && !DIALS.test(text.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`]*/gi, " "))) return full;
  // Alone in its quotes, or behind what the code puts before it, and none that is a file or a module.
  const single = new RegExp(`^(?:[\\w.-]+@)?(?:\\.|%s\\.|[^\\s/\\\\]*\\}\\.)?(${NAME}|\\d{1,3}(?:\\.\\d{1,3}){3})(:\\d+)?${isStarting ? "(/\\S*)?" : ""}$`, "i");
  const names = quoted.flatMap((inside) => {
    const host = single.exec(inside)?.[1];
    if (host) return FILE.test(host) ? [] : namedIn(inside, true);
    return isStarting && STARTS.test(inside) ? namedIn(inside, true).filter((each) => !FILE.test(each.host)) : [];
  });
  return [...full, ...names];
}

/** The computer that a path leads to, `\\there\share` or by a link on the way. */
export const farPath = (path: string): Address[] => {
  const far = farOf(path);
  const host = (far !== undefined && computerOf(far)) || "";
  // What can be no name leads nowhere: `/\[a\]/` is a pattern.
  return far === undefined || !/^[^[\](){}*?|"'`<>+,;=^!#%&~\s]*$/.test(host) ? [] : [{ host, whole: far }];
};
/**
 * The same in the quotes of code, where `'\\\\there\\share'` means `\\there\share`. With slashes only a name with a dot or a
 * number counts: `//div/a` is what looks for a part of a page.
 */
const farInCode = (code: string): Address[] =>
  [...code.matchAll(/([rR@]?)(["'`])([\\/](?:[\\/]|\?\?)[^"'`\n]+)\2/g)].flatMap(([, isRaw, , inside = ""]) => {
    const path = isRaw ? inside : inside.replaceAll("\\\\", "\\");
    return /^(?:\\\\[\w$-]+(?:\.[\w-]+)*|\/\/(?:\d+|[\w-]+(?:\.[\w-]+)+)|[\\/]{2}[?.]|[\\/]\?\?)(?:@\w+)*[\\/]+[\w$]/.test(path) ? farPath(path) : [];
  });
/** Programs whose first word is what they look for, and no path. */
const SEEKS = /^(grep|egrep|fgrep|zgrep|rg|sed|awk|gawk)$/;
export function sought({ name, args }: Pick<Ran, "name" | "args">): string[] {
  if (!SEEKS.test(name)) return [];
  const given = args.filter((_, i) => /^(-e|--regexp|--expression)$/.test(args[i - 1] ?? ""));
  return given.length || args.some((arg) => /^(-f|--file)$/.test(arg)) ? given : args.filter((arg) => !arg.startsWith("-")).slice(0, 1);
}
/** The computers that the paths of a command lead to. */
function farOff({ name, args, touches, reads, at = "" }: Ran): Address[] {
  if (/^(echo|printf)$/.test(name)) return reads.flatMap(farPath);
  const words = sought({ name, args });
  const there = SEEKS.test(name) ? args.filter((arg) => !words.includes(arg)).map((arg) => resolve(at, arg.replace(/^--?[\w-]+=/, ""))) : touches;
  return [...there.flatMap((path) => [path, ...linksIn(path)]), ...reads].flatMap(farPath);
}

/** The letters of ssh and its family, and of curl, that have a word of their own behind them. */
const WITH_WORD: Record<string, string> = { ssh: "BbcDEeFIiJLlmOoPpRSWw", rsh: "BbcDEeFIiJLlmOoPpRSWw", scp: "cDFiJloPSX", sftp: "BbcDFiJloPRSsX", rsync: "efBTM", curl: "AbcCdDeEFHKmoPQrtTuUwxXyYz" };
/** Options with what is told to them, and the other words. Behind ssh's computer stands what is to run there. */
function parted({ name, args }: Pick<Ran, "name" | "args">): { told: [option: string, value: string][]; rest: string[] } | undefined {
  const letters = Object.hasOwn(WITH_WORD, name) ? WITH_WORD[name]! : undefined;
  if (letters === undefined) return undefined;
  const [told, rest]: [[string, string][], string[]] = [[], []];
  for (let i = 0; i < args.length && !(rest.length > 1 && /^(ssh|rsh)$/.test(name)); i++) {
    const arg = args[i]!;
    const at = [...arg].findIndex((letter, j) => j > 0 && letters.includes(letter));
    const [, word, value = args[i + 1] ?? ""] = /^--([\w-]+)(?:=(.*))?$/s.exec(arg) ?? [];
    if (!/^-./.test(arg)) rest.push(arg);
    else if (word) told.push([word, value]);
    else if (at > 0) told.push([arg[at]!, arg.slice(at + 1) || (args[++i] ?? "")]);
  }
  return { told, rest };
}
/**
 * Where an option leads besides the computer that the command names: `scp -J x.dev`, `ssh -o ProxyCommand=X`, `rsync -e X`,
 * `curl -K file`. What another program does with the way there, and what stands in a file, nobody can tell: "".
 */
export function aside(ran: Pick<Ran, "name" | "args">): Address[] {
  const { told, rest } = parted(ran) ?? { told: [], rest: [] };
  const unseen = (whole: string): Address[] => [{ host: "", whole }];
  const far = (whole: string): Address[] => whole.split(",").map((word) => ({ host: /^(?:ssh:\/\/)?(?:[^@/]*@)?([\w.-]+|\[[^\]]+\])(?::\d+)?\/?$/.exec(word.trim())?.[1] ?? "", whole }));
  const by = (whole: string): Address[] => {
    const [program = "", ...args] = whole.trim().split(/\s+/).map((word) => word.replace(/^["']+|["']+$/g, ""));
    if (/^(none)?$/i.test(program)) return [];
    if (/^(.*[\\/])?ssh(\.exe)?$/i.test(program)) return aside({ name: "ssh", args });
    const seen = namedIn(whole, true).filter(({ host }) => !FILE.test(host));
    return seen.length ? seen : unseen(whole);
  };
  if (ran.name === "curl") return told.flatMap(([option, value]) => (/^(K|config)$/.test(option) ? unseen(value) : []));
  // rsync starts nothing where both sides are on this computer.
  if (ran.name === "rsync") return rest.some((word) => /^(rsync:\/\/|(?:[\w.-]+@)?[\w.-]{2,}:)/.test(word)) ? told.flatMap(([option, value]) => (/^(e|rsh)$/.test(option) ? by(value) : [])) : [];
  return told.flatMap(([option, value]) => {
    if (option === "J" || (option === "W" && !value.includes("%"))) return far(value);
    // For ssh itself it is a socket.
    if (option === "S") return /^s(cp|ftp)$/.test(ran.name) ? by(value) : [];
    if (option === "F") return /^(none|\/dev\/null)$/i.test(value) ? [] : unseen(value);
    const [, key = "", its = ""] = option === "o" ? (/^\s*(\w+)\s*[=\s]\s*(.*)$/s.exec(value) ?? []) : [];
    if (/^proxycommand$/i.test(key)) return by(its);
    if (/^(proxyjump|hostname)$/i.test(key)) return /^none$/i.test(its) ? [] : far(its);
    return /^include$/i.test(key) ? unseen(its) : [];
  });
}

/** The computers that one command names. `code`: what is read for itself, and not as one of its words. `line`: where it stands, when it may count as one that only fetches. */
export function namedBy(ran: Ran, code: string[] = [], line?: string): Address[] {
  const { name, args: all, set, sockets } = ran;
  const args = all.filter((arg) => !code.includes(arg));
  const verb = name === "git" ? args.find((arg, i) => !arg.startsWith("-") && !/^-[Cc]$/.test(args[i - 1] ?? "")) : undefined;
  const there = [...farOff(ran), ...sockets.map((host) => ({ host, whole: host })), ...set.flatMap((text) => [...namedIn(text), ...told([text])])];
  if (TEXT.has(name) || GIT_TEXT.test(verb ?? "")) return there;
  const only = line === undefined ? undefined : onlyFetches(ran, line);
  if (only) {
    const { words, fetch } = only;
    return [...there, ...words.flatMap((whole) => {
      // `me@box:kit.git` goes to box, and not to a computer called kit.git.
      const box = name === "git" ? meant(ran).map(({ host }) => host) : [];
      const hosts = new Set(box.length ? box : namedIn(whole, true).map(({ host }) => host));
      // `curl box/a`: one word can be a computer too. For Git it is a folder or a name it knows.
      const short = name === "git" || /^(file|data):/i.test(whole) ? [] : [/^([\w-]+)(?=$|[:/])/.exec(whole)?.[1] ?? ""];
      return [...(hosts.size ? hosts : short)].map((host) => ({ host, whole, fetch }));
    })];
  }
  const isCurl = /^(curl|wget|https?|xh)$/.test(name);
  // Go only fetches what stands there with a version, unless it is told to get it. Else it is a package that is here already.
  const isHere = (arg: string) => name === "go" && !/@|:\/\//.test(arg) && args[0] !== "get";
  const spoken = args.filter((arg, i) => !isHere(arg) && !SAID.test(args[i - 1] ?? "") && !(isCurl && (SAID_CURL.test(arg) || /^-[dHAeFub]$/.test(args[i - 1] ?? ""))));
  const found = [...spoken.flatMap((arg) => namedIn(arg, false, COPIES.test(name))), ...told(args), ...(BARE.test(name) ? [] : bareIn(args.some((arg, i) => arg === "webbrowser" && args[i - 1] === "-m") ? { ...ran, name: "webbrowser" } : { ...ran, args })), ...meant(ran).filter(({ host, whole }) => host || !namedIn(whole).length)];
  if (BARE.test(name) && !args.every((arg) => /^(--version|-V|--help|-h)$/.test(arg)) && !(name === "getent" && !/^a?hosts/.test(args[0] ?? ""))) {
    const operands = spoken.filter((arg, i) => !arg.startsWith("-") && !/^-[a-zA-Z]$/.test(spoken[i - 1] ?? "") && !/^\d+$/.test(arg));
    // Behind the computer's name stands what is to run there.
    const isShell = /^(ssh|mosh|rsh)$/.test(name);
    const own = (isShell && parted({ name, args })?.rest) || operands;
    const all = isShell ? own.slice(0, 1) : spoken.filter((arg, i) => !arg.startsWith("-") && !LOCAL.test(spoken[i - 1] ?? ""));
    const names = all.flatMap((arg): Address[] => {
      const seen = namedIn(arg, true);
      // Each word is one more address there, also one that only the shell can fill in.
      return seen.length || !SEVERAL.test(name) || !/^["']?[$`]/.test(arg) ? seen : [{ host: "", whole: arg }];
    }).filter(({ host }) => !FILE.test(host) || operands.length === 1);
    // `ssh box`: one word can be a computer too, and an address that comes from elsewhere can be any.
    const box = own[0] ?? all.find((arg) => !/^\d+$/.test(arg)) ?? "";
    const first = /^@?(?:[\w.-]+@)?([\w-]+)(?=$|[:/])/.exec(box)?.[1];
    found.push(...names, ...(found.length || names.length || /^(file|data):/i.test(box) ? [] : [{ host: first ?? "", whole: box }]));
  }
  return [...there, ...aside({ name, args }), ...found];
}

/** What only starts another command and has that command among its words, `timeout 5 curl x.com` or `bash -c "curl x.com"`. */
const isStarter = (ran: Ran, all: Ran[]) => /^((ba|z|da|k|a)?sh|cmd|powershell|pwsh)$/.test(ran.name) || all.some(({ from }) => from === ran);
/** Every address that a line names. `line`: the line itself, for whoever asks what only fetches. What a script does that was there before is not the line's own. */
export function namedHosts(found: Report, line?: string): Address[] {
  const own = found.ran.filter(({ isTheirs }) => !isTheirs);
  const by = own.map((ran) => namedBy(ran, found.code, line === undefined || setsForAll(found, line) ? undefined : line));
  const fetched = new Set(by.flat().flatMap(({ whole, fetch }) => (fetch ? [whole] : [])));
  const all: Address[] = [...by.flatMap((addresses, i) => (isStarter(own[i]!, own) ? addresses.filter(({ whole }) => !fetched.has(whole)) : addresses)), ...found.code.flatMap((code) => namedInCode(code)), ...found.code.flatMap((code) => [code, joined(code)]).flatMap(farInCode), ...found.sockets.map((host) => ({ host, whole: host })), ...found.writes.flatMap(({ path }) => farPath(path)), ...found.quoted.flatMap(farPath)];
  return all.filter(({ host, whole, fetch }, i) => all.findIndex((each) => each.host === host && each.whole === whole && !each.fetch === !fetch) === i);
}
/** Where all that a line gets can go. "unknown" when a part of it says nothing about that. */
export function goesTo(found: Report): string[] | "unknown" {
  const hosts = [...new Set(namedHosts(found).map(({ host }) => host))];
  const isSilent = (ran: Ran) => !TEXT.has(ran.name) && !/^(export|set|sudo|env|time|timeout|nohup|command)$/.test(ran.name) && !namedBy(ran).length;
  return !hosts.length || hosts.includes("") || found.ran.some(isSilent) ? "unknown" : hosts;
}
