/** The chat: every entry drawn by Pi and framed by us, one blank row between any two. */
import { AssistantMessageComponent, BashExecutionComponent, CompactionSummaryMessageComponent, SkillInvocationMessageComponent, ToolExecutionComponent, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { type Component, Container, Spacer, Text, truncateToWidth, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import type { Ink } from "../../look/themes.ts";
import { drawAnswer } from "./answer.ts";
import type { Look } from "./look.ts";
import { isOn, wordAt } from "./open.ts";
import { INDENT } from "./sheet.ts";
import { groupLine } from "./steps.ts";
import { asSaid, oneLine, plain, wrap, wrapEven } from "./text.ts";
import { crashNotice, lastTurnFrom, thoughtKindsOf, toggleLastTurn } from "./view.ts";
import { serversNeed } from "../../words.ts";

/** So many of the newest entries are drawn anew whenever Pi asks for a frame. Older ones have stopped changing. */
const NEWEST = 24;
/** All the same, every entry gets its turn this often, for the rare one that changes late. */
const ALL_EVERY = 500;
/** From this many older entries on, they are drawn in steps of a few milliseconds beside everything else. */
const LONG = 200;
const STEP = 8;
/** Your own words may be as wide as this. */
const MEASURE = 76;
const PROMPT_START = "\x1b]133;A\x07";
/** Stands for an answer that never came (renewal.ts). */
const NOTHING = /^[\s\u2060]*$/;
/** What Pi says in passing about things our screen already shows, or that belong to Pi alone. */
const NOISE = /^(Navigated to selected point|Resumed session|Forked to new session|✓ New session started|Tool output: \w+|Thinking level: |Switched to |Model: |Session compacted |Warning: tmux )|\/bug\b|\/trust\b/;

/** Tools that show the code of a file. The row with its name begins with a word where every text begins, and code further left or right. */
const CHANGES = new Set(["edit", "write", "apply_patch"]);
const NAMES_FILE = new RegExp(`^ {${INDENT}}\\p{Lu}`, "u");

/** The first of the clicks in a row. The second one marks a word. */
const isClick = ({ type, button, clickCount = 1 }: TuiMouseEvent): boolean => type === "click" && button === "left" && clickCount === 1;

/** What Pi writes between the messages is no entry of the chat. */
const isEntry = (child: Component): boolean => !(child instanceof Text || child instanceof Spacer);

/** `step` is a finished or running tool call on one line. Steps in a row share a line. */
type Kind = "none" | "step" | "text" | "object";

/** One entry of the chat. */
export class Block implements Component {
  private source: readonly string[] | undefined;
  private paint: unknown;
  private width = 0;
  private lead = 0;
  private body: readonly string[] = [];
  private kind: Kind = "none";
  private trimmed = 0;
  /** Free columns to the left of your message. */
  private indent = 0;
  private built: string[] | undefined;
  private showDetail = false;
  private detailFrom = -1;
  private readonly look: Look;
  readonly child: Component;

  constructor(child: Component, look: Look) {
    this.child = child;
    this.look = look;
    // Pi gives Markdown transformers a block at a time. Choose the label before the expansion can split into blocks.
    if (child instanceof UserMessageComponent && typeof child["text"] === "string") {
      const shown = asSaid(child["text"]);
      if (shown !== child["text"]) {
        child["text"] = shown;
        child["rebuild"]();
      }
      return;
    }
    if (!(child instanceof BashExecutionComponent)) return;
    // The foot says how to stop it.
    child["loader"].stop();
    child["loader"].render = () => [];
    // From an older day it comes out of the chat's file, where marks stand for the keys.
    child["command"] = look.told(child["command"]);
    child["outputLines"] = child["outputLines"].map((line: string) => look.told(line));
    child["updateDisplay"]();
  }

  private get isUser(): boolean {
    return this.child instanceof UserMessageComponent || this.child instanceof SkillInvocationMessageComponent;
  }

  /** Columns kept free on both sides of what Pi draws. */
  private get inset(): number {
    return this.child instanceof ToolExecutionComponent ? 0 : INDENT;
  }

  private room(width: number): number {
    if (this.isUser) return Math.max(8, Math.min(MEASURE, Math.floor(width * 0.75) - INDENT * 2));
    return Math.max(1, this.child instanceof ToolExecutionComponent ? width : this.look.measure(width));
  }

  /** Renders the entry and says how it wants to sit next to its neighbours. */
  prepare(width: number): Kind {
    const source = this.child.render(this.room(width));
    if (source === this.source && width === this.width && this.paint === this.look.paint) return this.kind;
    this.source = source;
    this.width = width;
    this.paint = this.look.paint;
    this.built = undefined;
    let start = 0;
    let end = source.length;
    while (start < end && NOTHING.test(plain(source[start]!))) start++;
    while (end > start && NOTHING.test(plain(source[end - 1]!))) end--;
    this.trimmed = start;
    this.body = source.slice(start, end);
    this.kind = this.classify();
    return this.kind;
  }

  private classify(): Kind {
    if (this.body.length === 0) return "none";
    // A change has no step to fold into a line. It would be gone in one, also when it is a single row because it failed.
    if (this.callId !== undefined) return this.body.length === 1 && this.look.steps.get(this.callId)?.failed === false ? "step" : "object";
    return this.isUser ? "object" : "text";
  }

  /** An answer of which nothing came but that it was stopped. */
  get isBareStop(): boolean {
    return this.child instanceof AssistantMessageComponent && this.body.length === 1 && /^\s*(Operation aborted$|Aborted after )/.test(plain(this.body[0]!));
  }

  /** The call this block shows, when it is a tool call. */
  get callId(): string | undefined {
    return this.child instanceof ToolExecutionComponent ? this.child["toolCallId"] : undefined;
  }

  setLead(lead: number): void {
    if (lead === this.lead) return;
    this.lead = lead;
    this.built = undefined;
  }

  render(): string[] {
    this.built ??= [...Array<string>(this.lead).fill(""), ...this.draw()];
    return this.built;
  }

  private draw(): string[] {
    const { paint } = this.look;
    const { child } = this;
    let rows: string[];
    if (this.isUser) rows = this.bubble(this.body);
    else if (child instanceof BashExecutionComponent) rows = this.shell();
    else if (child instanceof CompactionSummaryMessageComponent && this.body.length < 5) rows = [paint.fg("muted", `${" ".repeat(INDENT)}Earlier messages were shortened`, "page")];
    else if (child instanceof AssistantMessageComponent) rows = this.closing(drawAnswer(paint, this.body, this.width, thoughtKindsOf(this.source, this.trimmed)));
    else rows = this.body.map((line) => " ".repeat(this.inset) + line);
    const zone = this.isUser || child instanceof AssistantMessageComponent ? PROMPT_START : "";
    if (rows[0] !== undefined) rows[0] = zone + rows[0].replaceAll(PROMPT_START, "");
    return rows;
  }

  /** What you said: a small solid shape on the right, as wide as its words. */
  private bubble(body: readonly string[]): string[] {
    const { paint } = this.look;
    const lines = body.map((line) => paint.text(line.replaceAll(PROMPT_START, "").replace(/\[picture\u00a0(\d+)\]/g, "[picture $1]")));
    const longest = Math.max(1, ...lines.map((line) => visibleWidth(plain(line))));
    const size = longest + INDENT * 2;
    // A window dragged very narrow. What is too wide is cut, and nothing ends.
    this.indent = Math.max(0, this.width - size);
    return paint.cushion("surface", lines.map((line) => `  ${truncateToWidth(line, longest, "")}`), size).map((line) => " ".repeat(this.indent) + line);
  }

  /** A command you ran yourself: your words on the right, what came back on the ground. Pi puts rules around both. */
  private shell(): string[] {
    const body = this.body.filter((line) => !/^─+$/.test(plain(line).trim()));
    const end = body.findIndex((line) => plain(line) === "");
    const command = this.bubble(end === -1 ? body : body.slice(0, end));
    const output = end === -1 ? [] : body.slice(end + 1).map((line) => " ".repeat(INDENT) + line);
    while (output.length && plain(output.at(-1)!) === "") output.pop();
    return output.length ? [...command, "", ...output] : command;
  }

  /** How an answer ended when it didn't end well. Pi's red line becomes a quiet one, and our own sentence asks for care. */
  private closing(rows: string[]): string[] {
    const { paint, failures } = this.look;
    this.detailFrom = -1;
    // Pi writes its own last line only under an answer that ended badly without a call. Such words elsewhere are the answer's.
    const lastMessage = (this.child as unknown as { lastMessage?: { stopReason?: string; content?: { type: string }[] } }).lastMessage;
    const { stopReason, content = [] } = lastMessage ?? {};
    const isPis = (stopReason === "error" || stopReason === "aborted") && !content.some((part) => part.type === "toolCall");
    const last = isPis ? rows.findLastIndex((line) => /^\s*(Error: |Operation aborted$|Aborted after )/.test(plain(line))) : -1;
    if (last === -1) {
      // The sentence can take several rows, so they are read from the end until they add up to one.
      for (let from = rows.length - 1, said = ""; from >= 0 && said.length < 400; from--) {
        said = oneLine(`${plain(rows[from]!)} ${said}`);
        if (failures.has(said)) {
          const detail = this.look.view?.errorDetail(lastMessage, said);
          if (detail) this.detailFrom = from;
          const room = this.width - INDENT * 2;
          const pad = " ".repeat(INDENT);
          const extra = this.showDetail && detail ? wrap(paint.fg("muted", detail, "page"), room).map((line) => pad + line) : [];
          return [...rows.slice(0, from), ...wrapEven(paint.fg("careful", said, "page"), room).map((line) => pad + line), ...extra];
        }
      }
      return rows;
    }
    const isFailed = plain(rows[last]!).trim().startsWith("Error: ");
    const kept = rows.slice(0, last);
    while (kept.length && plain(kept.at(-1)!) === "") kept.pop();
    return isFailed ? kept : [...kept, ...(kept.length ? [""] : []), paint.fg("muted", `${" ".repeat(INDENT)}Stopped`, "page")];
  }

  invalidate(): void {
    this.source = undefined;
    this.child.invalidate();
  }

  /** The file that has its name at this place, as far as the words tell. */
  private nameAt(x: number, y: number): string {
    const row = this.render()[y] ?? "";
    const { child } = this;
    if (!(child instanceof ToolExecutionComponent)) return wordAt(row, x);
    // A long path stands there without its beginning, and a name with spaces is more than a word.
    const { path, file_path } = (child["args"] ?? {}) as { path?: unknown; file_path?: unknown };
    const known = String(path ?? file_path ?? "");
    if (y === this.lead && known && isOn(row, known.split(/[\\/]/).at(-1)!, x)) return known;
    return CHANGES.has(child["toolName"]) && !NAMES_FILE.test(plain(row)) ? "" : wordAt(row, x);
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.y < this.lead) return undefined;
    if (event.type === "click" && event.button === "left" && this.detailFrom >= 0 && event.y >= this.lead + this.detailFrom) {
      this.showDetail = !this.showDetail;
      this.built = undefined;
      this.look.touch("all");
      return { handled: true, render: true };
    }
    if (isClick(event) && this.look.opens(this.nameAt(event.x, event.y))) return { handled: true };
    if (event.type !== "move") this.look.touch("all");
    const y = event.y - this.lead - (this.isUser ? 1 : 0) + this.trimmed;
    return this.child.handleMouse?.({ ...event, x: Math.max(0, event.x - this.inset - this.indent), y, width: this.room(event.width), height: this.source?.length ?? event.height });
  }
}

/** Steps in a row, folded into one line. A click opens all of them in place. */
class Steps implements Component {
  private readonly look: Look;
  private blocks: readonly Block[] = [];
  private lead = 0;
  private key = "";
  private paint: unknown;
  private lines: string[] = [];

  constructor(look: Look) {
    this.look = look;
  }

  hold(blocks: readonly Block[], lead: number): this {
    this.blocks = blocks;
    this.lead = lead;
    return this;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const { look, lead } = this;
    const ids = this.blocks.map((block) => block.callId ?? "");
    const key = `${width}/${lead}/${ids.map((id) => {
      const step = look.steps.get(id);
      return id + (step?.running ? "+" : "") + (step?.refused ? "!" : "") + (step?.stopped ? "x" : "") + (step?.long.time ?? "") + (step?.long.doing ?? "");
    }).join("/")}`;
    if (key !== this.key || this.paint !== look.paint) this.lines = [...Array<string>(lead).fill(""), ...groupLine(look, ids, width).split("\n")];
    this.key = key;
    this.paint = look.paint;
    return this.lines;
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "click" || event.button !== "left" || event.y < this.lead || event.y >= this.lines.length) return undefined;
    const word = wordAt(this.lines[event.y] ?? "", event.x);
    const named = new Set(this.blocks.flatMap(({ callId = "" }) => this.look.steps.get(callId) ?? []).filter(({ short }) => short === word).map(({ subject }) => subject));
    // Two files of one name are told apart once the line is open.
    if (isClick(event) && named.size === 1 && this.look.opens([...named][0]!)) return { handled: true, render: true };
    this.look.touch("all");
    for (const { child } of this.blocks) if (child instanceof ToolExecutionComponent) child.setExpanded(true);
    return { handled: true, render: true };
  }
}

