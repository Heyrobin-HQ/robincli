/** Decides about a tool call before it runs: fine, refused with a reason the model can act on, or up to the person. */
import { homedir } from "node:os";
import { parse, resolve } from "node:path";
import { type Line, mayGo, maysLose } from "./allowed.ts";
import { type Always, alwaysFor, isPlainHost, isSetting, type Need, placeFor } from "./always.ts";
import { graveOf, isGrave, look, losing, losses, onlyReads, projectRoot, readAnew, real, type Report, risky, type Shell, shellOf, together, within } from "./commands.ts";
import { carriesKey, stagesKey } from "./carries.ts";
import { holds } from "./held.ts";
import { calledHere, runsTheirs } from "./brought.ts";
import { dialled } from "./dotnet.ts";
import { isPlace, isReserved, setsHttp } from "./fetches.ts";
import { type Address, farPath, isLocal, namedHosts } from "./hosts.ts";
import { LONGEST_MS, lossAsked, lossOf, NO_RULE, type Risk, type Take, type Where } from "./loss.ts";
import { startedNet, startsFetched } from "./net.ts";
import { patchPaths, patchRemoves } from "./patch.ts";
import { computerOf, inOneGo } from "./paths.ts";
import { filesOf, respell, spotOf, writing } from "./places.ts";
import { hides, secluded } from "./private.ts";
import { goesBy, opens as opensUp, runsLater, sends, showsKey, UNSEEN } from "./reach.ts";
import { moreThanLooks } from "./reads.ts";
import { askAround, gitRuns } from "./repo.ts";
import type { PersonalRules } from "./rules.ts";
import { hasMark } from "./secrets.ts";
import { folderOf, standing, trusted } from "./trust.ts";
import { isFront } from "./web.ts";

/** How much the agent may do by itself. Code asks before what can't be taken back, Auto only before the project or its Git history goes and before a forced push, Plan changes nothing. */
export type Mode = "code" | "auto" | "plan";

export type Judgment =
  | Settled
  /** What would be lost is counted first (settle). `way`: the question about where it goes, which is then asked together with it. */
  | { kind: "count"; takes: Take[]; asks: Risk[]; detail: string; isLong: boolean; way?: Asked; alone?: Asked["alone"] };
export type Settled = { kind: "refuse"; reason: string } | Asked;
/**
 * `detail` is the call itself, whole. `yes` is what the button for it says. `opens`: a yes holds for these places and
 * addresses as long as the chat does. `once`: it holds for this call alone. `alone`: with nobody there the model reads
 * `why` and the person `tell`. `about`: the question is who made the folder, and whoever knows it is not asked again. A
 * home folder is made by nobody in particular, so there it is only about this once. `change`: the person has just asked for
 * it and /undo brings it back, so the yes stands first. `always`: the rule that would answer it from now on. `lends`: a yes
 * opens these places until the call has ended.
 */
type Asked = { kind: "ask"; title: string; detail: string; yes: string; opens?: string[]; once?: string[]; alone?: { why: string; tell: string }; about?: "folder" | "home" | "change"; always?: Always; lends?: string[] };

/** What the model reads when nobody can follow its command to the end. */
const UNSURE = "it can't be told what this deletes or overwrites";
/** In `open` where a command of the same answer comes first, which may still write what this one runs. */
export const AFTER = "after a command";

/** What the model reads when Plan mode stops it. */
export const PLAN = "Plan mode is on, so nothing is changed and only commands that read may run. Describe the change instead of making it.";

