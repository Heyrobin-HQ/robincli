/** The light on the composer: a thin line, brighter where the light is, that says work goes on. */

/** Ten steps a second. Text that arrives faster doesn't move the light. */
const FRAME = 100;
/** One pass of the light along the line. As long as the bird's own round of hopping and pecking, so both keep step. */
const PASS = 5450;
/** When, in that round, the bird is in the air. */
const HOP = 1087;
/** The light enters before the line and leaves after it. */
const OVERSHOOT = 0.2;
const RISE = 350;
const SPREAD = 0.13;
/** How strong the line is: while nothing happens, while another field has the cursor, and away from the light. */
const REST = 0.55;
const UNFOCUSED = 0.3;
const SHADE = 0.26;
const FADE_CELLS = 6;

const smooth = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};

/** It travels while the agent works and settles when the work ends. */
export class Light {
  private working = false;
  private changed = -Infinity;
  private started = 0;
  private levelThen = 0;
  /** The person asked their system for less motion: the line brightens and stays put. */
  still = false;

  set(working: boolean, now = Date.now()) {
    if (working === this.working) return;
    this.levelThen = this.level(now);
    if (working && this.levelThen === 0) this.started = now;
    this.working = working;
    this.changed = now;
  }

  private level(now: number) {
    const share = smooth((now - this.changed) / RISE);
    return this.working ? this.levelThen + (1 - this.levelThen) * share : this.levelThen * (1 - share);
  }

  /** Milliseconds until the line looks different, or undefined when it rests. */
  next(now = Date.now()): number | undefined {
    const settling = now - this.changed < RISE;
    return settling || (this.working && !this.still) ? FRAME - (now % FRAME) : undefined;
  }

  /** The same for as long as the line looks the same, so a frame that text asks for can use the last one again. */
  moment(now = Date.now()): string {
    return this.next(now) === undefined ? `rest ${this.level(now)}` : `${Math.floor(now / FRAME)}`;
  }

  /** The bird's own clock. The light passes under `place` (0 to 1 along the line) at the moment it is in the air. */
  hopping(place: number, now: number): number {
    const arrives = ((place + OVERSHOOT) / (1 + 2 * OVERSHOOT)) * PASS;
    return (((now - this.started - arrives + HOP) % PASS) + PASS) % PASS;
  }

  /** Strength at each place of a line of `cells`, for this moment. */
  along(cells: number, focused: boolean, clock = Date.now()): (place: number) => number {
    const now = this.next(clock) === undefined ? clock : Math.floor(clock / FRAME) * FRAME;
    const level = this.level(now);
    const at = (((now - this.started) % PASS) / PASS) * (1 + 2 * OVERSHOOT) - OVERSHOOT;
    const fade = Math.min(FADE_CELLS, cells / 3) / cells;
    const rest = focused ? REST : UNFOCUSED;
    return (place) => {
      const beam = this.still ? 0.85 : SHADE + (1 - SHADE) * Math.exp(-(((place - at) / SPREAD) ** 2));
      return (rest + (beam - rest) * level) * smooth((Math.min(place, 1 - place) + 1 / cells) / fade);
    };
  }
}
