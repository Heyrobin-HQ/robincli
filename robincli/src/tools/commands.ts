/**
 * What a command would do: where it deletes and writes, what it sets, what can't be taken back. Bash is read by bash.ts, with
 * the whole grammar. PowerShell and cmd are read here, more roughly.
 *
 * It is no wall against someone who means harm. Only a sandbox of the operating system would be. Nobody is asked about:
 * - what another program does: python, node or .NET code beyond the files it names, an unpacked archive, an installer, npm,
 *   make, a script that was in the project before, and Git's own work
 * - empty files and folders (touch, mkdir) and Git lock files
 */
import { readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { add, BUILTIN, dashed, INNER, markInside, nothing, type Ran, readBash, type Report, textOf, withOther } from "./bash.ts";
import { checkedOut, isForced, namesProgram, overwrittenBranch, pushed, writtenOut } from "./git.ts";
import { homeWords, joined, SILENT } from "./homes.ts";
import { OPENS } from "./hosts.ts";
import { crossed, goesIn, lying, matches, through } from "./links.ts";
import { deletes, gravest, isTooLarge, kindsOf, listOf, NO_RULE, type Risk, type Take, takesHistory } from "./loss.ts";
import { outsideRisk } from "./outside.ts";
import { farOf, look as stat, projectRoot, real, startOver, within } from "./paths.ts";
import { looks, onlyReads } from "./reads.ts";

export { projectRoot, real, within } from "./paths.ts";
export { onlyReads } from "./reads.ts";
export type { Ran, Report } from "./bash.ts";
export type Shell = "bash" | "powershell";

const words = (text: string) => new Set(text.split(" "));

/** The last lines that were read. The guard, the person's rules and undo all ask about the same one. */
const lately = new Map<string, Report>();
/** What a command line does. `cwd`: where it starts, `root`: the project. */
export function look(line: string, cwd: string = process.cwd(), root: string = cwd, shell: Shell = "bash"): Report {
  const key = [shell, cwd, root, line].join("\0");
  const seen = lately.get(key);
  if (seen) return seen;
  startOver();
  const report = shell === "bash" ? readBash(line, cwd, root) : readPlain(line, shell, cwd, root);
  lately.set(key, report);
  // Holds only for this synchronous judgment, never across awaits or tool calls.
  queueMicrotask(() => {
    if (lately.get(key) === report) lately.delete(key);
  });
  return report;
}

/** Once Git has answered, or a tool has run, a line can be another one: read it again. */
export const readAnew = (): void => lately.clear();

/** The shell a tool runs, or undefined when it runs none. */
export const shellOf = (tool: string, backgroundShell: Shell = "bash"): Shell | undefined =>
  tool === "bg_run" ? backgroundShell : tool === "bash" || tool === "powershell" ? tool : undefined;

/** What a command does that reaches other people or can't be taken back: how Robin asks for it, and what the yes is called. */

/** A name from the command that may stand in a sentence. Anything else is left to the command itself, which is always shown. */
const named = (word: string | undefined): string | undefined => (word && /^@?\w[\w./:@+-]{0,80}$/.test(word) ? word : undefined);

/** Several of them, or undefined when one can't stand there. */
function allNamed(words: string[]): string | undefined {
  const names = words.flatMap((word) => named(word) ?? []);
  return names.length && names.length === words.length ? listOf(names) : undefined;
}

function pushRisk(args: string[], flags: string[], isVague: boolean): Risk | undefined {
  const { remote, refs, flags: own } = pushed(args.slice(flags.indexOf("push") + 1));
  const where = named(remote);
  const deletes = own.has("-d") || own.has("--delete");
  const gone = refs.filter((ref) => deletes || /^\+?:/.test(ref));
  const forces = own.has("-f") || [...own].some((flag) => flag.startsWith("--force"));
  const over = refs.filter((ref) => !gone.includes(ref) && (forces || ref.startsWith("+")));
  const names = (refs: string[]) => (isVague || !where ? undefined : allNamed(refs.map((ref) => ref.replace(/^\+/, "").split(":").at(-1)!)));
  if (gone.length && over.length) return { ask: names(gone) && names(over) ? `Shall I delete ${names(gone)} and overwrite ${names(over)} on ${where}? What is only there is lost for everybody.` : "Shall I delete and overwrite branches on the other side? What is only there is lost for everybody.", yes: "Push it", kind: "push-over and away" };
  const [it, these, isGone] = gone.length > 1 ? ["them", "these", "They are"] : ["it", "this", "It is"];
  if (gone.length || deletes) return { ask: `Shall I delete ${names(gone) ? `${names(gone)} on ${where}` : `${these} on the other side`}? ${isGone} gone there for everybody.`, yes: `Delete ${it}`, kind: "push away" };
  if (own.has("--mirror") || own.has("--prune")) return { ask: `Shall I make ${where ?? "the other side"} the same as this folder? Branches that are only there are lost.`, yes: "Push it", kind: "push-all" };
  return forces || over.length ? { ask: names(over) ? `Shall I overwrite ${names(over)} on ${where}? Commits that are only there are lost.` : "Shall I force this push? Commits that are only on the other side are lost.", yes: "Push it", kind: "push-over" } : undefined;
}

/** `git branch -D a b`, however it is spelled. A small -d alone only deletes a branch that is merged. */
function branchRisk(args: string[], isVague: boolean): Risk | undefined {
  const has = (letter: string, word: string) => args.some((arg) => arg === word || new RegExp(`^-[a-zA-Z]*${letter}`).test(arg));
  if (!has("D", "") && !(has("d", "--delete") && has("f", "--force"))) return undefined;
  const branches = args.slice(args.indexOf("branch") + 1).filter((arg) => !arg.startsWith("-"));
  const names = isVague ? undefined : allNamed(branches);
  const [it, which] = names && branches.length === 1 ? ["it", "the branch"] : ["them", "the branches"];
  return { ask: `Shall I delete ${which} ${names ?? "below"}? Commits that are only there are lost.`, yes: `Delete ${it}`, kind: "branch" };
}

/** Takes files back to the last commit. `git restore --staged` only takes them out of the next one. */
function discards(verb: string | undefined, args: string[], at: string | undefined): boolean {
  if (verb === "restore") return !args.some((arg) => /^(--staged|-S)$/.test(arg)) || args.some((arg) => /^(--worktree|-W)$/.test(arg));
  if (verb !== "checkout" && verb !== "switch") return false;
  return args.some(isForced) || (verb === "checkout" && (args.some((arg) => arg.startsWith("--pathspec-from-file")) || checkedOut(args.slice(args.indexOf(verb) + 1), at).length > 0));
}

/** The usual words for what takes the files back too: `git checkout-index -f -a`, `git read-tree --reset -u HEAD`, `git diff | git apply -R`, `git diff | patch -R`. */
function inUsualWords(ran: Ran, before: Ran | undefined): Ran {
  const isDiff = ran.stdin === "pipe" && before?.name === "git" && before.args[0] === "diff";
  // The names behind `--` are all that goes back.
  const only = isDiff && before.args.includes("--") ? before.args.slice(before.args.indexOf("--")) : [];
  const back = { ...ran, name: "git", args: only.length > 1 ? ["checkout", ...only] : ["reset", "--hard"] };
  // With `-i` the patch is in a file and stays there, unless that is `-`, and with `-o` the outcome goes elsewhere.
  const isInFile = (arg: string, i: number) => {
    const [, glued] = /^(?:-[^-BDFVYdgiopruxz]*i|--input=?)(.*)$/s.exec(arg) ?? [];
    return glued !== undefined && (glued || ran.args[i + 1]) !== "-";
  };
  if (ran.name === "patch" && isDiff && ran.args.some((arg) => /^(-[a-zA-Z]*R|--rev(e|er|ers|erse)?$)/.test(arg)) && !ran.args.some((arg, i) => isInFile(arg, i) || /^(-[^-BDFVYdgiprxz]*o|--(output|dry-run)\b)/.test(arg))) return back;
  if (ran.name !== "git") return ran;
  const [verb, ...more] = ran.args;
  const [flags, rest] = [more.filter((arg) => arg.startsWith("-")), more.filter((arg) => !arg.startsWith("-"))];
  const has = (option: RegExp) => flags.some((flag) => option.test(flag));
  if (verb === "apply" && isDiff && has(/^(-[a-zA-Z]*R|--reverse$)/) && !has(/^--(cached|check|stat|numstat|summary)$/)) return back;
  const isBack =
    (verb === "read-tree" && has(/^--reset$/) && has(/^-[a-z]*u/)) ||
    (verb === "checkout-index" && has(/^(-[a-z]*f|--force$)/) && !has(/^--(prefix|temp)/));
  return !isBack ? ran : { ...ran, args: verb === "checkout-index" && rest.length ? ["checkout", "--", ...rest] : ["reset", "--hard", ...(verb === "read-tree" ? rest : [])] };
}

/** What Git takes from the folder here for good, in general words. loss.ts finds out what it is. */
function losesHere({ name, args, at, isVague }: Ran): Risk | undefined {
  if (name !== "git") return undefined;
  const verb = args.find((arg) => !arg.startsWith("-"));
  // The dry run is read as Git reads it: in `-enode_modules` there is no n.
  const has = (letter: string, word: string) => args.slice(0, args.includes("--") ? args.indexOf("--") : undefined).some((arg) => arg === word || new RegExp(`^-[a-df-zA-Z]*${letter}`).test(arg));
  if (verb === "clean" && !has("n", "--dry-run") && (has("[xX]", "") || has("f", "--force"))) {
    const isSpared = args.some((arg) => /^(-[a-zA-Z]*e|--exclude)/.test(arg));
    return { ask: `Shall I delete the files Git ${has("[xX]", "") ? `ignores${isSpared ? "" : ", such as .env"}` : "doesn't know yet"}? They can't be brought back.`, yes: "Delete them" };
  }
  // `--merge` throws away what waits for the next commit.
  if ((verb === "reset" && args.some((arg) => /^--(hard|merge)$/.test(arg))) || discards(verb, args, at)) return { ask: "Shall I throw away the changes that are not committed? They can't be brought back.", yes: "Throw them away" };
  const over = overwrittenBranch(args);
  if (over) {
    const target = isVague || over.branch === "HEAD" ? undefined : named(over.branch);
    return { ask: over.branch === "HEAD" ? "Shall I move this branch back? Commits that are only there are lost." : `Shall I overwrite the branch ${target ?? "below"}? Commits that are only there are lost.`, yes: over.branch === "HEAD" ? "Reset it" : "Overwrite it", kind: "branch-over" };
  }
  if (verb === "stash" && args.some((arg) => /^(drop|clear)$/.test(arg))) return { ask: "Shall I throw away the stashed work? It can't be brought back.", yes: "Throw it away", kind: "stash-drop" };
  return undefined;
}

/** `-WhatIf`: PowerShell only says what it would do. */
const isDry = (args: string[]): boolean => args.some((arg, i) => /^-wh\w*(:\$true)?$/i.test(arg) && !args[i - 1]?.endsWith(","));
/** In quotes it is a word like any other: `-Exclude '-WhatIf'`. */
const QUOTED_DRY = /["'\u2018-\u201e]-wh/i;

/**
 * Which commands lose work inside the project is what cc-safety-net 2.10.3 (MIT) and Qwen Code (Apache-2.0, 9a938ea9,
 * permissions/destructive-commands.ts) stop too.
 */
function riskOf({ name, args, isVague }: Ran): Risk | undefined {
  const flags = args.map((arg) => arg.toLowerCase());
  const has = (...wanted: string[]) => flags.some((flag) => wanted.includes(flag));
  /** The first word behind this one that is no option. */
  const after = (word: string) => (isVague ? undefined : named(args.slice(flags.indexOf(word) + 1).find((arg) => !arg.startsWith("-"))));
  if (name === "git" && has("push")) return pushRisk(args, flags, Boolean(isVague));
  const branches = name === "git" && args.find((arg) => !arg.startsWith("-"))?.toLowerCase() === "branch" ? branchRisk(args, Boolean(isVague)) : undefined;
  if (branches) return branches;
  if (name === "git" && !has("--dry-run")) {
    const verb = args.find((arg) => !arg.startsWith("-"));
    if (verb === "update-ref" && has("-d")) return { ask: "Shall I delete this Git reference? Commits that are only there are lost.", yes: "Delete it", kind: NO_RULE };
    if ((verb === "reflog" && has("expire") && flags.some((flag) => /^--expire(-unreachable)?=/.test(flag) && !flag.endsWith("=never"))) || (verb === "gc" && has("--prune=now"))) {
      return { ask: "Shall I remove old Git history? I may not be able to bring it back.", yes: "Remove it", kind: NO_RULE };
    }
  }
  if (DELETE.has(name) && args.some((arg) => /^(\.[\\/])?\.git[\\/]?$/.test(arg))) return { ask: "Shall I delete this project's Git history? It can't be brought back.", yes: "Delete it", kind: NO_RULE };
  if ((/^(clear-disk|initialize-disk|format-volume|remove-partition|reset-physicaldisk|diskpart)$/.test(name) || (name === "format" && args.some((arg) => /^[a-z]:$/i.test(arg)))) && !isDry(args)) return { ask: "Shall I erase a disk? What is on it is lost.", yes: "Erase it" };
  const beyond = outsideRisk(name, args);
  if (beyond) return beyond;
  const publishes = /^(npm|pnpm|yarn|bun|cargo|poetry|uv|gem|vsce|jsr|deno)$/.test(name) && has(name === "gem" ? "push" : "publish") && !has("--dry-run");
  if (publishes || (name === "twine" && has("upload"))) return { ask: "Shall I publish this package? A published version can't be changed.", yes: "Publish it" };
  if (name === "docker" && has("push")) return { ask: `Shall I push the image ${after("push") ?? "below"}? It replaces what is there under that name.`, yes: "Push it", kind: "image" };
  if (name === "gh" && has("release") && has("create") && !has("--draft")) return { ask: `Shall I publish the release ${after("create") ?? "below"}? Others can see it at once.`, yes: "Publish it", kind: "release" };
  return undefined;
}

/** Git's words are there twice when options stand before them. */
const isAgain = (each: Ran, ran: Ran[]) => ran.some((other) => other.from === each && other.name === each.name);
const programs = (ran: Ran[]) => ran.filter((each) => !isAgain(each, ran)).map((each) => (each.name === "git" && each.args.some((arg) => arg.startsWith("--")) ? { ...each, args: writtenOut(each.args) } : each));
const isLong = (ran: Ran[]) => ran.filter((each) => !each.from && !each.again).length > 1;
/** One question for all of it. A longer line does more than what the question names, so the button doesn't name one part of it. */
export function together([first, ...others]: Risk[], isLong: boolean): Risk | undefined {
  if (others.some(({ ask }) => ask !== first!.ask)) return { ask: "Shall I run this? More than one thing in it can't be taken back.", yes: "Run it" };
  return first && isLong ? { ...first, yes: "Run it" } : first;
}

/** A question when a line moves Git history away, or deletes non-existent/uncounted paths inside .git. */
function historyRisk({ wiped, moved }: Report, cwd: string, root: string): Risk | undefined {
  if (moved.some((one) => within(root, one.path) && takesHistory(one, root))) return { ask: "Shall I move this project's Git history? It can't be brought back.", yes: "Move it", kind: NO_RULE };
  const gone = wiped.filter((one) => within(root, one.path) && takesHistory(one, root));
  if (gone.length && !deletes(gone, real(cwd), root)) return { ask: "Shall I delete this project's Git history? It can't be brought back.", yes: "Delete it", kind: NO_RULE };
  return undefined;
}

/** The question a command line needs before it runs because of what it does elsewhere, or undefined when it needs none. */
export function risky(line: string, shell: Shell = "bash", cwd?: string): Risk | undefined {
  const at = cwd ?? process.cwd();
  const root = projectRoot(at);
  const report = look(line, at, root, shell);
  const { ran } = report;
  const all = programs(ran).flatMap((each) => riskOf(each) ?? []);
  const git = historyRisk(report, at, root);
  return together([...all, ...(git && !all.some(({ kind }) => kind === NO_RULE) ? [git] : [])], isLong(ran));
}

/**
 * What a command line takes from this folder for good. `takes`: what loss.ts can count. `asks`: the questions about the rest,
 * where something before it in the line changes what there is. `isLong`: more than that happens in the line.
 */
export function losing(line: string, shell: Shell = "bash", cwd: string = process.cwd(), root: string = cwd): { takes: Take[]; asks: Risk[]; isLong: boolean } | undefined {
  const { ran, wiped, writes, doubt } = look(line, cwd, root, shell);
  const all = programs(ran).map((each, i, every) => inUsualWords(each, every[i - 1]));
  const found = all.flatMap((each) => ({ each, ask: losesHere(each) })).filter((one): one is { each: Ran; ask: Risk } => one.ask !== undefined);
  const gone = doubt === undefined ? wiped.filter(({ path }) => within(root, path)) : [];
  const ask = gone.length ? deletes(gone, real(cwd), root) : undefined;
  if (!found.length && !ask) return undefined;
  const git = new Set(found.map(({ each }) => each));
  const before = all.slice(0, all.indexOf(found.at(-1)?.each as Ran) + 1).filter((each) => !git.has(each) && ![...git].some(({ from }) => from === each));
  const isSame = !writes.some(({ path }) => /[\\/]\.git/.test(path)) && found.every(({ each }) => each.exact && each.at !== undefined) && before.every((each) => onlyLooks(each, shell) || BUILTIN.test(each.name) || (each.name === "git" && each.args[0] === "fetch") || (DELETE.has(each.name) && !each.args.some((arg) => arg.includes(".git"))));
  return {
    takes: [...(isSame ? found.map(({ each, ask }) => ({ git: each.args, at: each.at!, ask })) : []), ...(ask ? [{ wiped: gone, ask }] : [])],
    asks: isSame ? [] : found.map(({ ask }) => ask),
    isLong: isLong(ran),
  };
}

/** What in a line can't be taken back, kind by kind and each with the command it comes from. `by` is missing where nobody can tell. */
export function losses(line: string, shell: Shell, cwd: string, root: string): { kind: string; by?: Ran }[] {
  const { ran, wiped, moved } = look(line, cwd, root, shell);
  const here = wiped.filter(({ path }) => within(root, path));
  const kinds = kindsOf(here, root);
  const movedGit = moved.filter((one) => within(root, one.path) && takesHistory(one, root));
  const own = ran.filter((each) => !isAgain(each, ran));
  const all = programs(ran);
  const of = (risk: Risk | undefined, by: Ran) => (risk ? [{ kind: risk.kind ?? risk.ask, by }] : []);
  return [
    ...all.flatMap((each, i) => [...of(riskOf(each), own[i]!), ...of(losesHere(inUsualWords(each, all[i - 1])), own[i]!)]),
    ...here.map((each, i) => ({ kind: kinds[i]!, ...(each.by ? { by: each.by } : {}) })),
    ...movedGit.map((each) => ({ kind: NO_RULE, ...(each.by ? { by: each.by } : {}) })),
  ];
}

/** Whether a loss is asked about in every mode: the project's Git history, the whole project, and what a forced push overwrites. */
export const isGrave = (kind: string | undefined): boolean => kind === NO_RULE || kind === "push away" || /^push-(over|all)/.test(kind ?? "");
/** What of that is in a line. */
export function graveOf(line: string, shell: Shell, cwd: string, root: string): { risk?: Risk; takes: Take[] } {
  const report = look(line, cwd, root, shell);
  const { ran, wiped } = report;
  const gone = gravest(wiped.filter(({ path }) => within(root, path)), root);
  const ask = gone.length ? deletes(gone, real(cwd), root) : undefined;
  const git = historyRisk(report, cwd, root);
  // What is deleted is counted, and that is one question.
  const all = programs(ran);
  const own = all.flatMap((each) => [riskOf(each)].flatMap((one) => (one && isGrave(one.kind) && !(ask && one.kind === NO_RULE) ? [one] : [])));
  const takes: Take[] = ask ? [{ wiped: gone, ask }] : [];
  // A branch or stash matters in Auto only when it can lose the last copy of work.
  const counted = (risk: Risk) => risk.kind === "branch-over" || risk.kind === "stash-drop";
  if (all.some((each) => each.name === "git" && (each.args.includes("stash") || overwrittenBranch(each.args)))) {
    const changes = losing(line, shell, cwd, root);
    for (const take of changes?.takes ?? []) if (counted(take.ask)) takes.push(take);
    for (const risk of changes?.asks ?? []) if (counted(risk)) own.push(risk);
  }
  const risk = together([...own, ...(git && !own.some(({ kind }) => kind === NO_RULE) ? [git] : [])], isLong(ran));
  return { ...(risk ? { risk } : {}), takes };
}

/** Whether one program of a line changes nothing. */
export const onlyLooks = (ran: Ran, shell: Shell): boolean => !ran.set.length && ((ran.exact && looks(ran.name, ran.args)) || onlyReads(ran.typed, shell));

const TESTERS = words("vitest jest mocha ava pytest tox nose2 rspec phpunit pest ctest nextest playwright cypress");
/** Programs that run tests when their first word says so. */
const RUNNERS = words("npm pnpm yarn bun deno cargo go dotnet mvn mvnw gradle gradlew make just rake mix swift flutter dart zig");

/** Whether a command runs the project's tests. */
export function runsTests(line: string): boolean {
  return look(line).ran.some(({ name: typed, args: given }) => {
    const rest = [typed, ...given];
    while (rest[0] && /^(npx|pnpx|bunx|uvx|uv|run|exec|poetry|bundle)$/.test(rest[0])) rest.shift();
    const name = basename((rest[0] ?? "").replaceAll("\\", "/")).toLowerCase().replace(/\.(exe|cmd|bat|js|mjs)$/, "");
    const args = rest.slice(1);
    if (TESTERS.has(name)) return true;
    if (name === "node") return args.includes("--test") || args.some((arg) => TESTERS.has(basename(arg).replace(/\.\w+$/, "")));
    if (/^python\d?$|^py$/.test(name)) return args[0] === "-m" && /^(pytest|unittest)$/.test(args[1] ?? "");
    const word = args.find((arg) => !arg.startsWith("-") && arg !== "run" && arg !== "exec");
    return RUNNERS.has(name) && (/^(t|test|tests|check|nextest)$|^test[:_-]/.test(word ?? "") || TESTERS.has(word ?? ""));
  });
}

// --- PowerShell and cmd ---------------------------------------------------------------------------------------------------

const DELETE = words("rm rmdir rd del erase ri unlink remove-item rimraf");
const MOVE = words("mv move mi move-item ren rename-item");
/** What lists a folder. */
/** What PowerShell calls the same command. A rule against one of them is one against all. */
const ALIKE = new Map(
  [
    "remove-item rm del erase rd ri rmdir", "copy-item copy cp cpi", "move-item move mv mi", "rename-item ren rni rename", "get-content cat gc type", "set-content sc", "add-content ac", "clear-content clc", "clear-item cli",
    "get-childitem dir gci ls", "get-item gi", "set-item si", "new-item ni", "invoke-item ii", "mkdir md", "set-location cd chdir sl", "push-location pushd", "pop-location popd", "get-location gl pwd", "resolve-path rvpa", "convert-path cvpa",
    "get-itemproperty gp", "set-itemproperty sp", "remove-itemproperty rp", "clear-itemproperty clp", "copy-itemproperty cpp", "move-itemproperty mp", "rename-itemproperty rnp", "get-itempropertyvalue gpv", "new-psdrive mount ndr", "remove-psdrive rdr", "get-psdrive gdr",
    "invoke-webrequest curl iwr wget", "invoke-restmethod irm", "invoke-expression iex", "invoke-command icm", "start-process saps start", "stop-process kill spps", "get-process gps ps", "start-service sasv", "stop-service spsv", "get-service gsv",
    "start-job sajb", "stop-job spjb", "remove-job rjb", "receive-job rcjb", "foreach-object % foreach", "where-object ? where", "select-object select", "sort-object sort", "group-object group", "measure-object measure", "select-string sls", "compare-object compare diff", "tee-object tee", "write-output echo write",
    "set-variable set sv", "get-variable gv", "new-variable nv", "remove-variable rv", "clear-variable clv", "set-alias sal", "new-alias nal", "get-alias gal", "import-alias ipal", "export-alias epal", "import-module ipmo", "remove-module rmo", "get-command gcm", "get-help help man",
    "new-pssession nsn", "enter-pssession etsn", "remove-pssession rsn", "start-sleep sleep", "clear-host clear cls", "get-history h history ghy", "invoke-history ihy r", "clear-history clhy", "invoke-wmimethod iwmi", "set-wmiinstance swmi", "remove-wmiobject rwmi",
  ].flatMap((line) => line.split(" ").map((name, _, all): [string, string[]] => [name, all])),
);
/** A value that stands in the line in parts, `('r'+'m')`. A command in the brackets is something else: nobody can tell what that gives. */
const IN_PARTS = /^\$\(\s*["'[$(@]/;
const LISTS = words("ls dir gci get-childitem");
const GO = words("cd chdir pushd set-location sl push-location");
const GO_BACK = words("popd pop-location");
const GOES = /(^|[\s;|&({])(cd|chdir|sl|pushd|popd|(set|push|pop)-location)\b/i;
/** What looks for files by the words that come through a pipe. */
const TAKES_NAMES = words("get-content gc cat type get-item gi get-childitem gci ls dir test-path resolve-path set-location sl cd chdir push-location pushd get-filehash");
/** What passes files on, or only their names. What anything else prints is text. */
const GIVES_NAMES = words("get-childitem gci ls dir get-item gi resolve-path get-location gl pwd");
const A_NAME = /^(full)?name$|^pspath$/i;
const COPIERS = words("cp copy copy-item cpi mv move move-item mi xcopy robocopy");
const SETTERS = words("set-content sc add-content ac clear-content clc out-file new-item ni tee-object tee");
/** PowerShell's words that stand alone, also cut short. Every other one takes the next word along. */
const SWITCH = /^-(fo\w*|r(e(c\w*)?)?|rf|fr|append|nonewline|noclobber|passthru|conf\w*|wh\w*|v(b|e\w*)?|d(b|eb\w*)|container|asbytestream)$/i;
/** The same for what lists a folder. */
const LIST_SWITCH = /^-(file|directory|hidden|readonly|system|name|followsymlink|a[dfh])$/i;
/** Which names a listing takes, and which it leaves out. */
const TAKES = /^-(fil\w*|inc\w*)$/i;
const SPARES = /^-exc\w*$/i;
/** What `for %f in (...)` puts in this place in cmd, one after the other. */
const EACH_OF = /%%?(~\w*)?[a-z]/i;
/** Goes into the folders too: `-Recurse`, or `/s` in cmd. */
const RECURSE = /^(-r(e(c\w*)?)?|-rf|-fr|\/s)$/i;
/** What passes files on by their names, and doesn't look into them. */
const PASSES = /^(select-object|select|where-object|where|\?|sort-object|sort|measure-object|measure|foreach-object|foreach|%|group-object|group|format-\w+|ft|fl|out-null|out-string|tee-object|tee)$/;
const FOLDER = /^dir(ectory)?$/i;
const DOTNET = /::(Delete|Move|Copy|WriteAll\w*|AppendAll\w*|Create\w*|OpenWrite)\(/i;
/** `@("a", "b")`: only words, that could stand there without it. */
const LITERALS = /(?<=\s)@?\(\s*((?:"[^"$`]*"|'[^']*')(?:\s*,\s*(?:"[^"$`]*"|'[^']*'))*)\s*\)/g;
/** `$i++`, `$x -= 1`, `foreach ($x in ...)`: nobody follows what such a variable holds. */
const COUNTED = /\$(?:\w+:)?(\w+)(?:\s*(?:\+\+|--|[-*/%]=|\?\?=)|\s+in\b)|(?:\+\+|--)\$(\w+)/gi;
/** `| Where-Object { $_.Length -gt 5 }`: it only leaves some of them out. */
const TESTED = /(?<=\|\s*)(where-object|where|\?)\s*\{\s*(?:-not\s+|!)?\$(?:_|psitem)\b[^;|&(){}`=]*\}/gi;
/** Files that delete themselves: `| % { $_.Delete() }`, `| % Delete` and `(gi x).Delete()` are read as Remove-Item. */
const DELETED: [form: RegExp, as: string][] = [
  [/(?<=\|\s*)(?:foreach-object|foreach|%)\s*(?:\{\s*\$(?:_|psitem)\.delete\([^()]*\)\s*;?\s*\}|(?:-m\w*\s+)?(["']?)delete\1(?![\w.]))/gi, "Remove-Item -Recurse"],
  [/\(\s*(?:get-item|gi)\s+([^()|;{}]+)\)\.delete\([^()]*\)/gi, "Remove-Item -Recurse $1"],
];
/** What gets a file from the internet in PowerShell. */
const FETCHES = /\b(iwr|irm|curl|wget|invoke-webrequest|invoke-restmethod)\b|downloadstring|net\.webclient/i;
/** The same by any other name that a file has there. */
const GOES_ITSELF = /[\w)\]}]\.(delete|moveto)\(/i;
/** What starts text that nobody can read from here. */
const HIDDEN = /\b(iex|invoke-expression|invoke-command|icm|start-process|saps)\b|(^|[\s;|({])&\s*[$({"']|::Create\(|\.Invoke\(|-e(nc|ncodedcommand)\b/i;
const HARMFUL = /(^|[\s;|({&"'])(rm|rmdir|rd|del|erase|ri|remove-item|mv|move|move-item|mi|cp|copy|copy-item|set-content|sc|add-content|ac|out-file|clear-content|new-item|ni|rename-item|ren)\s|::(Delete|Move|Copy|WriteAll|AppendAll|Create)/i;

/** PowerShell's own words, behind which a bracket holds a condition and no word of a command. */
const KEYWORD = /^(if|else|elseif|while|until|for|foreach|switch|catch|function|filter|param|class)$/i;
/** What a variable can be given without quotes and still be told: another one, a number. */
const VALUE = /^(\$(env:)?\w+(\.(path|fullname|providerpath))?|\$\{[\w:]+\}|-?\d+)$/i;
/** The options of a cmdlet for files as they are in full: `-LiteralPath:a`, `-Lit a`, `-Dest b`, `-Confirm:$false`. In cmd `/s/q` is two. */
const spelled = (args: string[], isDelete: boolean): string[] =>
  args.flatMap((arg) => {
    if (isDelete && /^(\/[a-z]){2,}$/i.test(arg)) return arg.match(/\/./g)!;
    const [, option, value] = /^-([a-z]+)(?::(.*))?$/is.exec(arg) ?? [];
    if (option === undefined) return [arg];
    const name = /^(l\w*|psp\w*|pat?h?)$/i.test(option) ? "-literalpath" : /^des\w*$/i.test(option) ? "-destination" : `-${option}`;
    if (value === undefined) return [name];
    // Of `-WhatIf:$x` nobody knows whether it holds it back.
    return SWITCH.test(name) || /^\$(true|false)$/i.test(value) ? (/^\$false$/i.test(value) || (/^-wh/i.test(name) && !/^\$true$/i.test(value)) ? [] : [name]) : [name, value];
  });
/** `foreach ($x in 'a', 'b') { ... }` and `'a', 'b' | % { ... }`, where every word is there to read: the same line once for each. */
const LOOP = /(?:\bforeach\s*\(\s*\$(\w+)\s+in\s+@?\(?(#)\)?\s*\)|@?\(?(#)\)?\s*\|\s*(?:foreach-object|foreach|%))\s*\{((?:[^{}]|\{[^{}]*\})*)\}/.source.replaceAll("#", `(?:"[\\w.\\\\/-]+"|'[\\w.\\\\/-]+')(?:\\s*,\\s*(?:"[\\w.\\\\/-]+"|'[\\w.\\\\/-]+'))*`);
/** So many letters such a loop may come to. */
const LONGEST_LOOP = 20_000;
const unrolled = (line: string): string =>
  line.replace(new RegExp(LOOP, "gi"), (whole, name: string | undefined, some: string | undefined, others: string | undefined, body: string) => {
    const each = (some ?? others)!.split(",");
    const variable = `\\$${name ?? "(?:_|psitem)"}\\b`;
    // `$x = "old/$x"`: then it holds something else. In `"$x = 1"` nothing is given to it.
    if (each.length * body.length > LONGEST_LOOP || new RegExp(`${variable}\\s*([-+*/%]?=(?!=)|\\+\\+|--)`, "i").test(body.replace(/"([^"$]|\$(?!\())*"|'[^']*'|(?<!\S)#.*$/gm, '""'))) return whole;
    return each.map((word) => body.replace(new RegExp(`${variable}(?!\\.?\\w)`, "gi"), () => word.trim().slice(1, -1))).join("; ");
  });
/** What `Start-Process P -ArgumentList '-File a.ps1'` starts, as a line, and the folder it gets. */
function startedBy(args: string[]): { line: string; folder?: string } | undefined {
  const words: string[] = [];
  let list: string | undefined;
  let folder: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const [, option, glued] = /^-([a-z]+)(?::(.+))?$/i.exec(args[i]!) ?? [];
    if (!option) words.push(args[i]!);
    else if (!/^(wai\w*|pas\w*|non\w*|use\w*|load\w*|wh\w*|conf\w*)$/i.test(option)) {
      const value = glued ?? args[++i] ?? "";
      if (/^f/i.test(option)) words.unshift(value);
      else if (/^a/i.test(option)) list = value;
      else if (/^wo/i.test(option)) folder = value;
    }
  }
  const [program, ...others] = words;
  const given = [...(list === undefined ? [] : [list]), ...others].join(" ").replace(/,/g, " ").trim();
  return program && given ? { line: `"${program}" ${given}`, ...(folder === undefined ? {} : { folder }) } : undefined;
}
/** Where the bracket that opens here closes, or -1. In quotes only those of `$(...)` count. */
function closing(line: string, from: number): number {
  let depth = 0;
  let quote = "";
  for (let i = from; i < line.length; i++) {
    const c = line[i]!;
    if (c === "`" && quote !== "'") i++;
    else if (quote) {
      if (c === quote) quote = "";
      else if (quote === '"' && line.startsWith("$(", i) && (i = closing(line, i + 1)) < 0) return -1;
    } else if (c === "'" || c === '"') quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && !--depth) return i;
  }
  return -1;
}
/** The path that a command gives, where its words say it: `(Join-Path a b)`, `$x = Resolve-Path a`. */
function given(inside: Plain[]): string | undefined {
  const [only, ...others] = inside.filter(({ isInner }) => !isInner);
  const [name = "", ...rest] = only?.words ?? [];
  const words = rest.filter((word) => !/^-(path|childpath|literalpath)$/i.test(word));
  if (!rest.length && !others.length) return /^(pwd|gl|get-location)$/i.test(name) ? "$PWD" : /^new-temporaryfile$/i.test(name) ? "$env:TEMP/0" : name.startsWith("$") && VALUE.test(name) ? name : undefined;
  // `& (Get-Command git).Source push`
  if (/^(get-command|gcm)$/i.test(name) && rest.length === 1 && !others.length && /^[\w.\\-]+$/.test(rest[0]!)) return rest[0];
  if (others.length || only?.intos.length || !words.length || words.some((word) => /^-|,/.test(word))) return undefined;
  if (/^join-path$/i.test(name)) return words.length > 1 ? words.join("/") : undefined;
  return /^(resolve-path|rvpa|convert-path|get-item|gi)$/i.test(name) && words.length === 1 ? words[0] : undefined;
}

/** `linked`: it only runs where the command before did work, or behind `||` where it didn't. `isInner`: it stands in a word of the next one. `isCalled`: its name is behind `&` or `.`, where it can be any value. `adds`: `>>`. */
type Plain = { words: string[]; intos: { to: string; adds: boolean }[]; piped: boolean; linked?: "&&" | "||"; isInner?: true; isCalled?: true };
/** Splits a line into simple commands. Knows quotes, separators, pipes, blocks and redirects, and comments where the shell has them. */
function split(line: string, comments = true): Plain[] {
  const out: Plain[] = [];
  let found: string[] = [];
  let word = "";
  let quoted = false;
  let intos: Plain["intos"] = [];
  let piped = false;
  let linked: Plain["linked"];
  let redirect: ">" | ">>" | undefined;
  let isCalled = false;
  const escape = comments ? "`" : "^";
  /** Where the commands begin that the pipe is made of now. */
  let begins = 0;
  /** The variable that gets what the command here gives. */
  let assigned: Plain | undefined;
  /** Where a path can begin: `C:\a`, and in PowerShell `FileSystem::C:\a`. */
  const isHead = () => !word || word.endsWith("::");
  const isGiven = () => comments && /^(\[[\w.[\]]+\])?\$/.test(found[0] ?? "") && /^\+?=$/.test(found[1] ?? "");
  const endWord = () => {
    const [done, isText] = [word, quoted];
    word = "";
    quoted = false;
    if (!done && !isText) return;
    // `. rm a` runs it as `& rm a` does.
    if (comments && done === "." && !isText && !found.length && !redirect) return void (isCalled = true);
    if (redirect) intos.push({ to: done, adds: redirect === ">>" });
    // `$x = Get-Item a`: nobody can tell what it holds then, and behind it stands a command like any other.
    else if (!isText && found.length === 2 && isGiven() && !VALUE.test(done)) {
      found.push("$()");
      if (/^[a-z.\\~]/i.test(done)) {
        endCommand(false, linked);
        assigned = out.at(-1);
        found.push(done);
      }
    } else found.push(done);
    redirect = undefined;
  };
  const endCommand = (pipe = false, link?: Plain["linked"]) => {
    endWord();
    // What goes on through a pipe is something else in the end.
    if (pipe && isGiven()) found.splice(2, Infinity, "$()");
    const made: Plain = { words: found, intos, piped, ...(linked ? { linked } : {}), ...(isCalled ? { isCalled } : {}) };
    isCalled = false;
    if (found.length || intos.length) out.push(made);
    if (assigned) assigned.words[2] = (pipe ? undefined : given([made])) ?? "$()";
    assigned = undefined;
    found = [];
    intos = [];
    piped = pipe;
    linked = link;
    if (!pipe) begins = out.length;
  };
  /** `(...)` in a word: it runs first, and what it gives is a part of the word. `from`: where it opens. */
  const nested = (from: number, end: number): number => {
    const inside = split(line.slice(from + 1, end));
    out.splice(begins, 0, ...inside.map((each, i): Plain => ({ ...each, isInner: true, ...(i || !linked ? {} : { linked }) })));
    begins += inside.length;
    quoted = true;
    if (/::GetTemp(FileName|Path)$/i.test(word)) {
      word = "$env:TEMP/0";
      return end;
    }
    const [property = ""] = /^\.\w+/.exec(line.slice(end + 1)) ?? [];
    const path = !property || /^\.(path|fullname|providerpath|source|definition)$/i.test(property) ? given(inside) : undefined;
    word += path ?? `$${line.slice(from, end + 1)}`;
    return path === undefined ? end : end + property.length;
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    // `Remove-Item (Get-Content a.txt)`, `a-$(Get-Date)`, `@(...)`
    const opens = !comments ? -1 : c === "(" ? i : (c === "$" || c === "@") && line[i + 1] === "(" ? i + 1 : -1;
    if (c === "'" || c === '"') {
      quoted = true;
      // In PowerShell two of them inside are one: `'Bob''s'`.
      const isTwice = () => comments && line[i] === c && line[i + 1] === c;
      for (i++; i < line.length && (line[i] !== c || isTwice()); i++) {
        if (isTwice()) i++;
        const end = comments && c === '"' && line.startsWith("$(", i) ? closing(line, i + 1) : -1;
        if (end >= 0) {
          i = nested(i + 1, end);
          continue;
        }
        if (isHead() && line.startsWith("\\\\", i)) word += line[i++];
        else if (c === '"' && line[i] === escape && comments && i + 1 < line.length) i++;
        word += line[i];
      }
    }
    // `\\there\share`: another computer.
    else if (c === "\\" && line[i + 1] === "\\" && isHead()) word += c + line[++i];
    else if (opens >= 0 && (found.length || isCalled) && !KEYWORD.test(found[0] ?? "") && closing(line, opens) >= 0) i = nested(opens, closing(line, opens));
    else if (comments && c === "$" && line[i + 1] === "(") {
      endWord();
      i++;
    }
    // `$x=1`
    else if (comments && c === "=" && !found.length && !quoted && /^(\[[\w.[\]]+\])?\$[\w:]+\+?$/.test(word)) {
      const sign = word.endsWith("+") ? "+=" : "=";
      word = word.replace("+", "");
      endWord();
      word = sign;
      endWord();
    }
    // `$x = 'r'+'m'`
    else if (comments && c === "+" && isGiven() && (quoted || word.startsWith("$"))) {
      endWord();
      word = "+";
      endWord();
    }
    // It only shields the letter behind it, and at the end of a line it goes on in the next one.
    else if (c === escape && i + 1 < line.length) /\s/.test(line[++i]!) ? endWord() : (word += line[i]);
    else if ("\n;(){}`".includes(c)) endCommand();
    // A comment. An apostrophe in it would hide the lines behind it.
    else if (comments && c === "#" && !word && !quoted && /^$|[\s;&|(]/.test(line[i - 1] ?? "")) while (i + 1 < line.length && line[i + 1] !== "\n") i++;
    else if (c === "&" && line[i - 1] === ">") continue;
    else if (c === "&" || c === "|") {
      const twice = line[i + 1] === c;
      if (twice) i++;
      endCommand(c === "|" && !twice, twice ? (c === "&" ? "&&" : "||") : undefined);
      isCalled = comments && c === "&" && !twice;
    } else if (c === ">") {
      if (/^\d*$/.test(word)) word = "";
      endWord();
      redirect = line[i - 1] === ">" ? ">>" : ">";
    } else if (/\s/.test(c)) endWord();
    else word += c;
  }
  endCommand();
  return out;
}

/** The one folder that `cd` and its like are given, or undefined when it isn't one, or something else stands there too. */
function goal(args: string[], shell: "powershell" | "cmd"): string | undefined {
  const found: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const named = /^-(?:pat\w*|l\w*|psp\w*)(?::(.+))?$/i.exec(arg);
    if (named) found.push(named[1] ?? args[++i] ?? "");
    else if (/^[-+]/.test(arg) ? !/^-pas\w*$/i.test(arg) : shell === "cmd" && /^\//.test(arg) && !/^\/d$/i.test(arg)) return undefined;
    else if (!/^(-|\/d$)/i.test(arg)) found.push(arg);
  }
  return found.length === 1 ? found[0] : undefined;
}
function dotted(dir: string): string[] {
  try {
    return farOf(dir) !== undefined ? [] : readdirSync(dir).filter((name) => name.startsWith(".") && name !== ".git");
  } catch {
    return [];
  }
}
/** Follows a line of PowerShell or cmd: where it stands, what its variables hold, what the command before named. `isBehind`: something ran before it that can have made a folder. */
function readPlain(line: string, shell: "powershell" | "cmd", cwd: string, root: string, depth = 0, isBehind = false, aliases = new Map<string, string>()): Report {
  if (process.platform === "win32" || !line.includes("\\")) return readLine(line, shell, cwd, root, depth, isBehind, aliases);
  // They take `\` between folders on Linux and on a Mac as well. A Bash inside doesn't, so then both ways count.
  const report = readLine(line.replaceAll("\\", "/"), shell, cwd, root, depth, isBehind, aliases);
  if (INNER.test(line)) {
    const asIs = readLine(line, shell, cwd, root, depth, isBehind, aliases);
    add(report, asIs);
    report.doubt ??= asIs.doubt;
  }
  return report;
}
function readLine(line: string, shell: "powershell" | "cmd", cwd: string, root: string, depth: number, isBehind: boolean, aliases: Map<string, string>): Report {
  const report = nothing();
  const variables: Record<string, string> = { home: homedir(), userprofile: homedir(), pwd: cwd, cd: cwd, temp: tmpdir(), tmp: tmpdir() };
  const free = [root, real(tmpdir())];
  // PowerShell takes the curled quotes for quotes too. A here-string is only text.
  const text = (shell === "cmd" ? line : DELETED.reduce((all, [form, as]) => all.replace(form, as), unrolled(line)).replace(/[\u201c-\u201e]/g, '"').replace(/[\u2018-\u201b]/g, "'")).replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "''").replace(/\$\(\s*(get-location|pwd)\s*\)(\.path)?/gi, (all) => (GOES.test(line) ? all : cwd)).replace(LITERALS, (all, inside: string) => (shell === "cmd" ? all : inside.replace(/(["'])\s*,\s*(?=["'])/g, "$1,"))).replace(TESTED, "$1 Name");
  let at = cwd;
  // In braces a line may run or not, and then a variable that gets something twice holds one or the other.
  const givenTwice = /[{}]/.test(text) ? [...text.matchAll(/\$(?:\w+:)?(\w+)\s*\+?=(?!=)/g)].map(([, name]) => name!.toLowerCase()).filter((name, i, all) => all.indexOf(name) !== i) : [];
  const vague = new Set(shell === "cmd" ? [] : [...givenTwice, ...[...text.matchAll(COUNTED)].map(([, a, b]) => (a ?? b)!.toLowerCase())]);
  /** The variables that this line gives a value in parts. */
  const inParts = new Set<string>();
  /** What a pipe hands on that is one word and nothing else: `'rm a' | iex`. */
  let handed: string | undefined;
  /** It went to a folder that nobody can tell. */
  let isAstray = false;
  const fill = (word: string) =>
    word
      .replace(/^(microsoft\.powershell\.core\\)?filesystem::/i, "")
      .replace(/^~(?=[\\/]|$)/, homedir())
      .replace(/(\$\w+)\.(fullname|path|providerpath)\b/gi, "$1")
      // `$x.Name` is less than the path.
      .replace(/\$\{?(env:)?(\w+)\b(?!\}?\.(?:name|basename|directoryname|directory|parent|root)\b)\}?|%(\w+)%/gi, (all: string, env?: string, a?: string, b?: string) => (a && vague.has(a.toLowerCase()) ? all : variables[(a ?? b ?? "").toLowerCase()] ?? (env || b ? process.env[a ?? b ?? ""] : undefined) ?? all))
      // `/c/a` is Git Bash's. A Linux on Windows starts Windows' own shells too, and has their disk there.
      .replace(process.platform === "win32" ? /^\/([a-z])(?=\/|$)/i : /^([a-z]):(?=\/|$)/i, (_, drive: string) => (process.platform === "win32" ? `${drive}:` : `/mnt/${drive.toLowerCase()}`));
  /** The whole path, or undefined when nobody can tell. Of a pattern it is the folder, unless it is wanted `asTyped`. */
  const full = (word: string, asTyped = false): string | undefined => {
    const path = fill(word);
    return !path || /`|\$(?!INDEX_ALLOCATION|DATA|null)|%\w+%|^\w{2,}:\/\//i.test(path) || (isAstray && !/^([a-z]:)?[\\/]/i.test(path)) ? undefined : resolve(at, asTyped ? path.replace(/\[[^\]\\/]+\]/g, "?") : path.replace(/[^\\/]*[*?].*$/, "") || ".");
  };
  const doubt = (what: string) => void (report.doubt ??= what.slice(0, 120));
  const isFree = (path: string) => free.some((dir) => within(dir, path));
  /** Something goes. `isByName`: of a link the link itself, and not what it leads to (links.ts). */
  const leaves = (word: string, whole: string, isByName = false) => {
    const [ground, path] = [full(word), full(word, true)];
    if (ground === undefined || path === undefined || (shell === "cmd" && EACH_OF.test(fill(word)))) return doubt(whole);
    const lies = isByName && !goesIn(word) ? lying : real;
    const all = /[*?]/.test(path) ? matches(path, root) : undefined;
    if (all && !all.isAll) doubt(whole);
    report.gone ??= (all ? [real(ground), ...all.paths.map(lies)] : [lies(path)]).find((each) => !isFree(each));
  };
  /** What goes, as a whole path or a pattern. */
  const wiped = (word: string, isByName: boolean): string | undefined => {
    const [ground, path] = [full(word), full(word, true)];
    if (ground === undefined || path === undefined) return undefined;
    return /[*?]/.test(path) ? join(real(ground), path.slice(ground.length)) : isByName && !goesIn(word) ? lying(path) : real(path);
  };
  /** What this line has put elsewhere. Whoever deletes it there deletes what was here. */
  const away: { from: string; to: string }[] = [];
  const goesWith = (path: string) => {
    for (const { from, to } of away) if (within(to, path) || within(path, to)) report.wiped.push({ path: from, deep: true });
  };
  /** Something only goes elsewhere. */
  const moves = (word: string, whole: string, isByName: boolean, to?: string) => {
    leaves(word, whole, isByName);
    const path = wiped(word, isByName);
    if (path === undefined) return;
    report.moved.push({ path, deep: true });
    if (to !== undefined) away.push({ from: path, to: stat(to)?.isDirectory() ? join(to, basename(path)) : to });
  };
  /** The folders that a search gets to only through links. `isSure`: the names say all about what it takes. */
  const behind = (word: string, whole: string, isSure: boolean, names?: string[]): string[] => {
    const folder = full(word);
    const found = folder === undefined ? undefined : through(folder, names);
    if (found && (isSure || found.every(isFree))) return found;
    doubt(whole);
    return [];
  };
  /** `dir x -Recurse` and `del /s x`: where x is no folder, it is a name that they look for in every folder below. */
  const anywhere = (word: string): { folder: string; name?: string } => {
    const path = full(word, true);
    return path === undefined || (!/[*?]/.test(basename(path)) && stat(path)?.isDirectory()) ? { folder: word } : { folder: dirname(fill(word)), name: basename(path) };
  };
  // Nobody follows which of its lines run, and code that is only text is none of them.
  const isBranched = /(^|[\s;{}()])(if|elseif|switch|while|until|catch)\b[^;]*\{/i.test(text.replace(/'[^']*'|"[^"]*"/g, "''"));
  /** Whether the line that is read now waits for an answer. */
  let isPerhaps = false;
  /** `over`: the file that is put there, true where that is something else, and undefined where what is there stays. `of`: the file whose text it gets, or "" where nobody knows it. */
  const lands = (word: string, by: "redirect" | "program", whole: string, over?: string | true, of?: string) => {
    if (!word || /^(\$null|\d|&\d)$/i.test(word) || (process.platform === "win32" && /^nul$/i.test(word))) return;
    const path = full(word);
    if (path === undefined) return doubt(whole);
    const isOnce = by === "program" && !/[{}]/.test(text);
    report.writes.push({ path, by, named: !/[*?]/.test(word), ...(isPerhaps ? { perhaps: true } : {}), ...(of === undefined ? {} : { of: [of] }), ...(isOnce ? { once: true } : {}) });
    if (over !== undefined && !/[*?]/.test(word) && isTooLarge(path)) report.wiped.push({ path: real(path), deep: false, over });
  };

  if (DOTNET.test(text)) {
    for (const [, verb = "", inside = ""] of text.matchAll(/::(\w+)\(([^)]*)/g)) {
      if (!/^(Delete|Move|Copy|WriteAll|AppendAll|Create|OpenWrite)/i.test(verb)) continue;
      const [first = "", second = ""] = inside.split(",").map((word) => word.trim().replace(/^["']|["']$/g, ""));
      // `(Resolve-Path ../x).Path` names its path as well. Where no path can be seen, nobody can tell.
      const named = (word: string) => (/^[^\s($]+$|^\$\w+$/.test(word) ? [word] : inside.split(/[\s()'",]+/).filter((part) => /[\\/]/.test(part)));
      const [from, to] = [named(first), named(/^(Move|Copy)/i.test(verb) ? second : first)];
      if (!from.length || !to.length) doubt(line);
      const isDelete = /^Delete$/i.test(verb);
      const isMove = /^Move$/i.test(verb);
      let by: Ran | undefined;
      if (isDelete || isMove) {
        const as = isDelete ? "remove-item" : "move-item";
        const ranArgs = (isDelete ? from : [...from, ...to]).filter(Boolean);
        const ranPaths = ranArgs.flatMap((word) => full(word) ?? []);
        by = { name: as, names: ALIKE.get(as)!, args: ranArgs, typed: [as, ...ranArgs].join(" "), paths: ranPaths, touches: ranPaths, deep: [], fed: [], sockets: [], set: [], at, wrote: false, reads: [], stdin: "none" };
        report.ran.push(by);
        for (const path of from) leaves(path, line);
      }
      if (isDelete) for (const path of from.flatMap((word) => full(word) ?? [])) report.wiped.push({ path: lying(path), deep: true, ...(by ? { by } : {}) }), goesWith(path);
      const [source, target] = isMove ? [full(from[0] ?? ""), full(to[0] ?? "")] : [];
      if (isMove && source) report.moved.push({ path: lying(source), deep: true, ...(by ? { by } : {}) });
      if (source && target) away.push({ from: lying(source), to: target });
      if (!isDelete) for (const path of to) lands(path, "program", line, /^Append/i.test(verb) ? undefined : /^(Move|Copy)/i.test(verb) ? (full(from[0] ?? "") ?? true) : true);
    }
  }
  /** What the command before named, what it filtered it by, whether it goes through links, and whether only a part of it is meant. */
  type Source = { paths: string[]; names?: string[]; isFollowing?: boolean; isPart?: boolean };
  let upstream: Source = { paths: [] };
  /** Whether text comes through the pipe, and no files. */
  let isText = false;
  /** Whether `at` is the one folder it stands in, and whether that is so because the command before went there. */
  let [isSure, hasGone] = [true, false];
  const stack: { at: string; isSure: boolean }[] = [];
  /** Where it still stands when the last `cd` can't have worked, because its folder isn't there. */
  let failed: { at: string; isSure: boolean; missing: string } | undefined;
  let missing: string | undefined;
  let isAsked = false;
  let [self, before]: [Ran | undefined, number] = [undefined, 0];
  /** What the last command deleted is noted as its own. */
  const isDone = () => {
    if (self) for (const each of report.wiped.slice(before)) each.by ??= self;
    [self, before] = [undefined, report.wiped.length];
  };
  for (const { words: found, intos, piped, linked, isCalled } of split(text, shell !== "cmd")) {
    isDone();
    if (failed && linked !== "&&") ({ at, isSure, missing } = failed);
    if (linked !== "&&") failed = undefined;
    const words = [...found];
    isPerhaps = isBranched || linked === "||" || (linked === "&&" && isAsked) || (shell === "cmd" && /^if$/i.test(words[0] ?? ""));
    isAsked = /^(test-path|select-string|sls|compare-object|get-command|gcm|findstr|where)$/i.test(words[0] ?? "") || (linked === "&&" && isAsked);
    const set = shell === "powershell" && /^\+?=$/.test(words[1] ?? "") ? /^(?:\[[\w.[\]]+\])?\$(?:\w+:)?(\w+)$/.exec(words[0]!)?.[1]?.toLowerCase() : undefined;
    // `"a" + "b"` and `"a", "b"` are more than one word.
    if (set) (words.length > 3 || IN_PARTS.test(fill(words[2] ?? "")) ? inParts.add(set) : inParts.delete(set));
    if (set) variables[set] = words.length !== 3 ? "$()" : `${words[1] === "+=" ? (variables[set] ?? "$()") : ""}${fill(words[2]!)}`;
    while (/^(do|then|else|if|not|exist)$/i.test(words[0] ?? "")) if (/^exist$/i.test(words.shift()!)) words.shift();
    // `Microsoft.PowerShell.Management\Remove-Item` or `Microsoft.PowerShell.Management\rm`
    if (shell === "powershell" && !set && /^[\w.]+\.[\w.]+\\[a-z][\w-]*$|^[\w.]+\\[a-z]+-[a-z]+$/i.test(words[0] ?? "") && !stat(full(words[0]!) ?? "")) words[0] = basename(words[0]!.replaceAll("\\", "/"));
    words.splice(0, 1, ...words.slice(0, 1).map((word) => aliases.get(word.toLowerCase()) ?? word));
    const head = fill(words[0] ?? "");
    const base = head.startsWith("$(") ? head : basename(head.replaceAll("\\", "/")).toLowerCase();
    const name = set ? `$${set}` : base.replace(/\.(exe|cmd|bat|com|ps1)$/, "");
    const isUnnamed = isCalled && /[$`]/.test(name);
    // `& ('r'+'m') a`, `& "r$x" a`, `$x = 'r'+'m'; & $x a`
    if (isUnnamed && (IN_PARTS.test(name) || /^[^$`]/.test(name) || inParts.has(/^\$\{?(\w+)\}?$/.exec(words[0]!)?.[1]?.toLowerCase() ?? ""))) doubt(found.join(" "));
    const isCmdlet = DELETE.has(name) || COPIERS.has(name) || MOVE.has(name) || SETTERS.has(name) || LISTS.has(name);
    // robocopy takes its options with a dash as well: `robocopy a b -MIR`.
    const args = name === "robocopy" ? words.slice(1).map((word) => word.replace(/^-(?=[a-z])/i, "/")) : isCmdlet ? spelled(words.slice(1), DELETE.has(name)) : words.slice(1);
    const whole = found.join(" ");
    const paths = args.filter((arg, i) => !/^-|^\/[a-z]+$/i.test(arg) && !(/^-/.test(args[i - 1] ?? "") && !SWITCH.test(args[i - 1]!) && !(LISTS.has(name) && LIST_SWITCH.test(args[i - 1]!)) && !/^-(literalpath|path|filepath|destination)$/i.test(args[i - 1]!)));
    // `Remove-Item a.txt, b.txt`: a list.
    if (shell === "powershell") paths.splice(0, paths.length, ...paths.flatMap((word) => (word.includes(",") && !stat(full(word) ?? "") ? word.split(",").filter(Boolean) : [word])));
    const given = (option: RegExp) => args.flatMap((arg, i) => (option.test(arg) ? [args[i + 1] ?? ""] : []));
    const [isDeep, takes, spares] = [args.some((arg) => RECURSE.test(arg) || (LISTS.has(name) && /^-dep\w*$/i.test(arg))), given(TAKES).flatMap((word) => fill(word).split(",")), args.some((arg) => SPARES.test(arg))];
    // `-Path:a.txt` and `a.txt,b.txt` name files too.
    const named = args.flatMap((arg) => (arg.startsWith("-") ? (/^-[a-z]+:(.+)$/i.exec(arg)?.[1] ?? []) : arg)).flatMap((arg) => (shell === "powershell" && arg.includes(",") && !/[$`(]/.test(arg) && !stat(full(arg) ?? "") ? arg.split(",").filter(Boolean) : [arg]));
    // Each word is also read as if it stood below the home folder, because a line can put the two together. Where nothing is
    // put together, a file of the project is what it says.
    if (!SILENT.test(name)) {
      for (const word of found) {
        const path = full(word, true);
        if (path && /[\\/]/.test(word)) report.quoted.push(path);
        if (/[($]/.test(text) || !path || !stat(path) || !within(root, path)) report.quoted.push(...homeWords(`'${fill(word)}'`));
      }
    }
    // `gci *.html | ii` opens files, and `gc a.txt | ii` whatever stands in it.
    const opens = (all: string[]) => (piped && isText && !named.length ? ["$_"] : all.map((arg) => (/^\$(_|psitem)\b/i.test(arg) ? (isText ? arg : ".") : fill(arg))));
    // `node "$PWD\y\x.js"`, `powershell -File $x`: a path is handed on as what it is. A setting that is no path can be a key.
    const told = args.map((arg) => {
      const isPath = /^(\$\{?(env:)?\w+\}?|%\w+%|~)[\\/]/i.test(arg) || (/^\$\{?(?!env:)\w+\}?$/i.test(arg) && /^[^\s$]*([\\/]|\.\w+$)[^\s$]*$/.test(fill(arg)));
      return isPath ? fill(arg) : dashed(name, arg);
    });
    // cmd finds a file beside it by its name alone.
    const started = !set && /[\\/]/.test(head) ? full(words[0]!) : shell === "cmd" ? ["", ".bat", ".cmd"].map((end) => full(`${words[0]}${end}`)).find((path) => /\.(bat|cmd)$/i.test(path ?? "") && stat(path!)) : undefined;
    const canBeNew = isBehind || report.ran.some((ran) => !DELETE.has(ran.name) && !onlyLooks(ran, "powershell"));
    if (name) report.ran.push({ name, ...(ALIKE.has(name) ? { names: ALIKE.get(name)! } : {}), ...(isUnnamed ? { isUnnamed: true as const } : {}), args: OPENS.test(name) ? opens(args) : told, typed: set ? whole : [name, ...words.slice(1)].join(" "), paths: named.flatMap((arg) => full(arg) ?? []), touches: named.flatMap((arg) => full(arg, true) ?? []), deep: (piped && !PASSES.test(name)) || args.some((arg) => /^\$(_|psitem)\b/i.test(arg)) ? upstream.paths.flatMap((path) => full(path) ?? []) : [], sockets: [], set: [], ...(isSure ? { at } : {}), ...(args.some((arg) => /[$`(]/.test(arg)) ? {} : { exact: true as const }), fed: args.filter((arg) => /\$\(|^\(/.test(arg)), ...(started ? { program: started } : {}), wrote: intos.length > 0, reads: [], stdin: piped ? "pipe" : "none" });
    if (name) self = report.ran.at(-1);
    for (const { to, adds } of intos) lands(to, "redirect", whole, adds ? undefined : true);
    if (piped && isText && TAKES_NAMES.has(name)) report.guessed ??= "";
    // A pattern goes through links, and there can be more of them than anybody looks at (linksIn).
    if (name && !isText) report.listed.push(...named.flatMap((word) => full(word, true) ?? []).filter((path) => /[*?]/.test(path)).map((path) => ({ path: path.replace(/[^\\/]*[*?].*$/, ""), typed: whole })));
    if (piped && !isText && !PASSES.test(name)) for (const path of upstream.paths.flatMap((word) => full(word) ?? [])) report.listed.push({ path, typed: "" });
    // Behind `&&` it runs where the one before went well, and what stands in braces may run or not.
    const isRun = !piped && !/[{}]/.test(text) && (linked === undefined || (linked === "&&" && hasGone));
    hasGone = false;
    // `Remove-Item @options`: what stands in them nobody looks up.
    if (shell === "powershell" && isCmdlet && !LISTS.has(name) && args.some((arg) => /^@\w+$/.test(arg) && !stat(full(arg) ?? ""))) doubt(whole);
    if (isCmdlet && (name === "robocopy" ? args.some((arg) => /^\/l$/i.test(arg)) : shell === "powershell" && isDry(args) && !QUOTED_DRY.test(line))) {
      // It only says what it would do.
    } else if (GO_BACK.has(name)) {
      const back = stack.pop();
      if (back) ({ at, isSure } = back);
      isSure &&= isRun && !args.length;
    } else if (GO.has(name)) {
      const word = goal(args, shell);
      const typed = fill(word ?? "*");
      const next = full(word ?? paths[0] ?? homedir());
      isAstray = next === undefined && !/^\w{2,}:/.test(typed);
      // A pattern, a variable, another drive's own folder, and what is no folder at all, such as `Env:`.
      const isOne = isRun && next !== undefined && !/[*?[\]`$%,()]|^[a-z]:(?![\\/])|^\w{2,}:/i.test(typed);
      const was = { at, isSure };
      if (/^pu/.test(name)) stack.push(was);
      missing = undefined;
      if (next && !canBeNew && farOf(next) === undefined && !stat(next)?.isDirectory()) failed = { at, isSure: isSure && isOne, missing: word ?? paths[0] ?? "~" };
      if (next) at = real(next);
      isSure = isOne && (isSure || /^([a-z]:)?[\\/]/i.test(typed));
      hasGone = isSure && !failed;
      variables.pwd = variables.cd = isAstray ? "$()" : at;
    } else if (DELETE.has(name)) {
      const isPiped = !paths.length && piped;
      // A list out of a file, and a delete of which nobody sees what goes.
      if (!paths.length && (!piped || isText || upstream.paths[0] === "ls-files")) doubt(whole);
      // It goes behind a link as well.
      const isDel = shell === "cmd" && /^(del|erase)$/.test(name);
      const deep = isPiped || name === "rimraf" || isDel || isDeep;
      const sources: Source[] = isPiped ? [upstream] : isDel && isDeep ? paths.map(anywhere).map(({ folder, name: one }) => ({ paths: [folder], ...(one ? { names: [one] } : {}) })) : [{ paths, ...(takes.length ? { names: takes } : {}), isFollowing: isDeep && (takes.length > 0 || spares), isPart: spares }];
      for (const { names, isFollowing, isPart, word } of sources.flatMap((source) => source.paths.map((word) => ({ ...source, word })))) {
        const isByName = !isPiped && !isDel;
        leaves(word, whole, isByName);
        const [ground, path] = [full(word), fill(word)];
        const wipes = (one: string) => (goesWith(one), void report.wiped.push({ path: one, deep, ...(isPiped || isPart ? { some: true as const } : {}), ...(names ? { names } : {}), ...(missing === undefined ? {} : { missing }) }));
        const there = wiped(word, isByName);
        if (there !== undefined) wipes(there);
        for (const folder of isFollowing ? behind(word, whole, !isPart, names) : []) isFree(folder) ? wipes(folder) : (report.gone ??= folder);
        // A star of PowerShell takes names with a dot in front too. What is hidden, such as Git's folder, goes with -Force.
        if (ground !== undefined && shell === "powershell" && /(^|[\\/])\*$/.test(path)) {
          if (args.some((arg) => /^-fo/i.test(arg))) wipes(join(ground, ".*"));
          else if (process.platform === "win32") for (const each of dotted(ground)) wipes(join(ground, each));
        }
      }
    } else if (started && /\.(ps1|bat|cmd)$/i.test(started) && depth < 2) {
      const inside = textOf(started);
      const found = inside === undefined ? undefined : readPlain(inside, /1$/.test(started) ? "powershell" : "cmd", at, root, depth + 1, canBeNew);
      // It can go elsewhere, and this shell with it.
      isSure = false;
      // What can't be followed in a script that was there before is not asked about.
      const mark = markInside(report);
      if (found) add(report, { ...found, ...(found.gone === undefined ? {} : { within: whole }) });
      mark();
    } else if (COPIERS.has(name)) {
      const isRobo = name === "robocopy";
      const [into] = isRobo ? paths.slice(1, 2) : given(/^-destination$/i);
      const from = isRobo ? paths.slice(0, 1) : into === undefined ? (paths.length > 1 ? paths.slice(0, -1) : paths) : paths.filter((path) => path !== into);
      const to = into ?? (paths.length > 1 ? paths.at(-1)! : "");
      const folder = to && full(to);
      if (MOVE.has(name) || (isRobo && args.some((arg) => /^\/move?$/i.test(arg)))) for (const path of from) moves(path, whole, !isRobo, folder || undefined);
      // Without -Force PowerShell moves nothing to a place where something is.
      const isKept = shell === "powershell" && MOVE.has(name) && !args.some((arg) => /^-fo/i.test(arg));
      // What isn't in the other folder goes, behind links too.
      if (folder && isRobo && args.some((arg) => /^\/(mir|purge)$/i.test(arg))) {
        leaves(to, whole);
        for (const each of [real(folder), ...behind(to, whole, true)]) isFree(each) ? report.wiped.push({ path: each, deep: true, some: true }) : (report.gone ??= each);
      }
      // xcopy and robocopy put what is in the folder there, and Copy-Item the folder itself.
      const isContent = isRobo || name === "xcopy";
      if (folder && (isDeep || isRobo || args.some((arg) => /^\/[es]$/i.test(arg)))) {
        for (const word of from) {
          const source = full(word);
          if (source === undefined) continue;
          const into = isContent || /[*?]/.test(fill(word)) ? folder : join(folder, basename(source));
          const there = crossed(source, into);
          if (!there) doubt(whole);
          if (there?.isOver && !isKept) report.wiped.push({ path: real(into), deep: true, over: source });
          for (const link of there?.links ?? []) report.writes.push({ path: link, by: "program", named: false });
        }
      }
      if (isContent && folder && from.every((path) => stat(full(path) ?? "")?.isDirectory())) lands(to, "program", whole);
      else if (folder && (/[\\/]$/.test(to) || stat(folder)?.isDirectory())) {
        for (const word of from) {
          lands(join(to, basename(fill(word).replaceAll("\\", "/")) || "0"), "program", whole, isKept ? undefined : full(word), full(word) ?? "");
          // Of a pattern each file that it finds.
          const pattern = isKept ? undefined : full(word, true);
          for (const path of pattern && /[*?]/.test(pattern) ? matches(pattern, root).paths : []) if (isTooLarge(join(folder, basename(path)))) report.wiped.push({ path: real(join(folder, basename(path))), deep: false, over: path });
        }
      } else if (to) lands(to, "program", whole, isKept ? undefined : (full(from[0] ?? "") ?? true), full(from[0] ?? "") ?? "");
    } else if (MOVE.has(name)) {
      const [to = paths[1]] = given(/^-n\w*$/i);
      for (const path of paths.slice(0, 1)) {
        const dest = to && `${dirname(fill(path))}/${fill(to)}`;
        moves(path, whole, true, dest ? full(dest) : undefined);
        if (dest) lands(dest, "program", whole, undefined, full(path) ?? "");
      }
    } else if (/^(start-process|saps|start)$/.test(name) && depth < 2) {
      const one = startedBy(args.map(fill));
      const beside = one?.folder === undefined ? at : full(one.folder);
      const inside = one && readPlain(one.line, shell, beside ?? at, root, depth + 1, canBeNew);
      if (inside) add(report, { ...inside, ran: inside.ran.map((ran) => (ran.from ? ran : { ...ran, from: report.ran.at(-1)! })) });
      if (inside?.doubt !== undefined || (inside && beside === undefined)) doubt(whole);
    } else if (/^(iex|invoke-expression)$/.test(name) && depth < 2) {
      const typed = piped ? handed : fill(args.filter((arg) => !/^-c\w*$/i.test(arg)).join(" "));
      if (typed === undefined || /^[$`]|\$\(/.test(typed)) {
        self!.isUnnamed = true;
        if (IN_PARTS.test(typed ?? "") || /^[^$].*\$\(/s.test(typed ?? "") || args.some((arg) => inParts.has(/^\$\{?(\w+)\}?$/.exec(arg)?.[1]?.toLowerCase() ?? ""))) doubt(whole);
      } else {
        const inside = readPlain(typed, shell, at, root, depth + 1, canBeNew, aliases);
        const by = self!;
        add(report, { ...inside, ran: inside.ran.map((ran) => (ran.from ? ran : Object.assign(ran, { from: by }))) });
        if (inside.doubt !== undefined) doubt(whole);
      }
    } else if (/^(set-alias|new-alias|sal|nal)$/.test(name)) {
      const plain = args.filter((arg, i) => !arg.startsWith("-") && !/^-(?!f|pas|wh|conf)/i.test(args[i - 1] ?? ""));
      const called = given(/^-n\w*$/i)[0] ?? plain.shift();
      const program = fill(given(/^-v\w*$/i)[0] ?? plain.shift() ?? "");
      if (!called || !program || /[$`(]/.test(called + program)) doubt(whole);
      else aliases.set(called.toLowerCase(), aliases.get(program.toLowerCase()) ?? program);
    } else if (/^(import-alias|ipal)$/.test(name) || (/^(si|set-item|rename-item|ren|rni)$/.test(name) || SETTERS.has(name) || COPIERS.has(name) ? args.some((arg) => /^alias:/i.test(arg)) : /^\$\{?alias:/i.test(words[0] ?? "") && /^\+?=$/.test(words[1] ?? ""))) {
      doubt(whole);
    } else if (SETTERS.has(name)) {
      if (!args.some((arg) => FOLDER.test(arg))) {
        const targets = given(/^-(literalpath|path|filepath)$/i);
        const file = given(/^-name$/i)[0] ?? "";
        const isKept = /^(add-content|ac)$/.test(name) || args.some((arg) => /^-(app|nocl)\w*$/i.test(arg)) || (/^(new-item|ni)$/.test(name) && !args.some((arg) => /^-fo/i.test(arg)));
        const list = targets.length ? targets : /^(clear-content|clc)$/.test(name) ? paths : paths.slice(0, 1);
        for (const folder of list.length ? list : [""]) lands(file ? join(folder || ".", file) : folder, "program", whole, isKept ? undefined : true);
      }
    } else if (name === "git" && args[0] === "config") {
      const [key = "", value] = args.slice(1).filter((arg) => !arg.startsWith("-") && arg !== "set");
      if (value !== undefined && namesProgram(key, value)) report.settings.push({ key, value });
    } else if (/^(sh|bash|cmd|powershell|pwsh|node|python|python3|py|perl|ruby|git|rsync|tar|curl|npm|pnpm|yarn|bun|npx|pnpx|bunx|pip3?|uv|poetry|make|docker|podman|cargo|pytest|ssh|scp|sftp|git-[a-z-]+)$/.test(name)) {
      // The same in every shell, so the whole reader sees to it.
      const same = readBash([name, ...told.map((arg) => `'${arg.replaceAll("'", `'\\''`)}'`)].join(" "), at, root, canBeNew);
      const perhaps = isPerhaps ? { perhaps: true as const } : {};
      const [there, ...others] = same.ran;
      // The same Git command without its options stands for the one that is dropped here, and not for ours, which knows its folder.
      for (const ran of others) if (ran.from === there && ran.name !== name) ran.from = self!;
      add(report, { ...same, ran: others, writes: same.writes.map((each) => ({ ...each, ...perhaps })), touched: same.touched.map((each) => ({ ...each, ...perhaps })) });
      if (same.doubt !== undefined) doubt(same.doubt);
    }
    handed = found.length === 1 && !piped && /\s/.test(found[0]!) ? found[0] : undefined;
    // `forfiles /s /m *.log /c "cmd /c del @path"`
    if (name === "forfiles" && HARMFUL.test(text)) doubt(whole);
    // `Get-ChildItem x | Where-Object ... | Remove-Item`
    if (PASSES.test(name) ? !piped && paths.length : !piped || paths.length) {
      if (LISTS.has(name) && shell === "powershell") {
        // Behind the folder stands what it filters by.
        const [first] = given(/^-(literalpath|path)$/i);
        const [folder = ".", ...filters] = first === undefined ? paths : [first, ...paths.filter((path) => path !== first)];
        const all = folder.split(",").map((word) => (isDeep ? anywhere(word) : { folder: word }));
        const names = [...takes, ...filters.map(fill), ...all.flatMap(({ name: one }) => one ?? [])];
        upstream = { paths: all.map((each) => each.folder), ...(names.length ? { names } : {}), isFollowing: args.some((arg) => /^-fol\w*$/i.test(arg)) || (isDeep && (args.some((arg) => /^-inc\w*$/i.test(arg)) || spares || all.some((each) => each.name))), isPart: spares };
      } else upstream = { paths: LISTS.has(name) && !paths.length ? ["."] : paths, ...(takes.length ? { names: takes } : {}) };
    } else if (/^(select|where|\?)/.test(name)) upstream = { ...upstream, isPart: true };
    if (!PASSES.test(name)) isText = name === "git" ? !args.includes("ls-files") : !GIVES_NAMES.has(name) || paths.some((path) => /^\w{2,}:(?!:)/.test(fill(path)));
    // `select -ExpandProperty Target` prints where links lead.
    else if (/^(select|foreach|%)/.test(name) && !given(/^-(exp|mem)\w*$/i).concat(/^(foreach|%)/.test(name) ? paths : []).every((property) => A_NAME.test(property))) isText = true;
  }
  isDone();
  if ((HIDDEN.test(text) && HARMFUL.test(text)) || (shell === "powershell" && GOES_ITSELF.test(text))) doubt(line);
  // `irm x | iex`, `iex (irm x)`, `& ([scriptblock]::Create((irm x)))`
  if (/\b(iex|invoke-expression)\b|::Create\(/i.test(text) ? FETCHES.test(joined(text)) : /(^|[\s;|({])&\s*[($]/.test(text) && FETCHES.test(text)) report.remote = true;
  return report;
}
withOther((line, shell, cwd, root, isBehind) => readPlain(line, shell, cwd, root, 0, isBehind));
