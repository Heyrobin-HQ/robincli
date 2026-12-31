/**
 * Robin, the bird who stands on the prompt: how he looks in each state, in three sizes, as cells of a terminal.
 *
 * One character of a drawing is half a cell wide and half a cell high. A cell holds two colours, and empty ground counts as
 * one of them. No pose lasts less than 125 ms, and a state that has settled asks for no more frames.
 */
import type { Cell, Color } from "../look/cell.ts";
import type { Mode } from "../look/themes.ts";

export type Size = "tiny" | "perch" | "home";
export type State = "idle" | "listening" | "thinking" | "working" | "asking" | "done" | "error" | "low" | "used" | "hello";
/** How many colours the terminal has: all, a palette of 256, or none (NO_COLOR). */
export type Depth = "true" | "256" | "none";
export type Facing = "right" | "left";

export type Options = {
  size: Size;
  state: State;
  /** Milliseconds since the state began. */
  t: number;
  facing?: Facing;
  mode?: Mode;
  depth?: Depth;
  /** Reduced motion: the still pose of the state, no next frame. */
  still?: boolean;
};

export type Frame = {
  /** The bird, always the same number of rows and columns for a size. */
  rows: Cell[][];
  /** Its legs, one row, drawn into the line it stands on. Empty for tiny. A space means "leave the line alone". */
  feet: Cell[];
  width: number;
  /** Milliseconds until the picture changes, or null when it stays as it is. */
  next: number | null;
};

type Ink = "b" | "w" | "o" | "c" | "e" | "h" | "y" | "l";
/** [true colour, 256 colour] */
type Palette = Record<Ink, [string, number]>;

export const palettes: Record<Mode, Palette> = {
  dark: { b: ["#957a68", 137], w: ["#735d50", 95], o: ["#ff8b3d", 208], c: ["#f3e4cf", 230], e: ["#1a120e", 233], h: ["#fff4e4", 230], y: ["#e3c08f", 180], l: ["#b98f6b", 137] },
  light: { b: ["#6b5347", 95], w: ["#523f35", 238], o: ["#f58232", 208], c: ["#ead4b7", 223], e: ["#1a120e", 233], h: ["#fff4e4", 230], y: ["#8f5a30", 94], l: ["#8a6a52", 95] },
};

// One character is half a cell wide and half a cell tall.
// b back, w wing, o orange, c belly, e eye, h the light in it, y beak, l leg, - closed eye, . nothing
type Pose = {
  art: string[];
  /** Cells of the line that carry a leg. */
  feet: number[];
  /** Settled on the line instead of standing: what fills the half row above it. */
  sits?: string;
};