/** Where the entries that no longer change end: how many there are, the last one, and how many blocks they make. */
type Border = { count: number; last: Component; shown: number };

/** The entries above the border. Their lines are kept until all entries get their turn. */
class Settled extends Container {
  isStale = true;
  private kept: { width: number; lines: readonly string[] } | undefined;

  override render(width: number): readonly string[] {
    if (this.isStale || this.kept?.width !== width) this.kept = { width, lines: super.render(width) };
    this.isStale = false;
    return this.kept.lines;
  }
}

/**
 * Pi's chat, with our spacing and shapes. Pi keeps adding to `chat`; this only reads it. A frame costs what is new in it
 * and not the length of the chat: the light on the composer alone moves ten times a second.
 */
export class Transcript extends Container {
  private readonly settled = new Settled();
  private border: Border | undefined;
  private lines: readonly string[] = [];
  private width = 0;
  private paint: unknown;
  private count = 0;
  private newest: Component | undefined;
  /** When all entries had their turn, and whether some have been left out since. */
  private allAt = 0;
  private isOwing = false;
  /** How many of the oldest entries still wait to be drawn. */
  private older = 0;
  private hasCaughtUp = false;
  /** Told how many rows came in above the newest entries, so that a reader who scrolled up keeps the place (layout.ts sets it). */
  grown: ((rows: number) => void) | undefined;
  private readonly blocks = new WeakMap<Component, Block>();
  private readonly folded = new WeakMap<Block, Steps>();
  private readonly hidden = new WeakSet<Component>();
  /** Lines of Pi's that have been said. */
  private readonly heard = new WeakSet<Component>();
  private readonly look: Look;
  readonly chat: Container;
  private lastTurn: { count: number; last: Component | undefined; from: number; calls: Set<string> } = { count: -1, last: undefined, from: -1, calls: new Set() };
  /** The last line while Pi waits to try a broken answer again. */
  private readonly retrying: Component = {
    invalidate() {},
    render: () => {
      const { activity, paint } = this.look;
      if (activity.kind !== "retry") return [];
      const seconds = activity.seconds();
      return ["", paint.fg("careful", `${" ".repeat(INDENT)}${activity.reason} Trying again${seconds ? ` in ${seconds}s` : ""}.`, "page")];
    },
  };

