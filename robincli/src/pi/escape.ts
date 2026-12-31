/**
 * A terminal sends Alt and a letter as Esc and that letter, so Pi waits a moment after an Esc for what belongs to it. It
 * asks a timer whether the moment is over, and a busy computer hands over the next key before a timer that was due long
 * ago. Both keys were lost then, and Esc is the one that stops the work. Here a clock is asked.
 */
import { StdinBuffer } from "@earendil-works/pi-tui";

const ESC = "\x1b";
let since = 0;
let isKept = false;
/** Before Pi divides a single read into keystrokes, keep its origin for the composer. */
export let commandBurst = false;
/** A queued key keeps its arrival time. Replaying a typed command quickly must not turn it into a paste. */
export let replayTime: number | undefined;
export type EarlyKey = { data: string; time: number; burst: boolean };
export function replayKey(key: EarlyKey, press: (data: string) => void): void {
  const outer = commandBurst;
  replayTime = key.time;
  commandBurst = key.burst;
  try {
    press(key.data);
  } finally {
    commandBurst = outer;
    replayTime = undefined;
  }
}
let opening = true;
let firstKey: string | undefined;

/** Pi copies its draft into the first custom editor. Only a command key received on its own counts as typed. */
export function typedAtStartup(text: string): boolean {
  if (!opening) return false;
  opening = false;
  return text === firstKey;
}

/** A terminal can return its colours in the very read that carries a key. The slashes in rgb: are not keystrokes. */
export const withoutTerminalReplies = (data: string): string =>
  data.replace(/\x1b\](?:10|11);rgb:[a-f0-9/]+(?:\x07|\x1b\\)|\x1b\[(?:\?[\d;]*[nuc]|\d+;\d+R)/gi, "");

/** Some file managers write a whole path without paste markers. Never join separate typing events. */
const looksDropped = (s: string): boolean => s.length >= 4 && s.length <= 32_768
  && /^["']?(?:[A-Za-z]:[\\/]|file:\/\/\/|[.~][\\/]|\/[^/]+\/)/.test(s) && !/[\x00-\x1f\x7f]/.test(s);

/** An Esc that has stood alone for that moment is a key of its own, whatever comes after it. */
export function keepEscapes(): void {
  if (isKept) return;
  isKept = true;
  const { prototype } = StdinBuffer;
  const take = prototype.process;
  prototype.process = function (this: StdinBuffer, data) {
    if (this.getBuffer() === ESC && performance.now() - since >= this["escapeTimeoutMs"]) for (const key of this.flush()) this["emitDataSequence"](key);
    const outer = commandBurst;
    const raw = String(data);
    const keys = raw.includes(ESC) && (opening || raw.includes("/") || raw.includes("!")) ? withoutTerminalReplies(raw) : raw;
    if (opening) {
      if (this["pasteMode"] || raw.includes("\x1b[200~")) firstKey = undefined;
      else if (keys === "/" || keys === "!") firstKey = this.getBuffer() ? undefined : keys;
      else if (keys.includes("/") || keys.includes("!")) firstKey = undefined;
    }
    commandBurst = /[!/][^\x00-\x1f\x7f]/.test(keys);
    try {
      const drop = !this["pasteMode"] && !this.getBuffer() && looksDropped(raw);
      take.call(this, drop ? `\x1b[200~${raw}\x1b[201~` : data);
    } finally {
      commandBurst = outer;
    }
    if (this.getBuffer() === ESC) since = performance.now();
  };
}
