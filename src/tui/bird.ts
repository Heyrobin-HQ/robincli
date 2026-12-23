/**
 * The robin that lives on the input line. It idles and fidgets, turns its back while you type and peeks over its
 * shoulder, and acts out what a turn is doing: it thinks, searches, reads, pecks out an edit, runs. When a turn ends
 * well it jumps for joy, into the ceiling. It notices the mouse: it looks up at the pointer, it can be picked up,
 * carried and dropped, and a click is a knock on the head: a few in a row and it spins seven times round, sees stars,
 * falls flat and sleeps it off. When the account can take no more (the plan's allowance is used up, or the credit
 * is) it shows that too, instead of fidgeting. Poses and their timings come from the design reel (sprites.ts); times
 * below are in the reel's frames, sixty to a second.
 *
 * It has a perch, the place it goes back to: the input line, or the top of the person's latest message when that is
 * in reach, so it does not stand in front of it. When the perch moves a little (the conversation scrolls) the robin
 * rides it; when it becomes another place the robin flies over. Under everything is the ground, the input line.
 *
 * Positions are in pixels, two to a cell each way. `x` is the left edge of the resting pose and `y` the line the
 * feet stand on (the first pixel row under the robin).
 */
import type { Sprite as Shape } from "./cells.ts";
import { bang, battery, coin, dust, globe, lens, page, question, snooze, spark, stars, thought } from "./props.ts";
import { type Pose, sprite, type Sprite } from "./sprites.ts";

const FRAME = 1000 / 60;
/** How fast a dropped robin speeds up, in pixels a second each second. */
const GRAVITY = 480;

/** How many knocks in a row put it out, and how long one is remembered. */
const KNOCKS = 5;
const GRUDGE = 4000;

/** What a turn is doing, as far as the robin can act it out. */
export type Activity = "think" | "search" | "fetch" | "read" | "write" | "run" | "tool" | "answer";

/** Where the robin lives: which place it is, where its resting pose's left edge goes, the line it stands on, and how far the footing reaches. */
export interface Perch {
  id: number;
  x: number;
  y: number;
  left: number;
  right: number;
}

interface Step {
  pose: Pose;
  /** How long, in milliseconds. */
  ms: number;
  flip?: boolean;
  /** Where the robin is by the end of the step: a place, its perch wherever that is by then, or the ground. */
  to?: { x: number; y: number | "perch" | "ground" };
  /** How high it arcs on the way, and how the way is paced. */
  arc?: number;
  ease?: "in" | "out";
  /** From this share of the step on, this pose; until `end` (a hop goes back to the first pose to land). */
  then?: { at: number; pose: Pose; end?: number };
  /** Wings beating all the way: a flight too long for one leap. */
  flap?: boolean;
  /** Falls under gravity until it lands, however long the step says. "ground": past its perch, off which it tips. */
  fall?: boolean | "ground";
  /** Stands for the way back to the perch from wherever the robin is when the step comes up. */
  home?: boolean;
  /** Knocked silly: seeing stars, flat out asleep, or coming round. */
  out?: "dizzy" | "asleep" | "waking";
}

const steps = (...list: [Pose, number, boolean?][]): Step[] => list.map(([pose, frames, flip]) => ({ pose, ms: frames * FRAME, ...(flip ? { flip } : {}) }));
const HOME: Step = { pose: "idle", ms: 0, home: true };

/** The reel's opening: every small thing the robin does, once, as a greeting. */
const GREETING = steps(["idle", 24], ["idleHappy", 8], ["bob", 12], ["sideL", 17], ["sideLHappy", 12], ["squat", 10], ["squatTight", 12], ["wingsUp", 14], ["wingsDown", 8], ["wingsUp", 8], ["front", 18], ["sleepy", 13], ["peck", 21], ["wink", 14], ["lookUp", 7]);