  constructor(chat: Container, look: Look) {
    super();
    this.chat = chat;
    this.look = look;
    if (look.view) {
      look.view.inLastTurn = (callId) => {
        this.syncLastTurn();
        return this.lastTurn.calls.has(callId);
      };
      look.view.toggleLastTurn = () => this.toggleLastTurn();
    }
  }

  /** Tracks which tool calls belong to the last turn; invalidates the previous turn once a new turn begins. */
  private syncLastTurn(): void {
    const { children } = this.chat;
    const tail = children.at(-1);
    if (children.length === this.lastTurn.count && tail === this.lastTurn.last) return;
    const prevFrom = this.lastTurn.from;
    const from = lastTurnFrom(children);
    const calls = new Set<string>();
    if (from >= 0) {
      for (let i = from + 1; i < children.length; i++) {
        const child = children[i];
        if (child instanceof ToolExecutionComponent) calls.add(child["toolCallId"]);
      }
    }
    this.lastTurn = { count: children.length, last: tail, from, calls };
    if (prevFrom >= 0 && from > prevFrom) {
      for (let i = prevFrom + 1; i < from; i++) {
        const child = children[i];
        if (child instanceof ToolExecutionComponent) this.blocks.get(child)?.invalidate();
      }
      this.look.touch("all");
    }
  }