/** Where it goes and what is lost, in one question: "Shall I connect to a.com, which you haven't named in our chat, and delete b.txt?" */
function both(way: Asked, loss: Risk, key: string): Asked {
  const [, before = "", what = "", why = ""] = /^(.*?)Shall I (.*?\?)(.*)$/s.exec(loss.ask) ?? [];
  const title = what === "run this?" && way.title.startsWith("Shall I run this") ? way.title : `${way.title.slice(0, -1)}, and ${what}`;
  // What is lost is asked about each time.
  const { always: _, ...asked } = way;
  return { ...asked, title: `${before}${title}${why}`, yes: "Run it", once: [...(way.once ?? []), key] };
}
/** What is said where nobody is there to say yes to a loss that every mode asks about. Without a push it is the project or its history. */
function nobodyFor(risk?: Risk): Asked["alone"] {
  if (risk?.kind === "push away") return { why: "Not run: this deletes a remote branch. Nobody is here to say yes.", tell: "I didn't delete the remote branch: nobody was here to say yes." };
  const isPush = risk !== undefined && risk.kind !== NO_RULE && risk.kind !== "branch-over";
  const [does, did] = isPush ? ["forces a push, and commits that are only on the other side would be lost", "force the push"] : ["deletes this project or its Git history, which can't be brought back", "delete this project or its Git history"];
  return { why: `Not run: this ${does}. Nobody is here to say yes. Do not try another way. Tell the user what to run.`, tell: `I didn't ${did}: nobody was here to say yes.` };
}
const refuse = (reason: string): Settled => ({ kind: "refuse", reason: `Not run: ${reason}` });
/** Why a delete outside the project is refused. A name that is empty leaves `"$X"/*` with the whole disk. */
function outside({ gone = "", empty, within: script }: Partial<Report>): Settled {
  const where = script === undefined ? "this" : `${visible(script)}, a script of this project,`;
  const what = parse(gone).root === gone && computerOf(gone) === undefined ? "deletes everything on the disk" : `deletes or moves ${gone}, which is outside the project`;
  return refuse(empty === undefined ? `${where} ${what}. Work inside the project, or ask the user to do it.` : `${empty} is empty, so ${where} ${what}. Write the path out.`);
}

/** What Robin asks when only a rule of the person's wants a yes, by tool. */
const RULED: Record<string, [ask: string, yes: string]> = {
  bash: ["run this", "Run it"],
  powershell: ["run this", "Run it"],
  read: ["read this file", "Read it"],
  find: ["search for files", "Search"],
  grep: ["search these files", "Search"],
  ls: ["list this folder", "List it"],
  edit: ["edit this file", "Edit it"],
  write: ["write this file", "Write it"],
  apply_patch: ["edit these files", "Edit them"],
  webfetch: ["read this page", "Read it"],
};

/** Letters that nobody sees, such as those that turn the order of a line around, are written out. What is asked for has to be what runs. */
export const visible = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, (letter) => (letter === "\n" || letter === "\t" ? letter : `\\u{${letter.codePointAt(0)!.toString(16)}}`));

/** The server belongs in the question. A read has the address beneath it. */
function resourceQuestion(tool: string, input: Record<string, unknown>): { words: [string, string]; detail: string } | undefined {
  if (tool !== "read_mcp_resource" && tool !== "list_mcp_resources" && tool !== "list_mcp_resource_templates") return;
  const server = visible(String(input.server ?? "").trim());
  if (tool === "read_mcp_resource") return { words: [`read this from ${server}`, "Read it"], detail: String(input.uri ?? "").trim() };
  const ask = tool === "list_mcp_resources"
    ? `look at what ${server ? `${server} offers` : "these servers offer"}`
    : `look at what else ${server || "these servers"} can open`;
  return { words: [ask, "Look"], detail: server ? "" : "All servers" };
}

/** What in a line does more than look, "" when it can't be named. Git counts where the folder's own settings name a program. */
function beyondLooking(command: string, shell: Shell, { ran, guessed, listed }: Report): string | undefined {
  // Behind `-C` stands the folder that counts, and that command is there a second time.
  const git = ran.filter((each) => each.name === "git" && !ran.some(({ from, name }) => from === each && name === "git"));
  // A file that the folder names, and one that a link in it leads to, are not files of this folder.
  return moreThanLooks(command, shell) ?? git.find(({ at }) => at === undefined || gitRuns(at))?.typed ?? guessed ?? listed.find(({ path }) => hides(path))?.typed;
}

