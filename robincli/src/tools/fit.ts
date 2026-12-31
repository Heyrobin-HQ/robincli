/**
 * Lands an edit that Pi would refuse although its place is certain: lines that differ only in the space at their edges
 * get the file's own indentation, and typed quotes or dashes find the file's curly ones. It needs exactly one place, or
 * the edit stays as it was and Pi refuses it.
 *
 * Ours, because no other matcher does both. Of 50 real edits that failed on the public board it landed 16, none in a
 * wrong place. Pi, oppi and OpenCode 2 landed none, Qwen Code 6. Codex landed 16 with the model's wrong indentation, and
 * OpenCode 1 also wrote in 8 places where it should have refused.
 */
export type Change = { oldText: string; newText: string };

const QUOTES: Record<string, string> = { "‘": "'", "’": "'", "‚": "'", "‛": "'", "“": '"', "”": '"', "„": '"', "‟": '"' };
/** One character for one character, so a place in the plain text is the same place in the file. */
const plain = (text: string) => text.replace(/[‘’‚‛“”„‟]/g, (mark) => QUOTES[mark]!).replace(/[‐-―−]/g, "-").replace(/[\u00a0\u2002-\u200a\u202f\u205f\u3000]/g, " ");
const indent = (line: string) => /^[ \t]*/.exec(line)![0];
const linesOf = (text: string) => text.replace(/\n$/, "").split("\n");

/** `source` has plain line ends. */
export function fit(source: string, change: Change): Change {
  const { oldText, newText } = change;
  if (!oldText.trim() || source.includes(oldText)) return change;
  const [whole, typed] = [plain(source), plain(oldText)];
  const at = whole.indexOf(typed);
  if (at >= 0) return whole.includes(typed, at + 1) ? change : { oldText: source.slice(at, at + oldText.length), newText };

  const want = linesOf(typed).map((line) => line.trim());
  // One short line such as "}" fits anywhere.
  if (want.join("").length < 8) return change;
  const have = source.split("\n");
  const trimmed = whole.split("\n").map((line) => line.trim());
  const places = trimmed.flatMap((_, i) => (want.every((line, j) => trimmed[i + j] === line) ? [i] : []));
  if (places.length !== 1) return change;
  const next = places[0]! + want.length;
  const lines = have.slice(places[0], next);
  // The line end goes along when the model gave it, or when nothing is left of the lines.
  const end = (oldText.endsWith("\n") || !newText) && next < have.length ? "\n" : "";
  return { oldText: lines.join("\n") + end, newText: newText && dress(linesOf(oldText), lines, linesOf(newText)).join("\n") + end };
}

/**
 * Changes of which some are meant for every place. Pi takes no text that is there twice and no two edits that cross, so they
 * become one edit, from the first place of all to the last. As they were sent when one has no place, one of the others has
 * two, or two meet: Pi says what is wrong with those.
 */
export function everywhere(source: string, changes: (Change & { isAll: boolean })[]): Change[] {
  const sent = changes.map(({ oldText, newText }) => ({ oldText: oldText.replace(/\r\n?/g, "\n"), newText: newText.replace(/\r\n?/g, "\n") }));
  const places = sent.map(({ oldText, newText }) => {
    const found: { from: number; to: number; newText: string }[] = [];
    for (let at = oldText ? source.indexOf(oldText) : -1; at >= 0; at = source.indexOf(oldText, at + oldText.length)) found.push({ from: at, to: at + oldText.length, newText });
    return found;
  });
  const all = places.flat().sort((a, b) => a.from - b.from);
  const isClear = places.every((found, i) => found.length === 1 || (found.length > 1 && changes[i]!.isAll)) && all.every(({ from }, i) => !i || all[i - 1]!.to <= from);
  if (!isClear) return sent;
  const text = all.map(({ from, newText }, i) => (i ? source.slice(all[i - 1]!.to, from) : "") + newText).join("");
  return [{ oldText: source.slice(all[0]!.from, all.at(-1)!.to), newText: text }];
}

/** Each new line takes the indentation the file gives to lines that the model indented the same way. */
function dress(want: string[], lines: string[], fresh: string[]): string[] {
  const known = new Map<string, string>();
  want.forEach((line, i) => line.trim() && !known.has(indent(line)) && known.set(indent(line), indent(lines[i]!)));
  const [base, own] = known.entries().next().value!;
  /** One level of indentation, as far as the lines show it. */
  const step = (list: string[]) => {
    const widths = [...new Set(list.filter((line) => line.trim()).map(indent))].sort((a, b) => a.length - b.length);
    const wider = widths.findIndex((width, i) => i > 0 && width.startsWith(widths[i - 1]!));
    return wider < 0 ? undefined : widths[wider]!.slice(widths[wider - 1]!.length);
  };
  const theirs = step([...want, ...fresh]) ?? "    ";
  const ours = step(lines) ?? (own.includes("\t") ? "\t" : theirs);
  return fresh.map((line) => {
    if (!line.trim()) return "";
    const has = indent(line);
    const rest = line.slice(has.length);
    if (known.has(has)) return known.get(has)! + rest;
    if (has.startsWith(base)) return own + has.slice(base.length).split(theirs).join(ours) + rest;
    return own.slice(0, Math.max(0, own.length - ours.length * Math.ceil((base.length - has.length) / theirs.length))) + rest;
  });
}
