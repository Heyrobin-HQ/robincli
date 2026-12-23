/**
 * The small things the robin has about it, so what a turn is doing can be seen at a glance: a thought with its dots
 * while the model thinks, a magnifying glass for a search of the web, a turning globe while a page is fetched, a
 * sheet of paper it reads or pecks lines onto, dust when it runs a command, a spark for a tool, a question mark when
 * it needs an answer, and a few z's once it has dozed off.
 *
 * They are drawn in the robin's pixels (half a cell each way, so about twice as tall as wide: a circle is drawn
 * twice as wide as it is high). A cell shows two colours at most, so each prop keeps to one colour and a second
 * only well inside it.
 */
import type { Sprite } from "./cells.ts";

const PAPER = 0xece8e2;
const FAINT = 0xbdb8b2;
const DARK = 0x3a3431;
const GRAY = 0x918d89;
const BRAND = 0xf3a172;
const BLUE = 0x83befd;
const SEA = 0x5f96dc;
const LAND = 0x94c79e;
const GLASS = 0x26384c;
const WOOD = 0xbc8c6c;
const GOLD = 0xf6d37c;
const DUST = 0x6f6a66;

/** Rows of letters into pixels; a letter with no colour is see-through. */
function draw(rows: readonly string[], ink: Record<string, number>): Sprite {
  const w = Math.max(...rows.map((row) => row.length));
  const px = new Int32Array(w * rows.length).fill(-1);
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) {
      const color = ink[row[x]!];
      if (color !== undefined) px[y * w + x] = color;
    }
  });
  return { w, h: rows.length, px };
}

const cache = new Map<string, Sprite>();
function kept(key: string, make: () => Sprite): Sprite {
  let made = cache.get(key);
  if (!made) {
    made = make();
    cache.set(key, made);
  }
  return made;
}

const CLOUD = ["....LLLLL....LLLL...", "..LLLLLLLLLLLLLLLLL.", "LLLLLLLLLLLLLLLLLLLL", "LLLLaaLLLLbbLLLLccLL", "..LLLLLLLLLLLLLLLLL.", "....LLLLLLLLLLLL...."];
const THOUGHT_ABOVE = [...CLOUD, "", "..............SSS", "", "..................TT"];
const THOUGHT_BESIDE = [...CLOUD.slice(0, 5), `${CLOUD[5]}SSS`, "......................TT"];

/**
 * A thought: two puffs and a cloud, the puffs first as it forms, then three dots taking turns. `above` puts it over
 * the head (its last puff is the bottom right corner); otherwise it lies beside the head.
 */
export function thought(above: boolean, age: number): Sprite {
  const grown = age < 110 ? 1 : age < 220 ? 2 : 3;
  const dot = grown < 3 ? 3 : Math.floor((age - 220) / 300) % 4;
  return kept(`thought${above ? "^" : "<"}${grown}${dot}`, () =>
    draw(above ? THOUGHT_ABOVE : THOUGHT_BESIDE, {
      T: PAPER,
      ...(grown > 1 ? { S: PAPER } : {}),
      ...(grown > 2 ? { L: PAPER, a: dot === 0 ? DARK : FAINT, b: dot === 1 ? DARK : FAINT, c: dot === 2 ? DARK : FAINT } : {}),
    }),
  );
}

const LENS = ["..NNNNNN....", ".NggggggN...", "NggggggggN..", ".NggggggN...", "..NNNNNN....", "........HH..", "..........HH"];

/** A magnifying glass, a glint crossing it now and then. */
export function lens(age: number): Sprite {
  const glint = Math.floor(age / 140) % 9;
  return kept(`lens${glint}`, () => {
    const rows = [...LENS];
    // The glint: two pixels of light along the top of the glass, further right each time.
    if (glint < 3) rows[1] = `${rows[1]!.slice(0, 2 + glint * 2)}WW${rows[1]!.slice(4 + glint * 2)}`;
    return draw(rows, { N: BLUE, g: GLASS, H: WOOD, W: PAPER });
  });
}

const GLOBE = ["..XXXXXX..", ".XXXXXXXX.", "XXXXXXXXXX", "XXXXXXXXXX", ".XXXXXXXX.", "..XXXXXX.."];
const LANDS = ["VV......VVV.........", "VVVV....VVVV...VV...", ".VVV.....VV...VVVV..", "..VV....VVV....VVV..", "..V......VV.....V...", "........V..........."];

/** A globe, turning. */
export function globe(age: number): Sprite {
  const turn = Math.floor(age / 150) % 20;
  return kept(`globe${turn}`, () => draw(GLOBE.map((row, y) => [...row].map((ch, x) => (ch === "X" ? (LANDS[y]![(x + turn) % 20] === "V" ? "V" : "N") : ".")).join("")), { N: SEA, V: LAND }));
}

const PAGE = ["PPPPPPPPP.", "PaaaaaaPPP", "PPPPPPPPPP", "PbbbbbbbPP", "PPPPPPPPPP", "PcccccPPPP", "PPPPPPPPPP"];

/** A sheet with `written` of its three lines on it, the line `lit` in the robin's orange. */
export function page(written: number, lit: number): Sprite {
  return kept(`page${written}${lit}`, () => {
    const line = (index: number) => (index >= written ? PAPER : index === lit ? BRAND : GRAY);
    return draw(PAGE, { P: PAPER, a: line(0), b: line(1), c: line(2) });
  });
}

const DUSTS = [["....dd", "dd...."], ["..dd....", "......dd", "dd......"], ["dd....dd", "........", "....dd.."]];

/** Dust kicked up behind running feet. */
export function dust(age: number): Sprite {
  const frame = Math.floor(age / 90) % DUSTS.length;
  return kept(`dust${frame}`, () => draw(DUSTS[frame]!, { d: DUST }));
}

const SPARKS = [["..Y..", ".YYY.", "..Y.."], [".....", "..Y..", "....."], ["Y...Y", "..Y..", "Y...Y"]];

/** A spark, twinkling. */
export function spark(age: number): Sprite {
  const frame = Math.floor(age / 160) % SPARKS.length;
  return kept(`spark${frame}`, () => draw(SPARKS[frame]!, { Y: GOLD }));
}

const QUESTION = [".OOOO.", "OO..OO", "...OO.", "..OO..", "......", "..OO.."];

/** A question mark. */
export function question(): Sprite {
  return kept("question", () => draw(QUESTION, { O: BRAND }));
}

// A pixel is twice as tall as it is wide: a z needs four rows for its slant to show, and is drawn wide to stay square.
const SNOOZE = [
  ["", ".......ZZZZZZZ", "..........ZZZ.", "........ZZZ...", ".......ZZZZZZZ", "", "zzzzz", "...zz", "zz...", "zzzzz"],
  [".......ZZZZZZZ", "..........ZZZ.", "........ZZZ...", ".......ZZZZZZZ", "", ".zzzzz", "....zz", ".zz...", ".zzzzz", ""],
];

/** z's, drifting. */
export function snooze(age: number): Sprite {
  const frame = Math.floor(age / 900) % SNOOZE.length;
  return kept(`snooze${frame}`, () => draw(SNOOZE[frame]!, { Z: GRAY, z: DUST }));
}
