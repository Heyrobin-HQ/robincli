/** What RobinCLI tells the program around it: a terminal, or one that watches several agents, such as Herdr or Tern. */

const ESC = "\u001b";
const BELL = "\u0007";

/** Terminals that show the state of an agent. On Windows they are not asked, because Windows answers in their place. */
const SHOW_STATE = /^(herdr|tern|rex)$/i;
export const showsState = (env: NodeJS.ProcessEnv): boolean => env.HERDR_ENV === "1" || SHOW_STATE.test(env.TERM_PROGRAM ?? "");

/**
 * One notice, in the way this terminal knows, or undefined when it knows none. Never a bell, and never with a word from
 * the chat: it shows on a locked screen too.
 */
export function notice(words: string, env: NodeJS.ProcessEnv): string | undefined {
  const line = `RobinCLI: ${words.replace(/\p{Cc}/gu, " ")}`;
  if (env.KITTY_WINDOW_ID || env.TERM === "xterm-kitty") return `${ESC}]99;;${line}${ESC}\\`;
  if (/^(ghostty|iterm\.app|wezterm|tern)$/i.test(env.TERM_PROGRAM ?? "")) return `${ESC}]9;${line}${BELL}`;
  return undefined;
}

/** The title of the window: the chat first, because a tab shows only its beginning. */
export function windowTitle(chat: string | undefined): string {
  const name = (chat ?? "").slice(0, 2000).replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  // Counted in letters as a person sees them, so that none is cut in half.
  const letters = Array.from(new Intl.Segmenter().segment(name), ({ segment }) => segment);
  return name ? `${letters.length > 40 ? `${letters.slice(0, 39).join("").trimEnd()}…` : name} · RobinCLI` : "RobinCLI";
}

/** Keeps the title the window had, and gives it back. */
export const KEEP_TITLE = `${ESC}[22;0t`;
export const GIVE_TITLE_BACK = `${ESC}[23;0t`;
