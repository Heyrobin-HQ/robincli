/** Keep the person's words and the expansion together through waiting, interruption, reopening and forking.
 * Only the words go on screen. Only the expansion goes to the model. */
const START = "<robin-command>";
const END = "</robin-command>\n";

export function invocation(words: string, body: string): string {
  return START + words.trim().replaceAll("&", "&amp;").replaceAll("<", "&lt;") + END + body;
}

export function commandIn(value: string): { words: string; body: string } | undefined {
  if (!value.startsWith(START + "/")) return;
  const at = value.indexOf(END, START.length);
  if (at < 0) return;
  const words = value.slice(START.length, at).replaceAll("&lt;", "<").replaceAll("&amp;", "&");
  return { words, body: value.slice(at + END.length) };
}

export function bodyOf(text: string): string {
  return commandIn(text)?.body ?? text;
}

export function asSaid(message: string): string {
  const command = commandIn(message);
  if (command) return command.words;
  // Skills written by earlier versions.
  const [, skill, words = ""] = /^<skill name="([^"]+)"[^>]*>\n[\s\S]*?\n<\/skill>([\s\S]*)$/.exec(message) ?? [];
  return skill ? `/${skill} ${words.trim()}`.trim() : message;
}
