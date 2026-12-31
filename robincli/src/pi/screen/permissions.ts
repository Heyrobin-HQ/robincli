/** /permissions: every rule that counts in this folder, and what is typed as the next one. */
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { fromHome } from "../../tools/paths.ts";
import { type Effect, forget, keep, type Permit, permits, PERMISSIONS_FILE, readTyped } from "../../tools/permissions.ts";
import { visible } from "../../tools/safety.ts";
import type { Look } from "./look.ts";
import { inTurn, list, type Open, words } from "./picker.ts";
import { oneLine } from "./text.ts";

type Rule = Pick<Permit, "tool" | "pattern">;
type Own = Permit & { where: "here" | "everywhere" };

const EFFECTS: Record<Effect, string> = { allow: "always", ask: "asks", deny: "never" };
/** What a rule is about: what I do, the same behind "before", all of it, and what stands in front of a pattern. A name that is not here is a tool of an MCP server. */
const ABOUT: Record<string, readonly [does: string, doing: string, all: string, to: string]> = {
  "*": ["", "", "anything", ""],
  bash: ["", "", "any command", ""],
  read: ["read", "reading", "any file", ""],
  edit: ["edit", "editing", "any file", ""],
  glob: ["look for", "looking for", "any file", ""],
  grep: ["search", "searching", "any file", "for "],
  webfetch: ["open", "opening", "any page", ""],
  websearch: ["search the web", "searching the web", "", "for "],
  task: ["use", "using", "any helper", ""],
  external_directory: ["go", "going", "outside the project", "to "],
  connect: ["connect", "connecting", "anywhere", "to "],
  send: ["send", "sending", "anywhere", "to "],
};

/** A rule in words: "npm run *", "edit *.lock", "send to github.com". */
export function ruleWords({ tool, pattern }: Rule, isBehindBefore = false): string {
  const [does, doing, all, to] = ABOUT[tool] ?? [tool, tool, "", ""];
  // Every page of a host is said as the host.
  const what = tool === "webfetch" ? pattern.replace(/^https:\/\//, "").replace(/^([^/]+)\/\*$/, "$1") : pattern;
  return oneLine(visible(`${isBehindBefore ? doing : does} ${pattern === "*" ? all : to + what}`));
}

const isOwn = (permit: Permit): permit is Own => typeof permit.where === "string";
/** One short word, since it stands beside the rule. The sheet behind the rule names the file. */
const placeOf = ({ where }: Permit): string => (where === "here" ? "here" : where === "everywhere" ? "" : where.of === "Claude Code" || where.of === "OpenCode" ? where.of : "project");
const isSame = (a: Permit, b: Permit): boolean => a.tool === b.tool && a.pattern === b.pattern && JSON.stringify(a.where) === JSON.stringify(b.where);

export const openPermissions = (ui: ExtensionUIContext, look: Look, cwd: string, wanted: string): Promise<void> => inTurn(ui, look, (open) => goThrough(open, look, cwd, wanted));

async function goThrough(open: Open, look: Look, cwd: string, wanted: string): Promise<void> {
  let query = wanted;
  /** The rule that was opened or made last, and its place, which the next one takes when it is forgotten. */
  let last: Permit | undefined;
  let place = 0;
  for (;;) {
    const all = permits(cwd);
    const rules = [...all.filter(({ where }) => where === "here"), ...all.filter(({ where }) => where === "everywhere"), ...all.filter((permit) => !isOwn(permit))];
    const places = Math.max(0, ...rules.map((permit) => placeOf(permit).length));
    const at = rules.findIndex((permit) => last && isSame(permit, last));
    const picked = await open(
      list<Permit>(look, {
        title: "Permissions",
        beside: ["…/permissions.json", PERMISSIONS_FILE],
        search: ["Type a rule", "Type a rule, such as git push *"],
        typed: (text) => made(text).filter(({ value }) => !all.some((known) => isSame(known, value) && known.effect === value.effect)),
        empty: "No rules yet",
        choices: rules.map((permit) => ({ value: permit, label: ruleWords(permit), says: EFFECTS[permit.effect].padEnd(6), hint: placeOf(permit).padEnd(places), also: `${permit.tool} ${permit.pattern}`.toLowerCase() })),
        query,
        selected: at < 0 ? place : at,
      }),
    );
    query = "";
    if (!picked) return;
    last = picked;
    place = Math.max(0, rules.indexOf(picked));
    const isWritten = isOwn(picked) ? (rules.includes(picked) ? await change(open, look, cwd, picked) : keep(cwd, picked)) : await tell(open, look, picked);
    if (!isWritten) look.say(`I can't write ${PERMISSIONS_FILE}.`, "careful");
  }
}

/** What was typed, as three rules. Tightening holds everywhere and loosening here, and Enter takes the first one, which only asks more. */
function made(text: string): { value: Own; label: string; end: string }[] {
  const rule = readTyped(text);
  if (!rule) return [];
  return [
    { value: { ...rule, effect: "ask", where: "everywhere" }, label: `Ask before ${ruleWords(rule, true)}`, end: "everywhere" },
    { value: { ...rule, effect: "deny", where: "everywhere" }, label: `Never ${ruleWords(rule)}`, end: "everywhere" },
    { value: { ...rule, effect: "allow", where: "here" }, label: `Always ${ruleWords(rule)}`, end: "here" },
  ];
}

/** False when it could not be written. */
async function change(open: Open, look: Look, cwd: string, rule: Own): Promise<boolean> {
  const to = await open(
    list<Effect | "forget">(look, {
      title: ruleWords(rule),
      beside: rule.where,
      choices: [
        { value: "allow", label: "Always", current: rule.effect === "allow" },
        { value: "ask", label: "Ask first", current: rule.effect === "ask" },
        { value: "deny", label: "Never", current: rule.effect === "deny" },
        { value: "forget", label: "Forget" },
      ],
    }),
  );
  if (to === "forget") return forget(cwd, rule);
  return !to || to === rule.effect || keep(cwd, { ...rule, effect: to });
}

/** Another program's file, or the one of everybody who works on the project, is changed there. */
async function tell(open: Open, look: Look, rule: Permit): Promise<true> {
  const file = isOwn(rule) ? PERMISSIONS_FILE : fromHome((rule.where as { file: string }).file);
  await open(words(look, ruleWords(rule), EFFECTS[rule.effect], () => [look.paint.fg("soft", `Stands in ${file}. Change it there.`, "sheet")]));
  return true;
}
