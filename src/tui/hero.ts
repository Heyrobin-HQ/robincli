/**
 * The opening banner while it is the live top of the screen, until the first message: it keeps moving. First an
 * entrance of about a second (the mark's blades slide in and lock at the bridge with a puff of dust, a light writes
 * the name in from the left, the lines under it come in one by one), then for as long as it is up the dusk gradient
 * flows across the logo, a glint crosses it every few seconds, and running text scrolls the tips under it. When the
 * first message goes, the banner is left in the scrollback at rest (logo.ts), without the running text.
 * HEYROBIN_NO_MOTION=1 (or a CI run) opens on the still banner.
 */
import { type Paint, width } from "./ansi.ts";
import { ticker } from "./glow.ts";
import { banner, bannerText, type BannerInfo, type Cell, isWide, layout, type Look, logoCells, MARGIN, MARK, NAME_AT, paintCells, WORDMARK } from "./logo.ts";

export function wantsMotion(env: Record<string, string | undefined>): boolean {
  return !env.HEYROBIN_NO_MOTION && !env.CI;
}

const BLADES_MS = 320;
const BLADE_TRAVEL = 14;
const WRITE_MS = 520;
/** Columns behind the light that are still drying (faded). */
const WRITE_TRAIL = 6;
const LINE_MS = 80;
const GLINT_EVERY = 5200;
const GLINT_MS = 900;

const easeOut = (t: number) => 1 - (1 - t) ** 3;
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

function put(grid: Cell[][], row: number, x: number, ch: string, look: Look): void {
  if (row < 0 || row >= grid.length || x < 0 || x >= grid[row]!.length || ch === " ") return;
  grid[row]![x] = { ch, look };
}

const blank = (rows: number, cols: number): Cell[][] => Array.from({ length: rows }, () => Array<Cell>(cols).fill(null));

/** The mark's blades `apart` columns from home: the left one from the left, the right one from the right. */
function drawBlades(grid: Cell[][], apart: number, look: Look): void {
  const half = MARK[0]!.length / 2;
  MARK.forEach((row, r) => [...row].forEach((ch, c) => put(grid, r, MARGIN + c + (c < half ? -apart : apart), ch, look)));
}

export class Hero {
  private readonly paint: Paint;
  private readonly info: BannerInfo;
  private readonly tips: readonly string[];
  private readonly first: number;

  constructor(paint: Paint, info: BannerInfo, tips: readonly string[], first = 0) {
    this.paint = paint;
    this.info = info;
    this.tips = tips;
    this.first = first;
  }

  /** When the entrance is over, for this width: the blades, the name (wide), then each line. */
  private settledAt(wide: boolean): number {
    const text = bannerText(this.paint, this.info, wide).length;
    return BLADES_MS + (wide ? WRITE_MS : 0) + text * LINE_MS;
  }

  /** The banner at rest for this width, as the scrollback keeps it. */
  still(columns: number): string[] {
    return banner(this.paint, { ...this.info, columns });
  }

  /** Every line of the live banner `t` ms after it opened, the running text last. */
  frame(t: number, columns: number): string[] {
    const info = { ...this.info, columns };
    const wide = isWide(info);
    const rest = logoCells(wide);
    const grid = blank(rest.length, rest[0]!.length);
    const bridge = MARK.length - 1;
    const centre = MARGIN + MARK[0]!.length / 2;

    // The blades slide in, faded while they move, and lock; dust puffs out under the bridge.
    const slide = clamp01(t / BLADES_MS);
    const apart = Math.round((1 - easeOut(slide)) * BLADE_TRAVEL);
    drawBlades(grid, apart, apart ? "faded" : "full");
    const sinceLock = t - BLADES_MS;
    if (sinceLock >= 0 && sinceLock < 160) {
      const spread = sinceLock < 80 ? 2 : 4;
      const look: Look = sinceLock < 80 ? "full" : "faded";
      if (bridge + 1 < grid.length) {
        put(grid, bridge + 1, centre - 1 - spread, "·", look);
        put(grid, bridge + 1, centre + spread, "·", look);
      }
    }

    // A light writes the name in from the left.
    if (wide) {
      const name = WORDMARK[0]!.length;
      const write = clamp01((t - BLADES_MS) / WRITE_MS);
      const edge = t < BLADES_MS ? 0 : Math.round(easeInOut(write) * (name + 1));
      WORDMARK.forEach((row, r) => [...row].forEach((ch, c) => c < edge && put(grid, r, NAME_AT + c, ch, c < edge - WRITE_TRAIL ? "full" : "faded")));
      if (edge > 0 && edge < name) for (let r = 0; r < MARK.length; r += 1) put(grid, r, NAME_AT + edge, "▌", "edge");
    }

    // Then a glint, every few seconds, crossing the logo on a diagonal.
    const settled = this.settledAt(wide);
    if (t > settled && this.paint.depth > 0) {
      const since = (t - settled - 600) % GLINT_EVERY;
      if (t - settled > 600 && since < GLINT_MS) {
        const cols = grid[0]!.length;
        const at = (since / GLINT_MS) * (cols + 2 * grid.length + 8) - 4;
        grid.forEach((row, y) =>
          row.forEach((cell, x) => {
            const d = Math.abs(x + 2 * y - at);
            if (cell && d < 3) row[x] = { ch: cell.ch, look: 1 - d / 3 };
          }),
        );
      }
    }

    const logo = grid.map((row, y) => paintCells(this.paint, row, y, Math.max(0, t - settled)));
    const text = bannerText(this.paint, info, wide);
    const linesStart = BLADES_MS + (wide ? WRITE_MS : 0);
    const shown = Math.max(0, Math.min(text.length, Math.floor((t - linesStart) / LINE_MS) + 1));
    // Lines not in yet are blank, so the banner keeps its height and nothing under it moves.
    const lines = layout(logo, text.map((line, i) => (i < shown ? line : "")), wide);

    // The running text, once everything is in: the tips scrolling under the banner.
    const room = Math.min(columns - MARGIN - 2, wide ? width(WORDMARK[0]!) + NAME_AT - MARGIN : columns - MARGIN - 2);
    const run = t >= settled ? `${" ".repeat(MARGIN)}${ticker(this.paint, this.tips, room, t - settled, this.first)}` : "";
    return [...lines, "", run];
  }
}
