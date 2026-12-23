/**
 * How a turn looks on the full-screen stage (stage.ts), drawn as the design draws it: the person's message in a
 * bubble on the right, each step as a quiet line (a grey verb and what it ran on, in colour), a ▸ in front of the
 * ones that open, a change as numbered rows with the code in colour and the changed rows tinted edge to edge, and
 * the answer as plain text. A click on a ▸ line, or Ctrl-O for all of them, opens what is under it. The stage is
 * told what the turn is doing as it does it (thinking, searching the web, reading, editing, running a command), so
 * the robin can act it out and the footer can say it, and when a step or a turn ends, so the robin can react.
 *
 * A line that starts with a tab runs from one edge of the input to the other; every other line keeps the text
 * margin.
 */
import type { AgentEvent, TurnOutcome } from "../agent-turn.ts";
import { clean, type Io } from "../io.ts";
import { diffLines } from "../project/diff.ts";
import { isWorkTool } from "../project/tools.ts";
import { type Rgb, rgbCode, RESET, truncate, width, wrap } from "./ansi.ts";
import { count, LOOKED, lookedLabel, one, type Style, toolTitle, TuiRenderer } from "./renderer.ts";
import type { Stage } from "./stage.ts";

const INK: Rgb = [227, 223, 220];
const GRAY: Rgb = [145, 141, 137];
const ORANGE: Rgb = [243, 161, 114];
const BLUE: Rgb = [131, 190, 253];
const PINK: Rgb = [238, 157, 202];
const GREEN: Rgb = [148, 199, 158];
const RED: Rgb = [253, 155, 152];
const PANEL: Rgb = [26, 26, 26];
const ADDED: Rgb = [13, 39, 20];
const REMOVED: Rgb = [55, 22, 23];

