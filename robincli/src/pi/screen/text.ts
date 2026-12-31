/** Small helpers for rows of text that hold colours. */
import { stripTerminalSequences, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export const plain = (line: string): string => stripTerminalSequences(line).trimEnd();
export const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
export { asSaid } from "../../tools/invocation.ts";
/** What joins two words says nothing before the "…": a space, a comma, a pipe, a dash. */
const LOOSE = /[\s,;|&-]+((?:\x1b\[[\d;]*m)*…(?:\x1b\[[\d;]*m)*)$/;
export function fit(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;
  // Pi resets both inks before and after the mark. Let it inherit the line; keep the final reset and any link closure.
  return truncateToWidth(text, Math.max(0, width), "…").replace(/\x1b\[0m…\x1b\[0m$/, "…\x1b[0m").replace(LOOSE, "$1");
}

/** What says one thing in several words, and never goes over two rows: "and 7 more", "7:10 pm". */
const ONE_PIECE = /\band \d+ more\b|\b\d+(?::\d+)? [ap]m\b/g;
/** Wraps between words. */
export const wrap = (text: string, width: number): string[] => wrapTextWithAnsi(text.replace(ONE_PIECE, (words) => words.replaceAll(" ", "\xa0")), width).map((row) => row.replaceAll("\xa0", " "));

/** Wraps a sentence into rows of about the same length, no more of them than it needs, so no word stands alone in the last one. */
export function wrapEven(text: string, width: number): string[] {
  let rows = wrap(text, width);
  const least = Math.max(...plain(text).split(/\s+/).map(visibleWidth), Math.ceil(width / 2));
  for (let room = width - 1; rows.length > 1 && room >= least; room--) {
    const even = wrap(text, room);
    if (even.length > rows.length) break;
    rows = even;
  }
  return rows;
}

/** The end of what is being typed, because that is where the eye is. */
export function fitEnd(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;
  let end = "";
  for (const { segment } of [...new Intl.Segmenter().segment(text)].reverse()) {
    if (visibleWidth(segment + end) > width - 1) break;
    end = segment + end;
  }
  return `…${end}`;
}

/** Shortens a path from the front, so the file name stays readable. */
export function fitPath(path: string, width: number): string {
  const shown = path.replaceAll("\\", "/");
  if (visibleWidth(shown) <= width) return shown;
  const parts = shown.split("/");
  for (let from = 1; from < parts.length; from++) {
    const tail = `…/${parts.slice(from).join("/")}`;
    if (visibleWidth(tail) <= width) return tail;
  }
  return fit(parts.at(-1) ?? shown, width);
}

/** Puts `left` and `right` at the two ends of a row; `right` gives way first. */
export function ends(left: string, right: string, width: number): string {
  const free = width - visibleWidth(left) - visibleWidth(right);
  return right && free >= 2 ? left + " ".repeat(free) + right : fit(left, width);
}

export function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 60 / 24)}d`;
}