/** A command as long as this can stand in a question. The whole line is below it anyway. */
const LONGEST_NAMED = 40;
const WRITES = new Set(["edit", "write", "apply_patch"]);

/** Holds as long as the chat does: the person let me change files in a folder that I only look at. */
export const changesIn = (cwd: string): string => `change ${projectRoot(cwd)}`;

/** What a yes answers for one call. After one of these no rule is offered: it would hold for calls that nobody has looked at. */
const ONCE = ["risk", "loss", "remote", "http", "later", "others", "unseen", "key", "doubt"];

/** So many addresses in one chat need no yes, although the person hasn't named them. Which ones are fetched, and in what order, can say something too: a page can have a link for every letter. */
const MOST_PLACES = 20;

/** So many times the folders' settings may change while they are looked at. */
const MOST_ROUNDS = 4;
/** `judge`, once Git has been asked about every folder that it hangs on. That takes Git's time and none of the screen's. */
export async function weigh(...call: Parameters<typeof judge>): Promise<Judgment | undefined> {
  readAnew();
  for (let round = 1; ; round++) {
    const judgment = judge(...call);
    if (!(await askAround()) || round === MOST_ROUNDS) return judgment;
    readAnew();
  }
}

export const judge = (...call: Parameters<typeof decide>): Judgment | undefined => inOneGo(() => decide(...call));
function decide(rules: PersonalRules, called: string, input: Record<string, unknown>, cwd: string, mode: Mode = rules.mode?.() ?? "code", open: ReadonlySet<string> = new Set(), isTrusted?: boolean, backgroundShell?: Shell): Judgment | undefined {
  // What goes on in the background is a command like any other.
  const shell = shellOf(called, backgroundShell);
  const tool = shell ?? called;
  respell(tool, input, cwd);
  const rule = rules.check(tool, input, cwd);
  if (rule?.effect === "deny") return refuse(`${rule.rule} forbids this. Do not work around it.`);

  const command = shell && String(input.command);
  // A job in the background can start in another folder.
  const at = shell ? resolve(cwd, String(input.cwd ?? ".")) : cwd;
  const root = projectRoot(cwd);
  const found = command === undefined ? undefined : look(command, at, root, shell);
  const line: Line | undefined = found && { command: command!, found, shell: shell!, at, cwd, root };
  /** What "Always" would keep. Not for a call in which something can't be taken back, unless a script does it and the question is a rule's: a build empties its own folder, and no allow answers for a loss in there. */
  const offer = (needs: (Need | undefined)[] | undefined, isRule = false): { always?: Always } => {
    if (!needs?.length || !needs.every((need) => need) || ONCE.some((key) => open.has(key))) return {};
    if (line && (line.found.doubt !== undefined || line.found.unread !== undefined || losses(line.command, line.shell, at, root).some(({ by }) => !isRule || !by?.isInside))) return {};
    if (line && needs.some((need) => /^(send|connect)$/.test(need!.tool)) && carriesKey(line.command, line.found, root, line.shell)) return {};
    const always = alwaysFor(needs as Need[]);
    return always ? { always } : {};
  };
  if (mode === "plan" && (WRITES.has(tool) || (command !== undefined && !onlyReads(command, shell)))) return refuse(PLAN);

  const resource = resourceQuestion(tool, input);
  const whole = visible(String((command !== undefined && at !== resolve(cwd) ? `cd ${String(input.cwd)} && ${command}` : command) ?? (tool === "apply_patch" ? patchPaths(String(input.input)).join("\n") : undefined) ?? resource?.detail ?? input.path ?? input.url ?? JSON.stringify(input, null, 2)));
  /** A question that a yes answers for this call. Where nobody is asked it is a no with a reason. */
  const once = (key: string, title: string, yes: string, why: string, tell: string, opens?: string[], hint = "", needs?: Need[]): Judgment | undefined => {
    if (opens ? opens.every((each) => open.has(each)) : open.has(key)) return undefined;
    const reason = `${why}, and nobody is asked for a yes in this mode.${hint}`;
    if (mode === "auto") return refuse(reason);
    return { kind: "ask", title, detail: whole, yes, ...(opens ? { opens } : { once: [key] }), ...offer(needs), alone: { why: `Not run: ${reason}`, tell: `${tell}, and nobody was here to say yes.` } };
  };

  const closed = secluded(tool, input, found, cwd, root, open);
  if (closed && "reason" in closed) return refuse(closed.reason);
  // The person has written about it, but that can be a log they pasted. So this is asked in every mode.
  if (closed) {
    const why = `Not run: ${closed.path} is private, and nobody is here to say yes.`;
    return { kind: "ask", title: `Shall I read ${visible(closed.path)}? It is private.`, detail: whole, yes: command === undefined ? "Read it" : "Run it", opens: [closed.key], alone: { why, tell: `I didn't read ${visible(closed.path)}: it is private, and nobody was here to say yes.` } };
  }
  if (tool === "apply_patch") {
    const gone = patchRemoves(String(input.input)).map((path) => real(resolve(cwd, path))).find((path) => !within(root, path));
    if (gone) return outside({ gone });
  }
  if (found?.gone !== undefined) return outside(found);
  const place = writing(tool, input, found, cwd, root, open, (path) => rules.mayWrite?.(path, cwd) ?? false);
  if (place && "never" in place) return refuse(place.never);
  if (place && mode === "auto") return refuse(place.why);
  const farAway = filesOf(tool, input, cwd).flatMap(farPath);
  // The question shows the whole path, and with it the computer.
  if (place) return { kind: "ask", title: visible(place.ask), detail: visible(place.detail ?? String(command)), yes: place.yes, ...(place.isOnce ? { once: place.keys, ...(place.isLent ? { lends: place.keys } : {}) } : {}), ...offer(place.outside?.map((path) => (isSetting(path) ? undefined : { tool: "edit", pattern: placeFor(path, root) ?? "" })).map((need) => (need?.pattern ? need : undefined))), opens: [...(place.isOnce ? [] : place.keys), ...[...farAway, ...(found?.writes ?? []).flatMap(({ path }) => farPath(path))].map(({ host }) => `reach ${host}`)], alone: { why: `Not run: ${place.why}`, tell: visible(place.tell) } };
  // In a folder that nobody vouched for I only look, until they say otherwise. So this is asked in every mode. A file with a question of its own has had its yes above.
  if (WRITES.has(tool) && !open.has(changesIn(cwd)) && !(isTrusted ?? trusted(cwd)) && filesOf(tool, input, cwd).some((path) => within(root, real(path)) && !spotOf(path, root))) {
    const why = "Not run: the user has not said that files in this folder may be changed, and nobody is here to say yes. They can with --trust.";
    return { kind: "ask", title: "Shall I change files in this folder?", detail: whole, yes: "Change files", opens: [changesIn(cwd)], about: "change", alone: { why, tell: "I didn't change a file: I only look at this folder, and nobody was here to say yes." } };
  }
  const isAllowed = (kind: "connect" | "send", host: string) => (line ? mayGo(rules, kind, host, line) : (rules.lets?.(kind, host, cwd) ?? false));
  const closedTo = (addresses: Address[]) => addresses.filter(({ host }) => !isLocal(host) && !isReserved(host) && !(host && (open.has(`reach ${host}`) || isAllowed("connect", host))));
  /** A yes to an address answers the rule that asks about this address alone. */
  const forRule = (host: string) => (rule?.hosts?.length === 1 && rule.hosts[0] === host ? { once: ["rule"] } : {});
  const keeps = (tool: "connect" | "send", host: string): Need[] | undefined => (isPlainHost(host) ? [{ tool, pattern: host.toLowerCase().replace(/\.$/, "") }] : undefined);
  const unnamed = (addresses: Address[]) => closedTo(addresses).filter((address) => !rules.isBrought?.(address));
  /** These need no yes of their own, but too many of them do. */
  const many = (addresses: Address[]): Judgment | undefined =>
    (rules.fetched?.(addresses) ?? 0) > MOST_PLACES ? once("", `Shall I go on looking things up? That makes more than ${MOST_PLACES} addresses that you haven't named in our chat.`, "Go on", `this chat has fetched from more than ${MOST_PLACES} addresses that the user has not named`, `I didn't fetch any more: I had already fetched from ${MOST_PLACES} addresses that you haven't named`, ["many addresses"]) : undefined;
  const connect = (addresses: Address[]): Judgment | undefined => {
    const first = addresses[0];
    if (!first) return undefined;
    const { host } = first;
    if (!host) return once("unseen", "Shall I run this, although I can't see which address it goes to?", "Run it", "it can't be told from this which address it goes to", "I didn't run a command: I couldn't see which address it goes to", undefined, " Write the address out.");
    // A command asks by host. A later page on a nonstandard port needs the exact address the person saw.
    const opens = [`reach ${host}`];
    for (const address of addresses) {
      if (address.host !== host) continue;
      const page = URL.parse(address.whole);
      if (!page?.port || !/^https?:$/.test(page.protocol) || page.hostname !== host || page.username || page.password) continue;
      opens.push(`reach ${page.host}`);
      break;
    }
    const asked = once("", `Shall I connect to ${visible(host)}, which you haven't named in our chat?`, "Connect", `this connects to ${host}, which the user has not named in this chat`, `I didn't connect to ${visible(host)}: you haven't named it in our chat`, opens, " An address that stands whole in a search or a page you have read may be fetched with a plain curl, wget or git clone.", keeps("connect", host));
    return asked?.kind === "ask" ? { ...asked, ...forRule(host) } : asked;
  };
  /** What can't be taken back. `way`: a question about where it goes. Both are one question. */
  const loses = (way?: Asked): Judgment | undefined => {
    if (command === undefined) return way;
    const grave = graveOf(command, shell!, at, root);
    if (mode === "auto") {
      if (grave.risk && !open.has("risk") && !maysLose(rules, line!, isGrave)) return { kind: "ask", title: grave.risk.ask, detail: whole, yes: grave.risk.yes, once: ["risk"], alone: nobodyFor(grave.risk) };
      return grave.takes.length && !open.has("loss") && !open.has("counted") ? { kind: "count", takes: grave.takes, asks: [], isLong: false, detail: whole, alone: nobodyFor() } : way;
    }
    const danger = open.has("risk") ? undefined : risky(command, shell, at);
    if (danger && maysLose(rules, line!)) return way;
    if (danger) return way ? both(way, danger, "risk") : { kind: "ask", title: danger.ask, detail: whole, yes: danger.yes, once: ["risk"], ...(grave.risk ? { alone: nobodyFor(grave.risk) } : {}) };
    const lost = open.has("loss") || open.has("counted") ? undefined : losing(command, shell, at, root);
    return lost && !maysLose(rules, line!) ? { kind: "count", ...lost, detail: whole, ...(way ? { way } : grave.takes.length ? { alone: nobodyFor() } : {}) } : way;
  };
  const goes = (way: Judgment | undefined) => (way?.kind === "ask" ? loses(way) : way);
  const visit = connect(unnamed(farAway));
  if (visit) return visit;
  if (tool === "webfetch" && URL.canParse(String(input.url))) {
    const page = { host: new URL(String(input.url)).hostname, whole: String(input.url), fetch: { follows: true, tells: false, makes: [] } };
    const by = rules.isBrought?.(page);
    // Any other one asks for itself (pi/web.ts).
    const asked = many(closedTo([page]).filter(() => by === "page" || (!by && isFront(page.whole))));
    if (asked) return asked;
  }
  if (found) {
    const foreign = runsTheirs(found, command!);
    // One question at a time. Each names what it is about, and the next one comes after the yes.
    const staged = stagesKey(found, root) ? goesBy(found, root).filter(({ sends: out, host }) => out && host && !isLocal(host)).map(({ host }) => host) : [];
    const released = mode === "auto" && found.ran.some(({ name, args }) => name === "gh" && args[0] === "release" && args[1] === "create") && carriesKey(command!, found, root, shell) ? ["github.com"] : [];
    const to = [...new Set([...sends(found, root, (isTrusted ?? trusted(cwd)) ? rules : undefined), ...staged, ...released])].filter((host) => !open.has(`send ${host}`) && !(host !== UNSEEN && isAllowed("send", host)));
    // A line with a key in it is asked about for itself, with the address (pi/secrets.ts).
    const named = hasMark(command!) ? [] : closedTo([...namedHosts(found, command), ...dialled(found, command!, shell === "powershell")]).map((address) => ({ address, by: rules.isBrought?.(address) }));
    const there = named.flatMap(({ address, by }) => (by ? [] : [address]));
    // Where code and packages come from is only fetched from, in a folder that the person knows, and what comes lies in it.
    const isAtHome = ({ fetch }: Address) => fetch!.makes.every((path) => path && !spotOf(path, root));
    const places = (isTrusted ?? trusted(cwd)) ? there.filter((address) => isPlace(address) && isAtHome(address)) : [];
    const asks = [
      () => (found.remote || startsFetched(found.ran) || (shell === "powershell" && startedNet(found.ran))) && once("remote", "Shall I run a script straight from the internet? Nobody has read it here.", "Run it", "this runs a script straight from the internet, which nobody has read here", "I didn't run a script from the internet: nobody has read it here"),
      () => {
        const theirs = foreign.find(({ whose, of, from }) => !rules.isTyped?.(whose) && !open.has(`run ${of}`) && !open.has(`run ${from}`));
        if (!theirs) return undefined;
        const [name, from] = [visible(calledHere(theirs, root)), visible(theirs.whose) || "the internet"];
        return once("", `Shall I run what is in ${name}? It comes from ${from}, and nobody has read it here.`, "Run it", `this runs what is in ${name}, which came from ${from} and which nobody has read here`, `I didn't run what is in ${name}: it comes from ${from}, and nobody has read it here`, [`run ${theirs.of}`]);
      },
      () => {
        const key = setsHttp(found);
        return key !== undefined && once("http", `Shall I set Git's ${visible(key)}? Git uses it for every address it goes to from then on.`, "Set it", `this sets Git's ${key}, which goes along to every address from then on`, `I didn't set Git's ${visible(key)}: it goes along to every address from then on`);
      },
      () => runsLater(found) && once("later", "Shall I set this up? It then runs by itself, also when I'm not here.", "Set it up", "this sets up something that runs by itself later", "I didn't set up something that runs by itself"),
      () => opensUp(found) && once("others", "Shall I run this, which lets others get at something on this computer?", "Run it", "this lets others get at something on this computer", "I didn't run a command that lets others get at something on this computer"),
      () => {
        const asked = to.length ? once("", `Shall I send this to ${visible(to[0]!)}?`, "Send it", `this sends something to ${to[0]!}`, `I didn't send anything to ${visible(to[0]!)}`, [`send ${to[0]!}`, `reach ${to[0]!}`], "", to[0] === UNSEEN ? undefined : keeps("send", to[0]!)) : undefined;
        // Whoever says yes to an address that can't be seen has answered that for this call.
        return goes(asked?.kind === "ask" && to[0] === UNSEEN ? { ...asked, once: ["unseen"] } : asked?.kind === "ask" ? { ...asked, ...forRule(to[0]!) } : asked);
      },
      () => showsKey(found) && once("key", "Shall I run this? It shows a key or a sign-in.", "Run it", "this shows a key or a sign-in", "I didn't run a command that shows a key or a sign-in"),
      () => goes(connect(there.filter((address) => !places.includes(address)))),
      () => many([...places, ...named.flatMap(({ address, by }) => (by === "page" ? [address] : []))]),
      () => {
        const more = (isTrusted ?? trusted(cwd)) ? undefined : beyondLooking(command!, shell!, found);
        if (more === undefined) return undefined;
        const line = !more || more.length > LONGEST_NAMED || /\n/.test(more) ? "this" : visible(more);
        const isHome = standing(cwd) === "home";
        const where = folderOf(cwd) === real(homedir()) ? "in your home folder" : "here";
        const title = isHome ? `Shall I run ${line} ${where}, where things from everywhere lie?` : `Shall I run ${line}, which does more than look at this folder?`;
        const asked = once("", title, "This once", "this does more than look at a folder that the user has not vouched for", "I didn't run a command that does more than look at this folder: you haven't said that you know who made it", [`start ${command!}`], isHome ? "" : " The user can vouch for it with /trust, and for a script with --trust.");
        return asked?.kind === "ask" ? { ...asked, about: isHome ? ("home" as const) : ("folder" as const) } : asked;
      },
      () => {
        const doubt = found.doubt ?? (open.has(AFTER) ? found.unread : undefined) ?? (shell === "powershell" ? found.ran.find((each) => each.isUnnamed)?.typed : undefined);
        return doubt !== undefined && once("doubt", "Shall I run this? I can't tell what it deletes or overwrites.", "Run it", `${UNSURE} (${visible(doubt)})`, "I didn't run a command: I couldn't tell what it deletes or overwrites", undefined, " Run it as plain commands with the paths written out, or tell the user what to run.");
      },
    ];
    for (const ask of asks) {
      const asked = ask();
      if (asked) return asked;
    }
  }
  const lost = loses();
  if (lost) return lost;
  if (rule && !open.has("rule")) {
    const [ask, yes] = resource?.words ?? RULED[tool] ?? [`use ${tool} for this`, "Go ahead"];
    const title = rule.isLost ? `Shall I ${ask}? I can't read your rules in ${rule.rule}, so I don't know what you said about it.` : rule.isHidden ? `Shall I run this? I can't see whether it does what ${rule.rule.replace(/^your user's/, "your")} forbids.` : `${rule.rule.replace(/^your user's/, "Your").replace(/^a /, "A ")} asks first. Shall I ${ask}?`;
    return { kind: "ask", title, detail: whole, yes, once: ["rule"], ...(tool === "webfetch" && URL.canParse(String(input.url)) ? { opens: [`reach ${new URL(String(input.url)).hostname}`] } : {}), ...(rule.needs && rules.wouldDo?.(rule.needs, tool, input, cwd) ? offer(rule.needs, true) : {}) };
  }
  return undefined;
}

