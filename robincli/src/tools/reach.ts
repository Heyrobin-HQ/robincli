/**
 * Where a command line reaches beyond this folder and beyond now: what it sends and to whom, what runs later by itself, and
 * what shows a sign-in.
 */
import type { Ran, Report } from "./bash.ts";
import { pushed } from "./git.ts";
import { aside, bare, hostOf, isLocal, namedBy, web } from "./hosts.ts";
import { projectRoot } from "./paths.ts";
import { ownDescription } from "./pr-body.ts";
import { remotesOf } from "./repo.ts";

export const UNSEEN = "an address that I can't see";

/**
 * Remotes that a command wanted to add or to turn to another address since we started. They are not the folder's own. `was`:
 * the folder's own addresses before the first of these commands, none where there was no such remote.
 */
const turnedHere = new Map<string, { root: string; remote: string; at: string | undefined; url: string; was: string[] | undefined }>();
const HERE = /^(\.{1,2}([\\/]|$)|~[\\/]|\/(?![\\/])|[a-z]:[\\/]|file:\/\/\/)/i;

// --- sending ----------------------------------------------------------------------------------------------------------------
const NET_CODE = /\b(requests|httpx|aiohttp|urllib|http\.client|smtplib|ftplib|paramiko|socket|fetch|axios|undici|https?\.(request|get)|net\.(connect|createConnection)|WebSocket|Net::HTTP|LWP|file_get_contents)\b/;
const SENDS_CODE = /\.(post|put|patch|sendall|send|sendto|sendmail|storbinary|upload_file)\s*\(|method\s*[:=]\s*["'](POST|PUT|PATCH)|urlopen\([^)]*,|\bdata\s*=|\bbody\s*:/i;
const READS_CODE = /\bopen\s*\(|readFile|read_text|read_bytes|environ|process\.env|getenv|stdin|subprocess|execSync|File\.read/;

const GH_LOOKS = /^(list|view|status|diff|checks|checkout|clone|browse|download|watch|develop|sync|set-default)$/;
const GH_HERE = /^(api|auth|search|config|alias|extension|completion|help|status|browse|--version|--help)$/;

/** The addresses that one command sends something to: a file, what comes through a pipe, or what another command printed. `turned`: the remotes that this line has turned so far. `added`: where that is noted. */
function sentBy(ran: Ran, root: string, turned: Set<string>, added: typeof turnedHere): string[] {
  const { name, args, stdin, reads, fed, typed } = ran;
  const isFed = stdin === "pipe" || (stdin === "file" && !reads.every((path) => /[\\/](null|nul)$|[\\/]dev[\\/](tcp|udp)[\\/]/i.test(path)));
  const operands = args.filter((arg, i) => !arg.startsWith("-") && !/^-[a-zA-Z]$/.test(args[i - 1] ?? ""));
  const hosts = (all: string[]) => [...new Set(all.flatMap((arg) => hostOf(arg) ?? []))];
  const or = (found: string[]) => (found.length ? found : [/\w+:\/\/([\w.-]+)/.exec(typed)?.[1] ?? UNSEEN]);
  const after = (option: RegExp) => args.filter((_, i) => option.test(args[i - 1] ?? ""));
  switch (name) {
    case "curl": {
      const isFile = args.some((arg) => /(^|[=;])@.|^-[a-zA-Z]*[dFHT]@|=<./.test(arg) || /^(-[a-zA-Z]*T.*|--upload-file(=.*)?)$/.test(arg)) || after(/^--(data-urlencode|url-query)$/).some((arg) => arg.includes("@")) || after(/^(-b|--cookie)$/).some((arg) => !arg.includes("="));
      return isFile || fed.length ? or(web(args)) : [];
    }
    case "wget":
      return fed.length || args.some((arg) => /^--(post|body)-file/.test(arg)) ? or(web(args)) : [];
    case "http":
    case "https":
    case "xh":
      return isFed || fed.length || args.some((arg) => /^@|\w[:=]?@[^\s]/.test(arg) && !hostOf(arg)) ? or(web(args)) : [];
    case "scp":
    case "rsync":
      // From there to here nothing leaves.
      return hosts(operands.slice(-1)).length ? hosts(operands.slice(-1)) : [];
    case "sftp":
    case "ftp":
    case "lftp":
    case "tftp":
      return isFed || args.some((arg) => /\bm?put\b|^-b$/.test(arg)) ? or(web(args)) : [];
    case "ssh":
      return isFed || fed.length ? or([operands[0]?.split("@").at(-1) ?? ""].filter(Boolean)) : [];
    case "nc":
    case "ncat":
    case "netcat":
    case "socat":
    case "telnet":
      return isFed || fed.length || args.some((arg) => /^(-e|-c|--exec|--sh-exec)$|EXEC:|SYSTEM:/i.test(arg)) ? or(args.flatMap((arg) => /(?:TCP\d?|UDP\d?|OPENSSL)(?:-CONNECT)?:([^:,]+)/i.exec(arg)?.[1] ?? [])[0] ? args.flatMap((arg) => /(?:TCP\d?|UDP\d?|OPENSSL)(?:-CONNECT)?:([^:,]+)/i.exec(arg)?.[1] ?? []) : operands.filter((arg) => !/^\d+$/.test(arg)).slice(0, 1)) : [];
    case "dig":
    case "nslookup":
    case "host":
    case "ping":
      return fed.length ? [/([\w-]+\.[a-z]{2,})\W*$/i.exec(fed[0]!)?.[1] ?? UNSEEN] : [];
    case "mail":
    case "mutt":
    case "sendmail":
    case "msmtp":
      return isFed || args.some((arg) => /^-[aA]$/.test(arg)) ? or(operands.filter((arg) => arg.includes("@"))) : [];
    case "rclone":
      return /^(copy|copyto|sync|move|moveto|rcat)$/.test(operands[0] ?? "") && /^[\w-]{2,}:/.test(operands.at(-1) ?? "") ? [operands.at(-1)!.split(":")[0]!] : [];
    case "aws":
    case "gsutil":
    case "gcloud": {
      const to = operands.at(-1) ?? "";
      const bucket = /^(s3|gs):\/\/[^/]+/.exec(to)?.[0];
      if (bucket && operands.some((arg) => /^(cp|mv|sync|rsync)$/.test(arg)) && !/^(s3|gs):/.test(operands.at(-2) ?? "s3:")) return [bucket];
      return args.includes("put-object") ? [`s3://${after(/^--bucket$/)[0] ?? "a bucket"}`] : [];
    }
    case "az":
      return args.some((arg) => /^upload(-batch)?$/.test(arg)) ? [after(/^--account-name$/)[0] ?? "Azure"] : [];
    case "gh":
      // Into the project's own repository it goes as with a push. Into any other one, whoever owns that reads it.
      if (!GH_LOOKS.test(args[1] ?? "") && !GH_HERE.test(args[0] ?? "") && (fed.length || ran.set.some((text) => /^GH_(REPO|HOST)=/.test(text)) || args.some((arg) => /^(-R.*|--repo(=.*)?)$|^https?:\/\//.test(arg)))) return ["github.com"];
      return (args[0] === "gist" && args[1] === "create") || (args[0] === "release" && args[1] === "upload") || args.some((arg) => (args[0] === "api" ? /^(--input|-[fF]|--(raw-)?field)|^(POST|PUT|PATCH)$|=@/ : /^(-F.*|--(body|notes)-file(=.*)?|--push)$/).test(arg)) ? ["github.com"] : [];
    case "iwr":
    case "irm":
    case "invoke-webrequest":
    case "invoke-restmethod":
      return isFed || args.some((arg) => /^-(infile|form)$/i.test(arg)) || after(/^-body$/i).some((arg) => /[($]/.test(arg)) ? or(web(args)) : [];
    case "start-bitstransfer":
      return args.some((arg) => /^upload/i.test(arg)) ? or(web(args)) : [];
    case "git": {
      const at = args.findIndex((arg, i) => !arg.startsWith("-") && args[i - 1] !== "-C" && args[i - 1] !== "-c");
      const verb = args[at] ?? "";
      const words = args.slice(at + 1).filter((arg) => !arg.startsWith("-"));
      const rest = verb === "config" && words[0] === "set" ? words.slice(1) : words;
      const known = remotesOf(ran.at ?? root);
      const here = projectRoot(ran.at ?? root);
      // Behind `-f` stands a file first.
      const setting = rest.findIndex((word) => /^remote\..+\.(push)?url$/i.test(word));
      const url = verb === "remote" && /^(add|set-url)$/.test(rest[0] ?? "") ? rest[2] : verb === "config" && setting >= 0 ? rest[setting + 1] : undefined;
      if (url) {
        const remote = verb === "remote" ? rest[1]! : rest[setting]!.split(".").slice(1, -1).join(".");
        // What is written outside the repository counts in every one, and its settings here say nothing about it.
        const at = verb === "config" && args.some((arg) => /^(--(global|system|file)\b|-f)/.test(arg)) ? undefined : here;
        const key = [root, remote, at].join("\0");
        added.set(key, { root, remote, at, url, was: added.get(key)?.was ?? (known && (known.get(remote) ?? [])) });
        turned.add(remote);
      }
      if (verb !== "push") return [];
      const to = pushed(args.slice(at + 1)).remote ?? "origin";
      const now = known?.get(to);
      // In a later line the settings say what came of it. Git may have refused it, or the person.
      const isKnown = now !== undefined && !turned.has(to);
      const notes = [...added].filter(([, note]) => note.root === root && note.remote === to);
      for (const [key, { at, was }] of notes) if (isKnown && at === here && String(now) === String(was)) added.delete(key);
      // One of another repository counts here where its address does, as in a second worktree.
      const turn = notes.filter(([key]) => added.has(key)).map(([, note]) => note).find(({ at, url }) => at === undefined || at === here || !isKnown || now.includes(url));
      const fresh = (now ?? []).filter((each) => !turn?.was?.includes(each));
      const theirs = !turn ? [to] : isKnown && turn.at !== undefined ? (fresh.length ? fresh : now) : [turn.url];
      // A folder on this computer.
      if (theirs.every((each) => HERE.test(each))) return [];
      if (!turn && (to === "origin" || now || [...(known?.values() ?? [])].flat().includes(to))) return [];
      return or(hosts(theirs));
    }
    default:
      // Any other program that is given something and goes to a computer that its own words name.
      return isFed || fed.length ? namedBy({ ...ran, reads: [] }).map(({ host }) => host || UNSEEN) : [];
  }
}
/** Whether a line lets others reach this computer, or hands a file to whoever has the code for it. */
export const opens = ({ ran }: Report): boolean => ran.some(({ name, args }) => /^(ngrok|cloudflared|localtunnel|lt|bore)$/.test(name) || (/^(croc|wormhole|ffsend)$/.test(name) && args.includes("send")) || (name === "ssh" && args.some((arg) => /^-[a-zA-Z]*R/.test(arg))));

const hollow = (code: string) => bare(code).replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1/g, "''");
const hostsIn = (code: string) => [...bare(code).matchAll(/\bhttps?:\/\/([\w.-]+)/g)].map(([, host]) => host!);
/** `echo > /dev/tcp/x/80` only looks whether somebody is there. */
const isKnock = ({ name, fed }: Ran) => /^(echo|printf|true|:)$/.test(name) && !fed.length;

/** What goes to a computer goes through whatever an option puts in between. */
const withWays = (ran: Ran, hosts: string[]) => (hosts.length ? [...hosts, ...aside(ran).map(({ host }) => host || UNSEEN)] : hosts);
/** A name with a part in it that another command prints is told by what stands behind that part. */
const seen = (ran: Ran, hosts: string[]) => (hosts.some((host) => /[$`(]|^0$/.test(host)) ? namedBy(ran).map(({ host }) => host || UNSEEN) : hosts);

/** Everybody a line sends something to, each with the command that does it. This computer doesn't count. `notes`: where it is noted which remotes the line turns. */
export function sentTo(found: Report, root: string, notes = turnedHere): { host: string; by?: Ran }[] {
  const turned = new Set<string>();
  const code = found.code.filter((text) => NET_CODE.test(hollow(text)) && (SENDS_CODE.test(hollow(text)) || SENDS_CODE.test(bare(text))) && READS_CODE.test(hollow(text))).flatMap((text) => (hostsIn(text).length ? hostsIn(text) : [UNSEEN]));
  const by = found.ran.flatMap((ran) => [...withWays(ran, seen(ran, sentBy(ran, root, turned, notes))), ...(isKnock(ran) || !ran.wrote ? [] : ran.sockets.map((host) => host || UNSEEN))].map((host) => ({ host, by: ran })));
  return [...by, ...[...found.sockets.map((host) => host || UNSEEN), ...code].map((host) => ({ host }))].filter(({ host }) => !isLocal(host));
}
/** The same, each address once. */
export function sends(found: Report, root: string, rules?: object): string[] {
  const sent = sentTo(found, root);
  const own = rules && ![...turnedHere.values()].some((turn) => turn.at === undefined || turn.at === root);
  return [...new Set(sent.flatMap(({ host, by }) => own && by && host === "github.com" && ownDescription(rules, root, found, by) ? [] : [host]))];
}

// --- later, and keys --------------------------------------------------------------------------------------------------------
/** What runs by itself from then on, when nobody looks. */
export function runsLater({ ran }: Report): boolean {
  return ran.some(({ name, args, typed }) => {
    const has = (pattern: RegExp) => args.some((arg) => pattern.test(arg));
    if (name === "crontab") return !has(/^-l$/);
    if (/^(at|batch)$/.test(name)) return !has(/^-[lcrdV]/);
    if (name === "schtasks") return has(/^\/{1,2}(create|change|run)$/i);
    if (name === "systemctl") return has(/^(enable|reenable|link|edit|add-wants|set-default)$/);
    if (name === "launchctl") return has(/^(load|bootstrap|submit|enable)$/);
    if (name === "reg") return has(/^(add|import|copy|restore)$/i);
    if (name === "sc") return has(/^(create|config)$/i);
    if (/^(code|code-insiders|codium|vscodium|cursor|windsurf|positron)$/.test(name)) return has(/^--install-extension/);
    if (/^(claude|codex|gemini|cursor-agent|opencode|qwen)$/.test(name)) return /\bmcp\s+add|\bplugin\s+(install|add)/.test(typed);
    if (/^(set|new)-itemproperty$|^(set|new)-item$/.test(name)) return has(/CurrentVersion\\Run|Registry::|^HK(CU|LM):/i);
    return /^(register-scheduledtask|new-service|set-service|register-scheduledjob|update-rc\.d|chkconfig)$/.test(name);
  });
}

/** What shows a key or a sign-in, without a path in it. */
const SHOWS_KEY = [
  /^gh auth (token|status\b.*(-t|--show-token))/, /^gcloud (auth |alpha |beta )*(application-default )?print-\w+-token/, /^gcloud config config-helper/, /^gcloud secrets versions access/,
  /^aws configure (get \S*(key|secret|token)|export-credentials)/, /^aws (sts (get-session-token|assume-role)|ecr(-public)? get-login-password|secretsmanager get-secret-value|ssm get-parameters?\b.*--with-decryption)/, /^az (account get-access-token|keyvault secret show)/,
  /^git (credential(-[\w-]+)? (fill|get)|credential-manager\S* get)/, /^kubectl (config view\b.*(--raw|--flatten)|get secrets?\b.*(-o|--output)|create token)/, /^security (find-(generic|internet)-password|dump-keychain|export)/, /^docker-credential-\S+ get/, /^secret-tool (lookup|search)/,
  /^(op (read|item get|document get)|bw (get|export|list)|pass (show|\S+$)|vault (read|kv get|print token)|doppler secrets|lpass show|keepassxc-cli (show|export))/, /^gpg2?\b.*--export-secret/, /^(heroku auth:token|fly(ctl)? (auth token|tokens create)|npm config get \S*(auth|token)|vercel env pull|supabase secrets)/,
];
export const showsKey = ({ ran }: Report): boolean => ran.some(({ typed }) => SHOWS_KEY.some((pattern) => pattern.test(typed.replace(/^(\S+)((?:\s+-\S+)*)\s/, "$1 "))) || SHOWS_KEY.some((pattern) => pattern.test(typed)));

// --- by a name of its own ---------------------------------------------------------------------------------------------------
/** The computers that a line goes to without naming them: those of Git's remotes, and GitHub for its own program. `sends`: something goes there. */
export function goesBy(found: Report, root: string): { host: string; sends: boolean }[] {
  return found.ran.flatMap((ran) => {
    const { name, args } = ran;
    if (name === "gh") return /^(config|alias|extension|completion|help|--\w+)?$/.test(args[0] ?? "") ? [] : [{ host: "github.com", sends: false }];
    if (name !== "git") return [];
    const at = args.findIndex((arg, i) => !arg.startsWith("-") && !/^-[Cc]$/.test(args[i - 1] ?? ""));
    const verb = args[at] ?? "";
    const words = args.slice(at + 1);
    if (!/^(push|fetch|pull|ls-remote)$/.test(verb) && !(verb === "remote" && words[0] === "update")) return [];
    const known = remotesOf(ran.at ?? root);
    const named = words.filter((word) => known?.has(word));
    const isElsewhere = words.some((word) => !word.startsWith("-") && hostOf(word) !== undefined);
    const used = named.length ? named : isElsewhere ? [] : words.includes("--all") || !known?.has("origin") ? [...(known?.keys() ?? [])] : ["origin"];
    const addresses = used.flatMap((remote) => known!.get(remote)!).filter((address) => !HERE.test(address));
    return (known ? addresses.map((address) => hostOf(address) ?? "") : [""]).map((host) => ({ host, sends: verb === "push" }));
  });
}
