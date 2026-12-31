/**
 * What the person allows, wants to be asked about and forbids, held against one tool call. The files are read in permissions.ts.
 * Every file is a list of its own in which the last rule that fits counts. Between them a no wins, then the person's own file
 * decides, then a question of any other, then what the person allowed elsewhere. What an allow can answer is in safety.ts.
 */
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { isAgentFile, isOwned, isPlainHost, isSetting, type Need, patternOf, placeFor, spelled } from "./always.ts";
import { claudeHome, object, readJson } from "./claude.ts";
import { look, onlyLooks, projectRoot, type Ran, type Report, type Shell, shellOf } from "./commands.ts";
import { changesNames, covers, namesWhatRuns, starts } from "./covers.ts";
import { dialled } from "./dotnet.ts";
import { fits } from "./globs.ts";
import { type Address, farPath, isLocal, namedHosts } from "./hosts.ts";
import { found as matching } from "./links.ts";
import { deviceOf, inOneGo, look as lookAt, memo, real, within } from "./paths.ts";
import { type Entry, inOurWords, isCatchAll, isStar, ownFile, PERMISSIONS_FILE, type Source, sources, type Trouble } from "./permissions.ts";
import { filesOf as placed } from "./places.ts";
import { meansWhatItSays, onlyChanges, onlyReads } from "./reads.ts";
import { goesBy, sentTo, UNSEEN } from "./reach.ts";
import { scriptMark, scriptMatches, worktreeOf, writtenBelow } from "./rule-files.ts";
import { folderOf } from "./trust.ts";

/**
 * `rule`: what to call it in a sentence. The words of a project's rule are a stranger's, and the model would read them, so its
 * file is named instead. `needs`: what would answer every question about this call. `hosts`: all of them are about these addresses.
 * `isHidden`: the rule forbids something, and nobody can see whether this line does it. `isLost`: the person's own file can't be read,
 * so nobody knows what it says about this call.
 */
export type Verdict = { effect: "deny" | "ask"; rule: string; needs?: Need[]; hosts?: string[]; isHidden?: true; isLost?: true };
type Input = Record<string, unknown>;
type Hit = { entry: Entry; source: Source };
/** A rule that asks or forbids. `need`: what would answer it. `host`: the address it is about. */
type Stop = Hit & { need?: Need; host?: string; isHidden?: true };