  /** Opens or closes all tools and thinking blocks in the last turn alone. */
  toggleLastTurn(): void {
    const { changed, from } = toggleLastTurn(this.chat, this.hidden);
    if (!changed) return;
    this.look.touch(this.border && from < this.border.count ? "all" : "newest");
    this.look.refresh();
  }

  /** Nothing has been said yet. Pi's words in passing don't count. */
  get isEmpty(): boolean {
    this.listen();
    return !this.chat.children.some(isEntry);
  }

  /** Takes a broken answer off the screen when the same answer starts again. */
  hideBrokenAnswer(): void {
    this.hideCalls(new Set());
    const last = this.chat.children.findLast((child) => child instanceof AssistantMessageComponent);
    if (last) this.hide(last);
  }

  /** Takes the calls off the screen that the last answer ended without. Pi would show them as running for good. */
  hideCalls(kept: ReadonlySet<string>): void {
    const { children } = this.chat;
    for (const child of children.slice(children.findLastIndex((one) => one instanceof AssistantMessageComponent) + 1)) if (child instanceof ToolExecutionComponent && !kept.has(child["toolCallId"])) this.hide(child);
  }

  /** Also one that is drawn among the older entries, whose lines are kept, goes with the next frame. */
  private hide(child: Component): void {
    if (this.hidden.has(child)) return;
    this.hidden.add(child);
    this.look.touch("all");
  }