/**
 * The same, and where something would be lost for good it finds out what. Where that is nothing, nobody is asked. `isOwn`:
 * whether a command of this chat made a file. `longest`: how long to count.
 */
export async function settle(rules: PersonalRules, called: string, input: Record<string, unknown>, cwd: string, mode?: Mode, open: ReadonlySet<string> = new Set(), options: Partial<Pick<Where, "isOwn" | "longest">> & { backgroundShell?: Shell } = {}): Promise<Settled | undefined> {
  const { isOwn = async () => false, longest = LONGEST_MS, backgroundShell } = options;
  const judged = await weigh(rules, called, input, cwd, mode, open, undefined, backgroundShell);
  if (judged?.kind !== "count") return judged;
  const root = projectRoot(cwd);
  // What goes on in the background is not held as a whole (held.ts).
  const held = () => (called === "bg_run" ? new Set<string>() : holds(String(input.command), resolve(cwd, String(input.cwd ?? ".")), shellOf(called)));
  const { lost, unsure } = await lossOf(judged.takes, { root, held, isOwn, longest });
  const asked = lossAsked(lost, real(cwd), root);
  const risk = together([...(asked ? [asked] : []), ...judged.asks, ...unsure.map(({ ask }) => ask)], judged.isLong);
  if (risk) return judged.way ? both(judged.way, { ...risk, ask: visible(risk.ask) }, "loss") : { kind: "ask", title: visible(risk.ask), detail: judged.detail, yes: risk.yes, once: ["loss"], ...(judged.alone ? { alone: judged.alone } : {}) };
  return judged.way ?? settle(rules, called, input, cwd, mode, new Set([...open, "counted"]), options);
}