/** Our tools under the names Claude Code uses in rules. */
const CLAUDE: Record<string, string[]> = {
  bash: ["Bash"],
  powershell: ["PowerShell", "Bash"],
  read: ["Read"],
  grep: ["Read", "Grep"],
  find: ["Read", "Glob"],
  ls: ["Read"],
  edit: ["Edit", "Write"],
  write: ["Edit", "Write"],
  apply_patch: ["Edit", "Write"],
  webfetch: ["WebFetch"],
  websearch: ["WebSearch"],
  helper: ["Agent", "Task"],
};
/** The same under the names in the person's own file, which are OpenCode's. */
const OURS: Record<string, string> = {
  bash: "bash", powershell: "bash", grep: "grep", find: "glob", ls: "read", write: "edit", apply_patch: "edit", helper: "task",
  list_mcp_resources: "opencode_list_mcp_resources", list_mcp_resource_templates: "opencode_list_mcp_resources", read_mcp_resource: "opencode_read_mcp_resource",
};
/** Tools that change nothing. */
const LOOKS = /^(read|grep|find|ls|websearch|webfetch|helper|bg_status|tool_search|codemode)$/;
/** They only serve other calls, which are judged for themselves. "*" doesn't mean them. */
const SERVES = /^(bg_\w+|tool_search|codemode)$/;
/** Shell commands that show a file's content, so a catch-all Read rule covers them. */
const READERS = /^(cat|head|tail|less|more|sed|awk|grep|egrep|fgrep|rg|type|get-content|gc|select-string|sls|strings|xxd|od|hexdump|base64|nl|tac|rev|cut|sort|uniq|paste|fold|diff|cmp|comm|dd|cp|copy-item|jq|yq|wc|file|md5sum|sha1sum|sha256sum|source|\.)$/i;
/** Commands that never read file contents (navigation, listing names, printing words, or deleting/renaming). */
const NOT_READING = /^(ls|dir|get-childitem|gci|cd|chdir|pushd|popd|set-location|sl|echo|printf|write-output|write|mkdir|md|rmdir|rd|touch|chmod|chown|chgrp|stat|test|\[|true|false|pwd|dirname|basename|realpath|readlink|which|where|rm|unlink|mv|remove-item|del|ri|move-item|mi|new-item|ni|ln|rename-item|ren|rni)$/i;
/** Commands whose words are only printed text for `external_directory`. */
const PRINTS_ONLY = /^(echo|printf|write-output|write)$/i;
/** Those whose files are all found, so that the rules for these files say what holds. */
const SEEN = /^(rm|rmdir|unlink|mv|cp|tee|echo|printf|cat|sed|remove-item|move-item|copy-item|set-content|add-content|out-file|write-output)$/i;
const GOES = /^(cd|chdir|pushd|popd|set-location|push-location|pop-location|sl)$/;
/** A command whose name nobody can tell or that comes out of another one, and `eval` of what another one prints. */
const isUnseen = ({ name, typed, isUnnamed }: Ran) => isUnnamed === true || /^["']?[$`]/.test(name) || (name === "eval" && /\$\(|`/.test(typed));
const isOnLine = ({ isInside }: { isInside?: true }) => !isInside;
const PARTS = /&&|\|\||[;|&\n]/;
const windows = process.platform === "win32";

const slash = (path: string) => path.replaceAll("\\", "/");
const evenly = (text: string) => text.trim().replace(/\s+/g, " ");
/** On Linux, names that differ only in case are two files. */
const sameCase = (path: string) => (process.platform === "linux" ? path : path.toLowerCase());
/** One common spelling for paths and patterns: slashes, home, drive letters, no invisible signs or trailing dots/blanks, and platform case. */
function plainPath(raw: string, isClaudePattern = false): string {
  const cleaned = slash(raw.replace(/\p{Cf}/gu, ""))
    .replace(/^(~|\$HOME)(?=\/|$)/, () => slash(homedir()))
    .replace(/^\/\/([a-z])(?=\/|$)/i, (all, drive: string) => (windows ? `${drive}:` : all))
    .replace(isClaudePattern ? /(?!)/ : /^\/(?:(?:mnt|cygdrive)\/)?([a-z])(?=\/|$)/i, (all, drive: string) => (windows && drive ? `${drive}:` : all))
    .replace(/^\.\//, "");
  const trimmed = windows ? cleaned.replace(/(?<=[^/. ])[. ]+(?=\/|$)/g, "") : cleaned;
  return sameCase(trimmed);
}
/** Common host spelling: lower case, no trailing dot, no userinfo, port kept when present. */
const plainHost = (host: string): string => {
  const bare = host.replace(/^[^@]*@/, "");
  const [, name = bare, port = ""] = /^(\[[^\]]+\]|[^:]+)(:\d+)?$/.exec(bare) ?? [];
  return `${name.toLowerCase().replace(/\.$/, "")}${port}`;
};
const hostOnly = (host: string): string => plainHost(host).replace(/:\d+$/, "");
/** A URL with its host in common spelling and without userinfo. */
const plainUrl = (page: URL, withPort = true): string => `${page.protocol}//${plainHost(withPort ? page.host : page.hostname)}${page.pathname}${page.search}${page.hash}`;

/** Whether the person begins in Plan mode, by their own settings for Claude Code. */
export const beginsInPlan = (claude = claudeHome()): boolean => object(readJson(join(claude.dir, "settings.json")).permissions).defaultMode === "plan";

/** `git push:*` and `git push *` cover the command with and without arguments. Who allows something cares about its letters: `-d` is not `-D`. */
function commandFits({ pattern, effect }: Entry, isClaude: boolean, command: string, shell: Shell): boolean {
  const isExact = effect === "allow" && shell === "bash";
  const [written, text] = [isClaude ? pattern.replace(/:\*$/, " *") : evenly(pattern), command].map((each) => (isExact ? each : each.toLowerCase())) as [string, string];
  const isBare = written.endsWith(" *") && (!isClaude || written.indexOf("*") === written.length - 1);
  return fits(written, text, "anything") || (isBare && fits(written.slice(0, -2), text, "anything"));
}

/**
 * `./x` and `x` sit in the project, `~/x` in the home folder, `//x` is absolute. A bare name matches at any depth, and so does
 * `name/**`. A rule for a file holds for every link to it as well (`where` gives the real path).
 */
function pathMatch({ pattern: match, base }: Entry, path: string, cwd: string, where: (path: string) => string, isPerson: boolean, logicalCwd?: string): boolean {
  if (match === "*") return true;
  const whole = resolve(cwd, path.replace(/^~(?=[\\/])/, homedir()));
  // Windows leaves out the dots and blanks at the end of a name.
  const typed = windows ? whole.replace(/(?<=[^\\/. ])[. ]+$/, "") : whole;
  const ways = [typed, where(typed)].map((each) => plainPath(each));
  const is = (pattern: string, text: string) => fits(pattern.toLowerCase(), text.toLowerCase(), "one folder");
  if (match.startsWith("~/")) return ways.some((full) => is(plainPath(match, true), full));
  if (match.startsWith("//")) {
    const abs = windows ? plainPath(match, true) : plainPath(match.slice(1), true);
    return ways.some((full) => is(abs, full));
  }
  const isAnywhere = /^[^/]+(\/\*\*)?$/.test(match) || match.startsWith("**");
  const wanted = plainPath(match, true).replace(/^\//, "");
  const here = where(cwd);
  const origin = plainPath(isPerson ? here : base);
  const rel = relative(cwd, typed);
  const isRel = !/^\.\.|^[a-z]:|^[\\/]/i.test(rel);
  return [resolve(here, rel), ...(isRel && logicalCwd ? [resolve(logicalCwd, rel)] : []), where(typed)].some((full) => {
    const names = slash(relative(origin, plainPath(full))).split("/");
    const places = isAnywhere ? names.map((_, i) => names.slice(i).join("/")) : [names.join("/")];
    return places.some((place) => is(wanted, place) || is(`${wanted}/**`, place));
  });
}

/** Quoted string literals from inline code or PowerShell .NET calls, resolved as candidate file paths. */
function stringsIn(texts: readonly string[], cwd: string): string[] {
  const out: string[] = [];
  for (const text of texts) {
    for (const [, , raw = ""] of text.matchAll(/(["'`])([^"'`\n\r]{1,500})\1/g)) {
      const value = raw.trim();
      if (!value || /^[\w+.-]+:\/\//i.test(value)) continue;
      out.push(resolve(cwd, value.replace(/^(~|\$HOME)(?=[\\/]|$)/, () => homedir())));
    }
  }
  return out;
}
const dotnetStrings = (command: string, cwd: string): string[] =>
  stringsIn([...command.matchAll(/::\w+\(([^)]*)\)/g)].map(([, inside = ""]) => inside), cwd);
const isGitNonReader = ({ name, args }: Ran): boolean => {
  if (name !== "git") return false;
  const verb = args.find((arg, i) => !arg.startsWith("-") && !/^(-C|--git-dir|--work-tree|-c)$/.test(args[i - 1] ?? ""));
  return /^(rm|mv|check-ignore)$/.test(verb ?? "");
};
const keyValues = ({ args, at }: Ran, cwd: string): string[] =>
  args.flatMap((arg) => {
    const idx = arg.indexOf("=");
    if (idx <= 0 || idx === arg.length - 1) return [];
    const val = arg.slice(idx + 1).replace(/^["']|["']$/g, "");
    return !val || /^[\w+.-]+:\/\//i.test(val) ? [] : [resolve(at ?? cwd, val.replace(/^(~|\$HOME)(?=[\\/]|$)/, () => homedir()))];
  });

/** The files a command line shows, or writes, deletes and moves. `find`: those that a pattern finds on the disk. */
function filesOf({ ran, writes, wiped, moved, code, quoted }: Report, effect: "Read" | "Edit", find: (pattern: string) => string[], isPowerShell: boolean, cwd: string, command = ""): { all: string[]; direct: Set<string> } {
  // Of a folder that goes, a rule for all that lies in it means the folder as well.
  const expand = (path: string) => (/[*?[]/.test(path) ? [path, ...find(path)] : [path]);
  const gone = [...wiped, ...moved].flatMap(({ path, deep }) => expand(path).flatMap((each) => (deep ? [each, join(each, "0")] : [each])));
  // `git rm`, `git mv` and what `find` looks for and deletes.
  const byName = ran.flatMap(({ name, args, paths }) => {
    if (name === "git") return /^(rm|mv)$/.test(args[0] ?? "") && !args.some((arg) => /^--(cached|dry-run)$|^-n$/.test(arg)) ? paths.slice(1).flatMap((path) => (lookAt(path)?.isDirectory() ? [path, join(path, "0")] : [path])) : [];
    return name === "find" && wiped.length && !args.some((arg) => /^(!|-not)$/.test(arg)) ? paths.slice(1) : [];
  });
  if (effect === "Edit") {
    const list = [...[...writes.map(({ path }) => path), ...byName].flatMap(expand), ...gone];
    return { all: list, direct: new Set(list) };
  }
  const directList = ran.flatMap((each) => {
    if (NOT_READING.test(each.name) || isGitNonReader(each)) return each.reads;
    return READERS.test(each.name) ? [...each.paths, ...each.touches, ...(isPowerShell ? each.deep : []), ...each.reads, ...keyValues(each, cwd)] : each.reads;
  });
  const extra = [
    ...ran.flatMap((each) => (NOT_READING.test(each.name) || isGitNonReader(each) || READERS.test(each.name) ? [] : [...each.paths, ...each.touches, ...(isPowerShell ? each.deep : []), ...keyValues(each, cwd)])),
    ...quoted,
    ...stringsIn(code, cwd),
    ...(isPowerShell && command.includes("::") ? dotnetStrings(command, cwd) : []),
  ];
  const direct = new Set(directList.flatMap(expand));
  const all = [...direct, ...extra.flatMap(expand)];
  return { all, direct };
}

/** Whether a rule of the person's own file, or one like it, is about this file. A path counts from its project's root and as a whole path. */
function ownPathFits({ pattern, base }: Entry, path: string): boolean {
  const wanted = plainPath(pattern);
  const clean = plainPath(path);
  const rel = plainPath(relative(plainPath(base), clean));
  // A folder is meant by what lies in it: `src/*` holds for `src`.
  return [rel, clean].some((form) => [form, `${form}/`].some((each) => fits(wanted, each, "anything")));
}
/** Whether a pattern says where on the computer something lies. Only such a one opens a place outside the project. */
const isPlace = (pattern: string, isClaude: boolean): boolean => (isClaude ? /^(~\/|\/\/)[^*?]/ : /^((~|\$HOME)[\\/]|[\\/]|[a-z]:[\\/])[^*?]/i).test(pattern);

/** Whether a name below the place that a pattern says begins with a dot or tells an agent what to do. */
function hasHidden(pattern: string, path: string, isClaude = false): boolean {
  if (!/[*?]/.test(pattern)) return false;
  const place = pattern.split(/[*?]/, 1)[0]!.replace(/[^\\/]*$/, "");
  const norm = plainPath(place, isClaude);
  const base = plainPath(real(resolve(!windows && isClaude && norm.startsWith("//") ? norm.slice(1) : norm)));
  const depth = base.split("/").filter(Boolean).length;
  return plainPath(path).split("/").filter(Boolean).slice(depth).some((name) => name.startsWith(".") || isAgentFile(name));
}

/** A page's address against `https://docs.x.dev/*`, or only its host. A star of an allow stays within the host that it stands in. */
function pageFits({ pattern, effect }: Entry, isClaude: boolean, url: string): boolean {
  const page = URL.parse(url);
  const host = hostOnly(page?.hostname ?? "");
  const hostPort = plainHost(page?.host ?? "");
  const wanted = pattern.replace(/^domain:/, "").toLowerCase();
  if (isClaude && effect !== "allow") {
    const wantHost = plainHost(wanted);
    return ["", "*."].some((sub) => fits(sub + wantHost, host, "anything") || fits(sub + wantHost, hostPort, "anything"));
  }
  const [, scheme, rawName = "", rest = ""] = /^([\w*]+:\/\/)([^/]*)(.*)$/s.exec(pattern) ?? [];
  if (scheme === undefined) {
    const wantHost = plainHost(wanted);
    const target = effect === "allow" || /:\d+$/.test(wantHost) ? hostPort : host;
    return fits(wantHost, target, "anything");
  }
  if (!page) return effect !== "allow" && fits(pattern, url, "anything");
  const wantHost = plainHost(rawName);
  const hasPort = /:\d+$/.test(wantHost);
  if (effect === "allow") {
    if (page.username || page.password || !fits(wantHost, hostPort, "anything")) return false;
    return fits(scheme.toLowerCase() + wantHost + rest, plainUrl(page, true), "anything");
  }
  const candidates = [plainUrl(page, true), ...(hasPort ? [] : [plainUrl(page, false)]), url];
  return candidates.some((each) => fits(scheme.toLowerCase() + wantHost + rest, each, "anything"));
}

/** Whether a rule for `connect` or `send` is about this computer. To send there it has to be connected to, so who may send may do that as well. */
function hostFits({ tool, pattern, effect }: Entry, kind: "connect" | "send", host: string): boolean {
  if (isStar(tool) || !(fits(tool, kind, "anything") || (kind === "connect" && effect === "allow" && tool === "send"))) return false;
  const [, name = "", path = ""] = /^(?:(?!s3:|gs:)[\w*]+:\/\/|(?=\w+:\/\/))?((?:(?:s3|gs):\/\/)?[^/]*)(.*)$/.exec(pattern) ?? [];
  const wantHost = plainHost(name);
  const target = effect === "allow" || /:\d+$/.test(wantHost) ? plainHost(host) : hostOnly(host);
  // Who allows one page of a computer has not allowed the computer.
  return (effect !== "allow" || /^\/?\*?$/.test(path)) && fits(wantHost, target, "anything");
}

/** The names a tool can have in a rule. For deny/ask a project's colliding server is still covered by the person's rule, never for allow. */
function namesOf(tool: string, isAllow = false): string[] {
  const plain = isAllow ? tool : tool.replace(/^mcp__project_/, "mcp__");
  const [, server, called] = /^mcp__(.+?)__(.+)$/.exec(plain) ?? [];
  return [...new Set([OURS[tool] ?? tool, tool, plain, ...(server ? [`${server}_${called}`] : [])])];
}
/** Pi writes every other sign in a server's name as "_". */
const plainName = (name: string) => name.replace(/[^\w*?]/g, "_");
const isNamed = (rule: string, names: string[]) => names.some((each) => fits(plainName(rule), plainName(each), "anything") || (each.startsWith("mcp__") && fits(`${plainName(rule)}__*`, plainName(each), "anything")));

/** What a rule is called in a sentence. */
function called({ entry, source }: Hit, cwd: string): string {
  if (!source.isPerson) return `a rule in this project's ${slash(relative(source.fromSource ?? real(cwd), source.file))}`;
  const { tool, pattern, asWritten } = entry;
  return `your user's rule \`${asWritten ?? (isStar(pattern, tool) ? (isStar(tool) ? "*" : tool) : tool === "bash" ? pattern : `${tool} ${pattern}`)}\``;
}

/** One call, with all that rules can be about. */
class Call {
  readonly stops: Stop[] = [];
  private readonly where = memo(real);
  private readonly find: (pattern: string) => string[];
  readonly found: Report | undefined;
  readonly shell: Shell | undefined;
  private readonly all: readonly Source[];
  private readonly tool: string;
  private readonly input: Input;
  private readonly cwd: string;
  private readonly root: string;
  private readonly logicalCwd: string | undefined;

  constructor(all: readonly Source[], tool: string, input: Input, cwd: string, logicalCwd?: string) {
    [this.all, this.tool, this.input, this.cwd, this.logicalCwd] = [all, tool, input, cwd, logicalCwd];
    this.root = projectRoot(cwd);
    this.find = memo((pattern: string) => matching(pattern, this.root).paths);
    this.shell = shellOf(tool);
    this.found = this.shell && look(String(input.command), resolve(cwd, String(input.cwd ?? ".")), this.root, this.shell);
  }

  /** Whether any rule names one of these tools. Most people have none, and then nothing more is looked at. `isOpen`: "*" counts as well. */
  private has(names: string[], isOpen = false): boolean {
    return this.all.some(({ entries, style }) => style === "ours" && entries.some(({ tool }) => (isOpen || !isStar(tool)) && isNamed(tool, names)));
  }
  private stop(hit: Hit | undefined, more: { need?: Need | undefined; host?: string } = {}): Hit | undefined {
    if (hit && hit.entry.effect !== "allow") this.stops.push({ ...hit, ...(more.need ? { need: more.need } : {}), ...(more.host === undefined ? {} : { host: more.host }) });
    return hit;
  }

  /** A rule that forbids something, for a line of which nobody can tell whether it does that. */
  private asked({ source, entry }: Hit): Stop {
    return { source, entry: { ...entry, effect: "ask" }, isHidden: true };
  }

  judge(resourceServers?: () => readonly string[]): Stop[] {
    if (this.found) this.commands(this.found, this.shell!);
    else this.plain(resourceServers);
    const isByScript = this.files();
    if (this.found) this.changes(this.found, this.shell!, isByScript);
    this.outside();
    this.addresses();
    return this.stops;
  }

  /** A tool that is no shell, by its name and by what it is given. */
  private plain(resourceServers?: () => readonly string[]): void {
    const { tool, input, cwd } = this;
    const own = (value: string, need: Need | undefined, isSame: (entry: Entry, value: string) => boolean = ({ pattern }, text) => fits(pattern, text, "anything")) =>
      this.stop(settled(this.all, (entry, { style }) => (style === "claude" ? this.claude(entry) : isNamed(entry.tool, namesOf(tool, entry.effect === "allow")) && !(isStar(entry.tool) && SERVES.test(tool)) && isSame(entry, value))), { need });
    if (/^(read|ls|edit|write|apply_patch)$/.test(tool)) {
      const files = placed(tool, input, cwd);
      for (const file of files) for (const way of this.ways(file)) own(way, this.placed(OURS[tool] ?? tool, file), ownPathFits);
    } else if (tool === "webfetch") {
      const parsed = URL.parse(String(input.url));
      const host = parsed ? plainHost(parsed.host) : "";
      own(String(input.url), parsed && isPlainHost(hostOnly(host)) ? { tool, pattern: `${parsed.protocol}//${host}/*` } : undefined, (entry, url) => pageFits(entry, false, url));
    } else if (tool === "grep" || tool === "find") own(String(input.pattern ?? ""), { tool: OURS[tool]!, pattern: "*" });
    else if (tool === "websearch") own(String(input.query ?? ""), { tool, pattern: "*" });
    else if (tool === "helper") own(String(input.agent ?? ""), { tool: "task", pattern: isPlainHost(String(input.agent)) ? String(input.agent) : "*" });
    else if (tool === "read_mcp_resource" || tool === "list_mcp_resources" || tool === "list_mcp_resource_templates") {
      // OpenCode lists templates with resources. Without a name, the list includes every server.
      const reading = tool === "read_mcp_resource";
      const named = String(input.server ?? "").trim();
      const servers = named || reading ? [named] : resourceServers?.() ?? [];
      if (!servers.length) own("*", undefined);
      for (const server of servers) {
        const value = reading ? `${server}:${String(input.uri ?? "").trim()}` : server;
        const need = /^[\w.-]+$/.test(server) ? { tool, pattern: reading ? `${server}:*` : server } : undefined;
        own(value, need, ({ pattern, effect }, text) =>
          fits(pattern, text, "anything") || (effect !== "allow" && server.startsWith("project_") && fits(pattern, text.slice("project_".length), "anything")));
      }
    } else own("*", SERVES.test(tool) ? undefined : { tool, pattern: "*" });
  }
  /** A file by its name and by where a link leads. A rule that closes one of them closes it, and one that opens it has to fit both. */
  private ways(path: string, withLogical = true): string[] {
    const typed = windows ? path.replace(/(?<=[^\\/. ])[. ]+$/, "") : path;
    const inside = relative(this.cwd, typed);
    const isRel = !/^\.\.|^[a-z]:|^[\\/]/i.test(inside);
    return [...new Set([isRel ? resolve(this.where(this.cwd), inside) : typed, ...(withLogical && isRel && this.logicalCwd ? [resolve(this.logicalCwd, inside)] : []), this.where(path)])];
  }
  private placed(tool: string, path: string): Need | undefined {
    const pattern = placeFor(this.where(path), this.root);
    return pattern === undefined ? undefined : { tool, pattern };
  }

  private claude(entry: Entry): boolean {
    const { tool, input, cwd } = this;
    const known = CLAUDE[tool] ?? (entry.effect === "allow" ? [tool] : [tool, tool.replace(/^mcp__project_/, "mcp__")]);
    const name = plainName(entry.tool);
    const named = known.some((each) => fits(name, each, "anything") || (tool.startsWith("mcp__") && fits(`${name}__*`, each, "anything")));
    if (!named || tool.startsWith("mcp__") || entry.pattern === "*") return named;
    switch (entry.tool) {
      case "WebSearch":
        return true;
      case "WebFetch":
        return pageFits(entry, true, String(input.url));
      case "Agent":
      case "Task":
        return entry.pattern === input.agent;
      default:
        // Where the tools themselves would open it: `file:///a` and, on Windows, `/c/a` are places too.
        return placed(tool, input, cwd).some((path) => this.claudePath(entry, path));
    }
  }
  private claudePath(entry: Entry, path: string): boolean {
    return pathMatch(entry, path, this.cwd, this.where, this.all.find(({ entries }) => entries.includes(entry))?.isPerson !== false, this.logicalCwd);
  }

  /** Whether a rule is about one command of a line. What another command or a script starts is meant by the rule for that one, so "*" doesn't ask about it again. */
  private isAbout({ entry, source: { style, fromSource } }: Hit, ran: Ran, shell: Shell): boolean {
    const isClaude = style === "claude";
    if (isClaude ? !CLAUDE[shell]!.some((each) => fits(plainName(entry.tool), each, "anything")) : !isNamed(entry.tool, ["bash"])) return false;
    if (isCatchAll(entry)) return (isClaude || !(ran.isInside || (ran.from && !this.isStartedUnsaid(ran, shell)) || (GOES.test(ran.name) && !this.found!.writes.length))) && (entry.pattern === "*" || [evenly(ran.typed), ...spelled(ran)].some((text) => commandFits(entry, isClaude, text, shell)));
    if (entry.effect !== "allow") return [evenly(ran.typed), ...(isClaude ? [] : spelled(ran)), ...(ran.names ?? []).map((name) => evenly([name, ...ran.args].join(" ")))].some((text) => commandFits(entry, isClaude, text, shell));
    const pattern = isClaude ? entry.pattern.replace(/:\*$/, " *") : entry.pattern;
    if (!spelled(ran).some((text) => commandFits(entry, isClaude, text, shell))) return false;
    if (entry.isHere && entry.at.length && !scriptMatches(fromSource ?? this.cwd, pattern, ran.at)) return false;
    return covers(pattern, ran, shell) && (this.isPlain(String(this.input.command)) || changesNames(ran));
  }
  /** Whether names in the line still mean what they say. A line that changes one is answered by no allow. */
  private readonly isPlain = memo((command) => !this.found || (!this.found.ran.some(changesNames) && meansWhatItSays(command, this.shell!)));
  /** Whether a command is started by one that a rule allows without a word about what it starts. */
  private isStartedUnsaid(ran: Ran, shell: Shell): boolean {
    let top = ran;
    while (top.from) top = top.from;
    if (onlyLooks(top, shell) || (ran.name === "git" && ran.from?.name === "git")) return false;
    const entry = this.about(top, shell)?.entry;
    return entry?.effect === "allow" && !isCatchAll(entry) && !namesWhatRuns(entry.pattern.replace(/:\*$/, " *"));
  }
  /** What the rules say about one command. */
  about(ran: Ran, shell: Shell): Hit | undefined {
    return settled(this.all, (entry, source) => this.isAbout({ entry, source }, ran, shell));
  }

  private commandNeed(ran: Ran, shell: Shell): Need | undefined {
    const pattern = patternOf(ran, shell);
    if (pattern === undefined) return;
    const script = scriptMark(pattern, ran.at ?? this.cwd);
    return { tool: "bash", pattern, ...(script ? { script } : {}) };
  }
  private commands({ ran }: Report, shell: Shell): void {
    if (!this.has(["bash"], true) && !this.all.some(({ style }) => style === "claude")) return;
    const known = ran.filter(({ name }) => name);
    for (const each of known.filter(({ typed, at, set, program }, i) => known.findIndex((other) => other.typed === typed && other.at === at && other.set.join() === set.join() && other.program === program) === i)) {
      const hit = this.about(each, shell);
      this.stop(hit, { need: hit?.entry.effect === "ask" && !each.isInside ? this.commandNeed(each, shell) : undefined });
    }
    // Whoever forbids something wants to know when it can't be told.
    const unseen = known.find((each) => isUnseen(each) && this.about(each, shell)?.entry.effect !== "allow");
    const [source, entry] = (unseen && this.all.map((each) => [each, each.style === "ours" ? each.entries.find((one) => one.effect === "deny" && isNamed(one.tool, ["bash"]) && !isCatchAll(one)) : undefined] as const).find(([, one]) => one)) ?? [];
    if (source && entry) this.stops.push(this.asked({ source, entry }));
    // The line as it stands and its pieces, for what no command in it was read as.
    const line = String(this.input.command);
    const pieces = [line, ...line.split(PARTS)].map(evenly).filter(Boolean);
    for (const source of this.all) {
      for (const entry of source.entries.toReversed()) {
        const isClaude = source.style === "claude";
        if (entry.effect === "allow" || (!isClaude && isCatchAll(entry) && known.length)) continue;
        const isBash = isClaude ? CLAUDE[shell]!.some((each) => fits(plainName(entry.tool), each, "anything")) : isNamed(entry.tool, ["bash"]);
        if (isBash && pieces.some((piece) => commandFits(entry, isClaude, piece, shell)) && !known.some((each) => this.isAbout({ entry, source }, each, shell))) this.stop({ entry, source });
      }
    }
  }

  /** Whether a path is a stream device or lies in the system's temporary folder outside the project. */
  private isTemp(path: string): boolean {
    const at = this.where(path);
    return deviceOf(path) === "stream" || (!within(this.root, at) && [tmpdir(), "/tmp"].some((free) => within(real(free), at) || within(free, at)));
  }

  /** What a command line changes without a rule that names it. */
  private changes(found: Report, shell: Shell, isByScript: boolean): void {
    // An allow for a command says nothing about the file behind `>`. Where every command is asked about, so is that.
    const line = String(this.input.command);
    const every = settled(this.all, (entry, { style }) => style === "ours" && isCatchAll(entry) && isNamed(entry.tool, ["bash"]));
    const isNamedWhole = () => this.all.some(({ entries, isPerson, style, fromSource }) => isPerson && !fromSource && style === "ours" && entries.some((entry) => entry.effect === "allow" && entry.pattern.includes(">") && isNamed(entry.tool, ["bash"]) && commandFits(entry, false, evenly(line), shell)));
    if (every && every.entry.effect !== "allow" && !isNamedWhole()) {
      for (const { path } of found.writes.filter((each) => each.by === "redirect" && !this.isTemp(each.path))) {
        const isLet = this.ways(path).every((way) => settled(this.all, this.byName("edit", way))?.entry.effect === "allow");
        if (!isLet) this.stop(every, { need: this.placed("edit", path) });
      }
    }
    // Where no file may be changed, a command has to be one that only looks, as in Plan mode, or one that the person allowed. A no
    // forbids what does nothing but change files, and about any other command nobody can tell.
    const edits = settled(this.all, (entry, { style }) => style === "ours" && !isStar(entry.tool) && isStar(entry.pattern) && isNamed(entry.tool, ["edit"]));
    if (!edits || edits.entry.effect === "allow" || onlyReads(line, shell)) return;
    // Somebody who allows every command in the same file has said that these may.
    const all = pickFrom(edits.source, (entry) => !isStar(entry.tool) && isCatchAll(entry) && isNamed(entry.tool, ["bash"]));
    if (edits.source.isPerson && all?.effect === "allow") return;
    const isDenied = edits.entry.effect === "deny";
    const isLet = (ran: Ran): boolean => this.about(ran, shell)?.entry.effect === "allow" || (ran.from !== undefined && isLet(ran.from));
    const onLine = found.ran.filter((each) => each.name && !each.isInside);
    if (isDenied && onLine.some((each) => onlyChanges(each) && !isLet(each))) this.stop(edits);
    const asks = (need?: Need) => (isDenied ? void this.stops.push({ ...this.asked(edits), ...(need ? { need } : {}) }) : void this.stop(edits, { need }));
    const realChanges = [...found.writes.filter((each) => each.by !== "redirect" || !this.isTemp(each.path)), ...found.wiped, ...found.moved].filter(({ path }) => deviceOf(path) === undefined);
    const isPlainSed = (ran: Ran) =>
      ran.args.some((arg) => /^(-[a-zA-Z]*i|--in-place(=|$))/.test(arg)) &&
      !starts("sed", ran.args) &&
      !ran.args.some((arg) => /s(.)(?:\\.|(?!\1)[^\\\n])*\1(?:\\.|(?!\1)[^\\\n])*\1[gpiIm\d]*[ew]|(^|[;{}\s\d/$,!'])[eErRwW]($|\s)/.test(arg));
    const isSeen = (ran: Ran) => SEEN.test(ran.name) && realChanges.length > 0 && (ran.name !== "sed" || isPlainSed(ran));
    const doing = onLine.filter((each) => !each.from && !onlyLooks(each, shell) && !GOES.test(each.name) && !changesNames(each) && !isSeen(each));
    for (const ran of doing.filter((each) => !isLet(each))) asks(this.commandNeed(ran, shell));
    if (isByScript && !doing.length) asks();
  }

  /**
   * The files a command line shows or changes, and what a search goes through, by the rules for files. True where a script changes
   * some and only the rule for every file is against it: that is said of the command which starts the script (`changes`).
   */
  private files(): boolean {
    const { found, shell, tool, cwd } = this;
    if (tool === "grep") {
      if (this.has(["read"])) for (const path of placed(tool, this.input, cwd)) for (const way of this.ways(path)) this.stop(settled(this.all, this.byName("read", way)));
      return false;
    }
    if (!found) return false;
    let isByScript = false;
    const command = String(this.input.command);
    const [ran, writes, wiped, moved] = [found.ran.filter(isOnLine), found.writes.filter(isOnLine), found.wiped.filter(isOnLine), found.moved.filter(isOnLine)];
    for (const [name, effect] of [["read", "Read"], ["edit", "Edit"]] as const) {
      const isAsked = this.has([name]);
      if (!isAsked && !this.all.some(({ style, entries }) => style === "claude" && entries.some((entry) => entry.tool === effect))) continue;
      const { all: rawPaths, direct } = filesOf(found, effect, this.find, shell === "powershell", cwd, command);
      const paths = new Set(rawPaths);
      // Even a command which doesn't read files can name a file that a rule explicitly forbids.
      const named = new Set<string>();
      if (name === "read" && this.all.some(({ entries }) => entries.some((entry) => entry.effect === "deny" && !isStar(entry.pattern) && isNamed(entry.tool, ["read"])))) {
        for (const each of found.ran.filter((r) => NOT_READING.test(r.name) || isGitNonReader(r))) {
          for (const path of [...each.paths, ...each.touches, ...keyValues(each, cwd)]) if (!paths.has(path)) named.add(path);
        }
      }
      const consider = (entry: Entry) => [...paths, ...(entry.effect === "deny" && !isStar(entry.pattern) ? named : [])];
      const realWrites = name === "edit" ? new Set(filesOf({ ...found, writes: found.writes.filter((each) => each.by !== "redirect" || !this.isTemp(each.path)) }, effect, this.find, shell === "powershell", cwd, command).all) : undefined;
      this.stopAt(this.all.flatMap((source) => {
        const entry = source.style === "claude" ? source.entries.findLast((each) => each.effect !== "allow" && each.tool === effect && (realWrites && isStar(each.pattern) ? [...realWrites] : consider(each)).some((path) => (!(name === "read" && isStar(each.pattern) && !direct.has(path) && !lookAt(path)?.isFile())) && this.claudePath(each, path))) : undefined;
        return entry ? [{ entry, source }] : [];
      }));
      if (!isAsked) continue;

      const typed = name === "edit" ? new Set(filesOf({ ...found, ran, writes, wiped, moved }, effect, this.find, shell === "powershell", cwd, command).all) : undefined;
      for (const path of [...paths, ...named].filter((each) => deviceOf(each) === undefined)) {
        const isDirect = name !== "read" || direct.has(path) || lookAt(path)?.isFile() === true;
        for (const way of this.ways(path)) {
          const hit = settled(this.all, this.byName(name, way));
          if (named.has(path) && (hit?.entry.effect !== "deny" || isStar(hit.entry.pattern))) continue;
          if (hit && hit.entry.effect !== "allow" && isStar(hit.entry.pattern) && !isDirect) continue;
          if (hit && hit.entry.effect !== "allow" && isStar(hit.entry.pattern) && realWrites?.has(path) === false) continue;
          if (hit && hit.entry.effect !== "allow" && isStar(hit.entry.pattern) && typed?.has(path) === false) isByScript = true;
          else this.stop(hit, { need: this.placed(name, path) });
        }
      }
    }
    return isByScript;
  }
  private stopAt(hits: Hit[]): void {
    for (const hit of hits) this.stop(hit);
  }
  /** Rules that name this tool. "*" stands for the call itself, which is judged by its own tool. */
  private byName(name: string, path: string): Fits {
    return (entry, { style }) => style === "ours" && !isStar(entry.tool) && isNamed(entry.tool, [name]) && ownPathFits(entry, path);
  }

  /** What lies outside the project, by the rules that OpenCode has for that. */
  private outside(): void {
    const { found, tool, input, cwd, root, shell } = this;
    if (!this.has(["external_directory"], true)) return;
    const command = found ? String(input.command) : "";
    const codePaths = found
      ? [...found.quoted, ...stringsIn(found.code, cwd), ...(shell === "powershell" && command.includes("::") ? dotnetStrings(command, cwd) : [])].filter((path) => lookAt(path) !== undefined || lookAt(dirname(path)) !== undefined)
      : [];
    const paths = found
      ? [
          ...found.ran.flatMap(({ name, paths: words, touches, reads, deep, at }) => [
            ...(PRINTS_ONLY.test(name) ? [] : [...words, ...touches, ...deep]),
            ...reads,
            ...(at === undefined ? [] : [at]),
          ]),
          ...codePaths,
          ...found.writes.map(({ path }) => path),
          ...found.wiped.map(({ path }) => path),
          ...found.moved.map(({ path }) => path),
        ]
      : placed(tool, input, cwd);
    const changed = found ? [...found.writes, ...found.wiped, ...found.moved].map(({ path }) => path) : /^(edit|write|apply_patch)$/.test(tool) ? paths : [];
    const written = new Set(changed.flatMap((path) => this.ways(path, false)));
    for (const way of new Set(paths.flatMap((path) => this.ways(path, false)))) {
      if (within(root, way) || deviceOf(way) !== undefined) continue;
      const isFree = [tmpdir(), "/tmp"].some((free) => within(real(free), way) || within(free, way));
      // Who may read there has not been let write there.
      const does = written.has(way) ? "edit" : "read";
      const hit = settled(this.all, (entry, { style }) => style === "ours" && (isNamed(entry.tool, ["external_directory"]) ? !(isFree && isStar(entry.pattern)) : entry.effect === "allow" && isNamed(entry.tool, [does]) && isPlace(entry.pattern, false)) && ownPathFits(entry, way));
      this.stop(hit, { need: this.placed(does, way) });
    }
  }

  /** The computers that the call names or goes to, by the rules for addresses. This one is never meant. */
  private addresses(): void {
    if (!this.has(["connect", "send"])) return;
    const { found, tool, input, cwd, root, shell } = this;
    const page = tool === "webfetch" ? URL.parse(String(input.url))?.host : undefined;
    const sent = found ? sentTo(found, root).map(({ host }) => (host === UNSEEN ? "" : host)) : [];
    const by = found ? goesBy(found, root) : [];
    const named = [...(found ? [...namedHosts(found, String(input.command)), ...dialled(found, String(input.command), shell === "powershell")] : []), ...(found ? [] : placed(tool, input, cwd).flatMap(farPath))].map(({ host }) => host);
    const to = { connect: [...named, ...sent, ...by.map(({ host }) => host), ...(page === undefined ? [] : [page])], send: [...sent, ...by.flatMap((each) => (each.sends ? [each.host] : []))] };
    for (const kind of ["connect", "send"] as const) {
      for (const host of new Set(to[kind].filter((each) => !isLocal(hostOnly(each))))) this.stop(settled(this.all, (entry, { style }) => style === "ours" && hostFits(entry, kind, host)), { host, need: isPlainHost(hostOnly(host)) ? { tool: kind, pattern: plainHost(host) } : undefined });
    }
  }
}

type Fits = (entry: Entry, source: Source) => boolean;
/** What a source project's rules say in a second checkout: deny and ask hold; an allow after an earlier ask or deny becomes ask. */
function fromProject(source: Source, isAbout: Fits): Entry | undefined {
  const last = source.entries.findLast((each) => isAbout(each, source));
  if (!last || last.effect !== "allow") return last;
  const earlier = source.entries.findLast((each) => each.effect !== "allow" && isAbout(each, source));
  return earlier && (earlier.effect === "ask" ? earlier : { ...earlier, effect: "ask" });
}
/** The rule of one file that counts. */
const pickFrom = (source: Source, isAbout: Fits): Entry | undefined => (source.fromSource ? fromProject(source, isAbout) : source.entries.findLast((each) => isAbout(each, source)));
/** What all files together say about one thing. A project can't allow anything, and a word for everything in one file says nothing to the others. */
function settled(all: readonly Source[], isAbout: Fits): Hit | undefined {
  const last = all.flatMap((source): Hit[] => {
    const entry = pickFrom(source, isAbout);
    return entry && (entry.effect !== "allow" || (source.isPerson && !isCatchAll(entry))) ? [{ entry, source }] : [];
  });
  const by = (effect: Entry["effect"]) => last.find(({ entry }) => entry.effect === effect);
  const own = last.find(({ source }) => source.of === undefined && !source.fromSource);
  const fileDeny = last.find(({ entry, source }) => entry.effect === "deny" && !(source.of === undefined && source.fromSource));
  const sourceAsk = last.some(({ source, entry }) => source.fromSource && entry.effect === "ask");
  return fileDeny ?? (own?.entry.isHere ? own : undefined) ?? by("deny") ?? (own && (own.entry.effect !== "allow" || !sourceAsk) ? own : undefined) ?? by("ask") ?? by("allow");
}

/** The rules of the folder a chat works in, read again before every message so a changed file counts at once. */
export class PersonalRules {
  /** Names the current MCP list can include, also while a server starts or reconnects. */
  resourceServers: () => readonly string[] = () => [];
  /** How much the person lets the agent do right now, for whoever asks about a command. The guard says it. */
  mode: () => "code" | "auto" | "plan" = () => "code";
  /** Who other than the model brought an address into the chat. The guard knows the chat (guard.ts). */
  isBrought: (address: Address) => "person" | "page" | undefined = () => undefined;
  /** Whether the person wrote the address that a folder came from (brought.ts). The guard knows what they typed. */
  isTyped: (whose: string) => boolean = () => false;
  /** How many addresses that the person hasn't named were fetched in this chat, with these. The guard keeps them. */
  fetched: (addresses: Address[]) => number = () => 0;
  private all: Source[] = [];
  private folder: string | undefined;
  /** The person's own file can't be read, and never could since the start. */
  private isLost = false;
  private logicalCwd: string | undefined;

  /** Reads the files again and returns what is wrong in them. */
  refresh(cwd: string): Trouble[] {
    const { wt, sources: all, troubles } = inOneGo(() => {
      const wt = worktreeOf(cwd);
      return { wt, ...sources(cwd, wt) };
    });
    this.all = all;
    this.folder = cwd;
    this.isLost = troubles.some(({ file, line, isHeld }) => file === ownFile() && line === undefined && !isHeld);
    this.logicalCwd = wt ? writtenBelow(cwd, wt.root) : undefined;
    return troubles;
  }
  private of(cwd: string): Source[] {
    if (this.folder !== cwd) this.refresh(cwd);
    return this.all;
  }
  private call(tool: string, input: Input, cwd: string): Call {
    return new Call(this.of(cwd), tool, input, cwd, this.logicalCwd);
  }

  /** What a rule has against this call, or undefined. */
  check(tool: string, input: Input, cwd: string): Verdict | undefined {
    const verdict = verdictOf(this.of(cwd), this.call(tool, input, cwd).judge(this.resourceServers), cwd);
    if (!this.isLost || verdict?.effect === "deny") return verdict;
    const shell = shellOf(tool);
    return (shell ? onlyReads(String(input.command), shell) : LOOKS.test(tool)) ? verdict : { effect: "ask", rule: PERMISSIONS_FILE, isLost: true };
  }
  /** Whether these rules would answer every question that a rule has about this call. */
  wouldDo(needs: Need[], tool: string, input: Input, cwd: string): boolean {
    const isOwn = ({ of, fromSource }: Source) => of === undefined && !fromSource;
    const all = this.of(cwd);
    const [own, others] = [all.find(isOwn), all.filter((each) => !isOwn(each))];
    const more = needs.map((need): Entry => ({ ...need, effect: "allow", base: folderOf(cwd), at: [], isHere: true }));
    return !new Call([{ file: ownFile(), isPerson: true, style: "ours", entries: [...(own?.entries ?? []), ...more] }, ...others], tool, input, cwd, this.logicalCwd).judge(this.resourceServers).length;
  }

  /** The words of the rule by which the person allowed this command, with all that starts it. What stands in a script was allowed by nobody. */
  allows(ran: Ran, shell: Shell, cwd: string): string | undefined {
    let top = ran;
    while (top.from) top = top.from;
    if (ran.isInside || top.isInside) return undefined;
    const hit = this.call(shell, { command: "" }, cwd).about(top, shell);
    return hit?.entry.effect === "allow" ? inOurWords(hit.source.style === "claude" ? "Bash" : "bash", hit.entry.pattern).pattern : undefined;
  }
  /** Whether the person allowed to connect to a computer, to send something there, or to read a page. */
  lets(kind: "connect" | "send" | "page", address: string, cwd: string): boolean {
    const isAllowed = (isAbout: Fits) => settled(this.of(cwd), isAbout)?.entry.effect === "allow";
    const host = kind === "page" ? (URL.parse(address)?.host ?? "") : address;
    if (!host || host === UNSEEN) return false;
    return isAllowed((entry, { style }) => style === "ours" && hostFits(entry, kind === "send" ? "send" : "connect", host)) || (kind === "page" && isAllowed((entry, { style }) => isNamed(style === "claude" ? entry.tool.toLowerCase() : entry.tool, ["webfetch"]) && pageFits(entry, style === "claude", address)));
  }
  /** Whether the person allowed to write this file outside the project. `path`: where it really is. */
  mayWrite(path: string, cwd: string): boolean {
    // Windows leaves out what stands at the end of a name.
    const bare = path.replace(/\p{Cf}/gu, "").replace(/(?<=[^\\/. ])[. ]+(?=[\\/]|$)/g, "");
    if ([path, bare].some((each) => isOwned(each) || isSetting(each))) return false;
    const isAllowed = (name: string) =>
      settled(this.of(cwd), (entry, { style, isPerson }) => {
        const isClaude = style === "claude";
        if (entry.effect === "allow" && (!isPlace(entry.pattern, isClaude) || hasHidden(entry.pattern, bare, isClaude))) return false;
        return isClaude ? name === "edit" && /^(Edit|Write)$/.test(entry.tool) && pathMatch(entry, path, cwd, (same) => same, isPerson) : isNamed(entry.tool, [name]) && ownPathFits(entry, path);
      })?.entry.effect === "allow";
    return isAllowed("edit") || isAllowed("external_directory");
  }

  /** Whether a rule keeps a file closed for whoever can't ask. `agreed`: the rules that somebody has said yes to for this. One that asks about every file says nothing about this one. */
  closes(path: string, cwd: string, agreed: readonly Entry[] = []): boolean {
    return this.call("read", { path }, cwd).judge().some(({ entry, source }) => entry.effect === "deny" || source.style === "claude" || !(isStar(entry.pattern) || agreed.includes(entry)));
  }
  /** What Pi's grep found in a folder, without the lines of files that a rule covers. Nobody was asked about those. */
  withoutClosed(found: string, folder: string, cwd: string): string {
    const agreed = this.call("read", { path: folder }, cwd).judge().map(({ entry }) => entry);
    const isClosed = memo((file: string) => this.closes(join(folder, file), cwd, agreed));
    const closed = new Set<string>();
    const open = found.split("\n").filter((line) => {
      const file = /^(.+?)([:-])\d+\2 /.exec(line)?.[1];
      return file === undefined || !isClosed(file) || !closed.add(file);
    });
    if (!closed.size) return found;
    return [...open, `[Left out: ${closed.size} ${closed.size > 1 ? "files" : "file"} that a rule of the user's closes. Do not work around it.]`].join("\n");
  }
}

/** One word for all that stands against a call: a no before a question, and the first file before the others. */
function verdictOf(all: readonly Source[], stops: Stop[], cwd: string): Verdict | undefined {
  // In Claude Code's files the first one listed is named, and turned round that is the last.
  const place = ({ source, entry }: Stop) => all.indexOf(source) * 1e6 - source.entries.indexOf(entry);
  const rank = ({ entry, isHidden }: Stop) => (entry.effect === "deny" ? 0 : isHidden && !isStar(entry.pattern) ? 1 : !isHidden ? 2 : 3);
  const [first] = stops.toSorted((a, b) => rank(a) - rank(b) || place(a) - place(b));
  if (!first) return undefined;
  if (first.entry.effect === "deny") return { effect: "deny", rule: called(first, cwd) };
  const needs = stops.flatMap(({ need }) => need ?? []).filter(({ tool, pattern }, i, every) => every.findIndex((each) => each.tool === tool && each.pattern === pattern) === i);
  const hosts = stops.flatMap(({ host }) => host ?? []);
  return {
    effect: "ask",
    rule: called(first, cwd),
    ...(first.isHidden ? { isHidden: true } : {}),
    ...(stops.every(({ need }) => need) ? { needs } : {}),
    ...(hosts.length === stops.length ? { hosts: [...new Set(hosts)] } : {}),
  };
}