/** What it does now and then while nothing happens. */
const BITS: Step[][] = [
  steps(["idleHappy", 8]),
  steps(["idleHappy", 8]),
  steps(["bob", 12]),
  steps(["sideL", 17], ["sideLHappy", 12], ["sideL", 10]),
  steps(["squat", 10], ["squatTight", 12], ["wingsUp", 14], ["wingsDown", 8], ["wingsUp", 8], ["front", 18]),
  steps(["front", 18], ["sleepy", 40], ["front", 10]),
  steps(["peck", 21], ["idle", 10], ["peck", 21]),
  steps(["wink", 14]),
  steps(["lookUp", 24]),
  steps(["preen", 19], ["happyClosed", 12], ["wink2", 14]),
];

/** While the person types it gives them some privacy, and cannot help looking. */
const TYPING = steps(["back", 54], ["backSquint", 17], ["back", 29], ["backPeek", 28], ["back", 45], ["backPeek", 40], ["back", 17], ["backPeek", 38]);

/** Between looks at the answer while it is written. */
const WORK_BITS: Step[][] = [steps(["bob", 26]), steps(["wink", 31]), steps(["happy", 13]), steps(["sideL", 15], ["happyClosed", 13])];

const RUNNING = steps(["hopA", 5, true], ["hopB", 5, true]);
const PECK = 21;
const AFTER_PECK = 14;

/**
 * Its part in each thing a turn does, round and round for as long as that lasts: eyes up and a squint while the
 * model thinks; peering this way and that on a search; watching a page come in; eyes down a sheet it reads; pecking
 * lines onto one for an edit; running on the spot while a command runs; a bob while a tool is out.
 */
const PARTS: Record<Exclude<Activity, "answer">, Step[]> = {
  think: steps(["lookUp", 62], ["wink", 26], ["lookUp", 44], ["idleHappy", 16], ["idle", 12]),
  search: steps(["watch", 30], ["sideL", 26], ["watchLow", 28], ["sideL", 18]),
  fetch: steps(["watch", 52], ["bob", 12], ["watch", 38], ["idleHappy", 8]),
  read: steps(["watchLow", 54], ["watch", 12], ["watchLow", 42], ["sideLHappy", 9]),
  write: steps(["peck", PECK], ["watchLow", AFTER_PECK], ["peck", PECK], ["watchLow", AFTER_PECK + 16]),
  run: [...RUNNING, ...RUNNING, ...RUNNING, ...RUNNING, ...RUNNING, ...RUNNING, ...RUNNING, ...RUNNING, ...steps(["watch", 26])],
  tool: steps(["bob", 26], ["idleHappy", 8], ["idle", 30], ["wink", 14]),
};

const marked = (out: Step["out"], list: Step[]): Step[] => list.map((step) => ({ ...step, out }));
const round = (frames: number): [Pose, number][] => [["front", frames], ["sideL", frames], ["back", frames], ["sideR", frames]];

/** Coming round: an eye opens, it sits up, shakes its head. */
const WAKING = marked("waking", steps(["flatOpen", 18], ["dazed", 22], ["sideR", 7], ["sideL", 7], ["sideR", 7], ["idleHappy", 14]));
/** It tips off whatever it stood on, lands flat on its face, and sleeps until something wakes it or it has slept enough. */
const DROPPED: Step[] = [{ pose: "fall", ms: 0, fall: "ground", out: "dizzy" }, ...marked("dizzy", steps(["flatX", 18])), ...marked("asleep", steps(["flat", 1200])), ...WAKING];
/** Knocked silly: seven times round, fast in the middle, then it sways with its eyes crossed, and drops. */
const DIZZY = [...marked("dizzy", steps(["squatTight", 8], ...[6, 5, 3, 3, 3, 5, 8].flatMap(round), ["bonk", 20], ["dazed", 9], ["bonk", 22], ["dazed", 8], ["bonk", 16])), ...DROPPED];
/** What a knock does, by how many there have been: a start, a scowl, a daze, a worse daze. */
const KNOCKED: Step[][] = [steps(["squat", 6], ["alert", 20]), steps(["squat", 6], ["annoyed", 28]), steps(["crouch", 8], ["dazed", 30]), steps(["crouch", 6], ["dazed", 12], ["bonk", 9], ["dazed", 24])];

/**
 * With nothing left to work with it does not fidget. The plan's allowance used up: flat out, an eye opening now and
 * then to see whether it is back. No credit: it looks at where the coin should be, pecks at it, and sighs.
 */
