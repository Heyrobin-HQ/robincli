/**
 * Signing in: that the browser is open, the field for a code it may show, and the address for whoever has to open it. One
 * part (SignIn) is drawn as a sheet on the first screen (door.ts) and in a chat, and written as lines where there is no
 * screen of ours.
 */
import { isAbsolute } from "node:path";
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, decodePrintableKey, getCapabilities, matchesKey, renderFakeCursor, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { LoginHooks } from "../../../cli/src/auth.ts";
import type { Io } from "../../../cli/src/io.ts";
import { canAsk } from "../../../cli/src/prompts.ts";
import { copy } from "./clipboard.ts";
import type { Paint } from "./screen/paint.ts";
import { emptyField, signInKeys } from "./screen/sheet.ts";
import { fitEnd, wrapEven } from "./screen/text.ts";

const TITLE = "Sign in to HeyRobin";
const OPEN = { words: "Your browser is open now.", field: "Got a code? Type it here" };
const ELSEWHERE = { words: "Open this address in your browser:", field: "Type the code here" };
/** The same as lines. */
const WORDS = "Sign in to HeyRobin in the browser window that opens now, and connect this computer there.";
const GO = "If none opens, go to";
/** The cells a code takes as the browser shows it, and one more. */
const CODE = 10;
/** What it has without the line in its middle. */
const LETTERS = 8;
/** Milliseconds a word about the copy stays. */
const SAID_FOR = 2500;

/** There is no clipboard to reach from a terminal that takes no sequences, nor from a bare console of Linux. */
const canCopy = (env: NodeJS.ProcessEnv): boolean => env.TERM !== "dumb" && !(env.TERM === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY);

/** Over SSH the browser is on another computer, unless a program is named that reaches it from here. */
const opensHere = ({ BROWSER = "", SSH_CONNECTION }: NodeJS.ProcessEnv): boolean => BROWSER !== "none" && (!SSH_CONNECTION || isAbsolute(BROWSER));

/** One link over every line of it, where the terminal has links. */
const linked = (url: string, part: string) => (getCapabilities().hyperlinks ? `\x1b]8;id=robin-sign-in;${url}\x07${part}\x1b]8;;\x07` : part);

/** A text that has no words to break between. */
const pieces = (text: string, width: number): string[] => Array.from({ length: Math.max(1, Math.ceil(text.length / width)) }, (_, i) => text.slice(i * width, (i + 1) * width));

/** The question for the code. The field begins behind its last row, or below it where the whole code finds no room there. */
function asked(question: string, width: number): string[] {
  const rows = wrapTextWithAnsi(question.trimEnd(), width);
  const last = rows.pop()!;
  return last.length + 1 + CODE > width ? [...rows, last, ""] : [...rows, `${last} `];
}