/** Words most languages colour, enough to make a changed line read as code. */
const WORDS = new Set("as async await break case catch class const continue def default defer do elif else enum export extends final finally fn for from func function go if impl import in interface let match mut new package pub return static struct switch throw try type use var while with yield".split(" "));
const TOKEN = /(\/\/.*$|^\s*#.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d[\w.]*\b)|([A-Za-z_$][\w$]*)(\s*\()?|(\s+|[^\sA-Za-z_$\d"'`]+|.)/g;

/** A line of code as coloured pieces: words pink, what is called blue, numbers orange, strings green, comments grey. */
export function tinted(code: string): [Rgb, string][] {
  const out: [Rgb, string][] = [];
  const add = (color: Rgb, text: string) => {
    const last = out[out.length - 1];
    if (last && last[0] === color) last[1] += text;
    else if (text) out.push([color, text]);
  };
  for (const match of code.matchAll(TOKEN)) {
    if (match[1] !== undefined) add(GRAY, match[1]);
    else if (match[2] !== undefined) add(GREEN, match[2]);
    else if (match[3] !== undefined) add(ORANGE, match[3]);
    else if (match[4] !== undefined) {
      add(WORDS.has(match[4]) ? PINK : match[5] !== undefined ? BLUE : INK, match[4]);
      if (match[5]) add(INK, match[5]);
    } else add(INK, match[0]);
  }
  return out;
}

export class StageRenderer extends TuiRenderer {
  private readonly stage: Stage;
  /** A command that is running: what it printed so far, kept to fold under its line when it ends. */
  private run: { command: string; out: string[] } | null = null;
  /** A change's rows that came before the line that names it. */
  private heldDiff: string[] | null = null;

  constructor(io: Io, stage: Stage) {
    super(io, stage);
    this.stage = stage;
  }

  /** The colour codes for a run of text: its colour, and the row's tint when it has one. */
  private sgr(fg: Rgb, bg?: Rgb): string {
    const depth = this.p.depth;
    if (depth === 0) return "";
    return `\u001b[${rgbCode(depth, fg)}${bg ? `;${rgbCode(depth, bg).replace(/^38/, "48")}` : ""}m`;
  }

  private ink(color: Rgb, text: string): string {
    return text ? `${this.sgr(color)}${text}${RESET}` : "";
  }

  /** A step's line: the verb in grey, what it ran on in colour. */
  private head(verb: string, target: string, color: Rgb = ORANGE): string {
    return `${this.ink(GRAY, verb)}${target ? ` ${this.ink(color, target)}` : ""}`;
  }

  /** A step that opens: ▸ and its line, and under it what a click shows. With nothing under it, just the line. */
  private fold(head: string, under: string[], open = false): void {
    const room = this.ui.columns() - 2;
    if (!under.length) {
      this.block([`  ${truncate(head, room)}`]);
      return;
    }
    const gap = this.blank ? [] : [""];
    this.stage.print([...gap, `${this.ink(GRAY, "▸")} ${truncate(head, room)}`], [...gap, `${this.ink(GRAY, "▾")} ${truncate(head, room)}`, ...under], open);
  }

  protected override toolLine(_dot: string, name: string, detail: string): string {
    return `  ${truncate(this.head(name, detail), this.ui.columns() - 2)}`;
  }

  protected override result(text: string, style: Style = "dim"): string[] {
    return wrap(text, this.ui.columns() - 4).map((line) => `  ${this.color(style, line)}`);
  }

  protected override prefixed(lines: string[], consume: boolean): string[] {
    let first = this.first;
    const out: string[] = [];
    for (const line of lines) {
      if (first && !line.trim()) continue;
      out.push(`  ${line}`);
      first = false;
    }
    if (consume) this.first = first;
    return out;
  }

  /** A line said outside a turn. A command still waiting to run was not run: its line goes out as it stands. */
  override line(text: string, style?: Style): void {
    const run = this.run;
    if (run && !run.out.length) {
      this.run = null;
      this.ui.setPendingTool(null);
      this.block([`  ${truncate(this.head("Run", run.command, BLUE), this.ui.columns() - 2)}`]);
    }
    super.line(text, style);
  }

  override userMessage(text: string): void {
    this.settle();
    this.underCommand = text.trim().startsWith("/") ? "first" : null;
    const across = this.stage.bleed();
    const rows = text.split("\n").flatMap((line) => wrap(clean(line), Math.max(12, Math.min(across - 14, Math.floor(across * 0.72)))));
    // Never narrower than a robin's stance: it may come to sit on it.
    const inner = Math.max(6, ...rows.map((row) => width(row)));
    const left = " ".repeat(Math.max(0, across - inner - 6));
    const edge = this.sgr(PANEL);
    this.block([
      `\t${left}${edge}▗${"▄".repeat(inner + 4)}▖${RESET}`,
      ...rows.map((row) => `\t${left}${this.sgr(INK, PANEL)}   ${row}${" ".repeat(inner - width(row))}   ${RESET}`),
      `\t${left}${edge}▝${"▀".repeat(inner + 4)}▘${RESET}`,
    ]);
    this.stage.bubble(2 + left.length, inner + 6);
  }

  /** What a tool the server runs has the turn doing. */
  private serverTool(name: string, title: { name: string; detail: string }): void {
    if (name === "web_search" || name === "delegate") this.stage.act("search", name === "delegate" ? "Researching in parallel" : "");
    else if (name === "fetch_url") this.stage.act("fetch", title.detail ? `Reading ${title.detail.replace(/^https?:\/\/(?:www\.)?/, "").replace(/[/?#].*$/, "")}` : "");
    else this.stage.act("tool", title.name);
  }

  /** What a finished project tool did, shown for a moment: these are over as soon as they start. */
  private workDone(text: string): void {
    const read = /^Read (.+?) \(/.exec(text);
    const listed = /^Listed (.+?)(?: \(|$)/.exec(text);
    const searched = /^search ("[^"]*")/.exec(text);
    const changed = /^(Edited|Created|Wrote|Deleted|Moved|Renamed) (.+?)(?: \(|$)/.exec(text);
    if (read) this.stage.act("read", `Reading ${read[1]}`, 900);
    else if (listed) this.stage.act("read", `Looking through ${listed[1]}`, 900);
    else if (searched) this.stage.act("read", `Searching the files for ${searched[1]}`, 900);
    else if (LOOKED.test(text)) this.stage.act("read", "", 900);
    else if (changed) this.stage.act("write", `${{ Edited: "Editing", Created: "Writing", Wrote: "Writing", Deleted: "Deleting", Moved: "Moving", Renamed: "Renaming" }[changed[1]!]} ${changed[2]}`, 1300);
  }

  override event(event: AgentEvent): void {
    const name = String(event.name ?? "");
    if (event.type === "reasoning_delta") return this.stage.act("think");
    if (event.type === "text_delta" && typeof event.text === "string" && event.text) {
      // The answer is being written: that is what the footer says now, whatever was said before.
      this.ui.status(null);
      this.stage.act("answer");
    }
    if (event.type === "step_start") this.stage.act("think");
    if (event.type === "status" && typeof event.text === "string") this.stage.act(/search/i.test(event.text) ? "search" : /read|fetch|open|brows/i.test(event.text) ? "fetch" : /think|reason|plan/i.test(event.text) ? "think" : "tool");
    if (event.type === "tool_call" && !isWorkTool(name)) {
      this.settle();
      this.pending = toolTitle(name, event.arguments);
      this.serverTool(name, this.pending);
      this.ui.setPendingTool(this.toolLine("", this.pending.name, this.pending.detail));
      return;
    }
    if (event.type === "tool_result" && !isWorkTool(name)) {
      this.settle();
      const title = this.pending ?? toolTitle(name, event.arguments);
      this.pending = null;
      this.ui.setPendingTool(null);
      const ok = event.ok !== false;
      const summary = typeof event.summary === "string" && event.summary ? ` · ${clean(event.summary)}` : "";
      this.fold(this.head(title.name, title.detail), this.result(`${ok ? "" : "failed · "}${((Number(event.ms) || 0) / 1000).toFixed(1)}s${summary}`, ok ? "dim" : "red"), !ok);
      this.stage.act("think");
      this.stage.nod(ok);
      return;
    }
    super.event(event);
  }

  /** A finished project tool, from its summary: "Read src/app.ts (80 lines)", 'search "x": 3 matches', "Moved a → b". */
  private step(text: string, ok: boolean): void {
    const shaped = /^(\w+) (.+?) \((.+)\)$/.exec(text);
    if (shaped) return this.fold(this.head(shaped[1]!, shaped[2]!), this.result(shaped[3]!, ok ? "dim" : "red"), !ok);
    const quoted = /^(\w+) ("[^"]*"): (.+)$/.exec(text);
    if (quoted) return this.fold(this.head(`${quoted[1]![0]!.toUpperCase()}${quoted[1]!.slice(1)}`, quoted[2]!), this.result(quoted[3]!, ok ? "dim" : "red"), !ok);
    const [verb = "", ...rest] = text.split(" ");
    this.fold(ok ? this.head(`${verb[0]?.toUpperCase() ?? ""}${verb.slice(1)}`, rest.join(" ")) : this.color("red", text), []);
  }

  protected override flushLooked(): void {
    const looked = this.looked;
    if (!looked.length) return;
    this.looked = [];
    this.ui.setPendingTool(null);
    if (looked.length === 1) return this.step(looked[0]!, true);
    this.fold(this.ink(GRAY, lookedLabel(looked)), looked.map((text) => `  ${this.p.dim(truncate(text, this.ui.columns() - 4))}`));
  }

  override toolDone(summary: string, ok: boolean): void {
    this.flushAnswer();
    const text = clean(summary);
    const held = this.heldDiff;
    this.heldDiff = null;
    this.workDone(text);
    if (this.changeShown) {
      // The change was shown and asked about; only a failure has more to say.
      this.flushLooked();
      this.changeShown = false;
      if (!ok) this.print(this.result(`failed · ${text}`, "red"));
    } else if (held) {
      this.flushLooked();
      const shaped = /^(\w+) (.+?) \((.+)\)$/.exec(text);
      this.block([`  ${shaped ? this.changed(shaped[1]!, shaped[2]!, shaped[3]!) : this.ink(GRAY, text)}`, ...held]);
    } else if (ok && LOOKED.test(text)) {
      this.looked.push(text);
      this.ui.setPendingTool(`  ${this.ink(GRAY, `${lookedLabel(this.looked)}…`)}`);
      return;
    } else {
      this.flushLooked();
      this.step(text, ok);
    }
    this.stage.nod(ok);
  }

  /** "Edited jump.js  +1 −1": the file in colour, lines added in green and taken out in red. */
  private changed(verb: string, target: string, stat: string): string {
    const parts = stat.split(" ").filter(Boolean).map((part) => (part.startsWith("+") ? this.ink(GREEN, part) : /^[−-]/.test(part) ? this.ink(RED, part) : this.ink(GRAY, part)));
    return `${truncate(this.head(verb, target), this.ui.columns() - 16)}${parts.length ? `  ${parts.join(" ")}` : ""}`;
  }

  override change(verb: string, target: string, stat = ""): void {
    this.settle();
    this.changeShown = true;
    this.heldDiff = null;
    this.stage.act("write", `${{ create: "Writing", edit: "Editing", delete: "Deleting", move: "Moving" }[verb] ?? "Changing"} ${clean(target)}`);
    this.block([`  ${this.changed(`${verb[0]!.toUpperCase()}${verb.slice(1)}`, clean(target), stat)}`]);
  }

  /** The change as rows: the line's number, a sign on the rows that changed, and the code. */
  override diff(before: string | null, after: string | null, maxRows: number): void {
    const lines = diffLines(before, after);
    const keep = new Array<boolean>(lines.length).fill(false);
    lines.forEach((line, index) => {
      if (line.kind === "same") return;
      for (let at = Math.max(0, index - 2); at <= Math.min(lines.length - 1, index + 2); at += 1) keep[at] = true;
    });
    const across = this.stage.bleed();
    const digits = Math.max(3, String(lines.length).length);
    const rows: string[] = [];
    let was = 0;
    let now = 0;
    let skipped = false;
    let cut = 0;
    lines.forEach((line, index) => {
      if (line.kind !== "add") was += 1;
      if (line.kind !== "del") now += 1;
      if (!keep[index]) {
        skipped = true;
        return;
      }
      if (rows.length >= maxRows) {
        cut += 1;
        return;
      }
      if (skipped && rows.length) rows.push(`\t${this.ink(GRAY, `${" ".repeat(digits - 1)}⋮`)}`);
      skipped = false;
      const tint = line.kind === "add" ? ADDED : line.kind === "del" ? REMOVED : undefined;
      const mark = line.kind === "add" ? GREEN : line.kind === "del" ? RED : GRAY;
      const code = truncate(clean(line.text).replace(/\t/g, "  "), across - digits - 4);
      const sign = line.kind === "add" ? "+" : line.kind === "del" ? "−" : " ";
      const number = String(line.kind === "del" ? was : now).padStart(digits);
      const fill = tint ? `${this.sgr(INK, tint)}${" ".repeat(Math.max(0, across - digits - 3 - width(code)))}` : "";
      rows.push(`\t${this.sgr(mark, tint)}${number} ${sign} ${tinted(code).map(([color, text]) => `${this.sgr(color, tint)}${text}`).join("")}${fill}${RESET}`);
    });
    if (cut) rows.push(`  ${this.p.dim(`… ${cut} more lines; /diff shows all`)}`);
    if (this.changeShown) this.print(rows);
    else this.heldDiff = [...(this.heldDiff ?? []), ...rows];
  }

  override commandStart(command: string, root: string): void {
    this.settle();
    void root;
    this.run = { command: clean(command), out: [] };
    this.stage.act("run", `Running ${this.run.command}`);
    this.ui.setPendingTool(`  ${truncate(this.head("Run", this.run.command, BLUE), this.ui.columns() - 2)}`);
  }

  override commandOutput(text: string | null): void {
    const all = this.commandTail + (text ?? "");
    const lines = all.replace(/\r\n/g, "\n").split("\n");
    this.commandTail = text === null ? "" : lines.pop() ?? "";
    const shown = lines.filter((line) => text !== null || line).map((line) => `  ${this.ink(GRAY, truncate(clean(line), this.ui.columns() - 4))}`);
    if (!shown.length) return;
    // A command of the person's own (!) has no line to fold under: its output goes straight out.
    if (!this.run) return this.print(shown);
    this.run.out.push(...shown);
    if (this.run.out.length > 400) this.run.out.splice(0, this.run.out.length - 400);
    this.ui.setPendingTool(`  ${truncate(this.head("Running", this.run.command, BLUE), this.ui.columns() - 2)}`);
  }

  override commandEnd(text: string, ok: boolean): void {
    const run = this.run;
    this.run = null;
    this.ui.setPendingTool(null);
    if (!run) {
      this.print(this.result(text, ok ? "dim" : "yellow"));
      return;
    }
    this.fold(this.head("Ran", run.command, BLUE), [...run.out, ...this.result(text, ok ? "dim" : "yellow")], !ok);
    this.stage.act("think");
    this.stage.nod(ok);
  }

  override localTool(key: string, args: string): void {
    this.settle();
    this.stage.act("tool", clean(key));
    this.block([this.toolLine("", `${key} (local)`, one(args, 120))]);
  }

  override finish(outcome: TurnOutcome): void {
    this.settle();
    this.changeShown = false;
    this.heldDiff = null;
    const lines: string[] = [];
    if (outcome.sources.length) {
      lines.push("", `  ${this.p.dim("Sources")}`);
      for (const source of outcome.sources) lines.push(this.p.dim(`  [${source.n}] ${truncate(`${source.title ? `${clean(source.title)} · ` : ""}${clean(source.url)}`, this.ui.columns() - 10)}`));
    }
    if (outcome.stopped) lines.push(`  ${this.p.fg("yellow", clean(outcome.stopped))}`);
    // The quiet line under the answer: how long it took, the model, the steps and the tokens.
    const parts: string[] = [];
    const done = this.ui.doneLine();
    if (done) parts.push(done);
    if (outcome.model) parts.push(clean(outcome.model));
    if (outcome.steps > 1) parts.push(`${outcome.steps} steps`);
    if (outcome.usage.input || outcome.usage.output) parts.push(`${count(outcome.usage.input)} in · ${count(outcome.usage.output)} out`);
    if (!outcome.error && parts.length) {
      if (lines.length || !this.blank) lines.push("");
      lines.push(`  ${this.ink(GRAY, truncate(parts.join(" · "), this.ui.columns() - 4))}`);
    }
    if (lines.length) this.print(lines);
    this.stage.cheer(!outcome.error && !outcome.stopped);
  }
}
