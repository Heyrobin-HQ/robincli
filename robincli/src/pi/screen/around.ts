/**
 * What the program around us hears: the terminal, or one that watches several agents. Pi reports most of it by itself. Here
 * is what Pi can't know: a question on our own screen, an answer that did not come, the chat's name, and a job that ended
 * while nobody looked.
 */
import { basename, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ProcessTerminal, type TUI } from "@earendil-works/pi-tui";
import { CALLED } from "../../called.ts";
import { fullDisk, log, stopped } from "../../diagnostics.ts";
import { DISK_FULL } from "../../words.ts";
import { notice, windowTitle } from "../../look/signals.ts";
import { toast } from "../../look/toast.ts";
import { visible } from "../../tools/safety.ts";
import type { Question } from "../ask.ts";
import type { BesideDesk } from "../beside-protocol.ts";
import { asSaid, oneLine } from "./text.ts";
import { crashNotice } from "./view.ts";

/** The packed program's own folder, which scripts/cli.js tells Pi. Read now: no command gets to hear of it. */
export const PACKED = process.env.PI_PACKAGE_DIR ?? "";

/** One shared sentence whenever a chat or window stops unexpectedly. */
export const crashWords = (hasFile: unknown): string =>
  hasFile ? `I had to stop. ${CALLED} -c goes on with this chat.` : `I had to stop. Run ${CALLED} to start again.`;

/** Pi's last words in a crash name its own command and its makers' /bug, which is not here. */
export function ourCrashWords(mode: object, home?: string): void {
  const target = mode as {
    session: { sessionFile?: string };
    crashReportInstructions(): string;
    handleFatalRuntimeError(prefix: string, error: unknown): Promise<void>;
    uncaughtCrash(error: unknown): void;
    recordCrash(kind: string): boolean;
    showWarning(message: string): void;
  };
  target.crashReportInstructions = function () {
    return crashWords(this.session.sessionFile);
  };
  if (!home) return;
  const { handleFatalRuntimeError, uncaughtCrash, showWarning } = target;
  // Keep Pi's shutdown path, including terminal and child-process cleanup. Give it no exception to print or save.
  target.recordCrash = function (kind) {
    stopped(home, kind === "terminal_lost" ? "terminal_lost" : "fatal_error");
    return false;
  };
  const safe = (view: typeof target, error: unknown) => {
    if (!fullDisk(error)) return view.crashReportInstructions();
    view.recordCrash = () => false;
    log(home, "disk_full");
    return DISK_FULL;
  };
  target.uncaughtCrash = function (error) {
    uncaughtCrash.call(this, safe(this, error));
  };
  target.handleFatalRuntimeError = function (_prefix, error) {
    return handleFatalRuntimeError.call(this, "RobinCLI", safe(this, error));
  };
  target.showWarning = function (message) {
    showWarning.call(this, crashNotice(message) ?? message);
  };
}

/** A job is worth a notice when somebody may have turned to something else meanwhile. */
const LONG_JOB = 10_000;

export function sendNotice(words: string, write: (seq: string) => unknown): void {
  const line = notice(words, process.env);
  if (line) write(line);
  // On a computer reached over SSH it would show on a screen nobody sits at.
  else if (process.platform === "win32" && !process.env.SSH_CONNECTION) toast(words, join(PACKED, "icon.png"));
}

export class Around {
  private tui: TUI | undefined;
  private desk: BesideDesk | undefined;
  /** Why the last answer did not come. Pi takes it for a good one, because our screen shows the reason in the chat. */
  private failure: string | undefined;
  label = "New chat";
  private title = windowTitle(undefined);
  private readonly told: (text: string) => string;
  private isSeen = true;
  private since = 0;

  /** `told`: a text with the names of the person's keys, not with our marks. */
  constructor(told: (text: string) => string) {
    this.told = told;
  }

  setDesk(desk: BesideDesk): void {
    this.desk = desk;
    desk.title(this.title);
  }

  attach(tui: TUI): void {
    if (tui === this.tui) return;
    this.tui = tui;
    const { terminal } = tui;
    const report = terminal.setProgramStatus.bind(terminal);
    // Pi would name the window after itself, at the start and again whenever a chat is opened.
    const entitle = terminal.setTitle.bind(terminal);
    terminal.setTitle = () => (this.desk ? this.desk.title(this.title) : entitle(this.title));
    terminal.setProgramStatus = (status) => {
      const next = status.state === "done" && this.failure !== undefined ? { ...status, state: "error" as const, message: this.failure } : status;
      if (this.desk) this.desk.status(next.state === "clear" ? undefined : next);
      else report(next);
    };
  }

  focus(isSeen: boolean): void {
    this.isSeen = isSeen;
  }

  begins(): void {
    this.since = Date.now();
    this.failure = undefined;
  }

  fails(why: string | undefined): void {
    this.failure = why;
  }

  ends({ cwd }: ExtensionContext): void {
    if (Date.now() - this.since >= LONG_JOB) this.tell(this.failure === undefined ? "Done" : "I couldn't go on", cwd);
  }

  /** One notice while the window is in the background, and only where the terminal doesn't watch the state itself. */
  private tell(what: string, cwd: string): void {
    const words = [what, basename(cwd)].filter(Boolean).join(" in ");
    if (this.desk) return this.desk.notice(words);
    const terminal = this.tui?.terminal;
    if (!terminal || this.isSeen) return;
    if (terminal instanceof ProcessTerminal && terminal["programStatusSupported"]) return;
    sendNotice(words, (line) => terminal.write(line));
  }

  /** Reports that the agent waits for the person while `ask` runs. */
  async waits<T>({ ui, cwd }: ExtensionContext, { title, blocks, kind }: Question<string>, ask: () => Promise<T>): Promise<T> {
    this.tell("I have a question", cwd);
    let close = () => {};
    // Pi reports this for its own dialogs only, so one that nobody sees is open for as long as ours is.
    void ui.custom<void>(
      (_tui, _theme, _keys, done) => {
        close = done;
        return { render: () => [], invalidate() {} };
      },
      { overlay: true, overlayOptions: { nonCapturing: true, visible: () => false }, blocked: { kind: kind ?? (blocks ? "permission" : "question"), message: title } },
    );
    try {
      return await ask();
    } finally {
      close();
    }
  }

  /** The window is called like the chat: the name it was given, else its first message. */
  name({ sessionManager }: ExtensionContext, first?: string): void {
    const said = sessionManager.getBranch().find((entry) => entry.type === "message" && entry.message.role === "user");
    const content = said?.type === "message" && said.message.role === "user" ? said.message.content : (first ?? "");
    const words = typeof content === "string" ? content : content.map((part) => (part.type === "text" ? part.text : "")).join(" ");
    const name = this.told(sessionManager.getSessionName() ?? asSaid(words));
    this.label = visible(oneLine(name)) || "New chat";
    this.title = windowTitle(name);
    if (this.desk) {
      this.desk.title(this.title);
      this.desk.report();
    } else this.tui?.terminal.setTitle(this.title);
  }
}