const PERCH = {
  stand: { feet: [3, 4], art: [
    ".....bbbbbbb......",
    "...bbbbbbboooo....",
    "..bbbbbbooeeooyy..",
    "bbbbbbbbbooooo....",
    "..bbbbbboooooo....",
    "....bccccccc......"] },
  blink: { feet: [3, 4], art: [
    ".....bbbbbbb......",
    "...bbbbbbboooo....",
    "..bbbbbboo--ooyy..",
    "bbbbbbbbbo--oo....",
    "..bbbbbboooooo....",
    "....bccccccc......"] },
  text: { feet: [3, 4], art: [
    ".....bbbbb........",
    "...bbbbbbbbb......",
    "..bbbbbbbboooo....",
    "bbbbbbbbooeeoo....",
    "..bbbbbbooooooyy..",
    "....bccccccc......"] },
  up: { feet: [3, 4], art: [
    ".....bbbbbbb......",
    "...bbbbbbbooooyy..",
    "..bbbbbbooeeoo....",
    "..bbbbbbbooooo....",
    "bbbbbbbboooooo....",
    "....bccccccc......"] },
  upblink: { feet: [3, 4], art: [
    ".....bbbbbbb......",
    "...bbbbbbbooooyy..",
    "..bbbbbboo--oo....",
    "..bbbbbbbo--oo....",
    "bbbbbbbboooooo....",
    "....bccccccc......"] },
  crouch: { feet: [3, 4], art: [
    "..................",
    "....bbbbbbbb......",
    "..bbbbbbbooooo....",
    "bbbbbbbbooeeooyy..",
    "bbbbbbbboooooo....",
    "...bbccccccc......"] },
  air: { feet: [], art: [
    "......bbbbbb......",
    "....bbbbbboooo....",
    "bbbbbbbbooeeooyy..",
    ".bbbbbbbbooooo....",
    "..bbbbbboooooo....",
    "......cccccc......"] },
  peck: { feet: [3, 4], art: [
    "bb................",
    "bbb.bbbbbb........",
    ".bbbbbbbbbbb......",
    "..bbbbbbbboooo....",
    "...bbbbbooeeoo....",
    "......ccoooooyyy.."] },
  tilt: { feet: [3, 5], art: [
    "....bbbbbb........",
    "..bbbbbbbbbbbb....",
    "..bbooooooeeoo....",
    "bbbbooeeoooooo....",
    "..bbooooyyooo.....",
    "....cccccccc......"] },
  front: { feet: [3, 5], art: [
    ".....bbbbbbb......",
    "...bbbbbbbbbbb....",
    "..bbooeeooeeoo....",
    "bbbbooooyyoooo....",
    "..bboooooooooo....",
    "....cccccccc......"] },
  wings: { feet: [], art: [
    "bbbb..........bbbb",
    "bbbbb........bbbbb",
    "bbbbbb......bbbbbb",
    ".bbbbboooooobbbbb.",
    "...bbboooooobbb...",
    "......cccccc......"] },
  ruffled: { feet: [3, 4], art: [
    "..b.b.bb..........",
    "..bbbbbbbboooo....",
    "b.bbbbbbooeeooyy..",
    "bbbbbbbbbooooo....",
    "b.bbbbbboooooo....",
    "..bbcccccccc......"] },
  drowsy: { feet: [3, 4], art: [
    "..................",
    "....bbbbbbbb......",
    "..bbbbbbbooooo....",
    "bbbbbbbboo--oo....",
    "bbbbbbbbooooooyy..",
    "...bbccccccc......"] },
  asleep: { feet: [], sits: "..bbbbbbcccccc....", art: [
    "..................",
    "..................",
    "....bbbbbbbb......",
    "..bbbbbbbbbooo....",
    "bbbbbbbboo--oo....",
    "bbbbbbbboo--ooyy.."] },
  spread: { feet: [], art: [
    "......bbbbbb......",
    "bbb..bbbbbbbb..bbb",
    "bbbbbboeooeobbbbbb",
    ".bbbbbooyyoobbbbb.",
    "......oooooo......",
    "......cccccc......"] },
  ruffled2: { feet: [3, 4], art: [
    "...bb.b.b.........",
    "...bbbbbbboooo....",
    ".b.bbbbbooeeooyy..",
    "bbbbbbbbbooooo....",
    ".b.bbbbboooooo....",
    "..b.cccccccc......"] },
} satisfies Record<string, Pose>;
type PoseName = keyof typeof PERCH;

