/** Puts every tool call past safety.ts before it runs, and asks the person where only they can decide. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Always } from "../tools/always.ts";
import { arrived, type Brought, isTyped, newlyBrought, recall } from "../tools/brought.ts";
import { visible } from "../tools/claude.ts";
import { readAnew, type Shell, shellOf } from "../tools/commands.ts";
import { fromHome, within } from "../tools/paths.ts";
import { difference, keep, opensUp, ownFile, PERMISSIONS_FILE, type Trouble } from "../tools/permissions.ts";
import { keyOf, written } from "../tools/places.ts";
import { namedIn } from "../tools/private.ts";
import { answer as answerRules, isWatching, lookAgain, waiting, watch } from "../tools/rule-files.ts";
import type { PersonalRules } from "../tools/rules.ts";
import { AFTER, type Mode, PLAN, settle } from "../tools/safety.ts";
import { Secrets } from "../tools/secrets.ts";
import { plain } from "../tools/shell.ts";
import { filled, folderOf } from "../tools/trust.ts";
import { isBrought } from "../tools/web.ts";
import { ask } from "./ask.ts";
import type { Folder } from "./folder.ts";
import { heard, typed } from "./heard.ts";

/** What the model reads when the person said no. */
export const SAID_NO = "Not run: the user said no. Do not try another way. Say what you wanted to do.";

/** The same when the person wrote a sentence instead of answering. It follows as their next message. */
export const SAID_INSTEAD = "Not run: the user said no and wrote what to do instead. Do what their next message says.";

/** After a no to one call the rest of the same answer waits as well, because it was planned to come behind that one. What has a question of its own is asked. */
const SAID_NO_BEFORE = "Not run: the user said no to the call before this one. Send it again if it is still needed without that one.";

/** Our tools that only look. */
const LOOKS = ["read", "grep", "find", "ls", "websearch", "webfetch", "helper", "bg_status"];
/** Those, and the ones whose every call safety.ts looks into. In Plan mode a tool of anybody else's runs only when it says of itself that it reads. */
const IN_PLAN = new Set([...LOOKS, "codemode", "tool_search", "edit", "write", "apply_patch", "bash", "powershell", "bg_run"]);

/** What the chat keeps of the folders that came from the internet, so that it still knows them when it is opened again. */
const BROUGHT = "robin-brought";
/** And of the private places the person has named: a chat that is opened again still has their words in it. */
const NAMED = "robin-named";

/** Keeps what the button said, for this project. False when it couldn't be written: then the yes is for this once. */
export function keepAll(rules: Pick<PersonalRules, "refresh">, { keep: all, note }: Always, ctx: ExtensionContext): boolean {
  const isKept = all.every((rule) => keep(ctx.cwd, { ...rule, effect: "allow", where: "here" }));
  rules.refresh(ctx.cwd);
  ctx.ui.notify(isKept ? note : `I couldn't write ${PERMISSIONS_FILE}, so this yes is for this once.`, isKept ? "info" : "warning");
  return isKept;
}

/** So many rules stand in the question whether new ones count. */
const MOST_LINES = 12;

/** What is said about a file of rules that can't be followed as it stands. */
function wrong({ file, line, isHeld, is }: Trouble): string {
  if (is) return `Line ${line} of ${visible(fromHome(file))} ${ODD[is]}`;
  if (line !== undefined) return `Line ${line} of ${visible(fromHome(file))} says neither allow, ask nor deny, so I ask.`;
  const does = isHeld ? "go by what they said before" : file === ownFile() ? "ask before I change anything" : "can't follow them";
  return `Your rules in ${file} are not valid JSON, so I ${does}.`;
}
const ODD = {
  name: "names no tool that I know.",
  empty: "has a rule with nothing in it, so it fits nothing.",
  projects: "has projects as a list. Write each one as a name with its rules behind it.",
  twice: "has a name that stands there twice. Only the last one counts.",
  claude: "is written as in Claude Code. Here it is \"bash\": { \"rm *\": \"deny\" }.",
};