const SPENT: Record<"limit" | "credit", Step[]> = {
  limit: steps(["flat", 190], ["flatOpen", 36], ["flat", 24], ["flatOpen", 14]),
  credit: steps(["watchLow", 56], ["peck", PECK], ["watchLow", 16], ["peck", PECK], ["watchLow", 30], ["sleepy", 64], ["idle", 26]),
};

const eased = (kind: Step["ease"], p: number): number => (kind === "in" ? p * p : kind === "out" ? 1 - (1 - p) ** 2 : p);

export interface BirdView {
  sprite: Sprite;
  /** The sprite's top left, in pixels. */
  x: number;
  y: number;
}

export interface Extra {
  sprite: Shape;
  x: number;
  y: number;
  /** Drawn over the robin rather than behind it. */
  over?: boolean;
}

export class Bird {
  x = 0;
  y = 0;
  /** Where the person's latest message is on the screen, in pixels: what the robin has about it keeps off it. */
  avoid: { left: number; top: number; right: number; bottom: number } | null = null;
  private perch: Perch = { id: 0, x: 0, y: 0, left: 0, right: 0 };
  private ground = 0;
  /** What is under its feet when it stands: the perch (it rides it), the ground, or neither (it is on its way). */
  private on: "perch" | "ground" | "air" = "perch";
  private placed = false;
  private pose: Pose = "idle";
  private flip = false;
  /** The steps being played, the one it is on, and when that one began. */
  private script: Step[] = [];
  private at = 0;
  private since = 0;
  private from = { x: 0, y: 0 };
  private speed = 0;
  private last = 0;
  private nextBit = 0;
  private mood: "idle" | "typing" | "working" | "asking" = "idle";
  private moodSince = 0;
  private activity: Activity = "think";
  private activitySince = 0;
  private lastKey = 0;
  private lastStir = 0;
  private gazeLow = false;
  private cheers = 0;
  private pointer: { x: number; y: number; at: number } | null = null;
  private grab: { dx: number; dy: number; at: number; moved: number; x: number; y: number; on: Bird["on"]; out: Step["out"]; lying: boolean } | null = null;
  /** Knocks taken lately, when the last one was, and where it landed. */
  private knocks = 0;
  private knockAt = 0;
  private knockPlace = { x: 0, y: 0 };
  /** Why the account can take no more, if it cannot, and since when the robin has known. */
  private spent: "limit" | "credit" | null = null;
  private spentSince = 0;
  private readonly random: () => number;

  constructor(now: number, random: () => number = Math.random) {
    this.random = random;
    this.last = now;
    this.lastStir = now;
    this.play(GREETING, now);
    this.nextBit = now + 4000;
  }

  /** Where it lives now, and where the ground is. The same perch a little further on carries the robin with it; another perch is somewhere to fly to. */
  place(perch: Perch, ground: number): void {
    const was = this.perch;
    this.perch = perch;
    this.ground = ground;
    if (!this.placed) {
      this.placed = true;
      this.x = perch.x;
      this.y = perch.y;
      this.on = "perch";
      return;
    }
    if (perch.id === was.id) {
      if (this.on !== "perch" || this.grab) return;
      this.y += perch.y - was.y;
      this.from.y += perch.y - was.y;
      this.x += perch.x - was.x;
      this.from.x += perch.x - was.x;
      return;
    }
    // Its place is now somewhere else. Whatever small thing it was doing stops; a leap in the air is finished first.
    if (this.on === "perch") this.on = "air";
    if (!this.grab && !this.moving()) this.stir(this.last);
  }

  /** Whether it is in the middle of something, so the screen should redraw often. */
  lively(now: number): boolean {
    return this.grab !== null || (this.script.length > 0 && this.outcold() !== "asleep") || now - this.lastStir < 400;
  }

  /** Knocked silly, and how far along: seeing stars, asleep on the floor, or coming round. */
  private outcold(): Step["out"] {
    return this.script[this.at]?.out;
  }

  /** Something wants its attention: asleep or seeing stars, it comes round first; anything else it was doing stops. */
  private stir(now: number): void {
    const out = this.outcold();
    if (!out) this.script = [];
    else if (out !== "waking") this.play(WAKING, now);
  }