const HOME = {
  stand: { feet: [8, 11], art: [
    "............................................",
    "............bbbbbbbbbbbbbb..................",
    ".........bbbbbbbbbbbbbbbbbbb................",
    ".......bbbbbbbbbbbbbbbbooooooo..............",
    "......bbbbbbbbbbbbbbbooooooooooo............",
    ".....bbbbbbbbbbbbbbooooooooooooo............",
    ".....bbbbbbbbbbbbboooooooeeheooooyyyyy......",
    "...bbbbbbbbbbbbbbwooooooeeeeeeoooyyyyyyy....",
    "bbbbbbbbwwwwwwwwwwwooooooeeeeoooo...........",
    "bbbbbbwwwwwwwwwwwwwoooooooooooooo...........",
    ".bbbwwwwwwwwwwwwwwooooooooooooooo...........",
    "....wwwwwwwwwwwwbboooooooooooooo............",
    ".......bbbbbbbbbbbbbooooooooooo.............",
    "........bbcccccccccccccccccccc..............",
    "..........ccccccccccccccccc.................",
    "..............cccccccccc...................."] },
  blink: { feet: [8, 11], art: [
    "............................................",
    "............bbbbbbbbbbbbbb..................",
    ".........bbbbbbbbbbbbbbbbbbb................",
    ".......bbbbbbbbbbbbbbbbooooooo..............",
    "......bbbbbbbbbbbbbbbooooooooooo............",
    ".....bbbbbbbbbbbbbbooooooooooooo............",
    ".....bbbbbbbbbbbbboooooo------oooyyyyy......",
    "...bbbbbbbbbbbbbbwoooooo------oooyyyyyyy....",
    "bbbbbbbbwwwwwwwwwwwoooooooooooooo...........",
    "bbbbbbwwwwwwwwwwwwwoooooooooooooo...........",
    ".bbbwwwwwwwwwwwwwwooooooooooooooo...........",
    "....wwwwwwwwwwwwbboooooooooooooo............",
    ".......bbbbbbbbbbbbbooooooooooo.............",
    "........bbcccccccccccccccccccc..............",
    "..........ccccccccccccccccc.................",
    "..............cccccccccc...................."] },
  text: { feet: [8, 11], art: [
    "............................................",
    "............bbbbbbbbbbbbbb..................",
    ".........bbbbbbbbbbbbbbbbbbb................",
    ".......bbbbbbbbbbbbbbbbbbbbbb...............",
    "......bbbbbbbbbbbbbbbbbboooooooo............",
    ".....bbbbbbbbbbbbbbbbooooooooooo............",
    ".....bbbbbbbbbbbbbboooooooooooooo...........",
    "bbbbbbbbbbbbwwwwwwooooooooooooooo...........",
    "bbbbbbbwwwwwwwwwwwwooooooooeeheooyyy........",
    "bbbbwwwwwwwwwwwwwwwoooooooeeeeeeoyyyyyyy....",
    "...wwwwwwwwwwwwwwwoooooooooeeeeoo...........",
    ".....wwwwwwwwwwboooooooooooooooo............",
    ".......bbbbbbbbbbbooooooooooooo.............",
    "........bbcccccccccccccccccccc..............",
    "..........ccccccccccccccccc.................",
    "..............cccccccccc...................."] },
  up: { feet: [8, 11], art: [
    "............................................",
    "............bbbbbbbbbbb.....................",
    ".........bbbbbbbbbbbbboooooo................",
    ".......bbbbbbbbbbbbboooooooooo..............",
    "......bbbbbbbbbbbbbooooooeeheoooyyyyyyyy....",
    ".....bbbbbbbbbbbbbooooooeeeeeeooyyyyyy......",
    ".....bbbbbbbbbbbbooooooooeeeeoooo...........",
    "....bbbbbbbbbbbbboooooooooooooooo...........",
    "..bbbbbbbbwwwwwwwwwoooooooooooooo...........",
    "bbbbbbbwwwwwwwwwwwwwooooooooooooo...........",
    "bbbbbwwwwwwwwwwwwwboooooooooooooo...........",
    "..bbwwwwwwwwwwwwwbbboooooooooooo............",
    "......wwwwwwwwbbbbbbbbooooooooo.............",
    ".........wcccccccccccccccccccc..............",
    "..........ccccccccccccccccc.................",
    "..............cccccccccc...................."] },
  upblink: { feet: [8, 11], art: [
    "............................................",
    "............bbbbbbbbbbb.....................",
    ".........bbbbbbbbbbbbboooooo................",
    ".......bbbbbbbbbbbbboooooooooo..............",
    "......bbbbbbbbbbbbbooooo------ooyyyyyyyy....",
    ".....bbbbbbbbbbbbboooooo------ooyyyyyy......",
    ".....bbbbbbbbbbbboooooooooooooooo...........",
    "....bbbbbbbbbbbbboooooooooooooooo...........",
    "..bbbbbbbbwwwwwwwwwoooooooooooooo...........",
    "bbbbbbbwwwwwwwwwwwwwooooooooooooo...........",
    "bbbbbwwwwwwwwwwwwwboooooooooooooo...........",
    "..bbwwwwwwwwwwwwwbbboooooooooooo............",
    "......wwwwwwwwbbbbbbbbooooooooo.............",
    ".........wcccccccccccccccccccc..............",
    "..........ccccccccccccccccc.................",
    "..............cccccccccc...................."] },
  crouch: { feet: [8, 11], art: [
    "............................................",
    "............................................",
    "............................................",
    "............bbbbbbbbbbbbbb..................",
    "........bbbbbbbbbbbbbbbbbbboo...............",
    "......bbbbbbbbbbbbbbbbboooooooo.............",
    ".....bbbbbbbbbbbbbbbooooooooooooo...........",
    "....bbbbbbbbbbbbbbbooooooooooooooo..........",
    "...bbbbbbbbbbbbbbboooooooeeheoooooyyyy......",
    "bbbbbbbbwwwwwwwwwwwoooooeeeeeeooooyyyyyy....",
    "bbbbwwwwwwwwwwwwwwwooooooeeeeooooo..........",
    ".bbwwwwwwwwwwwwwwwoooooooooooooooo..........",
    ".....wwwwwwwwwbcccooooooooooooooo...........",
    "......bwwwcccccccccccccccccccco.............",
    ".........cccccccccccccccccccc...............",
    ".............cccccccccccc..................."] },
  air: { feet: [], art: [
    "............................................",
    "............bbbbbbbbbbbbbb..................",
    ".........bbbbbbbbbbbbbbbbbbo................",
    "........bbbbbbbbbbbbbbbooooooo..............",
    ".......bbbbbbbbbbbbbboooooooooo.............",
    "......bbbbbbbbbbbbbooooooooooooo............",
    "....bbbbbwwwwwbbbboooooooeeheoooyyyyyy......",
    ".bwwwwwwwwwwwwwwwwwoooooeeeeeeoooyyyyyyy....",
    "bbbbwwwwwwwwwwwwwwwwoooooeeeeoooo...........",
    "..bbbbwwwwwwwwwwwwwooooooooooooo............",
    ".....bbbbbwwwwwwbboooooooooooooo............",
    "......bbbbbbbbbbbbboooooooooooo.............",
    "........bbbbbbbbbbbcoooooooooo..............",
    ".........bcccccccccccccccccc................",
    "...........ccccccccccccccc..................",
    "................cccccc......................"] },
  peck: { feet: [8, 11], art: [
    "............................................",
    "............................................",
    "...........bbbbbbbbbbbbbbb..................",
    ".........bbbbbbbbbbbbbbbbbbbb...............",
    "..bbbbbbbbbbbbbbbbbbbbbbbbbbbbb.............",
    ".bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb............",
    "..bbbbbbbwwbbbbbbbbbbbbbbooooobb............",
    "..wwwwwwwwwwwwwwwbbbooooooooooooo...........",
    "....wwwwwwwwwwwwwwwwoooooeeheoooo...........",
    "....bbwwwwwwwwwwwwwoooooeeeeeeooo...........",
    ".....bbbbbwwwwwwoooooooooeeeeoooo...........",
    ".....bbbbbbbbboooooooooooooooooo............",
    "......bbbbbbbboooooooooooooooooyyy..........",
    "........bbccccccccccccccccccccyyyyyyyy......",
    "..........cccccccccccccccccc................",
    ".............ccccccccccc...................."] },
  drowsy: { feet: [8, 11], art: [
    "............................................",
    "............................................",
    "............bbbbbbbbbbbbb...................",
    ".........bbbbbbbbbbbbbbbbbbbb...............",
    ".......bbbbbbbbbbbbbbbbbbbbbbb..............",
    ".....bbbbbbbbbbbbbbbbbbboooooooo............",
    ".....bbbbbbbbbbbbbbbboooooooooooo...........",
    "....bbbbbbbbbbbbbbbooooooooooooooo..........",
    "bbbbbbbbbbbwwwwwwwwooooo------oooo..........",
    "bbbbbbbwwwwwwwwwwwwooooo------oooo..........",
    "bbbbwwwwwwwwwwwwwwwoooooooooooooooyy........",
    "..wwwwwwwwwwwwwwwooooooooooooooooyyyyyyy....",
    "......bbbbbbbbbcccoooooooooooooo............",
    ".......bbccccccccccccccccccccc..............",
    "..........cccccccccccccccccc................",
    ".............ccccccccccc...................."] },
  asleep: { feet: [], sits: "....bbbbbbbbbbcccccccccccccccccccc..........", art: [
    "............................................",
    "............................................",
    "............................................",
    "............................................",
    "............................................",
    "............................................",
    "..........bbbbbbbbbbbbbbbbbb................",
    "......bbbbbbbbbbbbbbbbbbbbbbb...............",
    "....bbbbbbbbbbbbbbbbbbbbboooooooo...........",
    "...bbbbbbbbbbbbbbbbboooooooooooooo..........",
    "..bbbbbbbbbbbbbbbbwooooooo------ooo.........",
    "bbbbbbbbwwwwwwwwwwwwoooooo------ooo.........",
    "bbbbwwwwwwwwwwwwwwwooooooooooooooooyyy......",
    "bbbwwwwwwwwwwwwwwwooooooooooooooooyyyyyy....",
    "...bbbbbbbbbbbbbcccccccccccccccccccc........",
    "..bbbbbbbbbbbbbccccccccccccccccccccc........"] },
  front: { feet: [9, 12], art: [
    "............................................",
    "...............bbbbbbbbbbbbbb...............",
    ".............bbbbbbbbbbbbbbbbbb.............",
    "...........bbbbbbbbbbbbbbbbbbbbbb...........",
    "..........bbbbbbbboooooooobbbbbbbb..........",
    ".........bbbbbboooooooooooooobbbbbb.........",
    "........bbbbbooeeheooooooeeheoobbbbb........",
    "........bbbbooeeeeeeooooeeeeeeoobbbb........",
    "........bbbboooeeeeooooooeeeeooobbbb........",
    "........bbboooooooooyyyyooooooooobbb........",
    ".........bbboooooooooyyooooooooobbb.........",
    ".........bbboooooooooooooooooooobbb.........",
    "..........bboooooooooooooooooooobb..........",
    "............cccccccccccccccccccc............",
    "..............cccccccccccccccc..............",
    ".................cccccccccc................."] },
  tilt: { feet: [9, 12], art: [
    "............................................",
    "...............bbbbbbbbbbbbb................",
    "............bbbbbbbbbbbbbbbbbbb.............",
    "...........bbbbbbbbbbbbbbbbbbbbbb...........",
    ".........bbbbbbbbbooooooooobbbbbbb..........",
    ".........bbbbbbooooooooooooooobbbbb.........",
    "........bbbbbboooooooooooeeheoobbbbb........",
    "........bbbbboooooooooooeeeeeeoobbbb........",
    "........bbbboooeeheooooooeeeeoooobbb........",
    "........bbbbooeeeeeeooooooooooooobbb........",
    ".........bbboooeeeeooyyyyoooooooobbb........",
    ".........bbbboooooooooyyooooooooobb.........",
    "...........bbboooooooooooooooooobb..........",
    "............cccccccccccccccccccc............",
    "..............ccccccccccccccccc.............",
    ".................cccccccccc................."] },
  spread: { feet: [], art: [
    "............................................",
    "...............bbbbbbbbbbbbbb...............",
    ".............bbbbbbbbbbbbbbbbbb.............",
    "...........bbbbbbbbbbbbbbbbbbbbbb...........",
    "..........bbbbbbbboooooooobbbbbbbb..........",
    ".........bbbbbboooooooooooooobbbbbb.........",
    ".....wwwbbbbbooeeheooooooeeheoobbbbbwww.....",
    "..wwwwwwbbbbooeeeeeeooooeeeeeeoobbbbwwwwww..",
    "wwwwwwwwbbbboooeeeeooooooeeeeooobbbbwwwwwwww",
    "wwwwwwwwbbboooooooooyyyyooooooooobbbwwwwwwww",
    "...wwwwwwbbboooooooooyyooooooooobbbwwwwww...",
    ".....wwwwbbboooooooooooooooooooobbbwwww.....",
    "..........bboooooooooooooooooooobb..........",
    "............cccccccccccccccccccc............",
    "..............cccccccccccccccc..............",
    ".................cccccccccc................."] },
  wings: { feet: [], art: [
    "bbbbbbbbbbb......................bbbbbbbbbbb",
    "bbbbbbbbbbbb....................bbbbbbbbbbbb",
    "bbbbbbbbbbbbb..................bbbbbbbbbbbbb",
    "bbbbbbbbbbbbbb................bbbbbbbbbbbbbb",
    "bbbbbbbbbbbbbbb..............bbbbbbbbbbbbbbb",
    "bbbbbbbbbbbbbbb..............bbbbbbbbbbbbbbb",
    "bbbbbbbbbbbbbbbb............bbbbbbbbbbbbbbbb",
    "bbbbbbbbbbbbbbbbb..........bbbbbbbbbbbbbbbbb",
    "..bbbbbbbbbbbbbbbboooooooobbbbbbbbbbbbbbbb..",
    ".....bbbbbbbbbbboooooooooooobbbbbbbbbbb.....",
    ".......bbbbbbbboooooooooooooobbbbbbbb.......",
    "..........bbbboooooooooooooooobbbb..........",
    ".............boooooooooooooooob.............",
    "..............cccccccccccccccc..............",
    "................cccccccccccc................",
    "....................cccc...................."] },
  ruffled: { feet: [8, 11], art: [
    "............................................",
    "...............b............................",
    "..............bbbb..........................",
    ".......bbb..bbbbbbbbbbbbb...................",
    ".......bbbbbbbbbbbbbbbbbbbbb................",
    ".......bbbbbbbbbbbbbbboooooooo..............",
    "....bbbbbbbbbbbbbbbboooooooooooo............",
    ".....bbbbbbbbbbbbbbooooooooooooo............",
    "....bbbbbbbbbbbbbboooooooeeheooooyyyyy......",
    "bbbbbbbbbwwwwwwwwwwoooooeeeeeeoooyyyyyyy....",
    "bbbbbbwwwwwwwwwwwwwooooooeeeeoooo...........",
    "..bbbwwwwwwwwwwwwwoooooooooooooo............",
    "......wwwwwwwwbcccooooooooooooo.............",
    "......bwwwcccccccccccccccccccc..............",
    "..........cccccccccccccccccc................",
    ".............ccccccccccc...................."] },
  ruffled2: { feet: [8, 11], art: [
    "............................................",
    "..................bb........................",
    "..........bbb....bbbb.......................",
    "..........bbbbbbbbbbbbbbb...................",
    ".........bbbbbbbbbbbbbbbbbbb................",
    ".....bbbbbbbbbbbbbbbbboooooooo..............",
    "......bbbbbbbbbbbbbboooooooooooo............",
    "...bbbbbbbbbbbbbbbbooooooooooooo............",
    "...bbbbbbbbbbbbbbboooooooeeheooooyyyyy......",
    "bbbbbbbbbwwwwwwwwwwoooooeeeeeeoooyyyyyyy....",
    "bbbbbbwwwwwwwwwwwwwooooooeeeeoooo...........",
    "..bbbwwwwwwwwwwwwwoooooooooooooo............",
    "......wwwwwwwwbcccooooooooooooo.............",
    "........bbcccccccccccccccccccc..............",
    ".......bbbcccccccccccccccccc................",
    ".............ccccccccccc...................."] },
} satisfies Record<PoseName, Pose>;