export class SignIn {
  address = "";
  field = "";
  /** The code that is looked at now. */
  private sent = "";
  /** A word under the field: that the address is copied, or why a code did not work. */
  note = "";
  readonly copies: boolean;
  /** The browser opens on this computer. */
  isOpen: boolean;
  /** The person asked for the whole address. */
  private isAsked = false;
  private readonly out: (sequence: string) => void;
  private readonly redraw: () => void;
  private answer: ((line: string | null) => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  /** How often the key c was taken for the copy since the last code. One that comes up short began with them. */
  private tookC = 0;

  constructor(env: NodeJS.ProcessEnv, out: (sequence: string) => void, redraw: () => void) {
    this.copies = canCopy(env);
    this.isOpen = opensHere(env);
    this.out = out;
    this.redraw = redraw;
  }

  get go(): string {
    return this.copies ? `${GO} this address (c to copy):` : `${GO}:`;
  }

  question(): Promise<string | null> {
    this.sent = "";
    return new Promise((resolve) => (this.answer = resolve));
  }

  /** No browser could be opened here, so the person opens the address wherever they have one. */
  noBrowser(): void {
    this.isOpen = false;
    this.redraw();
  }

  /** The parts of the sheet, from top to bottom. The address stands in it only where it is the way in, or when asked for. */
  parts(paint: Paint, width: number): string[][] {
    const ink = (name: "ink" | "soft" | "muted" | "typed", text: string) => paint.fg(name, text, "sheet");
    const { words, field } = this.isOpen ? OPEN : ELSEWHERE;
    const isWhole = this.isAsked || !this.isOpen || !this.copies;
    const typed = this.field ? `${ink("ink", fitEnd(this.field, width - 1))}${CURSOR_MARKER}${renderFakeCursor(" ")}` : this.sent ? ink("soft", fitEnd(this.sent, width)) : emptyField(paint, field, "sheet");
    const said = this.note ? ink("ink", this.note) : signInKeys(paint, this.copies, isWhole);
    return [
      [linked(this.address, `\x1b[1m${ink("ink", TITLE)}\x1b[22m`), ...wrapEven(ink("soft", words), width)],
      isWhole ? pieces(this.address, width).map((piece) => linked(this.address, ink("typed", piece))) : [],
      [typed],
      said ? wrapEven(said, width) : [],
    ];
  }

  say(note: string, ms?: number): void {
    clearTimeout(this.timer);
    this.note = note;
    if (ms) this.timer = setTimeout(() => this.say(""), ms).unref();
    this.redraw();
  }

  /** A key, or what was pasted. False for a way out. */
  press(data: string): boolean {
    if (matchesKey(data, "escape") || data === "\x1b\x1b" || matchesKey(data, "ctrl+c")) return false;
    if (this.note) this.say("");
    if (matchesKey(data, "backspace")) this.field = this.field.slice(0, -1);
    else if (matchesKey(data, "enter")) this.send();
    else if (matchesKey(data, "tab")) this.isAsked = true;
    else {
      const typed = decodePrintableKey(data) ?? data.replace(/\x1b\[20[01]~/g, "");
      if (typed === "c" && this.field === "" && this.copies) {
        this.tookC++;
        void copy(this.address, this.out).then(() => this.say("Copied.", SAID_FOR));
      } else if (!typed.startsWith("\x1b")) {
        this.field += typed.replace(/[^\x20-\x7e]/g, "");
        // A paste may bring its own Enter.
        if (/[\r\n]$/.test(typed)) this.send();
      }
    }
    this.redraw();
    return true;
  }

  private send(): void {
    const code = this.field;
    this.sent = code;
    this.field = "";
    const missing = LETTERS - code.replace(/[^a-z0-9]/gi, "").length;
    this.answer?.(missing > 0 && missing <= this.tookC ? "c".repeat(missing) + code : code);
    this.tookC = 0;
  }

  close(): void {
    clearTimeout(this.timer);
    this.answer = undefined;
  }
}

/** What a sign-in on a sheet tells the person, and asks. */
export type SheetHooks = Pick<LoginHooks, "openBrowser" | "onUrl" | "prompter" | "wrong" | "noBrowser">;

/** As lines. The address is written as one, so the terminal breaks it and a copy of it has no break. `leave` is told of a way out. */
export function signInAsLines(io: Io, leave: () => void): Pick<LoginHooks, "onUrl" | "prompter" | "wrong"> & { close(): void } {
  const out = (text: string) => void io.stderr.write(text);
  if (!canAsk(io)) return { onUrl: (url) => out(`${WORDS}\n${GO} ${url}\n`), close: () => undefined };
  const stdin = io.stdin as NodeJS.ReadStream;
  const width = () => (io.stderr as NodeJS.WriteStream).columns || 80;
  const wrapped = (text: string) => wrapTextWithAnsi(text, width());
  /** What stands before the field in its row. */
  let live: string | undefined;
  /** The cells written there. A long paste goes over the edge, and all of its rows are written again. */
  let written = 0;
  const clear = () => {
    const above = Math.floor(Math.max(0, written - 1) / width());
    out(`${above ? `\x1b[${above}A` : ""}\r\x1b[J`);
    written = 0;
  };
  const draw = () => {
    if (live === undefined) return;
    clear();
    const behind = part.note && !part.field ? `${live && "  "}${part.note}` : "";
    out(`${live}${part.field}${behind}${behind ? `\x1b[${behind.length}D` : ""}`);
    written = live.length + part.field.length;
  };
  const part = new SignIn(io.env, out, draw);
  // A key held down comes in several at a time.
  const onData = (data: string) => {
    for (const key of data.match(/[\b\x7f]|[^\b\x7f]+/g) ?? []) if (!part.press(key)) return leave();
  };
  return {
    onUrl(url) {
      part.address = url;
      out(`${[...wrapped(WORDS), ...wrapped(part.go)].join("\n")}\n${linked(url, url)}\n`);
    },
    prompter: {
      question(text) {
        if (live === undefined) {
          const rows = asked(text, width());
          live = rows.pop()!;
          if (rows.length) out(`${rows.join("\n")}\n`);
          stdin.setRawMode(true);
          stdin.setEncoding("utf8");
          stdin.on("data", onData);
          stdin.resume();
        }
        draw();
        return part.question();
      },
      close: () => undefined,
    },
    wrong(text) {
      clear();
      out(`${live ? `${live}\n` : ""}${wrapped(text).join("\n")}\n`);
    },
    close() {
      part.close();
      if (live === undefined) return;
      live = undefined;
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      out("\n");
    },
  };
}

/** The part's own side of it. A browser that opened on the far end of an SSH line would be seen by nobody. */
export const sheetHooks = (part: SignIn): Omit<SheetHooks, "onUrl"> => ({
  openBrowser: part.isOpen,
  prompter: { question: () => part.question(), close: () => undefined },
  wrong: (text) => part.say(text),
  noBrowser: () => part.noBrowser(),
});

/** Draws the part over the chat until it says it is done (screen.ts, which knows the sheet). */
type Cover = (ui: ExtensionUIContext, make: (redraw: () => void, done: () => void) => { part: SignIn; leave(): void }) => Promise<void>;
let cover: Cover | undefined;
export function signInOnScreen(with_: Cover): void {
  cover = with_;
}

/** Inside a chat. `stop` is told when the person leaves with Esc. */
export function signInInChat(ui: ExtensionUIContext, env: NodeJS.ProcessEnv): SheetHooks & { stop: AbortSignal; close(): void } {
  const stop = new AbortController();
  let redraw = () => {};
  let done = () => {};
  const part = new SignIn(env, (sequence) => void process.stdout.write(sequence), () => redraw());
  return {
    stop: stop.signal,
    onUrl(url) {
      part.address = url;
      void cover?.(ui, (again, finished) => {
        redraw = again;
        done = finished;
        return { part, leave: () => stop.abort() };
      });
    },
    ...sheetHooks(part),
    close() {
      part.close();
      done();
    },
  };
}
