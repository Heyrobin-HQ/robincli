/**
 * The light behind the home screen: curtains hanging from the top of the window, bright up there and gone before
 * they reach the input. A red wash on the left, a thin blue ribbon, a wide orange one, and a strip on the right
 * edge; the ribbons lean left as they fall, sway a little and shimmer. Painted into the canvas's sky, one colour
 * for each half of a cell. And the line of light along the top of the input.
 */
import type { Canvas } from "./cells.ts";

/** The stage's own black. */
export const GROUND = 0x0b0b0b;

const smooth = (from: number, to: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/**
 * Fills the sky for the rows above `bottom`. `seconds` moves it, `level` is how much of it shows (0 none, 1 all).
 * Positions are fractions of the window, so it keeps its shape at any size. With `held`, the sky of the frame
 * before, a colour that has moved by no more than one step stays as it was: a shimmer that small is not seen, and
 * not writing it is most of what the terminal is spared.
 */
export function paintSky(canvas: Canvas, seconds: number, level: number, bottom: number, held: Int32Array | null = null): void {
  if (level <= 0) return;
  const { cols, rows } = canvas;
  const height = rows * 2;
  const blueSway = Math.sin(seconds * 0.7) * 0.012 + Math.sin(seconds * 0.23 + 1) * 0.006;
  const orangeSway = Math.sin(seconds * 0.5 + 2) * 0.008 + Math.sin(seconds * 0.19) * 0.005;
  const breath = 0.94 + 0.06 * Math.sin(seconds * 0.9);
  for (let y = 0; y < Math.min(height, bottom * 2); y += 1) {
    const v = (y + 0.5) / height;
    if (v > 0.62) break;
    const wash = (1 - smooth(0.18, 0.6, v)) * level;
    const blue = (1 - smooth(0.05, 0.55, v)) * level;
    const orange = (1 - smooth(0.12, 0.52, v)) * level;
    const strip = (1 - smooth(0.2, 0.55, v)) * level;
    const blueAt = 0.355 - 0.449 * v * v + blueSway * (0.4 + v);
    const blueWide = 0.027 + 0.022 * v;
    const orangeAt = 0.655 - 0.315 * v * v + orangeSway * (0.4 + v);
    for (let x = 0; x < cols; x += 1) {
      const u = (x + 0.5) / cols;
      // The curtains' folds: brighter and darker bands that wander slowly.
      const fold = 0.93 + 0.07 * Math.sin(u * 46 + seconds * 0.8) * Math.sin(u * 15 - seconds * 0.45 + v * 3);
      let r = 0;
      let g = 0;
      let b = 0;
      if (u < 0.23) {
        const a = (1 - u / 0.23) ** 1.3 * wash * breath;
        r += 97 * a;
        g += 19 * a * a ** 0.3;
        b += 8 * a;
      }
      const db = (u - blueAt) / blueWide;
      if (db > -3 && db < 3) {
        const a = Math.exp(-db * db) * blue * fold;
        r += 81 * a;
        g += 118 * a;
        b += 197 * a;
      }
      const dorange = u - orangeAt;
      if (dorange > -0.1 && dorange < 0.3) {
        const f = dorange < 0 ? Math.exp(-((dorange / 0.035) ** 2)) : Math.exp(-((dorange / 0.115) ** 2));
        const a = f * orange * fold;
        const warm = f * f;
        // Orange at its heart, red in the tail, and redder as it dims.
        const dimmer = orange ** 0.7;
        r += (176 + 40 * warm) * a;
        g += (45 + 52 * warm) * a * dimmer;
        b += (20 + 36 * warm) * a * dimmer;
      }
      const edge = (1 - u) / 0.036;
      if (edge < 3) {
        const a = Math.exp(-edge * edge) * strip * fold;
        const dimmer = strip ** 0.7;
        r += 235 * a;
        g += 115 * a * dimmer;
        b += 70 * a * dimmer;
      }
      if (r < 1.5 && g < 1.5 && b < 1.5) continue;
      // Steps of four keep a still stretch of sky from being written again for a change nobody can see.
      const q = (value: number, base: number) => Math.min(255, base + (Math.round(value) & ~3));
      const next = (q(r, 11) << 16) | (q(g, 11) << 8) | q(b, 11);
      const was = held ? held[y * cols + x]! : -1;
      const near = was >= 0 && Math.abs((was >> 16) - (next >> 16)) <= 4 && Math.abs(((was >> 8) & 255) - ((next >> 8) & 255)) <= 4 && Math.abs((was & 255) - (next & 255)) <= 4;
      canvas.sky[y * cols + x] = near ? was : next;
    }
  }
}

const PANEL = [26, 26, 26] as const;
/** The line at rest, left to right: four cells coming up out of the dark, bands of ember warming to gold, four going out. */
const LEAD = [[32, 27, 29], [43, 29, 30], [60, 32, 32], [78, 37, 35]] as const;
const TAIL = [[126, 89, 60], [91, 68, 50], [61, 48, 40], [37, 32, 29]] as const;
const BANDS = [[4, 95, 40, 39], [5, 107, 43, 42], [5, 116, 45, 44], [7, 128, 49, 44], [8, 137, 55, 47], [8, 148, 64, 52], [9, 152, 74, 54], [7, 155, 87, 57], [7, 155, 96, 64], [2, 156, 106, 72]] as const;
const BAND_SUM = BANDS.reduce((sum, band) => sum + band[0], 0);

function resting(index: number, count: number): readonly [number, number, number] {
  if (count < 12) return [BANDS[4][1], BANDS[4][2], BANDS[4][3]];
  if (index < 4) return LEAD[index]!;
  if (index >= count - 4) return TAIL[index - (count - 4)]!;
  let at = ((index - 4 + 0.5) / (count - 8)) * BAND_SUM;
  for (const [wide, r, g, b] of BANDS) {
    if (at < wide) return [r, g, b];
    at -= wide;
  }
  return [BANDS[9][1], BANDS[9][2], BANDS[9][3]];
}

/**
 * The line of light along the top of the input, for the cell `index` of `count`. At rest (`turn` below 0) it is
 * still. While a turn works it dims, and a bright spot runs along it from the left, `turn` seconds after the start:
 * redder where it sets out, gold where it arrives, with a longer tail behind it than ahead.
 */
export function glow(index: number, count: number, turn: number): number {
  const rest = resting(index, count);
  if (turn < 0) return (rest[0] << 16) | (rest[1] << 8) | rest[2];
  const u = (index + 0.5) / count;
  const at = ((turn * 0.257 + 0.14) % 1.4) - 0.2;
  const d = u - at;
  const spot = Math.exp(-((d / (d < 0 ? 0.143 : 0.114)) ** 2));
  const peak = [Math.min(255, 150 + 180 * u), 38 + 133 * u, 44 + 56 * u];
  const channel = (k: 0 | 1 | 2) => {
    const base = PANEL[k] + (rest[k] - PANEL[k]) * 0.46;
    return Math.min(255, Math.round((base + (peak[k]! - base) * spot) / 4) * 4);
  };
  return (channel(0) << 16) | (channel(1) << 8) | channel(2);
}
