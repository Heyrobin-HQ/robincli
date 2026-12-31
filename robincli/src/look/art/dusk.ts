/**
 * Dusk: the sky after the sun went down, in long silken folds. Ember's sibling, lying down: robin orange low on the horizon,
 * then rose, orchid and a strand of sky, and by day robin's egg at the top. The bird stands at the right and looks into the
 * light.
 */
import type { Rgb, Scene, Shade } from "./index.ts";
import { grid, noise, smooth } from "./noise.ts";

/** Colours by distance from where the sun went down, 0 to 1. */
const ramp = (...stops: [number, Rgb][]) => (at: number, channel: number) => {
  let i = 1;
  while (i < stops.length - 1 && stops[i]![0] < at) i++;
  const [from, near] = stops[i - 1]!;
  const [to, far] = stops[i]!;
  return near[channel]! + (far[channel]! - near[channel]!) * smooth(from, to, at);
};
const NIGHT = ramp([0, [255, 152, 70]], [0.14, [255, 120, 50]], [0.3, [236, 80, 118]], [0.52, [144, 86, 212]], [0.74, [84, 116, 236]], [1, [70, 104, 214]]);
const DAY = ramp([0, [255, 200, 140]], [0.12, [255, 178, 128]], [0.32, [255, 172, 198]], [0.54, [208, 192, 255]], [0.76, [178, 216, 255]], [1, [190, 238, 244]]);
/** What is left of the light between the folds and below the horizon. */
const AFTER: Rgb = [132, 22, 56];

/** Where in the noise this sky lies. Another place is another sky. */
const PLACE = [63.21, 124.87] as const;
/** Where the sun went down, as a share of the width. */
const SUN = 0.3;
const FOLDS = 2.5;

export function dusk({ cols, rows, isDark, ground, drift, level, near }: Scene): Shade {
  const sky = isDark ? NIGHT : DAY;
  /** The horizon, just above the bird's head. */
  const line = Math.min(0.74, Math.max(0.5, (rows - 9.5) / rows));
  const wide = 3.4 * (cols / 140) ** 0.4;
  const breadth = Math.min(1.1, 0.35 + cols / 170);
  const folds = FOLDS * Math.min(1, (line * rows) / 13) * Math.max(1, (line * rows) / 15) ** 0.4;
  /** Where the last glow under the horizon is gone, a little above the last row in any window. */
  const end = 1 - 0.76 / ((1 - line) * rows);
  const read = grid(cols, rows, 2, (col, row, out, at) => {
    const u = (col / cols) * wide + PLACE[0] + drift * 0.12;
    const v = (row / rows) * 2.5 + PLACE[1];
    out[at] = noise(u * 1.18 + 3.3, v * 0.64 + 8.1);
    out[at + 1] = noise(u, v);
  });
  return (x, y, out, at) => {
    const down = (y + 0.5) / rows;
    const high = Math.max(0, line - down) / line;
    const side = (x / cols - SUN) * breadth;
    const far = Math.sqrt((high * 0.98) ** 2 + (side * 0.34) ** 2 + 0.004) + 0.06 * read(x, y, 0);
    // Each fold is lit along its lower edge and melts upward into the next one.
    const turn = far * folds + 0.42 * read(x, y, 1) + 0.4;
    const saw = turn - Math.floor(turn);
    const silk = smooth(0, 0.55, saw) * (1 - smooth(0.47, 1, saw));
    const foot = 1 - smooth(0.05, end, Math.max(0, down - line) / (1 - line));
    if (isDark) {
      const calm = foot * (1 - 0.55 * near(x, y));
      const place = Math.min(1, Math.max(0, far - 0.17 * silk + 0.2 * (1 - silk) * (1 - far)));
      // High up only the lit strands are left. Between them is the terminal's own night, never a dark blue.
      const dim = 0.42 * (1 - smooth(0.4, 0.85, far));
      const glow = (1 - 0.42 * far) * (dim + (1 - dim) * silk) * calm * level;
      // The light comes and goes as Ember's does: a deep rose first and last, the hot colours in between.
      const warmth = calm * level * (0.45 + 0.55 * silk + 0.55 * far * (1 - silk));
      for (let channel = 0; channel < 3; channel++) {
        const c = AFTER[channel]! + (sky(place, channel) - AFTER[channel]!) * warmth;
        out[at + channel] = ground[channel]! + (c - ground[channel]!) * glow;
      }
      return;
    }
    const place = Math.min(1, Math.max(0, far - 0.17 * silk));
    const glow = (0.98 - 0.3 * far) * (0.7 + 0.3 * silk) * foot * (1 - 0.25 * near(x, y)) * level;
    for (let channel = 0; channel < 3; channel++) out[at + channel] = ground[channel]! + (sky(place, channel) - ground[channel]!) * glow;
  };
}