  /** Whether it is moving from place to place, which wants every frame there is. */
  flying(): boolean {
    return this.grab !== null || this.moving();
  }

  asleep(now: number): boolean {
    return this.mood === "idle" && !this.script.length && !this.spent && now - this.lastStir > 90_000;
  }

  private moving(): boolean {
    const step = this.script[this.at];
    return Boolean(step && (step.to || step.fall));
  }

  /** Not on its perch, where it belongs. */
  private away(): boolean {
    return Math.abs(this.x - this.perch.x) > 1 || Math.abs(this.y - this.perch.y) > 0.5;
  }

  private play(script: Step[], now: number): void {
    this.script = script;
    this.at = 0;
    this.begin(now);
  }

  private begin(now: number): void {
    this.since = now;
    this.from = { x: this.x, y: this.y };
    this.speed = 0;
  }

  /** A key was typed into the input. */
  typed(now: number): void {
    this.lastKey = now;
    this.lastStir = now;
  }

  /** What the screen is doing, so the robin can act its part. */
  setMood(mood: Bird["mood"], now: number): void {
    if (mood === this.mood) return;
    const was = this.mood;
    this.mood = mood;
    this.moodSince = now;
    this.lastStir = now;
    if (this.grab || this.moving()) return;
    // Whatever small thing it was doing gives way to the new part.
    if (was !== "working" || mood !== "idle") this.stir(now);
    if (mood === "asking" && !this.outcold()) this.play(steps(["alert", 20]), now);
  }

  /** Whether the account can take another message: the plan's allowance is used up, the credit is, or all is well. */
  setSpent(spent: Bird["spent"], now: number): void {
    if (spent === this.spent) return;
    this.spent = spent;
    this.spentSince = now;
    this.lastStir = now;
    if (this.mood === "idle" && !this.grab && !this.moving() && !this.outcold()) this.script = [];
  }

  /** What the turn is doing now. */
  setActivity(activity: Activity, now: number): void {
    if (activity === this.activity) return;
    this.activity = activity;
    this.activitySince = now;
    this.lastStir = now;
    // A small reaction it was in the middle of gives way; a flight does not.
    if (this.mood === "working" && !this.grab && !this.moving()) this.stir(now);
  }

  /** New output appeared, above or below the robin's eye line. */
  look(low: boolean, now: number): void {
    this.gazeLow = low;
    this.lastStir = now;
  }

  /** A step of the turn went well or badly. */
  react(ok: boolean, now: number): void {
    if (this.grab || this.script.length) return;
    this.play(ok ? steps(["happy", 13]) : steps(["annoyed", 26]), now);
  }

  /** The turn is over: joy, or a sulk. `ceiling` is the highest the robin can go. */
  finish(ok: boolean, now: number, ceiling = 0): void {
    this.lastStir = now;
    if (this.grab || this.moving() || this.away() || this.outcold()) return;
    if (!ok) {
      this.play(steps(["annoyed", 30], ["dazed", 18]), now);
      return;
    }
    this.cheers += 1;
    const top = ceiling + sprite("bonk").h;
    // The big jump the first time, and after that as often as not; never where the ceiling is too near to jump at.
    if (this.y - top >= 14 && (this.cheers === 1 || this.random() < 0.5)) this.play(this.jump(top), now);
    else this.play([...steps(["happyClosed", 13], ["squat", 9]), { pose: "wingsUp", ms: 16 * FRAME, to: { x: this.x, y: "perch" }, arc: 5 }, ...steps(["wingsDown", 8], ["preen", 19], ["wink2", 14])], now);
  }

