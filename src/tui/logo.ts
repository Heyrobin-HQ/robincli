/**
 * HeyRobin's mark, the V shield (two blades meeting at a bridge), drawn from its path in
 * web/src/components/brand/brand-marks.ts on a 24 by 8 grid in quadrant blocks, and the name beside it as in the
 * site's logo, its letters two columns apart so it breathes. The screen paints both in the dusk gradient (glow.ts);
 * the opening banner sets them side by side above the version, the account and the folder, with a blank line between,
 * and a terminal too narrow for the name gets the mark beside the text.
 */
import { type Paint, rgbCode, width } from "./ansi.ts";
import { dusk, faded, gradient, mix, WHITE } from "./glow.ts";

export const MARK = ["███▌    ▐███", "████▖  ▗████", "▝▀██▙  ▟██▀▘", "   ▝▜▙▟▛▘   "];

/**
 * "HeyRobin" in quadrant blocks, from a 92 by 10 pixel drawing: capitals 8 pixels tall, the mark's four rows, and the
 * y's tail on a fifth. Stems are two pixels wide and bars one tall, so strokes look even in a cell twice as tall as
 * it is wide. Drawn tight, then each gap between letters widened to two columns.
 */
const TIGHT = [
  "█    █              █▀▀▀▚▖       █     ▀      ",
  "█▄▄▄▄█ ▄▀▀▀▄ ▜▖  ▗▛ █▄▄▄▞▘ ▄▀▀▀▄ █▀▀▀▄ █ █▀▀▀▄",
  "█    █ █▀▀▀▀ ▝▙  ▟▘ █  ▝▙  █   █ █   █ █ █   █",
  "█    █ ▀▄▄▄▄  ▝▙▟▘  █   ▝▙ ▀▄▄▄▀ █▄▄▄▀ █ █   █",
  "             ▄▄▛▘                             ",
];
/** The columns between letters in TIGHT: H|e|y|R|o|b|i|n. */
const LETTER_GAPS = [6, 12, 19, 26, 32, 38, 40];
export const WORDMARK = TIGHT.map((row) => {
  const chars = [...row];
  for (const gap of [...LETTER_GAPS].reverse()) chars.splice(gap, 0, " ");
  return chars.join("");
});

export const MARGIN = 2;
const MARK_TO_NAME = 5;
export const NAME_AT = MARGIN + width(MARK[0]!) + MARK_TO_NAME;
/** Columns the mark and the name take side by side, with the margin. */
export const LOGO_COLUMNS = NAME_AT + width(WORDMARK[0]!);

export interface BannerInfo {
  version: string;
  title: string;
  lines: string[];
  /** The terminal's width; the name is drawn only when the logo fits. */
  columns?: number;
}

/** How a cell of the logo shows: half strength, full, the write-in's bright edge, or caught by a glint (0 to 1). */
export type Look = "faded" | "full" | "edge" | number;
export type Cell = { ch: string; look: Look } | null;

/** The logo's rows as cells at rest: the mark, then the name when `wide`. */
export function logoCells(wide: boolean): Cell[][] {
  const rows = wide ? WORDMARK.length : MARK.length;
  const cols = wide ? LOGO_COLUMNS : MARGIN + width(MARK[0]!);
  const grid: Cell[][] = Array.from({ length: rows }, () => Array<Cell>(cols).fill(null));
  for (let r = 0; r < rows; r += 1) {
    [...(MARK[r] ?? "")].forEach((ch, c) => ch !== " " && (grid[r]![MARGIN + c] = { ch, look: "full" }));
    if (wide) [...WORDMARK[r]!].forEach((ch, c) => ch !== " " && (grid[r]![NAME_AT + c] = { ch, look: "full" }));
  }
  return grid;
}

/** Where cell (x, y) sits on the palette at time `t`: a diagonal gradient that flows to the right. */
export const logoHue = (x: number, y: number, t: number) => x / 64 + y / 18 - t / 3600;

/** One row of cells in colour, runs of the same colour sharing one escape. With no colour, the bare characters. */
export function paintCells(paint: Paint, row: Cell[], y: number, t: number): string {
  let end = row.length;
  while (end > 0 && row[end - 1] === null) end -= 1;
  let out = "";
  let run = "";
  let code: string | null = null;
  const flush = () => {
    if (run) out += code ? `\u001b[${code}m${run}\u001b[0m` : run;
    run = "";
  };
  for (let x = 0; x < end; x += 1) {
    const cell = row[x] ?? null;
    let next: string | null = null;
    if (cell) {
      const look = cell.look;
      if (paint.depth > 0) {
        const base = dusk(logoHue(x, y, t));
        const color = look === "faded" ? faded(base) : look === "edge" ? mix(base, WHITE, 0.85) : typeof look === "number" ? mix(base, WHITE, look * 0.8) : base;
        next = `${look === "edge" ? "1;" : ""}${rgbCode(paint.depth, color)}`;
      }
    }
    if (next !== code) flush();
    code = next;
    run += cell ? cell.ch : " ";
  }
  flush();
  return out;
}

/** The version in the robin's orange, then the first line, as the line under the logo starts. */
function firstLine(paint: Paint, info: BannerInfo): string {
  const [first] = info.lines;
  return `${paint.bold(gradient(paint, info.title))} ${paint.fg("brand", `v${info.version}`)}${first ? ` ${paint.dim("·")} ${first}` : ""}`;
}

/**
 * The banner's text lines, already placed: under the logo (wide), or beside the mark (compact), where row `i` of the
 * result goes on row `i` of the banner after its first blank line.
 */
export function bannerText(paint: Paint, info: BannerInfo, wide: boolean): string[] {
  const pad = " ".repeat(MARGIN);
  if (wide) {
    const [, ...rest] = info.lines;
    return [firstLine(paint, info), ...rest].map((text) => `${pad}${text}`);
  }
  return [`${paint.bold(gradient(paint, info.title))} ${paint.fg("brand", `v${info.version}`)}`, ...info.lines];
}

export const isWide = (info: BannerInfo) => (info.columns ?? 0) >= LOGO_COLUMNS;

/**
 * The banner at rest, as it is left in the scrollback: a blank line, the logo in the gradient, a blank line, then the
 * version and the lines (wide); or the mark with the title, the version and the lines beside it (compact).
 */
export function banner(paint: Paint, info: BannerInfo): string[] {
  const wide = isWide(info);
  const cells = logoCells(wide);
  const logo = cells.map((row, y) => paintCells(paint, row, y, 0));
  return layout(logo, bannerText(paint, info, wide), wide);
}

/** Puts the painted logo rows and the text together, wide (stacked) or compact (side by side). */
export function layout(logo: string[], text: string[], wide: boolean): string[] {
  if (wide) return ["", ...logo, "", ...text];
  const rows = Math.max(logo.length, text.length);
  const markWidth = MARGIN + width(MARK[0]!);
  const out = [""];
  for (let i = 0; i < rows; i += 1) {
    const mark = logo[i] ?? "";
    const gap = " ".repeat(Math.max(0, markWidth - width(mark)) + 3);
    out.push(text[i] ? `${mark}${gap}${text[i]}` : mark);
  }
  return out;
}
