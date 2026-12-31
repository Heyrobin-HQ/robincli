/** The poses Robin needs for a life of his own (life.ts). Same grid, inks and palette as mascot.ts. */
import type { Cell, Color } from "../look/cell.ts";
import type { Mode } from "../look/themes.ts";
import { type Depth, type Facing, palettes, robin, type State } from "./mascot.ts";

/** Every frame of his life has this many cells. The last row is the line he stands on. His nine columns are in the middle. */
export const BOX = { cols: 15, rows: 7 };
/** The cell of the box he is held by. */
export const SCRUFF = { col: 7, row: 2 };
/** The first of his own nine columns. */
export const INSET = 3;
const W = BOX.cols * 2;
const GROUND = (BOX.rows - 1) * 2;

/** The HeyRobin mark, corner by corner as in the website's icon.svg, in its own 16 x 16 units. */
const ICON = [[0, 2.592], [4.032, 2.592], [7.705, 11.515], [7.904, 11.648], [8.096, 11.648], [8.295, 11.515], [11.968, 2.592], [16, 2.592], [16, 8], [8.624, 13.408], [7.376, 13.408], [0, 8]] as const;
const TOP = 2.592;
const TALL = 10.816;

/** The HeyRobin mark at this many half cells: filled where its outline covers the middle of a half cell. */
export function mark(width: number, height: number): string[] {
  const filled = (x: number, y: number) => {
    let inside = false;
    for (const [i, [ax, ay]] of ICON.entries()) {
      const [bx, by] = ICON.at(i - 1)!;
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside;
  };
  return Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => (filled(((x + 0.5) / width) * 16, TOP + ((y + 0.5) / height) * TALL) ? "m" : ".")).join(""));
}

/** Wings, all cut from the mark. `y` is their first half row in the box. */
const WINGS = {
  bud: { art: mark(20, 6), y: 2 },
  mark: { art: mark(26, 8), y: 2 },
  beat: { art: mark(26, 6), y: 4 },
};

type Pose = {
  /** Taken from mascot.ts as it is: the state and the moment that show it. */
  from?: [state: State, t: number];
  /** Drawn here. One character is half a cell wide and half a cell tall. b back, w wing, o orange, c belly, e eye, y beak,
   * l leg or twig, m the mark, - closed eye, . nothing. Centred in the box, standing on the line unless `y` lifts it. */
  art?: string[];
  y?: number;
  /** His own columns, 0 to 8, that carry a leg. */
  feet?: number[];
  /** Columns with a leg that hangs through the line. */
  hang?: number[];
  wings?: keyof typeof WINGS;
  /** The wings lie over the body instead of behind it. */
  over?: boolean;
  /** Things he holds or drops: x and y in half cells from the corner of his own nine columns. */
  bits?: [x: number, y: number, art: string[]][];
};

