/**
 * Ember: tall coral folds that rise like slow flame, with one breath of sky. They part around the bird and melt before they
 * reach the composer.
 */
import type { Rgb, Scene, Shade } from "./index.ts";
import { grid, noise, smooth, unit } from "./noise.ts";

const NIGHT = { deep: [190, 42, 24], core: [255, 108, 58], hot: [255, 206, 164], sky: [78, 140, 255], skyDeep: [26, 48, 96] } satisfies Record<string, Rgb>;
const DAY = { cream: [255, 248, 238], pale: [255, 217, 178], core: [255, 142, 112], sky: [158, 206, 255], skyPale: [220, 238, 255] } satisfies Record<string, Rgb>;

/** Folds across 110 columns. A wider window holds a few more, not much wider ones. By day they are slimmer. */
const FOLDS = { dark: 3.1, light: 4.3 };
/** Cells over which a fold rises out of the ground, where the cloth is in focus. Fewer would show the cells as stairs. */
const SEAM = 3.4;
/** Where in the noise this picture lies, and which fold is the sky. Another place is another picture. */
const PLACE = [185.31, 365.77] as const;
/** Moves the folds sideways, so that none ends right above the bird. */
const SHIFT = { dark: 8.6, light: 8.27 };
const SKY = 8;

export function ember({ cols, rows, isDark, ground, drift, level, bird, near }: Scene): Shade {
  const span = cols / ((isDark ? FOLDS.dark : FOLDS.light) * (cols / 110) ** 0.6);
  /** In a short window the same bends would turn the folds over. */
  const tall = Math.min(1, rows / 22);
  const narrow = 0.8 * Math.max(0, 1 - cols / 110);
  /** Where a point lies among the folds. Whole numbers are the creases between them. */
  const lie = (col: number, row: number) => {
    const down = row / rows;
    // The folds part toward the bottom, away from the bird, and sway once on their way up.
    const flat = ((col - bird) / (1 + 0.25 * tall * down) + bird - cols / 2) / span;
    const x = flat + 0.2 * Math.sin(3.2 * tall * down + 0.8 * flat + 4.2) + narrow;
    const u = x * 0.69 + PLACE[0];
    const v = down * 0.44 * tall + PLACE[1] + drift * 0.2;
    const warp = noise(u + 0.5 * noise(u, v) + 1.7, v + 0.5 * noise(u + 5.2, v + 1.3) + 9.2);
    return { turn: x + 0.5 * noise(u + 0.5 * warp, v + drift * 0.15) + 0.15 * warp + (isDark ? SHIFT.dark : SHIFT.light) - drift * 0.06, sharp: 0.5 + 0.5 * noise(u * 0.6 + 3.1, v * 0.6 + 7.7) };
  };
  const read = grid(cols, rows, 4, (col, row, out, at) => {
    const { turn, sharp } = lie(col, row);
    out[at] = turn;
    // How much of a fold a seam takes. Measured in cells, so it is as soft in a narrow fold as in a wide one.
    out[at + 1] = Math.min(0.35, (SEAM + 1.8 * (1 - smooth(0.25, 0.75, sharp))) * Math.abs(lie(col + 1, row).turn - turn));
    out[at + 2] = sharp;
    out[at + 3] = row / rows + 0.3 * near(col, row) + 1 / rows;
  });
  return (x, y, out, at) => {
    const turn = read(x, y, 0);
    const crease = read(x, y, 1);
    const sharp = read(x, y, 2);
    const down = read(x, y, 3);
    const fold = Math.floor(turn);
    const saw = turn - fold;
    // Every fold has a length and a strength of its own.
    const own = unit(fold, 31);
    const strength = 0.8 + 0.2 * unit(fold, 7);
    const isSky = fold === SKY;
    // The light goes out from the inside: the hot core first, then the deep glow around it.
    const core = (1 - smooth(0.15 + 0.25 * own, 0.78 + 0.14 * own, down)) ** 2;
    const lit = (1 - smooth(0.28 + 0.25 * own, 0.96, down)) * level;
    const run = (isDark ? 0.6 + 0.38 * sharp : 0.78 + 0.2 * sharp) * (0.88 + 0.12 * own) * (isSky ? 0.62 : 1);
    const rise = smooth(0, crease, saw);
    const past = Math.max(0, saw - crease);
    if (isDark) {
      const hot = core * level * strength * rise;
      const body = 0.92 * rise * (1 - smooth(0, run, saw)) * strength * lit;
      const heart = (1 - smooth(0, 0.42 * run, past)) ** 1.3 * hot;
      const seam = (isSky ? 0.2 : 0.5) * Math.exp(-(((saw - crease * 0.9) / 0.055) ** 2)) * hot;
      const deep = isSky ? NIGHT.skyDeep : NIGHT.deep;
      const bright = isSky ? NIGHT.sky : NIGHT.core;
      for (let channel = 0; channel < 3; channel++) {
        let c = ground[channel]! + (deep[channel]! - ground[channel]!) * body;
        c += (bright[channel]! - c) * heart;
        out[at + channel] = c + (NIGHT.hot[channel]! - c) * seam;
      }
      return;
    }
    const body = rise * (1 - smooth(0.4 * run, run, saw));
    const heart = rise * (1 - smooth(0, 0.46 * run, past)) ** 1.1 * strength * (0.15 + 0.85 * core);
    const pale = isSky ? DAY.skyPale : DAY.pale;
    const deep = isSky ? DAY.sky : DAY.core;
    for (let channel = 0; channel < 3; channel++) {
      let c = DAY.cream[channel]! + (pale[channel]! - DAY.cream[channel]!) * body;
      c += (deep[channel]! - c) * heart;
      out[at + channel] = ground[channel]! + (c - ground[channel]!) * lit;
    }
  };
}
