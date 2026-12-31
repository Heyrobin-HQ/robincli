/**
 * What a rule of the person's answers in a command line. A rule for a command answers for what it names itself: read as a
 * command, it would bring up the same question. `git push --force *` says yes to a forced push, and `git push *` does not.
 */
import { carriesKey } from "./carries.ts";
import { type Ran, type Report, type Shell, look, losses } from "./commands.ts";
import { asCommand, changesNames } from "./covers.ts";
import { namedBy, namedHosts } from "./hosts.ts";
import { NO_RULE } from "./loss.ts";
import { sentTo } from "./reach.ts";
import { meansWhatItSays } from "./reads.ts";
import type { PersonalRules } from "./rules.ts";

export type Line = { command: string; found: Report; shell: Shell; at: string; cwd: string; root: string };

/** Whether the line can be read to its end, and every name in it is still what it was. What can't is allowed by nobody. */
const isClear = ({ found: { doubt, unread, ran }, command, shell }: Line) => doubt === undefined && unread === undefined && !ran.some(changesNames) && meansWhatItSays(command, shell);

/** Whether the person said yes to everything in this line that can't be taken back. `counts`: only to losses of this kind. */
export function maysLose(rules: PersonalRules, line: Line, counts: (kind: string) => boolean = () => true): boolean {
  const { command, shell, at, cwd, root } = line;
  const all = isClear(line) ? losses(command, shell, at, root).filter(({ kind }) => counts(kind)) : [];
  return all.length > 0 && all.every(({ kind, by }) => {
    // What is published is seen by others.
    if (kind !== "deletes" && carriesKey(command, line.found, root, shell)) return false;
    const pattern = by && kind !== NO_RULE ? rules.allows?.(by, shell, cwd) : undefined;
    return pattern !== undefined && losses(asCommand(pattern), shell, at, root).some((each) => each.kind === kind && each.by && !each.by.isInside);
  });
}

/** Whether the person allowed that the line connects to this computer or sends something there, by a rule for it or by one for the command that has its name in it. With a key in the line it is asked about all the same. */
export function mayGo(rules: PersonalRules, kind: "connect" | "send", host: string, line: Line): boolean {
  const { command, found, shell, at, cwd, root } = line;
  const isLet = rules.lets?.(kind, host, cwd) ?? false;
  if ((!isLet && (!host || !isClear(line) || !rules.allows)) || carriesKey(command, found, root, shell)) return false;
  if (isLet) return true;
  const isIt = (each: { host: string }) => each.host === host;
  // Notes about Git's remotes are only taken for lines that run.
  const senders = sentTo(found, root, new Map()).filter(isIt).map(({ by }) => by);
  const by: (Ran | undefined)[] = kind === "send" ? senders : [...senders, ...found.ran.filter((ran) => !ran.isTheirs && namedBy(ran).some(isIt))];
  return by.length > 0 && by.every((ran) => {
    const pattern = ran && rules.allows(ran, shell, cwd);
    if (pattern === undefined) return false;
    const read = look(asCommand(pattern), at, root, shell);
    return sentTo(read, root, new Map()).some(isIt) || (kind === "connect" && namedHosts(read).some(isIt));
  });
}