const table = <K extends string>(poses: Record<K, Pose>) => poses;
export const POSES = table({
  stand: { from: ["idle", 0] },
  blink: { from: ["idle", 6450] },
  text: { from: ["listening", 0] },
  up: { from: ["thinking", 200] },
  upblink: { from: ["thinking", 2230] },
  crouch: { from: ["done", 0] },
  air: { from: ["working", 1030] },
  peck: { from: ["working", 2130] },
  front: { from: ["done", 9999] },
  tilt: { from: ["asking", 9999] },
  ruffled: { from: ["error", 9999] },
  drowsy: { from: ["low", 410] },
  asleep: { from: ["used", 9999] },
  spread: { from: ["done", 260] },
  sulkHeld: { y: 2, art: [
    "..b.b.b...........",
    "..bbbbbbbbooooyy..",
    "..bbbbbboo--oo....",
    "..bbbbbbbo--oo....",
    "b.bbbbbboooooo....",
    "bbbbbbbboooooo....",
    "b.bbbbccccccc.....",
    "...bbbccccccc.....",
    "......l..l........"] },
  peekHeld: { y: 2, art: [
    "..b.b.b...........",
    "..bbbbbbbbooooyy..",
    "..bbbbbboooooo....",
    "..bbbbbbboeeoo....",
    "b.bbbbbboooooo....",
    "bbbbbbbboooooo....",
    "b.bbbbccccccc.....",
    "...bbbccccccc.....",
    "......l..l........"] },
  joyA: { y: 2, art: [
    "b.....bbbbbb.....b",
    "bbb.bbbbbbbbbb.bbb",
    "bbbbbboooooobbbbbb",
    ".bbbbbeeooeebbbbb.",
    "...bbbooyyoobbb...",
    "....bboooooobb....",
    ".....bccccccb.....",
    "......cccccc......",
    "......l....l......"] },
  joyB: { y: 2, art: [
    "......bbbbbb......",
    "....bbbbbbbbbb....",
    "bb..bboooooobb..bb",
    "bbbbbbeeooeebbbbbb",
    "bbbbbbooyyoobbbbbb",
    "..bbbboooooobbbb..",
    ".....bccccccb.....",
    "......cccccc......",
    ".....l....l......."] },
  drop: { y: 2, art: [
    "bb..............bb",
    "bbb...bbbbbb...bbb",
    ".bbbbbbbbbbbbbbbb.",
    "..bbbbeeooeebbbb..",
    "....bbooyyoobb....",
    "....bbooeeoobb....",
    "......cccccc......",
    "......cccccc......",
    ".....l......l....."] },
  bud: { wings: "bud", y: 4, art: [
    "....bbbbbb........",
    "..bbbbbbbboo......",
    "..bbbbbbooeeooyy..",
    "..bbbbbbbooooo....",
    "...bbbbboooooo....",
    "......cccccc......"] },
  reveal: { wings: "mark", over: true, y: 2, art: [
    "......bbbbbb......",
    "....bbbbbbbbbb....",
    "....bbeeooeebb....",
    "....bbooyyoobb....",
    "......oooooo......",
    "......oooooo......",
    "......oooooo......",
    "......oooooo......"] },
  flyA: { wings: "mark", y: 4, art: [
    "....bbbbbb........",
    "..bbbbbbbboo......",
    "..bbbbbbooeeooyy..",
    "..bbbbbbbooooo....",
    "...bbbbboooooo....",
    "......cccccc......"] },
  flyB: { wings: "beat", y: 4, art: [
    "....bbbbbb........",
    "..bbbbbbbboo......",
    "..bbbbbbooeeooyy..",
    "..bbbbbbbooooo....",
    "...bbbbboooooo....",
    "......cccccc......"] },
  sulk: { feet: [3, 4], art: [
    "..b.b.b...........",
    "..bbbbbbbbooooyy..",
    "..bbbbbboo--oo....",
    "bbbbbbbbbo--oo....",
    "bbbbbbbboooooo....",
    "....bccccccc......"] },
  sulk2: { feet: [3, 4], art: [
    "...b.b.b..........",
    "..bbbbbbbbooooyy..",
    "b.bbbbbboo--oo....",
    "bbbbbbbbbo--oo....",
    "..bbbbbboooooo....",
    "....bccccccc......"] },
  hand: { feet: [3, 4], art: [
    ".....bbbbbbb......",
    "...bbbbbbboooo....",
    "..bbbbbbooeeooyy..",
    "bbbbbbwwwwwwww....",
    "..bbbbwwwwwwoo....",
    "....bccccccc......"] },
  bow: { feet: [2, 4], art: [
    "ww................",
    "wwww..............",
    ".wwwbbbbbb........",
    "..bbbbbbbbbb......",
    "...bbbbbbb--oo....",
    "....bb..oo--ooyy.."] },
  caught: { feet: [3, 5], art: [
    "......bbbbbb......",
    "....bbbbbbbbbb....",
    "....ooeeooeeoo....",
    "....ooeeooeeoo....",
    "....ooooyyoooo....",
    "....oooooooooo....",
    ".....cccccccc.....",
    "......cccccc......"] },
  lunge: { feet: [1, 5], art: [
    "bb................",
    "bbbb.bbbbbb.......",
    "..bbbbbbbboooo....",
    "..bbbbbbooeeooyy..",
    "...bbbbboooooo....",
    "....cccccccccc...."] },
  sit: { y: 7, hang: [3, 5], art: [
    ".....bbbbbbb......",
    "...bbbbbbbbbbb....",
    "..bbooeeooeeoo....",
    "bbbbooooyyoooo....",
    "..bbcccccccccc....",
    "....cccccccccc...."] },
  letter: { from: ["idle", 0], bits: [[14, 2, ["cyyyyyyyyc", "ccyyyyyycc", "ccccoocccc", "cccccccccc"]]] },
  yawn: { feet: [3, 4], art: [
    "......bbbbbbyy....",
    "...bbbbbbbooooyy..",
    "..bbbbbboo--ee....",
    "..bbbbbbbo--eeyy..",
    "bbbbbbbboooooo....",
    "....bccccccc......"] },
  sitB: { y: 7, hang: [3], art: [
    ".....bbbbbbb......",
    "...bbbbbbbbbbb....",
    "..bbooeeooeeoo....",
    "bbbbooooyyoooo....",
    "..bbcccccccccc....",
    "....cccccccccc...."] },
  tucked: { y: 8, art: [
    "........bbbbbb....",
    "...bbbbbbbbbbooo..",
    ".bbbbbbbbboo--oo..",
    "bbbbbbbbbboo--ooyy",
    "bbbbbbbbbbbbbbbb.."] },
  wobble: { feet: [3], art: [
    "....bbbbbb........",
    "bb.bbbbbbbb.......",
    "bbbbeeooeebb......",
    ".bbbooyyoobbbb....",
    "....oooooo..bbbb..",
    "....cccccc....bb.."] },
  wipeA: { from: ["working", 2130], bits: [[12, 6, ["cccc"]]] },
  wipeB: { from: ["working", 2130], bits: [[16, 6, ["cccc"]]] },
  kick: { feet: [3], art: [
    "...bbbbbbb........",
    ".bbbbbbbbbooo.....",
    "bbbbbbooeeooyy....",
    "bbbbbbbboooooo....",
    "bb.bbbbboooooo..ll",
    "....bbccccccllllll"] },
  sitC: { y: 7, hang: [5], art: [
    ".....bbbbbbb......",
    "...bbbbbbbbbbb....",
    "..bbooeeooeeoo....",
    "bbbbooooyyoooo....",
    "..bbcccccccccc....",
    "....cccccccccc...."] },
  dozing: { y: 8, art: [
    "........bbbbbb....",
    "...bbbbbbbbbbbbb..",
    ".bbbbbbbbbooeeoo..",
    "bbbbbbbbbbooooooyy",
    "bbbbbbbbbbbbbbbb.."] },
  nobody: { art: [] },
  joyC: { y: 2, art: [
    "......bbbbbb......",
    "....bbbbbbbbbb....",
    "bb..bb--oo--bb..bb",
    "bbbbbb--oo--bbbbbb",
    "bbbbbbooyyoobbbbbb",
    "..bbbboooooobbbb..",
    ".....bccccccb.....",
    "......cccccc......",
    ".....l....l......."] },
});
export type PoseName = keyof typeof POSES;