/** `mode`: how much the person lets the agent do right now. `open`: the places outside the project or in .git that they said yes to in this chat. `isOwn`: whether a command of this chat made a file. */
export const guard = (rules: PersonalRules, mode: () => Mode, open: Set<string>, folder: Folder, isOwn: (path: string) => Promise<boolean>, backgroundShell: Shell = "bash", keys = new Secrets(), onUnasked?: (callId: string) => void) => (pi: ExtensionAPI) => {
  const announced = new Set<string>();
  const told = new Set<string>();
  // Inspect whole lines before shortening them. The value and its name may cross the cut.
  const safe = (text: string) => keys.told(keys.hide(plain(text)), "");
  const sayOnce = (message: string) => {
    const text = safe(message);
    if (!told.has(text)) process.stderr.write(`${text}\n`);
    told.add(text);
  };
  /** Places that are open for one call, by its number. For every other one they are closed. */
  const lent = new Map<string, string[]>();
  const giveBack = (call: string) => {
    for (const key of lent.get(call) ?? []) open.delete(key);
    lent.delete(call);
  };
  /** The calls that run, each with what the person said yes to for it. */
  const running = new Map<string, ReadonlySet<string>>();
  /** One call has ended, or without a name all of them. */
  const ended = async (call: string | undefined, ctx: ExtensionContext) => {
    if (call !== undefined && !running.has(call)) return;
    await checkRules(ctx);
    call === undefined ? running.clear() : running.delete(call);
  };
  /** Looks at the files with rules. Changes that open something while this window works wait for a word of the person. */
  const checkRules = async (ctx: ExtensionContext) => {
    if (isWatching()) lookAgain(ctx.cwd, (file) => [...running.values()].some((said) => said.has(keyOf(file))), (kind, before, after) => opensUp(kind, before, after, ctx.cwd));
    for (const { kind, before, after } of waiting(ctx.cwd)) {
      const file = visible(fromHome(kind.file));
      if (!ctx.hasUI) {
        sayOnce(`The rules in ${file} changed while I was working, and nobody was here to say whether they count. The earlier ones hold.`);
        continue;
      }
      const all = difference(kind, before, after, ctx.cwd);
      const more = all.length - MOST_LINES;
      const choice = await ask(ctx, { title: `The rules in ${file} changed while I was working. Shall the new ones count?`, detail: { text: [...all.slice(0, MOST_LINES), ...(more > 0 ? [`and ${more} more`] : [])].join("\n"), shell: false }, choices: [{ id: "no", label: "Keep the earlier ones" }, { id: "yes", label: "Use the new ones" }], blocks: true });
      answerRules(kind, choice === "yes");
    }
    return rules.refresh(ctx.cwd);
  };
  // What runs a command for the person, such as a slash command, holds to the same (claude.ts).
  rules.mode = mode;
  // Why nothing more of this answer runs: the person said no, and the model hasn't read it yet.
  let held: string | undefined;
  // A command of this answer may have started something that still writes what the next one runs.
  let hasCommand = false;
  pi.on("turn_start", async (_event, ctx) => {
    [held, hasCommand] = [undefined, false];
    for (const call of [...lent.keys()]) giveBack(call);
    if (running.size) await ended(undefined, ctx);
    else if (isWatching()) await checkRules(ctx);
  });
  pi.on("session_start", (_event, ctx) => {
    open.clear();
    for (const entry of ctx.sessionManager.getEntries()) if (entry.type === "custom" && entry.customType === NAMED) for (const key of entry.data as string[]) open.add(key);
    rules.isBrought = (address) => isBrought(address, heard(ctx), typed);
    rules.isTyped = (whose) => isTyped(whose, typed);
    recall(ctx.sessionManager.getEntries().flatMap((entry) => (entry.type === "custom" && entry.customType === BROUGHT ? (entry.data as Brought[]) : [])));
    const fetched = new Set<string>();
    rules.fetched = (addresses) => {
      for (const { whole } of addresses) fetched.add(whole);
      return addresses.length && fetched.size;
    };
  });
  // What the person typed, before a slash command is replaced by the text of its file. For a private place they name, they are asked.
  pi.on("input", ({ text, source }, ctx) => {
    const named = source === "extension" ? [] : namedIn(text, ctx.cwd).filter((key) => !open.has(key));
    for (const key of named) open.add(key);
    if (named.length) pi.appendEntry(NAMED, named);
    return { action: "continue" };
  });
  pi.on("before_agent_start", async (_event, ctx) => {
    const now = (await checkRules(ctx)).map(wrong).map(safe);
    for (const text of now.filter((each) => !announced.has(each))) ctx.hasUI ? ctx.ui.notify(text, "warning") : process.stderr.write(`${text}\n`);
    // What was mended and breaks again is said again.
    announced.clear();
    for (const text of now) announced.add(text);
  });
  // What a command unpacked is there now. In the background it can take longer.
  pi.on("tool_result", async ({ toolCallId, toolName, input, content }, ctx) => {
    readAnew();
    await ended(toolCallId, ctx);
    giveBack(toolCallId);
    if (toolName === "grep") {
      const folder = written(String((input as { path?: unknown }).path ?? "."), ctx.cwd);
      return { content: content.map((part) => (part.type === "text" ? { ...part, text: rules.withoutClosed(part.text, folder, ctx.cwd) } : part)) };
    }
    if (!shellOf(toolName, backgroundShell)) return undefined;
    arrived(undefined, toolName !== "bg_run");
    const news = newlyBrought();
    if (news.length) pi.appendEntry(BROUGHT, news);
    if (news.some(({ path, of }) => of && within(path, folderOf(ctx.cwd)))) filled(ctx.cwd);
    return undefined;
  });
  pi.on("tool_call", async (event, ctx) => {
    const looks = LOOKS.includes(event.toolName);
    if (held === SAID_INSTEAD) return { block: true, reason: held };
    let isAgreed = false;
    // A yes leaves the rest of the call to be judged, such as a push behind it. `said`: what holds for this call alone.
    const said = new Set<string>(hasCommand ? [AFTER] : []);
    if (isWatching()) await checkRules(ctx);
    hasCommand ||= shellOf(event.toolName, backgroundShell) !== undefined;
    for (;;) {
      if (mode() === "plan" && !IN_PLAN.has(event.toolName) && pi.getAllTools().find(({ name }) => name === event.toolName)?.annotations?.readOnlyHint !== true) return { block: true, reason: `Not run: ${PLAN}` };
      const judge = () => {
        const others = new Set([...lent.values()].flat());
        return settle(rules, event.toolName, event.input as Record<string, unknown>, ctx.cwd, mode(), new Set([...[...open].filter((key) => !others.has(key)), ...said]), { isOwn, backgroundShell });
      };
      const judgment = await judge();
      if (!judgment) {
        if (held && !looks && !isAgreed) return { block: true, reason: held };
        watch(ctx.cwd);
        running.set(event.toolCallId, new Set([...said, ...(lent.get(event.toolCallId) ?? [])]));
        return undefined;
      }
      if (judgment.kind === "refuse") return { block: true, reason: safe(judgment.reason) };
      const { title, detail, yes, opens, once, alone, about, always, lends } = judgment;
      if (!ctx.hasUI) {
        onUnasked?.(event.toolCallId);
        const masked = safe(detail);
        sayOnce(alone?.tell ?? `I didn't run this, because nobody was here to say yes: ${masked.trim().split("\n", 1)[0]!.slice(0, 200)}`);
        return { block: true, reason: safe(alone?.why ?? `Not run: this needs a person's yes, and nobody is here to give it. ${title} ${masked}\nDo not try another way. Tell the user what to run.`) };
      }
      const shell = "command" in event.input;
      const known = { id: "known", label: "I know this folder" } as const;
      const choices = about ? ([{ id: "yes", label: yes }, ...(about === "folder" ? [known] : []), { id: "no", label: about === "change" ? "Don't" : "No" }] as const) : ([{ id: "no", label: "Don't" }, { id: "yes", label: yes }, ...(always ? [{ id: "always", label: always.label } as const] : [])] as const);
      const isSame = (now: Awaited<ReturnType<typeof judge>>) => now?.kind === "ask" && now.title === title;
      const answer = await ask(ctx, { title, detail: { text: detail, shell }, callId: event.toolCallId, choices, blocks: true, instead: "instead", given: async () => (isSame(await judge()) ? undefined : "again") });
      if (answer === "again") continue;
      if (answer === "known") {
        folder.isKnown(ctx);
        continue;
      }
      if (answer === "instead") held = SAID_INSTEAD;
      else if (answer !== "yes" && answer !== "always" && !looks) held = SAID_NO_BEFORE;
      if (answer !== "yes" && answer !== "always") return { block: true, reason: answer === "instead" ? SAID_INSTEAD : SAID_NO };
      isAgreed = true;
      if (answer === "always" && keepAll(rules, always!, ctx)) continue;
      if (lends) {
        lent.set(event.toolCallId, [...(lent.get(event.toolCallId) ?? []), ...lends]);
        for (const key of lends) open.add(key);
      }
      for (const key of opens ?? []) open.add(key);
      for (const key of once ?? []) said.add(key);
    }
  });
};
