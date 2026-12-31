/**
 * Sees when a model writes the same piece over and over, while it is still writing.
 *
 * `period` is detectExactSuffixCycle from Oh My Pi (MIT, Copyright (c) 2025 Mario Zechner, 2025-2026 Can Bölük, 2026
 * Stencil Labs, Inc.), packages/ai/src/utils/thinking-loop.ts at 02ff784. Changed: one floor of 1 KB for every kind of
 * piece, because their floor of 180 characters has cut off answers that were fine, it ends at the shortest piece, and
 * digits and blanks count too.
 */

/** What of the answer is kept to look at. Three times the longest piece fits in. */
const WINDOW = 4096;
const LONGEST_PIECE = 1024;
/** Looking at every few letters would cost more than it finds. */
const STRIDE = 128;
const FLOOR = 1024;

const lengths = new Uint16Array(LONGEST_PIECE + 1);

/** How long the piece is that the text ends in at least three times, over 1 KB or more. 0 when there is none. */
export function period(text: string): number {
  const n = text.length;
  if (n < FLOOR) return 0;
  const longest = Math.min(LONGEST_PIECE, Math.floor(n / 3));
  // The last 32 characters have to stand further up as well. Nearly every text ends here.
  const from = n - 32;
  const hit = text.indexOf(text.slice(from), from - longest);
  if (hit === -1 || hit > from - 2) return 0;
  // For every distance, how far the text agrees with itself that much further up, counted from the end (a Z-array).
  let left = 0;
  let right = 0;
  for (let i = 1; i <= longest; i++) {
    let z = i <= right ? Math.min(right - i + 1, lengths[i - left]!) : 0;
    while (i + z < n && text.charCodeAt(n - 1 - z) === text.charCodeAt(n - 1 - i - z)) z++;
    lengths[i] = z;
    if (z > 0 && i + z - 1 > right) [left, right] = [i, i + z - 1];
  }
  for (let length = 2; length <= longest; length++) {
    const times = 1 + Math.floor(lengths[length]! / length);
    if (times < 3 || length * times < FLOOR) continue;
    return length;
  }
  return 0;
}

/** Nobody asks for a kilobyte of one sign. A longer piece is the row of an empty table or of a board. */
const SIGNS = 1024;
const SIGN = 8;
/** About 3,000 tokens. A table of a thousand equal rows stays below it, and so does a line somebody wanted a hundred times. */
const WORDS = 12 * 1024;
/** Digits and blanks alone are padding, a table of zeros or a dump of bytes, and those may be long. An answer that never ends has them too. */
const PADDING = 32 * 1024;
/** The same in the text of a call, where a line end is `\n` and numbers stand in lists. */
const NUMBERS = /^(?=.*\p{N})[\p{N}\s,;.\-[\](){}\\nrtx]*$/su;

export class Repeats {
  private tail = "";
  private unseen = 0;
  private repeated = 0;

  /** Takes the next piece of what the model writes. True once it only repeats itself. `strict` is for an answer, where signs alone say nothing. */
  push(piece: string, strict: boolean): boolean {
    this.tail = (this.tail + piece).slice(-WINDOW);
    this.unseen += piece.length;
    if (this.unseen < STRIDE) return false;
    const length = period(this.tail);
    this.repeated = length ? Math.max(this.repeated + this.unseen, FLOOR) : 0;
    this.unseen = 0;
    if (!length) return false;
    const each = this.tail.slice(-length);
    const signs = strict && length <= SIGN && !/[\p{L}\p{N}]/u.test(each);
    return this.repeated >= (/^[\p{N}\s]*$/u.test(each) || (!strict && NUMBERS.test(each)) ? PADDING : signs ? SIGNS : WORDS);
  }
}

/** The text up to where it begins to repeat itself, with the piece in it once. */
export function beforeRepeats(text: string): string {
  const length = period(text.slice(-WINDOW));
  if (!length) return text;
  let i = text.length - length - 1;
  while (i >= 0 && text[i] === text[i + length]) i--;
  return text.slice(0, i + 1 + length);
}