  /** Crouch, leap up and to the left, hit the ceiling, hang there, drop, lie flat, and make its way back. */
  private jump(top: number): Step[] {
    const fly = Math.max(140, 200 * Math.sqrt((this.y - top) / 20));
    const landing = this.x - Math.min(40, Math.max(0, this.x - 6));
    return [
      ...steps(["happyClosed", 13], ["squat", 9], ["squatTight", 11], ["crouch", 8]),
      { pose: "launch", ms: fly, to: { x: landing, y: top }, then: { at: 0.5, pose: "fall" } },
      ...steps(["bonk", 11], ["dangleA", 8], ["dangleB", 8], ["dangleA", 8], ["dangleB", 8], ["hang", 28], ["hangOpen", 19]),
      { pose: "narrow", ms: 9 * FRAME, to: { x: landing, y: top + 4 } },
      { pose: "fall", ms: 0, fall: true },
      ...steps(["flatX", 8], ["flat", 18], ["flatOpen", 13], ["dazed", 13], ["sideR", 11], ["sideRHappy", 8]),
      HOME,
      ...steps(["bob", 10], ["sideLHappy", 12], ["preen", 19], ["happyClosed", 12], ["wink2", 14]),
    ];
  }

  /**
   * The way back to the perch from where it is: hops along the ground if that is where it stands, then, for a perch
   * off the ground, a crouch and a leap up onto it, wings beating if it is far. From above, it flutters down.
   */
  private wayHome(): Step[] {
    const perch = this.perch;
    const out: Step[] = [];
    const raised = perch.y < this.ground - 0.5;
    let x = this.x;
    if (Math.abs(this.y - this.ground) < 0.5) {
      // To the perch itself when it is on the ground, and otherwise to near enough under it to jump from.
      while (Math.abs(perch.x - x) > (raised ? 14 : 1)) {
        const left = perch.x < x;
        const next = x + Math.sign(perch.x - x) * Math.min(22, Math.abs(perch.x - x));
        out.push({ pose: "hopA", ms: 21 * FRAME, flip: left, to: { x: next, y: "ground" }, arc: 6, then: { at: 0.33, pose: "hopB", end: 0.76 } });
        out.push({ pose: "sideRHappy", ms: 8 * FRAME, flip: left });
        x = next;
      }
      if (!raised) return out;
    }
    const rise = this.y - perch.y;
    const far = Math.hypot((perch.x - x) / 2, rise);
    const ms = Math.max(230, Math.min(700, 150 + far * 10));
    const flap = far > 24;
    if (rise > 0.5) {
      out.push(...steps(["squat", 6], ["squatTight", 5]));
      out.push({ pose: "wingsUp", ms, to: { x: perch.x, y: "perch" }, arc: Math.min(7, 2 + rise * 0.25), ease: "out", flap, then: { at: 0.74, pose: "wingsDown" } });
      out.push(...steps(["squat", 5], ["idleHappy", 12]));
    } else {
      out.push(...steps(["squat", 5]));
      out.push({ pose: "wingsUp", ms, to: { x: perch.x, y: "perch" }, arc: 4, ease: "in", flap, then: { at: 0.8, pose: "wingsDown" } });
      out.push(...steps(["squat", 5], ["bob", 10]));
    }
    return out;
  }

  /** The pointer moved. */
  point(x: number, y: number, now: number): void {
    this.lastStir = now;
    const before = this.pointer;
    this.pointer = { x, y, at: now };
    if (!this.grab) return;
    if (before && (before.x !== x || before.y !== y)) this.grab.moved = now;
    this.x = x - this.grab.dx;
    this.y = Math.min(this.ground, y - this.grab.dy);
  }

  private over(x: number, y: number, margin = 0): boolean {
    return x >= this.x - 2 - margin && x < this.x + 34 + margin && y >= this.y - 20 - margin && y < this.y + margin;
  }

  /** The mouse button went down; true when it took hold of the robin. */
  press(x: number, y: number, now: number): boolean {
    if (!this.placed || !this.over(x, y)) return false;
    const lying = this.pose === "flat" || this.pose === "flatX" || this.pose === "flatOpen";
    this.grab = { dx: x - this.x, dy: y - this.y, at: now, moved: now, x: this.x, y: this.y, on: this.on, out: this.outcold(), lying };
    this.script = [];
    this.knockPlace = { x, y };
    this.knockAt = now;
    this.on = "air";
    this.pointer = { x, y, at: now };
    this.lastStir = now;
    return true;
  }