type Turn = {
  facing?: Facing;
  mode?: Mode;
  depth?: Depth;
  /** Half cells to the right and half rows down, for smooth flight. */
  dx?: number;
  dy?: number;
  /** How many half cells his feet trail behind his head, when he hangs by the scruff. */
  lean?: number;
  /** Half rows of him that are below the line, out of sight. */
  sink?: number;
};

const inkOf = new Map(Object.entries(palettes.dark).map(([ink, [hex]]) => [hex, ink]));
/** A cell of mascot.ts back into four half cells. */
function unpaint(c: Cell): [string, string, string, string] {
  if (c.ch === "─") return ["-", "-", "-", "-"];
  const fg = inkOf.get(String(c.fg)) ?? ".";
  const bg = c.bg === undefined ? "." : (inkOf.get(String(c.bg)) ?? ".");
  const mask = QUADS.indexOf(c.ch);
  const at = (bit: number) => (mask & bit ? fg : bg);
  return [at(1), at(2), at(4), at(8)];
}

type Grid = string[][];
const empty = (): Grid => Array.from({ length: BOX.rows * 2 }, () => Array<string>(W).fill("."));

/** The pose as half cells, facing right, with what stands or hangs in the line. */
function pixels(name: PoseName, sink: number): { grid: Grid; legs: Map<number, string> } {
  const pose: Pose = POSES[name];
  const grid = empty();
  const put = (art: string[], left: number, top: number) => art.forEach((row, y) => [...row].forEach((ink, x) => {
    const line = grid[top + y];
    if (ink !== "." && line && left + x >= 0 && left + x < W && (top + y <= GROUND || !sink)) line[left + x] = ink;
  }));
  const legs = new Map<number, string>();
  const wings = pose.wings && WINGS[pose.wings];
  const spread = () => wings && put(wings.art, (W - wings.art[0]!.length) / 2, wings.y + sink);
  if (!pose.over) spread();
  if (pose.from) {
    const [state, t] = pose.from;
    const f = robin({ size: "perch", state, t });
    [...f.rows, f.feet].forEach((row, y) => row.forEach((c, x) => {
      if (c.ch === "┴") {
        if (!pose.feet) legs.set(INSET + x, "┴");
      } else {
        const [a, b, d, e] = unpaint(c);
        put([a + b, d + e], (INSET + x) * 2, GROUND - 6 + y * 2 + sink);
      }
    }));
  }
  if (pose.art?.[0]) put(pose.art, (W - pose.art[0].length) / 2, (pose.y ?? GROUND - pose.art.length) + sink);
  if (pose.over) spread();
  for (const [x, y, art] of pose.bits ?? []) put(art, INSET * 2 + x, GROUND - 6 + y + sink);
  if (!sink) {
    for (const f of pose.feet ?? []) legs.set(INSET + f, "┴");
    for (const f of pose.hang ?? []) legs.set(INSET + f, "┬");
  }
  if (sink) legs.clear();
  return { grid, legs };
}

