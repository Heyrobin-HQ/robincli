/**
 * The first screen a new person sees is the one they stay in: the picture, Robin and the box of a chat, with signing in as
 * its first step. It stands before Pi is loaded, because that takes longer than a first picture may. Later Pi's window
 * takes its place without the terminal noticing (curtain.ts), and the same look goes on in it.
 */
import { readFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { type Component, matchesKey, ProcessTerminal, Spacer, type TerminalColors, TuiAltScreen, visibleWidth, VStack } from "@earendil-works/pi-tui";
import type { Io } from "../../../cli/src/io.ts";
import { canAsk } from "../../../cli/src/prompts.ts";
import { LookSettings } from "../look/settings.ts";
import type { Size } from "../robin/mascot.ts";
import { Footer } from "./screen/footer.ts";
import { frame, touchUp } from "./screen/frame.ts";
import { Home } from "./screen/home.ts";
import { Look } from "./screen/look.ts";
import { groundOf } from "./screen/paint.ts";
import { drawQuestion, turnQuestion } from "./screen/question.ts";
import { type Air, box, EDGES, emptyField, INDENT, onPicture, stacked } from "./screen/sheet.ts";
import type { Question } from "./ask.ts";
import { commandBurst, type EarlyKey, keepEscapes, replayKey } from "./escape.ts";
import { type SheetHooks, SignIn, sheetHooks } from "./signin.ts";

/** Milliseconds a terminal gets to name its colours. Pi waits as long. */
const COLORS = 100;
/** Pi is loaded once the picture has come to rest, while the person is in the browser. */
const PI_LATER = 1500;
/** Columns the foot needs for the keys of the next step, beside who signed in. A row more would move the box. */
const NEXT_KEYS = 31;
const SAID_FOR = 4000;

export type Door = {
  tui: TuiAltScreen;
  look: Look;
  settings: LookSettings;
  hooks: SheetHooks;
  /** Aborted when the person leaves. */
  stop: AbortSignal;
  /** They are in, and the chat is on its way. */
  welcome(label: string | null, plan: string): Promise<void>;
  /** Asks something that has to be known before the chat is opened. Undefined after an Esc. */
  ask<Id extends string>(question: Question<Id>): Promise<Id | undefined>;
  typing: FirstTyping;
  /** Lets go of the terminal. */
  close(): void;
};

/** Whether the last key was Enter. What a terminal answers is no key, and a paste sends nothing. */
export function endsInEnter(data: string, before: boolean): boolean {
  const keys = data.replace(/\x1b\[200~[\s\S]*?(?:\x1b\[201~|$)/g, " ").replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[\x30-\x3f]*[\x40-\x7e])/g, "");
  return keys ? keys.endsWith("\r") : before;
}

/** Keep what is typed from the first frame through Pi's temporary editor. Questions and sign-in have their own input. */
export class FirstTyping {
  private readonly keys: EarlyKey[] = [];
  private entered = false;

  take(data: string): boolean {
    if (matchesKey(data, "ctrl+c") || matchesKey(data, "ctrl+d") || matchesKey(data, "escape")) return false;
    if (matchesKey(data, "enter")) this.entered = true;
    else {
      this.entered = endsInEnter(data, this.entered);
      this.keys.push({ data, time: performance.now(), burst: commandBurst });
    }
    return true;
  }

  clear(): void {
    this.keys.length = 0;
    this.entered = false;
  }

  replay(press: (key: string) => void): boolean {
    const entered = this.entered;
    this.entered = false;
    for (const key of this.keys.splice(0)) replayKey(key, press);
    return entered;
  }
}

/** Whether our window can be drawn here. Without colours, or for somebody who keeps to the terminal's own scrollback, lines are right. */
export function hasDoor(io: Io, home: string): boolean {
  if (!canAsk(io) || !io.stdout.isTTY || io.env.NO_COLOR || io.env.TERM === "dumb") return false;
  try {
    return (JSON.parse(readFileSync(join(home, "agent/settings.json"), "utf8")) as { tuiMode?: unknown }).tuiMode !== "regular";
  } catch {
    // The first start.
    return true;
  }
}

/** How the window is shared out: the bird, the air in the sheet, and whether the box is there. */
type Seat = { bird: Size; air: Air; hasBox: boolean };

/** The composer before there is one. It takes the keys for the sheet or the question, and is lit once the chat is on its way. */
class Entry implements Component {
  part: SignIn | undefined;
  readonly typing = new FirstTyping();
  private readonly look: Look;
  private readonly leave: () => void;

  constructor(look: Look, leave: () => void) {
    this.look = look;
    this.leave = leave;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const { look } = this;
    const { paint, light, bird, blend } = look;
    if (!this.share(width)) return [];
    const isNext = look.entering === "starting";
    const lit = width - 2;
    return [bird.line(paint, width), ...box(paint, paint.light(width, lit, light.along(lit, isNext), blend, bird.marks), [isNext ? emptyField(paint, "Ask anything", "surface") : ""], width)];
  }

  /** The sheet or the question stands whole: the bird, the air in it and at last the box give way. False when the box did. */
  private share(width: number): boolean {
    const { look, part } = this;
    const { bird, paint, question } = look;
    const sit = (seat: Seat) => {
      bird.most = seat.bird;
      look.footRows = look.foot(width).length;
      look.composerRows = seat.hasBox ? EDGES + 2 : 0;
    };
    look.asked = undefined;
    sit({ bird: "home", air: "around", hasBox: true });
    if (!part && !question) return true;
    const small = { bird: "tiny", air: "around", hasBox: true } as const;
    const seats: Seat[] = [...bird.beside(width).map((size) => ({ ...small, bird: size })), { ...small, air: "between" }, { ...small, air: "none" }, { ...small, hasBox: false }, { ...small, air: "between", hasBox: false }];
    const draw = (seat: Seat, isLast = false) => {
      sit(seat);
      const columns = width - bird.zone;
      const rows = look.dock().row - EDGES;
      if (!part) {
        const drawn = drawQuestion(look, question!, { columns, rows, air: seat.air, answers: true, isCut: isLast });
        return drawn && { drawn, ...drawn };
      }
      const sheet = stacked(part.parts(paint, columns - INDENT * 2), columns, seat.air);
      return sheet.rows.length <= rows || isLast ? sheet : undefined;
    };
    const last: Seat = { ...small, air: "none", hasBox: false };
    const seat = seats.find((each) => draw(each)) ?? last;
    const sheet = draw(seat, seat === last);
    if (sheet) look.asked = { ...("drawn" in sheet ? { drawn: sheet.drawn } : {}), width: sheet.width, rows: onPicture(paint, sheet.rows, sheet.width) };
    return seat.hasBox;
  }

  handleInput(data: string): void {
    const { question } = this.look;
    if (question && !matchesKey(data, "ctrl+c")) {
      if (matchesKey(data, "escape")) question.answer(undefined);
      // Ctrl+J is a new line and no answer.
      else if (data !== "\n" && matchesKey(data, "enter")) void (question.armedAt !== undefined && Date.now() >= question.armedAt && question.choose(question.selected));
      else turnQuestion(question, data);
      return this.look.refresh();
    }
    const goesOn = this.part ? this.part.press(data) : this.typing.take(data);
    if (!goesOn) this.leave();
  }
}

/** What is written to stderr meanwhile would land in the picture. It is kept, to be said when the terminal is free again. */
function holdErrors(): { release(): void; say(): void } {
  const { write } = process.stderr;
  let held = "";
  process.stderr.write = ((chunk: string | Uint8Array) => ((held += String(chunk)), true)) as typeof write;
  return { release: () => void (process.stderr.write = write), say: () => void (held && writeSync(process.stderr.fd, held)) };
}

/** Opens the room. It is drawn as soon as the terminal has named its colours, and the sign-in need not wait for that. */
export function openDoor(io: Io, home: string): Door {
  keepEscapes();
  // Without the mouse the terminal's own way to paste, to mark and to open a link stays.
  const tui = new TuiAltScreen(new ProcessTerminal(), true, undefined, { mouse: false });
  const settings = new LookSettings(join(home, "look.json"));
  const stop = new AbortController();
  const look = new Look(groundOf({}, io.env), settings);
  const named = (colors: TerminalColors) => {
    look.ground = groundOf(colors, io.env);
    look.refresh();
  };
  const ask = () => tui.queryTerminalColors({ timeoutMs: COLORS, onLateReply: named });
  tui.setTerminalColorSchemeNotifications(true);
  tui.onTerminalColorSchemeChange(() => void ask().then(named));
  const errors = holdErrors();
  const close = () => {
    if (tui["stopped"]) return;
    tui.stop({ preserveScreen: true });
    errors.release();
  };
  // However the program ends, the terminal gets its own screen back before the last words.
  process.once("exit", () => {
    close();
    errors.say();
  });

  look.isHome = () => true;
  look.entering = "signing";
  const entry = new Entry(look, () => stop.abort());
  const foot = new Footer(look, { getGitBranch: () => null });
  const column = frame(tui, look);
  const room = new VStack([
    { component: new Home(look), basis: 0, grow: 1, shrink: 1, minSize: 0 },
    { component: column(new VStack([{ component: entry, shrink: 0 }, { component: foot, shrink: 0 }])), shrink: 1, minSize: 1 },
    { component: new Spacer(1), shrink: 0 },
  ]);
  touchUp(tui, look, () => undefined);
  tui.setFocus(entry);
  // Until the terminal has named its colours nothing is drawn, not even an empty frame.
  const draw = tui["doRender"].bind(tui);
  tui["doRender"] = () => undefined;
  tui.start();
  const drawn = ask().then((colors) => {
    if (tui["stopped"]) return;
    named(colors);
    tui.setLayoutRoot(room);
    look.attach(tui);
    tui["doRender"] = draw;
    tui.renderNow();
  });
  setTimeout(() => void import("./start.ts").catch(() => undefined), PI_LATER).unref();

  const part = new SignIn(io.env, (sequence) => tui.terminal.write(sequence), () => look.refresh());
  /** Without the sheet HeyRobin is asked for something. When that takes a while, the foot says so. */
  const waits = () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    look.during("Reaching HeyRobin", promise);
    return resolve;
  };
  let arrived = waits();
  /** From here on the keys are the chat's. They wait for it. */
  const goOn = () => {
    process.stdin.pause();
    look.entering = "starting";
    arrived();
    // Loading Pi leaves no room for a frame.
    tui.renderNow();
  };
  return {
    tui,
    look,
    typing: entry.typing,
    settings,
    stop: stop.signal,
    hooks: {
      ...sheetHooks(part),
      onUrl(url) {
        entry.typing.clear();
        part.address = url;
        entry.part = part;
        look.sheetFooter = () => "";
        arrived();
        void drawn.then(() => tui.renderNow());
      },
      prompter: {
        question: () => part.question(),
        close() {
          part.close();
          entry.part = undefined;
          look.sheetFooter = undefined;
          arrived = waits();
          look.refresh();
        },
      },
    },
    async welcome(label, plan) {
      await drawn;
      const free = look.dock().width - INDENT * 2 - NEXT_KEYS;
      const words = [...(label ? [`Signed in as ${label}. ${plan}.`, `Signed in as ${label}.`] : []), "Signed in."].find((text) => visibleWidth(text) <= free);
      if (words) look.hint(words, SAID_FOR);
      goOn();
    },
    async ask(question) {
      entry.typing.clear();
      look.entering = "asking";
      arrived();
      const answer = look.ask(question);
      process.stdin.resume();
      const id = await answer;
      await drawn;
      goOn();
      return question.choices.find((choice) => choice.id === id)?.id;
    },
    close,
  };
}