  /** The button came up: the robin drops, lies there a moment, and makes its way home. */
  release(now: number): void {
    const grab = this.grab;
    if (!grab) return;
    this.grab = null;
    this.lastStir = now;
    // A click that never lifted it is a knock on the head.
    if (now - grab.at < 350 && Math.abs(this.x - grab.x) < 1.5 && Math.abs(this.y - grab.y) < 1.5) {
      this.x = grab.x;
      this.y = grab.y;
      this.on = grab.on;
      this.knock(grab.out, now);
      return;
    }
    this.knocks = 0;
    this.play([{ pose: "fall", ms: 0, fall: true }, ...steps(["flat", 15], ["flatOpen", 9], ["annoyed", 14], ["sideRHappy", 12]), HOME], now);
  }

  /**
   * A knock on the head. Each one in a row is taken worse than the last, and the fifth knocks it silly. Asleep on
   * the floor it wakes with a start; already seeing stars, it drops where it stands.
   */
  private knock(was: Step["out"], now: number): void {
    if (was === "asleep") {
      this.knocks = 0;
      this.play(WAKING, now);
      return;
    }
    if (was === "dizzy") {
      this.play(DROPPED, now);
      return;
    }
    this.knocks += 1;
    // Caught in the air (a leap, a flight home), it comes down first rather than hang where the click found it.
    const down: Step[] = this.on === "air" ? [{ pose: "fall", ms: 0, fall: true }] : [];
    if (this.knocks >= KNOCKS) {
      this.knocks = 0;
      this.play([...down, ...DIZZY], now);
      return;
    }
    this.play([...down, ...KNOCKED[Math.min(this.knocks, KNOCKED.length) - 1]!, HOME], now);
  }

  /** What a falling robin lands on: its perch when it is over it and started above it (unless it is `past` it), or else the ground. */
  private landing(past = false): { y: number; on: "perch" | "ground" } {
    const perch = this.perch;
    const middle = this.x + 16;
    if (!past && perch.y < this.ground - 0.5 && this.from.y <= perch.y && middle >= perch.left && middle <= perch.right) return { y: perch.y, on: "perch" };
    return { y: this.ground, on: Math.abs(perch.y - this.ground) < 0.5 ? "perch" : "ground" };
  }

  /** Moves time on to `now`. */
  tick(now: number): void {
    const dt = Math.min(100, now - this.last) / 1000;
    this.last = now;
    if (this.knocks && now - this.knockAt > GRUDGE) this.knocks = 0;
    if (this.grab) {
      const still = now - this.grab.moved;
      this.flip = false;
      // The first quarter second it is pressed down where it is: a click is over by then, and looks like the knock it is.
      const put = Math.abs(this.x - this.grab.x) < 1.5 && Math.abs(this.y - this.grab.y) < 1.5;
      this.pose = now - this.grab.at < 250 ? (!put ? "lifted" : this.grab.lying ? "flatOpen" : "squatTight") : still > 1300 ? "held" : still > 380 ? "liftedHappy" : "carried";
      return;
    }
    while (this.script.length) {
      const step = this.script[this.at];
      if (!step) {
        this.script = [];
        break;
      }
      if (step.home) {
        this.script.splice(this.at, 1, ...this.wayHome());
        this.begin(this.since);
        continue;
      }
      this.flip = step.flip ?? false;
      if (step.fall) {
        this.pose = step.pose;
        this.on = "air";
        this.speed += GRAVITY * dt;
        this.y += this.speed * dt;
        const land = this.landing(step.fall === "ground");
        if (this.y < land.y) return;
        this.y = land.y;
        this.on = land.on;
      } else {
        const p = step.ms > 0 ? Math.min(1, (now - this.since) / step.ms) : 1;
        if (step.flap && p < (step.then?.at ?? 1)) this.pose = Math.floor((now - this.since) / 70) % 2 ? "wingsDown" : "wingsUp";
        else this.pose = step.then && p >= step.then.at && p < (step.then.end ?? 1.01) ? step.then.pose : step.pose;
        if (step.to) {
          const perched = step.to.y === "perch";
          const tx = perched ? this.perch.x : step.to.x;
          const ty = perched ? this.perch.y : step.to.y === "ground" ? this.ground : (step.to.y as number);
          const e = eased(step.ease, p);
          this.x = this.from.x + (tx - this.from.x) * e;
          this.y = this.from.y + (ty - this.from.y) * e - (step.arc ?? 0) * Math.sin(Math.PI * p);
          this.on = p < 1 ? "air" : perched ? "perch" : step.to.y === "ground" ? "ground" : "air";
        }
        if (p < 1) return;
      }
      // The next step starts where this one was due to end, not at the frame that noticed, so a script keeps its time.
      const ended = step.fall || step.ms <= 0 ? now : Math.min(now, this.since + step.ms);
      this.at += 1;
      // A script that ends away from the perch adds the way back.
      if (this.at >= this.script.length && this.away()) {
        this.script = this.wayHome();
        this.at = 0;
      }
      this.begin(ended);
    }
    this.flip = false;
    // Standing: it keeps to what is under it.
    if (!this.away()) this.on = "perch";
    if (this.on === "perch") this.y = this.perch.y;
    else if (this.on === "ground") this.y = this.ground;
    if (this.away()) {
      const back = this.wayHome();
      if (back.length) {
        this.play(back, now);
        this.pose = back[0]!.pose;
        this.flip = back[0]!.flip ?? false;
        return;
      }
      this.x = this.perch.x;
      this.y = this.perch.y;
      this.on = "perch";
    }
    this.rest(now);
  }

