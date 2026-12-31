export const smooth = (from: number, to: number, x: number) => {
  const t = x <= from ? 0 : x >= to ? 1 : (x - from) / (to - from);
  return t * t * (3 - 2 * t);
};

/** The same two whole numbers always give the same number from 0 to 1. */
export function unit(x: number, y: number) {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** One octave of gradient noise, about -1 to 1: slow large shapes without fine detail. */
export function noise(x: number, y: number) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const corner = (cx: number, cy: number) => {
    const angle = unit(ix + cx, iy + cy) * Math.PI * 2;
    return Math.cos(angle) * (fx - cx) + Math.sin(angle) * (fy - cy);
  };
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const top = corner(0, 0) + (corner(1, 0) - corner(0, 0)) * ux;
  const low = corner(0, 1) + (corner(1, 1) - corner(0, 1)) * ux;
  return 1.45 * (top + (low - top) * uy);
}

const STEP_X = 4;
const STEP_Y = 2;

/** Measures slow shapes on a coarse grid. They are smooth, so straight lines between the points are exact enough. */
export function grid(cols: number, rows: number, maps: number, measure: (x: number, y: number, out: Float32Array, at: number) => void) {
  const wide = Math.ceil(cols / STEP_X) + 2;
  const high = Math.ceil(rows / STEP_Y) + 2;
  const data = new Float32Array(wide * high * maps);
  for (let j = 0; j < high; j++) for (let i = 0; i < wide; i++) measure(i * STEP_X, j * STEP_Y, data, (j * wide + i) * maps);
  return (x: number, y: number, map: number) => {
    const i = (x / STEP_X) | 0;
    const j = (y / STEP_Y) | 0;
    const fx = x / STEP_X - i;
    const a = (j * wide + i) * maps + map;
    const b = a + wide * maps;
    const top = data[a]! + (data[a + maps]! - data[a]!) * fx;
    return top + (data[b]! + (data[b + maps]! - data[b]!) * fx - top) * (y / STEP_Y - j);
  };
}
