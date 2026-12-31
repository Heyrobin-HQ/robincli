/**
 * Robin's life: what he does of his own between the states of mascot.ts, how he is carried, and how he flies home.
 *
 * Pure: no clock and no chance of its own. The same seed and the same events give the same life, however often it is looked
 * at. He never takes a key, never moves the screen, and passes behind letters instead of covering them.
 */
import type { Cell, Color } from "../look/cell.ts";
import type { Mode } from "../look/themes.ts";
import { type Depth, type Facing, palettes, robin, type Size, type State } from "./mascot.ts";
import { BOX, boxed, INSET, paint, type PoseName, SCRUFF } from "./poses.ts";

/** Where he stands: the first of his nine columns, and the way his beak points. */
type Spot = { x: number; facing: Facing };

/** The terminal as he knows it. Send a new one when it changes shape. */
export type Room = {
  cols: number;
  rows: number;
  /** How large he is drawn while he rests. Only at "perch" is there room for a life of his own. A tiny one can't be picked up. */
  size: Size;
  /** The line above the prompt, his floor: its row, first and last column. */
  line: { y: number; from: number; to: number };
  /** His own place on it. */
  home: Spot;
  cursor?: { x: number; y: number };
  /** The mark that shows how much of the plan is used. */
  usage?: { x: number; y: number };
  /** Is there something of the person's in this cell? He stands on it, never in it. Asked only now and then. */
  solid: (x: number, y: number) => boolean;
};

export type Event =
  | { type: "typing" | "sent" | "working" | "tool" | "asking" | "answered" | "error" | "low" | "used" | "ready" }
  | { type: "tests"; passed: boolean }
  /** `sure`: the press is on him, though not where life.ts would draw him, because he rests in another size. */
  | { type: "down"; x: number; y: number; sure?: boolean }
  | { type: "move" | "up"; x: number; y: number }
  | { type: "focus"; on: boolean }
  | { type: "room"; room: Room }
  | { type: "dismiss" | "call" };

/** Something of his that is not on him: a splinter of the line, a letter of his own, a shine. `ch: " "` is a real gap. */
export type Thing = { x: number; y: number; cell: Cell };

export type Frame = {
  /** Where the top left cell of `rows` goes. May lie outside the screen. */
  x: number;
  y: number;
  /** BOX.rows by BOX.cols cells. A space means: leave what is there. */
  rows: Cell[][];
  things: Thing[];
  /** For a log or a test. */
  doing: string;
  /** Milliseconds until the picture changes by itself, or null: sleep until the next event. */
  next: number | null;
};

export type Style = {
  mode?: Mode;
  depth?: Depth;
  /** One cell of the line, so a splinter of it looks like it. */
  line?: Cell;
};

type Ink = "line" | "shine" | "own" | "gap";
type Step = { pose: PoseName; ms: number; at: Spot; lift?: number; sink?: number; things?: { x: number; dy: number; ch?: string; ink: Ink }[] };

export const ACTS = ["sword", "letter", "cursor", "bench", "sweep", "edge"] as const;
export type Act = (typeof ACTS)[number];
type Moment = "bow" | "leap" | "welcome" | "handover" | "yawn" | "usage";
export type Scene = Act | Moment | "caught" | "wake" | "huff" | "thanks" | "walk" | "through" | "bedtime" | "leave" | "return";

type Grip = { x: number; y: number; dir: number; speed: number; moved: number; grumpy: boolean; since: number };
type Doing =
  /** What mascot.ts shows for the app's state. */
  | { is: "job" }
  | { is: "scene"; name: Scene; steps: Step[]; floor: number }
  | { is: "held"; grip: Grip }
  | { is: "flight"; from: { x: number; y: number }; grumpy: boolean }
  /** By the answer, with the letter, until someone comes. */
  | { is: "waiting" }
  | { is: "asleep" }
  | { is: "gone"; feather: boolean };

export type Life = {
  readonly room: Room;
  /** Reduced motion: poses only. */
  readonly still: boolean;
  /** Minutes that local time is behind UTC, as Date.getTimezoneOffset() gives it. */
  readonly zone: number;
  readonly seed: number;
  readonly doing: Doing;
  readonly began: number;
  /** Where he stands when he is not being carried. `floor` is the row under his feet. */
  readonly spot: Spot;
  readonly floor: number;
  /** What the app is doing, what he shows of it, and since when. */
  readonly app: State;
  readonly shown: State;
  readonly shownAt: number;
  /** The last key while a line is being typed. */
  readonly typed: number | null;
  /** Last sign of the person, and last time anything happened at all. */
  readonly seen: number;
  readonly calm: number;
  readonly present: boolean;
  /** When he will do something of his own next, how often he has since then, and which acts were the last. */
  readonly bored: number;
  readonly acts: number;
  readonly played: Act[];
  /** When a visit somewhere else ends. */
  readonly visit: number | null;
  readonly temper: { level: number; at: number; grabbed: number };
  readonly sent: number | null;
  readonly trouble: { red: boolean; count: number };
  readonly owed: { moment: "bow" | "leap"; until: number } | null;
  readonly yawned: number;
};

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Without a sign of life: the first act, the rest after each act, and bed. */
export const FIRST_ACT = 45 * SECOND;
const RESTS = [90 * SECOND, 150 * SECOND, 240 * SECOND];
export const BED = 10 * MINUTE;
const TYPING_ENDS = 3 * SECOND;
const LONG_BREAK = 30 * MINUTE;
const LONG_JOB = 2 * MINUTE;
const FEATHER = MINUTE;
const MINE = 9;