  /** What Pi writes between the messages is said at the foot of the screen instead, once, and leaves the chat alone. */
  private listen(): void {
    for (const child of this.chat.children.slice(-12)) {
      if (!(child instanceof Text) || this.heard.has(child)) continue;
      this.heard.add(child);
      // Pi writes its next words into the same line. This is how it says that there are new ones, or the same ones again.
      const { invalidate } = child;
      child.invalidate = () => {
        this.heard.delete(child);
        child.invalidate = invalidate;
        child.invalidate();
      };
      const said = oneLine(child.render(4000).map(plain).join(" "));
      if (!said) continue;
      const crash = crashNotice(said);
      if (crash) {
        this.look.say(crash, "careful");
        continue;
      }
      if (NOISE.test(said)) continue;
      // Pi's two ways to say that a chat is too short, or was just shortened.
      if (/^Error: Compaction failed: (Nothing to compact|Already compacted)/.test(said)) {
        this.look.say("There is nothing to shorten yet.", "ink");
        continue;
      }
      if (said.includes("MCP servers need attention:")) {
        const lines = child.render(4000).map(plain).map((line) => line.trim()).filter(Boolean);
        this.look.say(serversNeed(lines.slice(1, -1)), "careful");
        continue;
      }
      const [, kind] = /^(Error|Warning): /.exec(said) ?? [];
      const ink: Ink = kind === "Error" ? "bad" : kind === "Warning" ? "careful" : "ink";
      this.look.say(said.replace(/^(Error|Warning): /, ""), ink);
    }
  }

  override render(room: number): readonly string[] {
    this.listen();
    this.syncLastTurn();
    const { look } = this;
    const { children } = this.chat;
    // What stays in the terminal after quitting is a few columns wider. Wrapping a long chat once more for that would hold up the end.
    const width = look.leaving && this.width ? Math.min(room, this.width) : room;
    const now = Date.now();
    const { paint } = look;
    const reach = look.takeReach();
    // The whole current turn is already in the live tail. Leave older
    // turns alone while words arrive. Explicit changes (clicks, resizing
    // or a late tool update) and the first idle frame still reach them.
    const liveTail = look.activity.kind === "working" && this.border !== undefined && this.border.count <= this.lastTurn.from;
    const isLate = !liveTail && now - this.allAt >= ALL_EVERY;
    const isSame = width === this.width && paint === this.paint;
    const oldest = children.find(isEntry);
    // A long chat that is opened shows its newest entries first.
    if (oldest && !this.blocks.has(oldest) && children.length > LONG && !look.leaving) this.catchUp(children.length - 2 * NEWEST, true);
    else if (!isSame || look.leaving) this.older = 0;
    if (isSame && reach === "nothing" && !(this.isOwing && isLate) && children.length === this.count && children.at(-1) === this.newest) return this.lines;
    const { border } = this;
    const isSettled = border !== undefined && children[border.count - 1] === border.last;
    const isShort = isSettled && (this.older > 0 || (isSame && reach !== "all" && !isLate));
    if (isShort) this.children = [this.settled, ...this.arrange(width, border).shown];
    else {
      const { shown, border: next } = this.arrange(width);
      this.border = next;
      this.settled.children = shown.slice(0, next?.shown ?? 0);
      this.settled.isStale = true;
      this.children = next ? [this.settled, ...shown.slice(next.shown)] : shown;
      this.allAt = now;
    }
    this.isOwing = isShort;
    if (isShort && !this.older && !liveTail) look.wake(this.allAt + ALL_EVERY - now);
    if (look.activity.kind === "retry") this.children.push(this.retrying);
    Object.assign(this, { width, paint, count: children.length, newest: children.at(-1) });
    const { length } = this.lines;
    this.lines = super.render(width);
    if (this.hasCaughtUp) this.grown?.(this.lines.length - length);
    this.hasCaughtUp = false;
    return this.lines;
  }

