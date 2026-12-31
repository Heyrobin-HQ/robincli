import { CALLED } from "../../called.ts";

/** The command list: ours, in the order it shows, with the names other agents use for the same thing. */
export type Command = "model" | "effort" | "new" | "undo" | "redo" | "diff" | "review" | "jobs" | "btw" | "resume" | "fork" | "compact" | "copy" | "usage" | "permissions" | "mcp" | "theme" | "robin" | "trust" | "close" | "exit";

export const COMMANDS: Record<Command, { words: string; also: readonly string[] }> = {
  model: { words: "Switch model", also: ["models"] },
  effort: { words: "Thinking effort", also: ["thinking"] },
  new: { words: "New chat", also: ["clear"] },
  resume: { words: "Open a past chat", also: ["sessions", "continue"] },
  fork: { words: "Go on from an earlier message", also: [] },
  undo: { words: "Undo the last message's changes", also: [] },
  redo: { words: "Bring back what /undo took away", also: [] },
  diff: { words: "See what changed", also: [] },
  review: { words: "Review changes", also: [] },
  jobs: { words: "Running commands and helpers", also: ["bg", "tasks"] },
  btw: { words: "Ask a side question", also: [] },
  compact: { words: "Shorten this chat", also: ["summarize"] },
  copy: { words: "Copy the last answer", also: [] },
  usage: { words: "Credit and plan", also: ["cost", "status"] },
  permissions: { words: "What I may do", also: ["rules", "allowed-tools"] },
  mcp: { words: "MCP servers", also: ["mcps"] },
  theme: { words: "Ember or Dusk", also: ["themes", "look"] },
  robin: { words: "Show or hide Robin", also: ["bird"] },
  trust: { words: "Trust this folder", also: [] },
  close: { words: "Close this chat", also: [] },
  exit: { words: "Quit", also: ["quit", "q"] },
};
/** Names people bring from other agents and that there is nothing behind here: one true sentence each, and the way on. */
export const ELSEWHERE: Record<string, string> = {
  init: "I read AGENTS.md and CLAUDE.md. If this folder has none, tell me to write one.",
  login: `To sign in again, leave and run ${CALLED} login.`,
  logout: `To sign out, leave and run ${CALLED} logout.`,
  config: "/model, /effort, /permissions and /theme are what you can change.",
  settings: "/model, /effort, /permissions and /theme are what you can change.",
  doctor: `Leave and run ${CALLED} doctor to check your setup.`,
  memory: "I read AGENTS.md and CLAUDE.md. Tell me what to write there.",
  agents: "Tell me to use one. Those of your Claude Code agents that only read can help me.",
  hooks: "Claude Code hooks do not run here.",
  plugins: "The plugins you have in Claude Code come along by themselves.",
};
/** How words that begin with a sign of ours get to the model. */
export const IN_FRONT = "Write a word in front of it to send it to me.";
/** The name in a line that is a command. Code that begins with a comment has none, and neither has a path. */
export function nameIn(line: string, known?: () => readonly { name: string }[]): string | undefined {
  const name = /^\s*\/([\p{L}\p{N}_:.-]+(?:\/[\p{L}\p{N}_:.-]+)*)(?=\s|$)/u.exec(line)?.[1];
  if (!name?.includes("/")) return name;
  // OpenCode uses a slash between folders. Claude Code uses a colon. Leave an ordinary path alone.
  const commands = known?.();
  return [name, name.replaceAll("/", ":")].find((key) =>
    commands?.some((entry) => entry.name === key || entry.name === `project:${key}` || entry.name === `skill:${key}`),
  );
}
/** What Pi's window answers to, before anybody else is asked. */
const PIS = new Set("settings scoped-models thinking tree export import share bug name session changelog hotkeys clone login logout reload debug arminsayshi dementedelves radius quit".split(" "));
/** What Pi, our screen and robin's own command line answer to. */
const TAKEN = new Set([...PIS, ..."plan rename update private keys apps setup verify config doctor init help version".split(" ")]);
const names = Object.keys(COMMANDS) as Command[];

export const commandWords = (name: Command, known: boolean): string =>
  name === "trust" && known ? "Stop trusting this folder" : COMMANDS[name].words;