export function begin(o: { room: Room; seed: number; still?: boolean; zone?: number; away?: boolean }, now: number): Life {
  const { room } = o;
  return {
    room, still: o.still ?? false, zone: o.zone ?? 0, seed: o.seed >>> 0,
    doing: o.away ? { is: "gone", feather: false } : { is: "job" }, began: now, spot: room.home, floor: room.line.y,
    app: "hello", shown: "hello", shownAt: now,
    typed: null, seen: now, calm: now, present: true, bored: now + FIRST_ACT, acts: 0, played: [], visit: null,
    temper: { level: 0, at: now, grabbed: -Infinity }, sent: null, trouble: { red: false, count: 0 }, owed: null, yawned: -Infinity,
  };
}


/** One number from 0 to 1 and the next seed (mulberry32). */
function roll(seed: number): [number, number] {
  const next = (seed + 0x6d2b79f5) >>> 0;
  let t = Math.imul(next ^ (next >>> 15), next | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return [((t ^ (t >>> 14)) >>> 0) / 4294967296, next];
}

const other = (f: Facing): Facing => (f === "left" ? "right" : "left");
/** A column counted from his tail towards his beak: 0 to 8 are his own, more lie ahead of him. */
const ahead = (at: Spot, n: number) => (at.facing === "right" ? at.x + n : at.x + MINE - 1 - n);
const moved = (at: Spot, n: number): Spot => ({ ...at, x: at.x + (at.facing === "right" ? n : -n) });
const turned = (at: Spot): Spot => ({ ...at, facing: other(at.facing) });
const lasts = (steps: Step[]) => steps.reduce((n, s) => n + s.ms, 0);

/** He never walks across the screen. He ducks behind the line and comes up where he wants to be. */
function through(from: Spot, to: Spot): Step[] {
  if (Math.abs(from.x - to.x) < 2) return [];
  return [
    { pose: "crouch", ms: 70, at: from }, { pose: "crouch", ms: 60, at: from, sink: 2 }, { pose: "crouch", ms: 60, at: from, sink: 4 },
    { pose: "crouch", ms: 170, at: to, sink: 9 }, { pose: "front", ms: 80, at: to, sink: 4 }, { pose: "front", ms: 60, at: to, sink: 2 },
  ];
}

/** Room for his body, and `more` columns ahead of him, with nobody's text in it. */
function clear(room: Room, at: Spot, more = 0): boolean {
  for (let n = 0; n < MINE + more; n++) for (let y = 1; y <= 3; y++) {
    const x = ahead(at, n);
    if (x < 0 || x >= room.cols || room.solid(x, room.line.y - y)) return false;
  }
  return true;
}
const onLine = (room: Room, x: number) => Math.min(room.line.to - MINE + 1, Math.max(room.line.from, x));

const SCENES: Record<Act, { seat: (room: Room) => Spot | undefined; more?: number; play: (at: Spot, room: Room) => Step[] }> = {
  /** He takes a splinter out of the line, fences with it, and puts it back where it was. */
  sword: { seat: (room) => room.home, more: 4, play: (at) => {
    const gap = [8, 9, 10].map((n) => ({ x: ahead(at, n), dy: 0, ink: "gap" as const }));
    const flat = (who: Spot, dy: number) => [...gap, ...[8, 9, 10].map((n) => ({ x: ahead(who, n), dy, ink: "line" as const }))];
    const upright = [...gap, ...[-2, -3].map((dy) => ({ x: ahead(at, 8), dy, ch: "│", ink: "line" as const }))];
    const far = moved(at, 1);
    return [
      { pose: "text", ms: 260, at }, { pose: "peck", ms: 140, at }, { pose: "peck", ms: 160, at, things: flat(at, -1) }, { pose: "stand", ms: 150, at, things: flat(at, -2) },
      { pose: "blink", ms: 480, at, things: upright }, { pose: "stand", ms: 170, at, things: flat(at, -2) },
      { pose: "lunge", ms: 150, at: far, things: flat(far, -2) }, { pose: "stand", ms: 170, at, things: flat(at, -2) }, { pose: "lunge", ms: 140, at: far, things: flat(far, -2) },
      { pose: "stand", ms: 190, at, things: upright }, { pose: "lunge", ms: 480, at: far, things: flat(far, -2) },
      { pose: "blink", ms: 400, at, things: upright }, { pose: "peck", ms: 150, at, things: flat(at, -1) }, { pose: "peck", ms: 130, at }, { pose: "front", ms: 560, at },
    ];
  } },
  /** A letter of his own. He kicks it out of sight, is proud of it, and it comes down on his head. */
  letter: { seat: (room) => room.home, more: 3, play: (at) => {
    const o = (n: number, dy: number) => [{ x: ahead(at, n), dy, ch: "o", ink: "own" as const }];
    return [
      { pose: "text", ms: 360, at, things: o(9, -1) }, { pose: "stand", ms: 130, at, things: o(9, -1) }, { pose: "kick", ms: 90, at, things: o(11, -2) }, { pose: "kick", ms: 80, at, things: o(13, -4) }, { pose: "up", ms: 70, at, things: o(15, -6) },
      { pose: "up", ms: 420, at }, { pose: "front", ms: 620, at }, { pose: "front", ms: 70, at, things: o(4, -7) }, { pose: "front", ms: 60, at, things: o(4, -5) },
      { pose: "crouch", ms: 170, at, things: o(4, -3) }, { pose: "up", ms: 260, at, things: o(4, -4) }, { pose: "upblink", ms: 150, at, things: o(4, -4) }, { pose: "up", ms: 420, at, things: o(4, -4) },
      { pose: "ruffled", ms: 130, at, things: o(6, -4) }, { pose: "stand", ms: 80, at, things: o(9, -2) }, { pose: "text", ms: 260, at, things: o(9, -1) }, { pose: "peck", ms: 170, at }, { pose: "stand", ms: 280, at },
    ];
  } },
  /** The cursor blinks at him. He pecks it, twice, and has done nothing. */
  cursor: { seat: (room) => room.cursor && { x: onLine(room, room.cursor.x), facing: "left" }, play: (at) => [
    { pose: "text", ms: 460, at }, { pose: "peck", ms: 120, at }, { pose: "text", ms: 190, at }, { pose: "peck", ms: 120, at }, { pose: "peck", ms: 100, at }, { pose: "up", ms: 640, at: turned(at) }, { pose: "upblink", ms: 130, at: turned(at) }, { pose: "up", ms: 300, at: turned(at) }, { pose: "text", ms: 420, at },
  ] },
  /** He sits on the line above the cursor and lets his legs hang. */
  bench: { seat: (room) => room.cursor && { x: onLine(room, room.cursor.x - 3), facing: "right" }, play: (at) => {
    const swing: [PoseName, number][] = [["sit", 320], ["sitB", 300], ["sit", 150], ["sitC", 300], ["sit", 150], ["sitB", 300], ["sit", 150], ["sitC", 300], ["sit", 500]];
    return swing.map(([pose, ms]) => ({ pose, ms, at }));
  } },
  /** His floor. He rubs it, and a shine runs along it. */
  sweep: { seat: (room) => room.home, more: 2, play: (at, room) => {
    const shine = (n: number) => [0, 1, 2].map((k) => ({ x: ahead(at, n + k), dy: 0, ink: "shine" as const })).filter((t) => t.x >= room.line.from && t.x <= room.line.to);
    const rub: Step[] = Array.from({ length: 7 }, (_, i) => ({ pose: i % 2 ? "wipeB" : "wipeA", ms: i === 3 ? 260 : 140, at }));
    const run: Step[] = Array.from({ length: 12 }, (_, i) => ({ pose: "text", ms: 40, at, things: shine(9 + i * 3) }));
    return [{ pose: "text", ms: 300, at }, ...rub, ...run, { pose: "stand", ms: 200, at }, { pose: "hand", ms: 560, at }, { pose: "stand", ms: 240, at }];
  } },
  /** The end of the line. He looks over it, nearly falls, and was in control the whole time. */
  edge: { seat: (room) => {
    const right = room.line.to - room.home.x < room.home.x - room.line.from;
    return right ? { x: Math.min(room.cols - MINE, room.line.to - 5), facing: "right" } : { x: Math.max(0, room.line.from - 3), facing: "left" };
  }, play: (at) => [
    { pose: "text", ms: 420, at }, ...[210, 200, 170, 160, 160, 260].map((ms, i): Step => ({ pose: "wobble", ms, at: i % 2 ? turned(at) : at })), { pose: "crouch", ms: 130, at }, { pose: "front", ms: 760, at },
  ] },
};

const MOMENT: Record<Moment | "caught" | "wake" | "huff" | "thanks" | "return", (at: Spot) => Step[]> = {
  bow: (at) => [{ pose: "front", ms: 350, at }, { pose: "hand", ms: 350, at }, { pose: "bow", ms: 1400, at }, { pose: "hand", ms: 260, at }, { pose: "front", ms: 600, at }],
  leap: (at) => [{ pose: "crouch", ms: 130, at }, { pose: "bud", ms: 80, at, lift: 1 }, { pose: "reveal", ms: 90, at, lift: 2 }, { pose: "reveal", ms: 460, at, lift: 3 }, { pose: "flyB", ms: 110, at, lift: 2 }, { pose: "flyA", ms: 110, at, lift: 1 }, { pose: "crouch", ms: 130, at }, { pose: "front", ms: 700, at }],
  welcome: (at) => [{ pose: "front", ms: 80, at, sink: 4 }, { pose: "front", ms: 70, at, sink: 2 }, { pose: "caught", ms: 420, at }, { pose: "crouch", ms: 110, at }, { pose: "spread", ms: 260, at, lift: 1 }, { pose: "crouch", ms: 110, at }, { pose: "front", ms: 900, at }],
  handover: (at) => [{ pose: "letter", ms: 260, at }, { pose: "bow", ms: 700, at }, { pose: "front", ms: 700, at }],
  yawn: (at) => [{ pose: "drowsy", ms: 700, at }, { pose: "yawn", ms: 1000, at }, { pose: "drowsy", ms: 500, at }, { pose: "blink", ms: 200, at }, { pose: "stand", ms: 300, at }],
  usage: (at) => [{ pose: "text", ms: 1500, at }, { pose: "front", ms: 700, at }],
  caught: (at) => [{ pose: "caught", ms: 300, at }],
  wake: (at) => [{ pose: "front", ms: 70, at, sink: 2 }, { pose: "caught", ms: 330, at }],
  huff: (at) => [{ pose: "crouch", ms: 130, at }, { pose: "sulk", ms: 420, at: turned(at) }, { pose: "sulk2", ms: 130, at: turned(at) }, { pose: "sulk", ms: 900, at: turned(at) }, { pose: "stand", ms: 200, at }],
  thanks: (at) => [{ pose: "crouch", ms: 130, at }, { pose: "hand", ms: 180, at }, { pose: "bow", ms: 620, at }, { pose: "front", ms: 500, at }],
  return: (at) => [{ pose: "front", ms: 80, at, sink: 4 }, { pose: "front", ms: 70, at, sink: 2 }, { pose: "hand", ms: 300, at }, { pose: "bow", ms: 600, at }, { pose: "front", ms: 400, at }],
};

/** Home along the line on foot, two columns to a hop. */
function walk(from: Spot, home: Spot): Step[] {
  const steps: Step[] = [];
  const facing: Facing = home.x > from.x ? "right" : "left";
  for (let x = from.x; x !== home.x;) {
    const d = Math.sign(home.x - x) * Math.min(2, Math.abs(home.x - x));
    steps.push({ pose: "crouch", ms: 80, at: { x, facing } }, { pose: "air", ms: 90, at: { x: x + Math.sign(d), facing } }, { pose: "stand", ms: 90, at: { x: x + d, facing } });
    x += d;
  }
  return steps;
}

/** What a scene comes to when nothing may move: the pose it is held in longest. */
const heart = (steps: Step[]) => steps.reduce((a, b) => (b.ms > a.ms ? b : a));

function play(l: Life, name: Scene, steps: Step[], now: number, floor = l.floor): Life {
  return steps.length ? { ...l, doing: { is: "scene", name, steps, floor }, began: now } : settle({ ...l, doing: { is: "job" }, began: now }, now);
}
const moment = (l: Life, name: keyof typeof MOMENT, now: number) => play(l, name, MOMENT[name](here(l, now)), now);

function act(l: Life, name: Act, now: number): Life {
  const seat = SCENES[name].seat(l.room);
  if (!seat || !clear(l.room, seat, SCENES[name].more)) return l;
  const { home } = l.room;
  const next = { ...l, acts: l.acts + 1, played: [...l.played, name].slice(-3), spot: home, floor: l.room.line.y, visit: null };
  return play(next, name, [...through(here(l, now), seat), ...SCENES[name].play(seat, l.room), ...through(seat, home)], now, l.room.line.y);
}

const isAct = (name: Scene): name is Act => (ACTS as readonly string[]).includes(name);
const atHome = (l: Life) => l.spot.x === l.room.home.x && l.floor === l.room.line.y;
/** He stands, sleeps or waits at his own place, so he can be drawn as a part of it. */
export const isResting = (l: Life): boolean => atHome(l) && (l.doing.is === "job" || l.doing.is === "asleep" || l.doing.is === "waiting");
const night = (l: Life, at: number) => { const hour = Math.floor((at / MINUTE - l.zone) / 60) % 24; return hour < 5; };

/** Shows what the app is doing now. He goes on from where he stands. */
function settle(l: Life, now: number): Life {
  const shown: State = l.app === "asking" ? "asking" : l.typed !== null ? "listening" : l.app;
  return shown === l.shown ? l : { ...l, shown, shownAt: now };
}

const back = (l: Life): Life => ({ ...l, spot: l.room.home, floor: l.room.line.y, visit: null });

/** Home at once, by the shortest way that looks like his own idea. */
function goHome(l: Life, now: number): Life {
  const { home, line } = l.room;
  if (atHome(l)) return settle({ ...l, doing: { is: "job" }, visit: null }, now);
  if (l.still) return settle({ ...back(l), doing: { is: "job" } }, now);
  if (l.floor !== line.y) return { ...l, doing: { is: "flight", from: { x: l.spot.x - INSET, y: l.floor - BOX.rows + 1 }, grumpy: false }, began: now, visit: null };
  return play(back(l), "through", through(here(l, now), home), now, line.y);
}

const free = (l: Life) => l.present && l.room.size === "perch" && (l.app === "idle" || l.app === "done" || l.app === "hello");

/** The next thing that happens without anyone doing anything. Everything he does by himself is in this list. */
function due(l: Life): { at: number; then: (at: number) => Life } | null {
  const { doing } = l;
  if (doing.is === "scene") {
    return { at: l.began + lasts(doing.steps), then: (at) => {
      if (doing.name === "leave") return { ...back(l), doing: { is: "gone", feather: true }, began: at };
      if (doing.name === "bedtime") return { ...l, doing: { is: "asleep" }, began: at };
      const next = settle({ ...l, doing: { is: "job" }, began: at }, at);
      return isAct(doing.name) ? { ...next, bored: at + rest(next) } : next;
    } };
  }
  if (doing.is === "flight") return { at: l.began + flight(l, doing).total, then: (at) => moment(back(l), doing.grumpy ? "huff" : "thanks", at) };
  if (doing.is === "gone") return doing.feather ? { at: l.began + FEATHER, then: (at) => ({ ...l, doing: { is: "gone", feather: false }, began: at }) } : null;
  if (doing.is !== "job") return null;

  const list: { at: number; then: (at: number) => Life }[] = [];
  if (l.typed !== null) return { at: l.typed + TYPING_ENDS, then: (at) => settle({ ...l, typed: null, began: at }, at) };
  const now = Math.max(l.calm, l.began);
  const { owed, visit } = l;
  if (owed && l.app !== "asking" && l.present && l.room.size !== "tiny") list.push({ at: now, then: (at) => (at > owed.until ? { ...l, owed: null } : moment({ ...l, owed: null }, owed.moment, at)) });
  if (visit !== null) list.push({ at: Math.max(now, visit), then: (at) => {
    const steps = walk(l.spot, l.room.home);
    return !l.still && l.floor === l.room.line.y && steps.length && lasts(steps) < 4 * SECOND ? play(back(l), "walk", steps, at) : goHome(l, at);
  } });
  if (free(l)) {
    if (!l.still && l.acts <= RESTS.length) list.push({ at: Math.max(now, l.bored), then: (at) => {
      const open = ACTS.filter((a) => !l.played.includes(a) && fits(l, a));
      const [r, seed] = roll(l.seed);
      const pick = open[Math.floor(r * open.length)];
      return pick ? act({ ...l, seed }, pick, at) : { ...l, seed, bored: at + FIRST_ACT };
    } });
    const tired = l.calm + 12 * SECOND;
    if (l.app === "done" && night(l, tired) && tired - l.yawned > 12 * 60 * MINUTE) list.push({ at: Math.max(now, tired), then: (at) => moment({ ...l, yawned: at }, "yawn", at) });
  }
  if (l.app === "idle" || l.app === "done" || l.app === "hello" || l.app === "low") list.push({ at: Math.max(now, l.calm + BED), then: (at) => {
    const home = back(l);
    return l.still ? { ...home, doing: { is: "asleep" }, began: at } : play(home, "bedtime", [...through(here(l, at), home.spot), { pose: "drowsy", ms: 1400, at: home.spot }, { pose: "yawn", ms: 700, at: home.spot }, { pose: "drowsy", ms: 500, at: home.spot }, { pose: "dozing", ms: 260, at: home.spot }], at);
  } });
  return list.length ? list.reduce((a, b) => (b.at < a.at ? b : a)) : null;
}
const fits = (l: Life, a: Act) => { const seat = SCENES[a].seat(l.room); return !!seat && clear(l.room, seat, SCENES[a].more); };
const rest = (l: Life) => { const [r] = roll(l.seed ^ 0x9e3779b9); return (RESTS[l.acts - 1] ?? BED) * (0.9 + r * 0.2); };

/** Lets time pass. Whoever asks, and however often, he does the same things at the same moments. */
export function advance(l: Life, now: number): Life {
  for (let n = 0; n < 200; n++) {
    const next = due(l);
    if (!next || next.at > now) return l;
    l = next.then(next.at);
  }
  return l;
}

/** A sign of the person: he has company again. */
const company = (l: Life, now: number): Life => ({ ...l, seen: now, calm: now, bored: now + FIRST_ACT, acts: 0 });

export function step(before: Life, event: Event, now: number): Life {
  const l = advance(before, now);
  switch (event.type) {
    case "typing": return key(company(l, now), now);
    case "sent": return turn({ ...company(l, now), typed: null, sent: now, app: "thinking" }, now);
    case "working": case "tool": return turn({ ...l, calm: now, app: "working" }, now);
    case "asking": return turn({ ...l, calm: now, app: "asking" }, now);
    case "ready": return turn({ ...company(l, now), app: "idle" }, now);
    case "error": return turn({ ...l, calm: now, app: "error", trouble: { ...l.trouble, count: l.trouble.count + 1 } }, now);
    case "low": case "used": return plan(l, event.type, now);
    case "tests": return tests(l, event.passed, now);
    case "answered": return answered(l, now);
    case "down": return down(l, event, now);
    case "move": return l.doing.is === "held" ? drag(l, l.doing.grip, event.x, event.y, now) : greet(l, now);
    case "up": return l.doing.is === "held" ? release(l, l.doing.grip, now) : l;
    case "focus": return event.on ? greet({ ...l, present: true }, now) : alone(l, now);
    case "room": return move(l, event.room, now);
    case "dismiss": return { ...back(l), doing: { is: "gone", feather: false }, began: now };
    case "call": return l.doing.is === "gone" ? call(l, now) : l;
    default: { const never: never = event; return never; }
  }
}

/** Stops what he is playing, where he is playing it. */
const cut = (l: Life, now: number): Life => ({ ...l, spot: here(l, now), doing: { is: "job" }, began: now, visit: now });

/** The app does something else. He drops his own business; a bow or a flight is allowed to end. */
function turn(l: Life, now: number): Life {
  const { doing } = l;
  if (doing.is === "asleep" || doing.is === "waiting") return settle({ ...l, doing: { is: "job" }, began: now }, now);
  if (doing.is === "scene" && (isAct(doing.name) || l.app === "asking")) return goHome(cut(l, now), now);
  if (doing.is === "job") return goHome(l, now);
  return settle(l, now);
}

/** Any key ends whatever he is up to. He is caught, and straightens up. */
function key(before: Life, now: number): Life {
  // Some terminals lose the release when the pointer leaves them. Whoever types is not holding him any more.
  const l = before.doing.is === "held" ? release(before, before.doing.grip, now) : before;
  const { doing } = l;
  // Whatever the last answer was, the next line has begun. He will not cheer or bristle again when it pauses.
  const heard: Life = { ...l, typed: now, app: l.app === "done" || l.app === "hello" || l.app === "error" ? "idle" : l.app };
  if (doing.is === "asleep") return moment(settle(heard, now), "wake", now);
  if (doing.is === "waiting") return moment(settle(heard, now), "caught", now);
  if (doing.is === "scene" && doing.name !== "caught" && doing.name !== "wake" && doing.name !== "leave") return moment(settle(cut(heard, now), now), "caught", now);
  return settle(heard, now);
}

/** The person is back, or has moved the pointer. */
function greet(l: Life, now: number): Life {
  const { doing } = l;
  const met = company(l, now);
  if (l.room.size === "tiny") return doing.is === "asleep" || doing.is === "waiting" ? { ...met, doing: { is: "job" }, began: now } : met;
  if (doing.is === "waiting") return moment(met, "handover", now);
  if (doing.is === "asleep" || (doing.is === "job" && free(l) && now - l.seen >= LONG_BREAK)) return moment(met, "welcome", now);
  return met;
}

/** Nobody is looking. No games for an empty room. */
function alone(l: Life, now: number): Life {
  const left = { ...l, present: false };
  if (l.doing.is === "held") return release(left, l.doing.grip, now);
  return l.doing.is === "scene" && isAct(l.doing.name) ? settle({ ...back(left), doing: { is: "job" }, began: now }, now) : left;
}

function answered(l: Life, now: number): Life {
  const { sent, trouble } = l;
  const missed = sent !== null && (l.present ? now - Math.max(sent, l.seen) >= LONG_JOB : now - sent >= MINUTE);
  const mended = !trouble.red && trouble.count >= 2;
  const done: Life = turn({ ...l, app: "done", sent: null, calm: now, bored: now + FIRST_ACT, acts: 0, ...(!trouble.red && { trouble: { red: false, count: 0 } }), ...(mended && { owed: { moment: "bow", until: now + 2 * MINUTE } }) }, now);
  return missed && done.doing.is === "job" && done.typed === null && l.room.size !== "tiny" ? { ...done, doing: { is: "waiting" }, began: now } : done;
}

/** Green after green is nothing to talk about. Green after red is, and after a long fight it is worth a bow. */
function tests(l: Life, passed: boolean, now: number): Life {
  const { trouble } = l;
  if (!passed) return { ...l, calm: now, trouble: { red: true, count: trouble.count + 1 } };
  return { ...l, calm: now, trouble: { red: false, count: 0 }, ...(trouble.red && { owed: { moment: trouble.count >= 3 ? "bow" : "leap", until: now + 2 * MINUTE } }) };
}

/** The plan runs low. Once, he goes and looks at the mark that says so. */
function plan(l: Life, app: "low" | "used", now: number): Life {
  const next = turn({ ...l, calm: now, app }, now);
  const { usage } = l.room;
  if (app === "used" || l.app === "low" || !usage || next.doing.is !== "job" || next.typed !== null || !next.present || next.still || l.room.size !== "perch") return next;
  const seat: Spot = { x: onLine(l.room, usage.x - 4), facing: l.room.home.facing };
  return clear(l.room, seat) ? play(back(next), "usage", [...through(here(next, now), seat), ...MOMENT.usage(seat), ...through(seat, l.room.home)], now, l.room.line.y) : next;
}

function move(l: Life, room: Room, now: number): Life {
  const { home, line } = l.room;
  const same = room.size === l.room.size && room.cols === l.room.cols && room.rows === l.room.rows && room.line.y === line.y && room.line.from === line.from && room.line.to === line.to && room.home.x === home.x && room.home.facing === home.facing;
  const next = { ...l, room };
  if (same || l.doing.is === "asleep" || l.doing.is === "gone" || l.doing.is === "waiting") return same ? next : back(next);
  return settle({ ...back(next), doing: { is: "job" }, began: now }, now);
}

const call = (l: Life, now: number): Life => l.still || l.room.size === "tiny" ? { ...back(company(l, now)), doing: { is: "job" }, began: now } : moment(back({ ...company(l, now), doing: { is: "job" } }), "return", now);

const FORGIVES = 40 * SECOND;
const temperNow = (l: Life, now: number) => l.temper.level * 0.5 ** ((now - l.temper.at) / FORGIVES);

/** Is there a cell of him here? Ask this first, and leave every other press to the person's own selection. */
export function holds(before: Life, x: number, y: number, now: number): boolean {
  const l = advance(before, now);
  if (l.doing.is === "gone") return l.doing.feather && l.room.line.y - y >= 0 && l.room.line.y - y <= 1 && Math.abs(x - l.room.home.x - 4) <= 1;
  if (l.room.size === "tiny" || l.doing.is === "flight" || (l.doing.is === "scene" && l.doing.name === "leave")) return false;
  const f = view(l, now);
  const c = f.rows[y - f.y]?.[x - f.x];
  return c !== undefined && c.ch !== " ";
}

function down(l: Life, { x, y, sure }: { x: number; y: number; sure?: boolean }, now: number): Life {
  if (l.doing.is === "held") return release(l, l.doing.grip, now);
  if (!sure && !holds(l, x, y, now)) return company(l, now);
  if (l.doing.is === "gone") return call(l, now);
  const [r, seed] = roll(l.seed);
  const again = now - l.temper.grabbed < 30 * SECOND;
  const level = temperNow(l, now) + (again ? 0.3 : 0) + (l.doing.is === "asleep" ? 0.3 : 0);
  const grumpy = level + r * 0.65 > 0.5;
  const grip: Grip = { x, y, dir: 0, speed: 0, moved: -Infinity, grumpy, since: now };
  return { ...company(l, now), seed, temper: { level: grumpy ? Math.max(level, 0.5) : level, at: now, grabbed: now }, doing: { is: "held", grip }, began: now, spot: here(l, now) };
}

/** Gently carried he comes round. Yanked about he does not. */
function drag(l: Life, grip: Grip, x: number, y: number, now: number): Life {
  const far = Math.hypot(x - grip.x, 2 * (y - grip.y));
  if (!far) return l;
  const took = Math.min(400, Math.max(8, now - Math.max(grip.moved, grip.since)));
  const speed = (grip.speed + (far / took) * SECOND) / 2;
  const level = Math.max(0, Math.min(1.2, temperNow(l, now) + (speed > 90 ? Math.min(0.2, (speed - 90) / 500) : speed < 50 ? -took / 6000 : 0)));
  const grumpy = level > 0.6 ? true : level < 0.2 ? false : grip.grumpy;
  return { ...l, seen: now, calm: now, temper: { ...l.temper, level, at: now }, doing: { is: "held", grip: { ...grip, x, y, dir: Math.sign(x - grip.x) || grip.dir, speed, moved: now, grumpy } } };
}

function release(l: Life, grip: Grip, now: number): Life {
  const { room } = l;
  const [r, seed] = roll(l.seed);
  const from = { x: grip.x - SCRUFF.col, y: grip.y - SCRUFF.row };
  const spot: Spot = { x: from.x + INSET, facing: room.home.facing };
  const name = grip.grumpy ? "huff" : "thanks";
  const free: Life = { ...company(l, now), seed, doing: { is: "job" }, began: now, spot };
  if (grip.x <= 0 || grip.x >= room.cols - 1) {
    const out: Spot = { ...spot, facing: grip.x <= 0 ? "left" : "right" };
    const flap = Array.from({ length: 7 }, (_, i): Step => ({ pose: i % 4 < 2 ? "flyA" : "flyB", ms: 60, at: moved(out, 2 + i * 2) }));
    return play(free, "leave", l.still ? [{ pose: "bow", ms: 600, at: out }] : [{ pose: "front", ms: 450, at: out }, { pose: "bow", ms: 600, at: out }, { pose: "bud", ms: 90, at: out }, ...flap], now, from.y + BOX.rows - 1);
  }
  if (l.still) return moment(back(free), name, now);
  if (room.size === "perch") for (const floor of [from.y + BOX.rows - 1, from.y + BOX.rows, from.y + BOX.rows - 2]) {
    const line = floor === room.line.y;
    if (line && Math.abs(spot.x - room.home.x) <= 2) return moment(back(free), name, now);
    const held = line ? spot.x >= room.line.from && spot.x + MINE - 1 <= room.line.to : room.solid(spot.x + 3, floor + 1) || room.solid(spot.x + 5, floor + 1);
    if (held && empty(room, spot, floor, line)) return moment({ ...free, floor, visit: now + (r < 0.5 ? 3 * SECOND : MINUTE) }, name, now);
  }
  return { ...free, doing: { is: "flight", from, grumpy: grip.grumpy } };
}

function empty(room: Room, at: Spot, floor: number, line: boolean): boolean {
  for (let x = at.x; x < at.x + MINE; x++) for (let y = floor - 3; y <= (line ? floor - 1 : floor); y++) if (x < 0 || x >= room.cols || y < 0 || room.solid(x, y)) return false;
  return true;
}

const FALL = 130;
const BUD = 90;
const SHOW = 280;
const FRAME = 40;

/** Falls a cell, opens the mark behind his back, and flies home on an arc. All in cells of the box's corner. */
function flight(l: Life, doing: Extract<Doing, { is: "flight" }>) {
  const { from } = doing;
  const to = { x: l.room.home.x - INSET, y: l.room.line.y - BOX.rows + 1 };
  const low = { x: from.x, y: from.y + 1 };
  const far = Math.hypot(to.x - low.x, 2 * (to.y - low.y));
  const fly = Math.min(1150, Math.max(420, 380 + far * 11));
  const top = Math.max(-1, Math.min(low.y, to.y) - Math.min(6, 2 + far * 0.1));
  const facing: Facing = Math.abs(to.x - low.x) < 2 ? l.room.home.facing : to.x > low.x ? "right" : "left";
  const total = FALL + BUD + SHOW + fly;
  return { total, at(t: number): { x: number; y: number; pose: PoseName; facing: Facing; next: number } {
    if (t < FALL) return { ...(t < FALL / 2 ? from : low), pose: "drop", facing: l.room.home.facing, next: t < FALL / 2 ? FALL / 2 - t : FALL - t };
    if (t < FALL + BUD) return { ...low, pose: "bud", facing, next: FALL + BUD - t };
    if (t < FALL + BUD + SHOW) return { ...low, pose: "reveal", facing, next: FALL + BUD + SHOW - t };
    const s = t - FALL - BUD - SHOW;
    const k = Math.min(1, (Math.floor(s / FRAME) * FRAME) / fly);
    const e = k * k * (3 - 2 * k);
    const bend = 2 * top - (low.y + to.y) / 2;
    return { x: low.x + (to.x - low.x) * e, y: (1 - e) ** 2 * low.y + 2 * e * (1 - e) * bend + e * e * to.y, pose: k > 0.8 || s % 240 < 130 ? "flyA" : "flyB", facing, next: Math.min(FRAME - (s % FRAME), total - t) };
  } };
}

/** What mascot.ts shows of him at this moment, in whatever size. */
export function showing(l: Life, now: number): { state: State; t: number; still: boolean } {
  if (l.doing.is === "asleep") return { state: "used", t: 0, still: true };
  // Nobody is there to see him blink.
  const alone = !l.present && ["idle", "low", "thinking", "hello"].includes(l.shown);
  return { state: l.shown, t: now - l.shownAt, still: l.still || alone };
}

const place = (l: Life): Spot => (atHome(l) ? l.room.home : l.spot);

function current(steps: Step[], t: number): { step: Step; left: number } {
  for (const step of steps) {
    if (t < step.ms) return { step, left: step.ms - t };
    t -= step.ms;
  }
  return { step: steps.at(-1)!, left: 1 };
}

/** Where he is at this moment, as somewhere he could stand. */
function here(l: Life, now: number): Spot {
  if (l.doing.is === "scene") return (l.still ? heart(l.doing.steps) : current(l.doing.steps, now - l.began).step).at;
  return l.doing.is === "job" ? place(l) : l.spot;
}

export function view(before: Life, now: number, style: Style = {}): Frame {
  const l = advance(before, now);
  const { doing } = l;
  const { mode = "dark", depth = "true", line = { ch: "─" } } = style;
  const t = now - l.began;
  const event = due(l);
  const frame = (x: number, y: number, rows: Cell[][], next: number | null, things: Thing[] = []): Frame => {
    const ends = event ? Math.max(1, Math.ceil(event.at - now)) : null;
    return { x, y, rows, things: things.filter((o) => o.y === l.room.line.y || !l.room.solid(o.x, o.y)), doing: doing.is === "scene" ? doing.name : doing.is, next: next === null ? ends : Math.max(1, Math.ceil(ends === null ? next : Math.min(next, ends))) };
  };
  const stand = (spot: Spot, floor: number, rows: Cell[][], next: number | null, things?: Thing[]) =>
    frame(spot.x - INSET, floor - BOX.rows + 1, floor === l.room.line.y ? rows : legs(rows), next, things);

  switch (doing.is) {
    case "gone": return frame(0, 0, paint("nobody"), null, doing.feather ? [{ x: l.room.home.x + 4, y: l.room.line.y - 1, cell: { ch: "▞", ...(depth !== "none" && { fg: ink("b", mode, depth) }) } }, { x: l.room.home.x + 4, y: l.room.line.y, cell: { ch: "┴", ...(depth !== "none" && { fg: ink("l", mode, depth) }) } }] : []);
    case "asleep": return stand(l.spot, l.floor, paint("tucked", { facing: l.spot.facing, mode, depth }), null);
    case "waiting": { const at = here(l, now); return stand(at, l.floor, paint("letter", { facing: at.facing, mode, depth }), null); }
    case "job": {
      const at = place(l);
      const f = robin({ size: "perch", ...showing(l, now), facing: at.facing, mode, depth });
      return stand(at, l.floor, boxed(f.rows, f.feet), f.next);
    }
    case "scene": {
      const { step, left } = l.still ? { step: heart(doing.steps), left: null } : current(doing.steps, t);
      const { lift = 0, sink = 0, at } = l.still ? { at: step.at } : step;
      const rows = paint(step.pose, { facing: at.facing, mode, depth, sink, dy: -(lift % 2) });
      const cells: Record<Ink, Cell> = { line, shine: { ch: line.ch, fg: ink("h", mode, depth) }, own: { ch: "o", fg: ink("o", mode, depth) }, gap: { ch: " " } };
      const things = l.still ? [] : (step.things ?? []).map((o): Thing => ({ x: o.x, y: doing.floor + o.dy, cell: { ...cells[o.ink], ...(o.ch && { ch: o.ch }) } }));
      return stand(at, doing.floor - Math.floor(lift / 2), rows, left, things);
    }
    case "held": {
      const { grip } = doing;
      const age = now - grip.since;
      const rests = now - grip.moved;
      const [lean, swing]: [number, number | null] = l.still || rests >= 260 ? [0, null] : rests < 130 ? [-grip.dir * (grip.speed > 60 ? 4 : 2), 130 - rests] : [grip.dir * 2, 260 - rests];
      const peeks = [2600, 7600].find((p) => age < p + 550);
      const [pose, next]: [PoseName, number | null] = age < 160 && !l.still ? ["drop", 160 - age]
        : grip.grumpy ? (peeks === undefined || l.still ? ["sulkHeld", null] : age < peeks ? ["sulkHeld", peeks - age] : ["peekHeld", peeks + 550 - age])
        : !l.still && rests < 900 ? [Math.floor(age / 190) % 2 ? "joyA" : "joyB", 190 - (age % 190)] : !l.still && rests < 1500 ? ["joyB", 1500 - rests] : ["joyC", null];
      const soon = swing === null ? next : next === null ? swing : Math.min(swing, next);
      return frame(grip.x - SCRUFF.col, grip.y - SCRUFF.row, paint(pose, { facing: l.room.home.facing, mode, depth, lean }), soon);
    }
    case "flight": {
      const f = flight(l, doing).at(t);
      const x2 = Math.round(f.x * 2);
      const y2 = Math.round(f.y * 2);
      const dx = ((x2 % 2) + 2) % 2;
      const dy = ((y2 % 2) + 2) % 2;
      return frame((x2 - dx) / 2, (y2 - dy) / 2, paint(f.pose, { facing: f.facing, mode, depth, dx, dy }), f.next);
    }
    default: { const never: never = doing; return never; }
  }
}

function ink(name: "b" | "h" | "l" | "o", mode: Mode, depth: Depth): Color | undefined {
  return depth === "none" ? undefined : palettes[mode][name][depth === "256" ? 1 : 0];
}
/** Away from the line his legs have nothing to be drawn into, so they stand free. */
const legs = (rows: Cell[][]) => rows.map((row, y) => (y === BOX.rows - 1 ? row.map((c) => (c.ch === "┴" ? { ...c, ch: "│" } : c)) : row));

/** What is dark on him in each mode. A letter in front of it is light, in front of the rest dark. */
const DEEP: Record<Mode, ("b" | "w" | "l" | "y" | "e")[]> = { dark: ["w", "e"], light: ["b", "w", "l", "y", "e"] };
const FULL = "█▙▛▜▟▀▄▌▐▚▞─";

/** One row of the screen with him in it. Letters are solid: he passes behind them, and they keep their place and stay readable. */
export function dress(row: Cell[], y: number, frame: Frame, line: number, style: Style = {}): Cell[] {
  const { mode = "dark", depth = "true" } = style;
  const out = row.slice();
  const put = (x: number, his: Cell) => {
    const under = out[x];
    if (!under) return;
    if (y === line || under.ch === " ") out[x] = { ...his, ...(his.bg === undefined && under.bg !== undefined && { bg: under.bg }) };
    else if (depth !== "none" && FULL.includes(his.ch) && his.fg !== undefined) {
      const ground = his.ch === "─" ? his.bg : his.fg;
      const deep = DEEP[mode].some((i) => palettes[mode][i].includes(ground ?? ""));
      out[x] = { ...under, fg: palettes[mode][deep ? "h" : "e"][depth === "256" ? 1 : 0], bg: ground };
    }
  };
  frame.rows[y - frame.y]?.forEach((c, i) => { if (c.ch !== " ") put(frame.x + i, c); });
  for (const o of frame.things) if (o.y === y && out[o.x]) out[o.x] = o.cell;
  return out;
}