  /** Puts Pi's entries into blocks and folds steps: all of them, or those below a border. Also finds the border for the next time. */
  private arrange(width: number, from?: Border): { shown: Component[]; border?: Border } {
    const { children } = this.chat;
    const shown: Component[] = [];
    let steps: Block[] = [];
    let border: Border | undefined;
    const lead = () => (shown.length || from ? 1 : 0);
    const add = (block: Block, isText = false) => {
      // At the top of the window a shape has its own edge above its words, and plain words have nothing.
      block.setLead(isText ? 1 : lead());
      shown.push(block);
    };
    const closeSteps = () => {
      const [first] = steps;
      if (first && steps.length > 1) {
        let folded = this.folded.get(first);
        if (!folded) this.folded.set(first, (folded = new Steps(this.look)));
        shown.push(folded.hold(steps, lead()));
      } else if (first) add(first);
      steps = [];
    };
    for (let index = from?.count ?? 0; index < children.length; index++) {
      const child = children[index]!;
      const last = children[index - 1];
      if (!from && !border && last && shown.length && steps.length === 0 && index >= children.length - NEWEST) border = { count: index, last, shown: shown.length };
      if (!isEntry(child) || this.hidden.has(child)) continue;
      const block = this.blockOf(child);
      const kind = block.prepare(width);
      if (kind === "none" || (block.isBareStop && this.saysStopped(index, width))) continue;
      if (kind === "step") steps.push(block);
      else {
        closeSteps();
        add(block, kind === "text");
      }
    }
    closeSteps();
    return border ? { shown, border } : { shown };
  }

  /** Whether what stands above entry `index` is a step that already says it was stopped. */
  private saysStopped(index: number, width: number): boolean {
    for (let at = index - 1; at >= 0; at--) {
      const child = this.chat.children[at]!;
      if (!isEntry(child) || this.hidden.has(child)) continue;
      const block = this.blockOf(child);
      if (block.prepare(width) === "none") continue;
      return block.callId !== undefined && this.look.steps.get(block.callId)?.saysStopped === true;
    }
    return false;
  }

  private blockOf(child: Component): Block {
    let block = this.blocks.get(child);
    if (!block) this.blocks.set(child, (block = new Block(child, this.look)));
    return block;
  }

  /** Draws the `count` oldest entries in steps, from the newest of them up. Until then they are missing, or stay as they were. */
  private catchUp(count: number, isMissing: boolean): void {
    const last = this.chat.children[count - 1];
    if (!last) return;
    if (isMissing) {
      this.border = { count, last, shown: 0 };
      this.settled.children = [];
      this.settled.isStale = true;
    }
    const isRunning = this.older > 0;
    this.older = count;
    if (!isRunning) setImmediate(() => this.step());
  }

  private step(): void {
    if (!this.older) return;
    const until = performance.now() + STEP;
    while (this.older > 0 && performance.now() < until) {
      const child = this.chat.children[--this.older];
      if (child && isEntry(child)) this.blockOf(child).prepare(this.width);
    }
    if (this.older) return void setImmediate(() => this.step());
    this.hasCaughtUp = true;
    this.look.touch("all");
    this.look.refresh();
  }

  /** The bird may have been put down on a word of the chat. */
  override handleMouse(event: TuiMouseEvent): ReturnType<Container["handleMouse"]> {
    const taken = this.look.bird.pointer(event);
    return taken ? { ...taken, target: { component: this, originX: event.screenX - event.x, originY: event.screenY - event.y, width: event.width, height: event.height } } : super.handleMouse(event);
  }

  /** Only what is drawn. For Pi's lines it would mean that they are new. */
  override invalidate(): void {
    for (const child of this.chat.children) this.blocks.get(child)?.invalidate();
    // Pi does this once shortly after the start, when it knows how to colour more languages.
    if (this.border && this.border.count > LONG) return this.catchUp(this.border.count, false);
    this.allAt = 0;
    this.width = 0;
  }
}