  /** The step of a round that `t` milliseconds into it falls on. */
  private turnOf(round: Step[], t: number): Step {
    const total = round.reduce((sum, step) => sum + step.ms, 0);
    let rest = t % total;
    for (const step of round) {
      if (rest < step.ms) return step;
      rest -= step.ms;
    }
    return round[0]!;
  }

  /** What it does when no script runs: its part in what the screen is doing. */
  private rest(now: number): void {
    if (this.mood === "asking") {
      this.pose = "alert";
      return;
    }
    if (this.mood === "working") {
      if (this.activity !== "answer") {
        const step = this.turnOf(PARTS[this.activity], now - this.activitySince);
        this.pose = step.pose;
        this.flip = step.flip ?? false;
        return;
      }
      this.pose = this.gazeLow ? "watchLow" : "watch";
      if (now >= this.nextBit) {
        this.nextBit = now + 1400 + this.random() * 1600;
        if (now - this.moodSince > 900) this.play(WORK_BITS[Math.floor(this.random() * WORK_BITS.length)]!, now);
      }
      return;
    }
    if (this.mood === "typing") {
      // The reel's order of turned backs and peeks, round and round; once the typing stops, a long look.
      this.pose = now - this.lastKey > 1500 ? "backPeek" : this.turnOf(TYPING, now - this.moodSince).pose;
      return;
    }
    if (this.spent) {
      const step = this.turnOf(SPENT[this.spent], now - this.spentSince);
      this.pose = step.pose;
      this.flip = step.flip ?? false;
      return;
    }
    const pointer = this.pointer;
    if (pointer && now - pointer.at < 2500 && this.over(pointer.x, pointer.y, 14)) {
      // On its head it looks straight up; anywhere else near, it stares.
      this.pose = this.over(pointer.x, pointer.y) && pointer.y < this.y - 8 ? "narrow" : "alert";
      this.nextBit = now + 1500;
      return;
    }
    if (pointer && now - pointer.at < 1500 && Math.abs(pointer.y - (this.y - 10)) < 30) {
      const side = pointer.x - (this.x + 16);
      if (pointer.y < this.y - 26 && Math.abs(side) < 24) this.pose = "lookUp";
      else if (side < -20 && side > -70) this.pose = "sideL";
      else if (side > 20 && side < 70) {
        this.pose = "sideR";
        return;
      } else this.pose = "idle";
      this.nextBit = now + 1500;
      return;
    }
    if (now - this.lastStir > 90_000) {
      this.pose = "sleepy";
      return;
    }
    this.pose = "idle";
    if (now >= this.nextBit) {
      this.nextBit = now + 2200 + this.random() * 3800;
      this.play(BITS[Math.floor(this.random() * BITS.length)]!, now);
    }
  }

  /** The pose to draw and where its top left goes. */
  view(): BirdView {
    const shape = sprite(this.pose, this.flip);
    // A knock shakes it for a moment.
    const since = this.last - this.knockAt;
    const jolt = !this.grab && since >= 0 && since < 200 ? (Math.floor(since / 50) % 2 ? 1 : -1) : 0;
    return { sprite: shape, x: Math.round(this.x) + shape.dx + jolt, y: Math.round(this.y) - shape.h };
  }