/** A picture of mascot.ts, moved into the box. */
export function boxed(rows: Cell[][], feet: Cell[]): Cell[][] {
  const out = Array.from({ length: BOX.rows }, () => Array.from({ length: BOX.cols }, (): Cell => ({ ch: " " })));
  [...rows, feet].forEach((row, y) => row.forEach((c, x) => { out[BOX.rows - rows.length - 1 + y]![INSET + x] = c; }));
  return out;
}

const still = new Map<string, Cell[][]>();

/** One frame of BOX.cols by BOX.rows cells. A space means: leave what is there. */
export function paint(name: PoseName, turn: Turn = {}): Cell[][] {
  const { facing = "right", mode = "dark", depth = "true", dx = 0, dy = 0, lean = 0, sink = 0 } = turn;
  const key = [name, facing, mode, depth, dx, dy, lean, sink].join(" ");
  const known = still.get(key);
  if (known) return known;
  const { grid, legs } = pixels(name, sink);
  const turned = facing === "left" ? grid.map((row) => row.toReversed()) : grid;
  const moved = turned.map((_, y) => {
    const row = turned[y - dy] ?? [];
    const slide = dx + Math.round((lean * Math.max(0, y - SCRUFF.row * 2 - 1)) / 7);
    return Array.from({ length: W }, (_, x) => row[x - slide] ?? ".");
  });
  const color = (ink: string): Color => {
    const [hex, index] = palettes[mode][(ink === "m" ? (mode === "dark" ? "c" : "w") : ink) as keyof (typeof palettes)["dark"]];
    return depth === "256" ? index : hex;
  };
  const out = Array.from({ length: BOX.rows }, (_, y) => Array.from({ length: BOX.cols }, (_, x): Cell => {
    const leg = y === BOX.rows - 1 ? legs.get(facing === "left" ? BOX.cols - 1 - x : x) : undefined;
    if (leg) return depth === "none" ? { ch: leg } : { ch: leg, fg: color("l"), ...(leg === "┬" && { bg: color("c") }) };
    return cell([moved[2 * y]![2 * x]!, moved[2 * y]![2 * x + 1]!, moved[2 * y + 1]![2 * x]!, moved[2 * y + 1]![2 * x + 1]!], color, depth);
  }));
  still.set(key, out);
  return out;
}

const QUADS = " ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█";

/** Four half cells to one character. A cell holds two colours, so between two half cells of flight the rarest one gives way. */
function cell(q: string[], color: (ink: string) => Color, depth: Depth): Cell {
  if (q.every((c) => c === "-")) return depth === "none" ? { ch: "▇" } : { ch: "─", fg: color("e"), bg: color("o") };
  const open = q.map((c) => (c === "-" ? "e" : c));
  const count = (ink: string) => open.filter((c) => c === ink).length;
  const inks = [...new Set(open)].sort((a, b) => Number(b === "e") - Number(a === "e") || count(b) - count(a)).slice(0, 2);
  const near = open.map((c) => (inks.includes(c) ? c : inks.find((i) => i !== "e")!));
  const shape = (on: (ink: string) => boolean) => QUADS[near.reduce((mask, c, i) => mask | (on(c) ? 1 << i : 0), 0)]!;
  if (depth === "none") return { ch: shape((c) => c !== "." && c !== "e") };
  const solid = [...new Set(near)].filter((c) => c !== ".");
  if (!solid.length) return { ch: " " };
  const fg = solid[0]!;
  return solid.length > 1 ? { ch: shape((c) => c === fg), fg: color(fg), bg: color(solid[1]!) } : { ch: shape((c) => c === fg), fg: color(fg) };
}
