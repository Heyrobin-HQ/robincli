/**
 * The two home backgrounds, Ember and Dusk, as cells of a terminal. Both melt into the terminal's own background before they
 * reach the composer, and stay calm where the bird and the name stand. Pure: a picture is a function of size and time.
 *
 * The first frame is already a picture, so nothing waits for it. For less motion, ask for t = Infinity once.
 */
import type { Mode, ThemeId } from "../themes.ts";
import { dusk } from "./dusk.ts";
import { ember } from "./ember.ts";
import { smooth } from "./noise.ts";

/** "#rrggbb" */
type Hex = string;
/** A cell without fg and bg is empty ground: print a space, or draw over it. */
type PictureCell = { ch: string; fg?: Hex; bg?: Hex };

export type Request = {
  theme: ThemeId;
  mode: Mode;
  cols: number;
  /** Rows from the top of the window down to the composer. The last one is plain ground. */
  rows: number;
  /** Milliseconds since the picture appeared. */
  t: number;
  /** The terminal's own background. */
  ground: Hex;
};

export type Picture = {
  rows: PictureCell[][];
  /** The `t` of the next frame, or null when the picture rests. Then it never changes until the size or the ground does. */
  next: number | null;
  ground: Hex;
};

export type Rgb = [number, number, number];

/** What a painter needs to know. Lengths are in cells. */
export type Scene = {
  cols: number;
  rows: number;
  isDark: boolean;
  ground: Rgb;
  /** How far the shapes still are from their resting place. 0 at rest. */
  drift: number;
  /** How bright it is so far. 1 at rest. */
  level: number;
  /** The middle column of the bird. Behind it the picture stays calm. */
  bird: number;
  /** 1 where the bird stands, 0 far from it. */
  near: (x: number, y: number) => number;
};

/** Writes the colour at one point, column `x` and row `y`, to `out` from `at`. */
export type Shade = (x: number, y: number, out: Float32Array, at: number) => void;

/** The opening. It ends here, and nothing moves after it. */
export const OPENING = 600;
const FRAME = 40;

const parse = (color: Hex): Rgb => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)) as Rgb;
const HEX = Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, "0"));
const hex = (r: number, g: number, b: number): Hex => `#${HEX[Math.round(r)]}${HEX[Math.round(g)]}${HEX[Math.round(b)]}`;

/**
 * Ways to cut a cell in two. Bits name the quarters the ink covers: 1 top left, 2 top right, 4 bottom left, 8 bottom right.
 * Terminals draw these glyphs themselves, so they join without gaps in every font.
 */
const CUTS = [["▀", 3], ["▌", 5], ["▘", 1], ["▝", 2], ["▖", 4], ["▗", 8], ["▚", 9]] as const;
const COVER = new Map<string, number>(CUTS);

/** The cell for four quarters of three channels each: the cut whose two flat colours lose least of them. */
function fit(quarters: Float32Array, page: Rgb): PictureCell {
  let off = 0;
  for (let i = 0; i < 12; i++) off = Math.max(off, Math.abs(quarters[i]! - page[i % 3]!));
  if (off < 0.6) return { ch: " " };
  let most = -1;
  let best: PictureCell = { ch: " " };
  for (const [ch, bits] of CUTS) {
    const sum = [0, 0, 0, 0, 0, 0];
    let inked = 0;
    for (let part = 0; part < 4; part++) {
      const isInk = (bits >> part) & 1;
      inked += isInk;
      for (let channel = 0; channel < 3; channel++) sum[(isInk ? 0 : 3) + channel]! += quarters[part * 3 + channel]!;
    }
    const bare = 4 - inked;
    let kept = 0;
    for (let channel = 0; channel < 3; channel++) kept += sum[channel]! ** 2 / inked + sum[channel + 3]! ** 2 / bare;
    if (kept <= most + 0.5) continue;
    most = kept;
    best = { ch, fg: hex(sum[0]! / inked, sum[1]! / inked, sum[2]! / inked), bg: hex(sum[3]! / bare, sum[4]! / bare, sum[5]! / bare) };
  }
  return best.fg === best.bg ? { ch: " ", bg: best.bg } : best;
}

/** The bird stands at the right end of the composer, which is at most 120 columns wide and in the middle. 22 by 9 cells, 3 from the end. */
function perch(cols: number, rows: number) {
  const composer = Math.min(120, cols - 4);
  const bird = (cols + composer) / 2 - 3 - 11;
  // In a small window the bird is one row high and needs no room.
  const room = cols < 46 || rows < 13 ? 0 : 1;
  return { bird, near: (x: number, y: number) => room * Math.exp(-(((x - bird) / 17) ** 2)) * smooth(rows - 27, rows - 5, y) };
}

export function art({ theme, mode, cols, rows, t, ground }: Request): Picture {
  const progress = Math.min(1, Math.max(0, t) / OPENING);
  const settled = 1 - (1 - progress) ** 4;
  const page = parse(ground);
  const shade = (theme === "ember" ? ember : dusk)({ cols, rows, isDark: mode === "dark", ground: page, drift: settled - 1, level: 0.4 + 0.6 * settled, ...perch(cols, rows) });
  const quarters = new Float32Array(12);
  const cell = (col: number, row: number): PictureCell => {
    if (row === rows - 1) return { ch: " " };
    for (let part = 0; part < 4; part++) shade(col + (part & 1 ? 0.75 : 0.25), row + (part & 2 ? 0.75 : 0.25), quarters, part * 3);
    return fit(quarters, page);
  };
  return {
    rows: Array.from({ length: rows }, (_, row) => Array.from({ length: cols }, (_, col) => cell(col, row))),
    next: progress < 1 ? Math.max(0, t) + FRAME : null,
    ground,
  };
}

/** A cross-fade from `a` (k = 0) to `b` (k = 1), both of one size and on one ground. */
export function mix(a: Picture, b: Picture, k: number): Picture {
  if (k <= 0) return a;
  if (k >= 1) return b;
  const page = parse(a.ground);
  const known = new Map<Hex, Rgb>();
  const read = (color: Hex | undefined): Rgb => {
    if (!color) return page;
    let rgb = known.get(color);
    if (!rgb) known.set(color, (rgb = parse(color)));
    return rgb;
  };
  const quarters = new Float32Array(12);
  const add = (cell: PictureCell, share: number) => {
    const bits = COVER.get(cell.ch) ?? 0;
    for (let part = 0; part < 4; part++) {
      const color = read((bits >> part) & 1 ? cell.fg : cell.bg);
      for (let channel = 0; channel < 3; channel++) quarters[part * 3 + channel]! += color[channel]! * share;
    }
  };
  const cross = (from: PictureCell, to: PictureCell | undefined): PictureCell => {
    if (!to || (!from.fg && !from.bg && !to.fg && !to.bg)) return from;
    quarters.fill(0);
    add(from, 1 - k);
    add(to, k);
    return fit(quarters, page);
  };
  return { rows: a.rows.map((row, y) => row.map((cell, x) => cross(cell, b.rows[y]?.[x]))), next: null, ground: a.ground };
}