  /**
   * What it has about it just now, each with its top left in pixels: the thought, the glass, the sheet and the rest
   * (props.ts). Nothing while it is in the air or in someone's hand.
   */
  extras(now: number): Extra[] {
    // Where a knock landed, for as long as it smarts.
    const smart = now - this.knockAt;
    const hit: Extra[] = this.knockAt && smart < 240 ? [{ sprite: bang(smart), x: this.knockPlace.x - 5, y: this.knockPlace.y - 3, over: true }] : [];
    // Nothing about it while it is carried or on its way somewhere; knocked silly, its stars and z's go where it goes.
    const busy = this.grab !== null || (!this.outcold() && (this.moving() || this.away()));
    return busy ? hit : [...hit, ...this.about(now)];
  }

  private about(now: number): Extra[] {
    const x = Math.round(this.x);
    const y = Math.round(this.y);
    const out = this.outcold();
    // Stars go round its head from the knock that did it until it drops.
    if (out === "dizzy") return this.pose === "flatX" ? [] : [{ sprite: stars(now - this.knockAt), x: x - 1, y: y - sprite(this.pose).h - 8 }];
    if (out === "asleep") return [{ sprite: snooze(now - this.since), x: x + 28, y: y - 22 }];
    if (out) return [];
    // Beside the head, not over it: a tall question leaves little room above.
    if (this.mood === "asking") return [{ sprite: question(), x: x + 30, y: y - 23 + (Math.floor((now - this.moodSince) / 420) % 2) }];
    if (this.mood === "idle") {
      if (this.script.length) return [];
      if (this.spent === "limit") return [{ sprite: battery(now - this.spentSince), x: x + 9, y: y - 19 }];
      if (this.spent === "credit") return [{ sprite: coin(now - this.spentSince), x: x - 16 + (this.pose === "peck" ? -1 : 0), y: y - 6 }];
      return this.pose === "sleepy" ? [{ sprite: snooze(now - this.lastStir), x: x + 24, y: y - 31 }] : [];
    }
    if (this.mood !== "working") return [];
    const age = now - this.activitySince;
    switch (this.activity) {
      case "think": {
        // Over the head where there is room and the message is not there, and otherwise beside it.
        const clear = (left: number, top: number, w: number, h: number) => !this.avoid || left + w <= this.avoid.left || left >= this.avoid.right || top + h <= this.avoid.top || top >= this.avoid.bottom;
        const above = y - 30 >= 0 && (clear(x - 9, y - 30, 20, 10) || !clear(x - 25, y - 21, 24, 7));
        return above ? [{ sprite: thought(true, age), x: x - 9, y: y - 30 }] : [{ sprite: thought(false, age), x: x - 25, y: y - 21 }];
      }
      case "search":
        return [{ sprite: lens(age), x: x - 17 + Math.round(4 * Math.sin(age / 290)), y: y - 18 }];
      case "fetch":
        return [{ sprite: globe(age), x: x - 15, y: y - 16 }];
      case "read":
        return [{ sprite: page(3, Math.floor(age / 380) % 3), x: x - 13, y: y - 7 }];
      case "write": {
        // A line for every peck; the fourth peck starts a clean sheet.
        const round = (2 * PECK + 2 * AFTER_PECK + 16) * FRAME;
        const pecks = Math.floor(age / round) * 2 + (age % round >= (PECK + AFTER_PECK) * FRAME ? 2 : 1);
        const written = pecks % 4;
        return [{ sprite: page(written, written - 1), x: x - 10, y: y - 7 }];
      }
      case "run":
        return this.pose === "hopA" || this.pose === "hopB" ? [{ sprite: dust(age), x: x + 26, y: y - 3 }] : [];
      case "tool":
        return [{ sprite: spark(age), x: x - 8, y: y - 19 }];
      default:
        return [];
    }
  }

  /** The row of the eye line, for telling whether new output is above or below it. */
  eyeLine(): number {
    return this.y - 11;
  }
}