/** Those that something behind them belongs to. Words behind another one were a message that begins with its name. */
export const TAKES_WORDS: ReadonlySet<Command> = new Set(["model", "effort", "resume", "diff", "review", "jobs", "btw", "compact", "copy", "permissions", "mcp"]);

/** The second name of a person's own command that is called like one of Pi's. Under the first one Pi's would run, and /share would send the chat away. */
export const secondName = (name: string): string | undefined => (PIS.has(name) ? `own:${name}` : undefined);

/** The name Pi is given for a person's own command or skill, or undefined when there is none. Only the first names of ours are ours alone. */
export function ownCommand(known: readonly { name: string }[], name: string): string | undefined {
  if (Object.hasOwn(COMMANDS, name) || name.startsWith("robin-")) return undefined;
  const has = (other: string) => known.some((command) => command.name === other);
  if (has(name)) return secondName(name) ?? name;
  return !has(`skill:${name}`) ? undefined : PIS.has(name) ? `skill:${name}` : name;
}

export function commandFor(name: string): Command | undefined {
  return names.find((command) => command === name || COMMANDS[command].also.includes(name));
}

/** A name that nothing a project brings may answer to. */
export const isOurs = (name: string): boolean => commandFor(name) !== undefined || TAKEN.has(name) || /^robin/.test(name);

/** A line that is the name of one of our commands and nothing else. */
export const isBareName = (line: string): boolean => {
  if (/[\r\n]/.test(line)) return false;
  const name = nameIn(line);
  return name !== undefined && isOurs(name) && line.trim() === `/${name}`;
};

/** What was typed first, then what begins with it, then what has another name that does. Enter takes the first one. */
export const byName = (typed: string) => (a: { value: string }, b: { value: string }): number => {
  const rank = ({ value }: { value: string }) => (value === typed ? 0 : value.replace(/^project:/, "").startsWith(typed) ? 1 : 2);
  return rank(a) - rank(b);
};

export function matchesCommand(query: string, ...words: string[]): boolean {
  return words.some((word) => word.toLowerCase().includes(query.toLowerCase()));
}

/** /trust shows from its first letter on. A quiet list has only our everyday commands. */
export function commandsLike(typed: string, known = false, several = false): Command[] {
  const shown = several ? names : names.filter((command) => command !== "close");
  if (typed === "") return shown.filter((command) => command !== "trust");
  return shown.filter((command) => matchesCommand(typed, command, commandWords(command, known), ...COMMANDS[command].also));
}

type Named = { value: string; label: string; also?: string };
/** A private or a newest route of a model is still its maker's. Phala runs models of many makers and names none of them. */
const makerOf = (id: string) => id.replace(/^~/, "").replace(/^(near:|phala:(phala\/)?)/, "").split("/")[0];

/**
 * The model a person means by `word`: the one that is called so, else the first in the order of the list whose name fits
 * it best. A whole word of a name fits better than the start of one. Nothing when none fits, or when several makers fit it
 * equally well.
 */
export function meantModel<T extends Named>(choices: readonly T[], word: string): T | undefined {
  // Its whole name, with or without the maker, before any part of one.
  const called = choices.find(({ label, value }) => label.toLowerCase() === word || value.slice(value.indexOf("/") + 1) === word);
  if (called) return called;
  const words = word.split(/\s+/).filter(Boolean);
  const fit = (name: string, one: string) => {
    const parts = name.toLowerCase().split(/[\s-]+/);
    return parts.includes(one) ? 2 : parts.some((part) => part.startsWith(one)) ? 1 : name.toLowerCase().includes(one) ? 0 : -1;
  };
  for (const name of [(choice: T) => choice.label, (choice: T) => choice.also ?? ""]) {
    const scored = choices.map((choice) => ({ choice, score: Math.min(...words.map((one) => fit(name(choice), one))) })).filter(({ score }) => score >= 0);
    if (!scored.length) continue;
    const best = Math.max(...scored.map(({ score }) => score));
    const top = scored.filter(({ score }) => score === best);
    return new Set(top.map(({ choice }) => makerOf(choice.value))).size === 1 ? top[0]!.choice : undefined;
  }
  return undefined;
}
