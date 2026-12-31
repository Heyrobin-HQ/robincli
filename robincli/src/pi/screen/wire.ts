import { type Terminal, visibleWidth } from "@earendil-works/pi-tui";

/** A frame as Pi writes it in the full window: every changed row whole, then the cursor. */
const BEGIN = "\x1b[?2026h";
const CLEAR = "\x1b[2J";
const ROW = /\x1b\[(\d+);1H\x1b\[2K/;
const CURSOR = /(?:\x1b\[\d+;\d+H)?\x1b\[\?25[hl]\x1b\[\?2026l$/;
/** Pictures have their own rules, so a frame with one passes as it is. */
const PICTURE = /\x1b_G|\x1b\]1337;/;
/** Titles, colours to ask for and switches of the terminal leave the text on screen alone. */
const HARMLESS = /^(?:\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[?>=<][\d;]*[a-zA-Z]|\x1b\[c)*$/;
/** Emoji and joined letters. Terminals don't agree how wide these are, so a row that has or had one is sent whole. */
const UNSURE = /[\u200b-\u200f\ufe00-\ufe0f\ud800-\udfff]/;
/** The furthest a scroll is looked for, and the rows it has to save. */
const FURTHEST = 8;
const WORTH = 3;

const ESC = 0x1b;
/** One cell each, and nothing joins them to their neighbour: ASCII and the lines and blocks of a drawing. */
const isPlain = (code: number) => (code >= 0x20 && code < 0x7f) || (code >= 0x2500 && code <= 0x259f);

/** The style in force at one place of a row. `sure` is false after a sequence that sets several things at once. */
type Style = { fg: string; bg: string; link: string; rest: string; sure: boolean };
const NO_STYLE: Style = { fg: "", bg: "", link: "", rest: "", sure: true };
const isSame = (a: Style, b: Style) => a.sure && b.sure && a.fg === b.fg && a.bg === b.bg && a.link === b.link && a.rest === b.rest;

function styled(style: Style, sequence: string): Style {
  if (sequence === "\x1b[0m" || sequence === "\x1b[m") return { ...NO_STYLE, link: style.link };
  if (sequence.startsWith("\x1b]8;")) return { ...style, link: /^\x1b\]8;;(?:\x07|\x1b\\)$/.test(sequence) ? "" : sequence };
  if (/^\x1b\[(?:38;[25];[\d;]+|3[0-79]|9[0-7])m$/.test(sequence)) return { ...style, fg: sequence === "\x1b[39m" ? "" : sequence };
  if (/^\x1b\[(?:48;[25];[\d;]+|4[0-79]|10[0-7])m$/.test(sequence)) return { ...style, bg: sequence === "\x1b[49m" ? "" : sequence };
  return /^\x1b\[\d+m$/.test(sequence) ? { ...style, rest: style.rest + sequence } : { ...style, sure: false };
}

function sequenceEnd(line: string, at: number): number {
  const kind = line[at + 1];
  if (kind === "[") {
    let end = at + 2;
    while (end < line.length && !(line.charCodeAt(end) >= 0x40 && line.charCodeAt(end) <= 0x7e)) end++;
    return end + 1;
  }
  if (kind === "]") {
    const bell = line.indexOf("\x07", at);
    const string = line.indexOf("\x1b\\", at);
    return bell !== -1 && (string === -1 || bell < string) ? bell + 1 : string === -1 ? line.length : string + 2;
  }
  return at + 2;
}

/** A place in a row where writing can start or stop: no character and no sequence is cut there. */
type Place = { at: number; column: number; style: Style };

/** Walks a row from `from` on and hands over each place. Stops when `visit` returns false. */
function walk(line: string, from: Place, visit: (place: Place) => boolean): void {
  let { at, column, style } = from;
  while (at < line.length) {
    const code = line.charCodeAt(at);
    if (code === ESC) {
      const end = sequenceEnd(line, at);
      style = styled(style, line.slice(at, end));
      at = end;
    } else {
      let end = at + 1;
      // Accents, emoji and wide letters are measured together with the letter in front of them.
      while (end < line.length && line.charCodeAt(end) !== ESC && !isPlain(line.charCodeAt(end))) end++;
      column += end === at + 1 && isPlain(code) ? 1 : visibleWidth(line.slice(at, end));
      at = end;
    }
    if (!visit({ at, column, style })) return;
  }
}

const START: Place = { at: 0, column: 0, style: NO_STYLE };

/** What turns row `y` from `old` into `line`: the part that differs, written in its place. */
function change(y: number, old: string, line: string): string {
  let equal = 0;
  while (equal < old.length && equal < line.length && old.charCodeAt(equal) === line.charCodeAt(equal)) equal++;
  // Something that joins the letter before it must not be cut off from it.
  const joins = (text: string) => equal < text.length && text.charCodeAt(equal) !== ESC && !isPlain(text.charCodeAt(equal));
  const last = joins(old) || joins(line) ? equal - 1 : equal;
  let start = START;
  walk(line, START, (place) => {
    if (place.at > last) return false;
    if (place.style.sure) start = place;
    return true;
  });
  let tail = 0;
  const room = Math.min(old.length, line.length) - start.at;
  while (tail < room && old.charCodeAt(old.length - 1 - tail) === line.charCodeAt(line.length - 1 - tail)) tail++;
  // Places from which both rows go on in the same way, by their distance from the end.
  const before = new Map<number, Place>();
  let oldWidth = start.column;
  walk(old, start, (place) => {
    oldWidth = place.column;
    if (old.length - place.at <= tail && (place.at === old.length || old.charCodeAt(place.at) === ESC)) before.set(old.length - place.at, place);
    return true;
  });
  let end: Place | undefined;
  let width = start.column;
  walk(line, start, (place) => {
    width = place.column;
    const same = before.get(line.length - place.at);
    if (!same || same.column !== place.column || !isSame(same.style, place.style)) return true;
    end = place;
    return false;
  });
  const { fg, bg, link, rest } = start.style;
  const text = line.slice(start.at, end?.at ?? line.length);
  const close = end && !isSame(end.style, NO_STYLE) ? "\x1b[0m\x1b]8;;\x07" : "";
  return `\x1b[${y + 1};${start.column + 1}H${rest}${fg}${bg}${link}${text}${close}${!end && width < oldWidth ? "\x1b[0m\x1b[K" : ""}`;
}

/** Rows `top` to `bottom` move up by `by` rows, or down when it is negative. */
type Shift = { top: number; bottom: number; by: number };

/** The largest block of rows that only moved, as text does when a line comes in below it. */
function findShift(old: readonly string[], rows: readonly string[]): Shift | undefined {
  let best: Shift | undefined;
  let saved = WORTH - 1;
  for (let by = -FURTHEST; by <= FURTHEST; by++) {
    if (by === 0) continue;
    let [run, gain] = [0, 0];
    for (let y = 0; y <= rows.length; y++) {
      const from = old[y + by];
      if (y < rows.length && from !== undefined && rows[y] === from) {
        run++;
        if (from !== old[y] && from !== "") gain++;
        continue;
      }
      if (gain > saved) {
        saved = gain;
        const [first, last] = [y - run, y - 1];
        best = { top: Math.min(first, first + by), bottom: Math.max(last, last + by), by };
      }
      run = gain = 0;
    }
  }
  return best;
}

/** Sends only the cells that changed. Pi sends every changed row whole, and all of them when the text moves up by one. */
export class Wire {
  /** The rows on screen. Unknown ones are missing. */
  private screen: string[] = [];

  /** The same frame in fewer bytes, or what else is written, unchanged. */
  thin(data: string): string {
    if (!data.startsWith(BEGIN) || PICTURE.test(data)) {
      if (!HARMLESS.test(data)) this.screen = [];
      return data;
    }
    const cursor = CURSOR.exec(data)?.[0];
    const [head = "", ...parts] = data.slice(0, data.length - (cursor?.length ?? 0)).split(ROW);
    if (cursor === undefined || (head !== BEGIN && head !== BEGIN + CLEAR)) {
      this.screen = [];
      return data;
    }
    if (head !== BEGIN) this.screen = [];
    const old = this.screen;
    const rows = [...old];
    for (let i = 0; i < parts.length; i += 2) rows[Number(parts[i]) - 1] = parts[i + 1] ?? "";
    this.screen = rows;
    if (parts.length === 0) return data;
    let out = head;
    const shown = [...old];
    const shift = parts.length / 2 > WORTH ? findShift(old, rows) : undefined;
    if (shift) {
      const { top, bottom, by } = shift;
      out += `\x1b[${top + 1};${bottom + 1}r\x1b[${Math.abs(by)}${by > 0 ? "S" : "T"}\x1b[r`;
      for (let y = top; y <= bottom; y++) shown[y] = y + by >= top && y + by <= bottom ? (old[y + by] ?? "") : "";
    }
    for (let y = 0; y < rows.length; y++) {
      const [was, line] = [shown[y], rows[y]];
      if (line === undefined || line === was) continue;
      out += was === undefined || UNSURE.test(was) || UNSURE.test(line) ? `\x1b[${y + 1};1H\x1b[2K${line}` : change(y, was, line);
    }
    return out + cursor;
  }
}

/** Some terminals read one of these alone as the start of a command, as they do ESC and a letter. No text needs them, and they take no room. */
const COMMANDS = /[\x80-\x9f]/g;

/** From now on this terminal gets the short frames, and no text on screen can give it a command. */
export function thinWire(terminal: Terminal): void {
  const wire = new Wire();
  const { write } = terminal;
  terminal.write = (data) => write.call(terminal, wire.thin(data.replace(COMMANDS, "")));
}
