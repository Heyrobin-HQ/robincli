/** Sheets: what rises from the composer to choose from. One width, one place, one kind of row. */
import { CURSOR_MARKER, renderFakeCursor, visibleWidth } from "@earendil-works/pi-tui";
import type { Look } from "./look.ts";
import type { Layer, Paint } from "./paint.ts";
import { fit } from "./text.ts";

/** From the outer edge of a solid object to its text: the edge cell and two spaces. */
export const INDENT = 3;
const WIDTH = 64;
/** The upper and the lower edge of a sheet. */
export const EDGES = 2;
/** An open question is as wide as its words, and at least this. */
export const HUG = 44;

export type KeyHint = readonly [key: string, action: string];

/** The sign-in sheet carries its keys with it when it covers the composer. */
export function signInKeys(paint: Paint, copies: boolean, shown: boolean): string {
  const keys: KeyHint[] = [];
  if (copies) keys.push(["c", "copy"]);
  if (!shown) keys.push(["tab", "show"]);
  keys.push(["esc", "close"]);
  return keys.map(([key, action]) => paint.fg("ink", key, "sheet") + paint.fg("muted", " " + action, "sheet")).join("   ");
}

/** Drop the least important shortcut first. A key always keeps its word and its ink. */
export function keyLine(paint: Paint, width: number, ...choices: (readonly KeyHint[])[]): string {
  for (const group of choices) {
    const line = group.map(([key, action]) => paint.fg("ink", key, "page") + paint.fg("muted", " " + action, "page")).join("   ");
    if (visibleWidth(line) <= width) return line;
  }
  return "";
}

/** Empty rows inside a sheet: around its parts, only between them, or none. */
export type Air = "around" | "between" | "none";

/** The parts of a sheet under each other. It is as wide as its words. */
export function stacked(parts: readonly (readonly string[])[], columns: number, air: Air = "around"): { rows: string[]; width: number } {
  const rows = parts.filter((part) => part.length).flatMap((part, index) => [...(index && air !== "none" ? [""] : []), ...part]);
  const width = Math.min(columns, INDENT * 2 + Math.max(HUG, ...rows.map(visibleWidth)));
  return { rows: (air === "around" ? ["", ...rows, ""] : rows).map((row) => `  ${row}`), width };
}

/** What an empty field says, with the cursor on its first letter. */
export const emptyField = (paint: Paint, words: string, on: Layer): string => `${CURSOR_MARKER}${renderFakeCursor(paint.fg("muted", words.slice(0, 1), on))}${paint.fg("muted", words.slice(1), on)}`;

/** The box one writes in: its lit upper edge, and the rows of text. */
export const box = (paint: Paint, lit: string, text: readonly string[], width: number): string[] => [lit, ...paint.solid("surface", ["", ...text.map((row) => `  ${row}`), ""], width).slice(1)];

/** The columns beside the bird, or all of them where he leaves too few. */
export function besideBird(look: Look): number {
  const { width } = look.dock();
  const free = width - look.bird.zone;
  return free >= HUG ? free : width;
}

/** How wide a list is, so that the bird stays in view. */
export const sheetWidth = (look: Look): number => Math.min(WIDTH, besideBird(look));

/** Columns an open sheet covers: in a chat all of them, on the home screen only its own. */
export const sheetRoom = (look: Look): number => (look.isHome() ? sheetWidth(look) : look.dock().width);

/**
 * A sheet that lies on the home screen's picture. Its upper edge is a full row, because a half one would show no picture
 * behind it. The lower one is half a row as everywhere: the picture has gone over into plain ground there, and a small bird
 * keeps some air above his head.
 */
export const onPicture = (paint: Paint, rows: readonly string[], width: number): string[] => {
  // An existing blank row is itself the full upper edge.
  const top = rows[0]?.trim() ? [""] : [];
  return [...paint.solid("sheet", [...top, ...rows, ""], width).slice(0, -1), ...paint.cushion("sheet", [], width).slice(-1)];
};

/** Lists include their own first blank row. Only a rounded sheet adds a row above it. */
export const listEdge = (look: Look): number => look.isHome() && !look.paint.colorless ? 0 : 1;

/**
 * A sheet that lies over the screen. In a chat it clears its rows to the right, so no cut-off words stick out beside it,
 * and the bird keeps its place. On the home screen it covers only its own columns of the picture.
 */
export function sheet(look: Look, rows: readonly string[], width: number, room: number): string[] {
  const { paint } = look;
  const drawn = look.isHome() && !paint.colorless ? onPicture(paint, rows, width) : paint.cushion("sheet", rows, width);
  if (look.isHome()) return drawn;
  return look.bird.stand(drawn, room).map((line) => line + " ".repeat(Math.max(0, room - visibleWidth(line))));
}

/** One row of a list in a sheet. The chosen one is a soft shape of its own; words keep their column. */
export function listRow(paint: Paint, text: string, chosen: boolean, width: number): string {
  const inner = width - INDENT * 2;
  const words = fit(text, inner);
  const row = words + " ".repeat(Math.max(0, inner - visibleWidth(words)));
  return chosen ? paint.pill(paint.colorless ? "primary" : "button", ` ${row} `, "sheet") : `  ${row}`;
}