const TINY: Partial<Record<PoseName, string[]>> & { stand: string[] } = {
  stand: [".bbboeooyy", "bbbboooo.."],
  blink: [".bbbooooyy", "bbbboooo.."],
  text: [".bbboooo..", "bbbboeooyy"],
  peck: ["bbbbooo...", ".bbboeooyy"],
  drowsy: [".bbboooo..", "bbbbooooyy"],
  asleep: [".bbbbbbb..", "bbbbbboo.."],
  air: ["b.bboeooyy", ".bbboooo.."],
  wings: ["b.bboeooyy", "bbbboooo.."],
  ruffled: ["b.b.oeooyy", ".bbboooo.."],
  ruffled2: [".b.boeooyy", "bbbboooo.."],
};

type Step = [pose: PoseName, ms: number];
type Script = { intro: Step[]; loop?: Step[]; still: PoseName };

const SCRIPTS: Record<State, Script> = {
  idle: { still: "stand", intro: [], loop: [["stand", 6400], ["blink", 125], ["stand", 8800], ["blink", 125], ["stand", 250], ["blink", 125], ["stand", 7300], ["blink", 125]] },
  listening: { still: "text", intro: [["text", 0]] },
  thinking: { still: "up", intro: [["stand", 125]], loop: [["up", 2100], ["upblink", 125], ["up", 1300], ["stand", 900], ["blink", 125], ["stand", 350]] },
  // A look at the work, a hop, a peck. As long as one pass of the light along the line (look/light.ts), so both keep step.
  working: { still: "text", intro: [], loop: [["text", 900], ["crouch", 125], ["air", 125], ["crouch", 125], ["stand", 600], ["text", 250], ["peck", 125], ["text", 125], ["peck", 150], ["text", 900], ["stand", 1100], ["blink", 125], ["stand", 800]] },
  asking: { still: "tilt", intro: [["front", 250], ["tilt", 0]] },
  done: { still: "front", intro: [["crouch", 125], ["wings", 125], ["spread", 125], ["wings", 125], ["spread", 125], ["front", 0]] },
  error: { still: "ruffled", intro: [["crouch", 125], ["ruffled", 125], ["ruffled2", 125], ["ruffled", 0]] },
  low: { still: "drowsy", intro: [["blink", 400]], loop: [["drowsy", 4200], ["blink", 250], ["stand", 1500], ["blink", 500]] },
  used: { still: "asleep", intro: [["blink", 300], ["drowsy", 500], ["asleep", 0]] },
  hello: { still: "stand", intro: [["wings", 200], ["spread", 125], ["crouch", 150], ["stand", 0]] },
};

const sum = (steps: Step[]) => steps.reduce((n, [, ms]) => n + ms, 0);

function locate(steps: Step[], t: number): { pose: PoseName; left: number } {
  for (const [pose, ms] of steps) {
    if (t < ms) return { pose, left: ms - t };
    t -= ms;
  }
  return { pose: steps.at(-1)![0], left: 0 };
}

const cache = new Map<string, { rows: Cell[][]; feet: Cell[]; width: number }>();

export function robin({ size, state, t, facing = "right", mode = "dark", depth = "true", still = false }: Options): Frame {
  const { intro, loop, still: rest } = SCRIPTS[state];
  const show = (pose: PoseName, next: number | null): Frame => ({ ...draw(size, pose, facing, mode, depth), next });
  if (still) return show(rest, null);
  const since = Math.max(0, t) - sum(intro);
  if (since >= 0 && !loop) return show(rest, null);
  const { pose, left } = since < 0 || !loop ? locate(intro, Math.max(0, t)) : locate(loop, since % sum(loop));
  return show(pose, Math.max(1, Math.ceil(left)));
}

const QUADS = " ▘▝▀▖▌▞▛▗▚▐▜▄▙▟█";

function draw(size: Size, pose: PoseName, facing: Facing, mode: Mode, depth: Depth) {
  const key = `${size} ${pose} ${facing} ${mode} ${depth}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const p: Pose = size === "tiny" ? { art: TINY[pose] ?? TINY.stand, feet: [] } : (size === "home" ? HOME : PERCH)[pose];
  const turned = (r: string) => (facing === "left" ? [...r].reverse().join("") : r);
  const art = p.art.map(turned);
  const width = art[0]!.length / 2;
  const color = (ink: string): Color => { const [hex, index] = palettes[mode][ink as Ink]; return depth === "256" ? index : hex; };
  const rows: Cell[][] = [];
  for (let y = 0; y < art.length; y += 2) rows.push(Array.from({ length: width }, (_, x) => cell([art[y]![2 * x]!, art[y]![2 * x + 1]!, art[y + 1]![2 * x]!, art[y + 1]![2 * x + 1]!], color, depth)));
  const legs = p.feet.map((f) => (facing === "left" ? width - 1 - f : f));
  const sits = turned(p.sits ?? ".".repeat(2 * width));
  const feet: Cell[] = size === "tiny" ? [] : Array.from({ length: width }, (_, x) => {
    if (legs.includes(x)) return depth === "none" ? { ch: "┴" } : { ch: "┴", fg: color("l") };
    return cell([sits[2 * x]!, sits[2 * x + 1]!, ".", "."], color, depth);
  });
  const out = { rows, feet, width };
  cache.set(key, out);
  return out;
}

/** Four quarters to one character. A cell holds two colours at most; nothing counts as one of them. */
function cell(q: string[], color: (ink: string) => Color, depth: Depth): Cell {
  const inks = [...new Set(q)];
  if (depth === "none") {
    // Without colour it is one solid shape with the eye left open. A closed eye is a slit.
    if (inks.includes("-")) return { ch: "▇" };
    return { ch: QUADS[q.reduce((m, c, i) => m | (".e".includes(c) ? 0 : 1 << i), 0)]! };
  }
  if (inks.includes("-")) return { ch: "─", fg: color("e"), bg: color(inks.find((c) => c !== "-") ?? "o") };
  const solid = inks.filter((c) => c !== ".");
  if (inks.length > 2) throw new Error(`three colours in one cell: ${q.join("")}`);
  if (!solid.length) return { ch: " " };
  const fg = solid[0]!;
  const ch = QUADS[q.reduce((m, c, i) => m | (c === fg ? 1 << i : 0), 0)]!;
  return solid.length > 1 ? { ch, fg: color(fg), bg: color(solid[1]!) } : { ch, fg: color(fg) };
}
