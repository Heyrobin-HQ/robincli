/**
 * How a turn looks on the interactive screen: the answer as markdown under a dot, each tool as a line with a green
 * or red dot and its result under a corner, changes as tinted diff rows, and the person's own message on a grey bar.
 * Reads, listings and searches in a row fold into one line ("Read 4 files"), spelled out in the Ctrl-O transcript;
 * a command's answer hangs under it from a corner; and a line under each answer says how long it took. The plain
 * Renderer stays for pipes, scripts and terminals without the screen.
 */
import type { AgentEvent, TurnOutcome } from "../agent-turn.ts";
import { argumentGist, connectorCall } from "../calls.ts";
import { clean } from "../io.ts";
import { diffRows } from "../project/diff.ts";
import { isWorkTool } from "../project/tools.ts";
import { Renderer } from "../render.ts";
import { pad, truncate, width, wrap } from "./ansi.ts";
import { along, card } from "./charts.ts";
import type { Tui } from "./app.ts";
import { Markdown } from "./markdown.ts";

export type Style = "dim" | "yellow" | "red" | "green" | "cyan";

function parse(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const one = (value: unknown, max = 80) => (typeof value === "string" ? truncate(clean(value).replace(/\s+/g, " "), max) : "");

/** A local tool's summary that only looked at the project: these fold together on the screen. */
export const LOOKED = /^(?:Read |Listed |search "|No files$)|is binary$/;

/** Tokens as "178", "6.3k" or "1.2M". */
export function count(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

/** "Read 3 files, listed 1 folder, ran 2 searches" for the looks folded into one line. */
export function lookedLabel(summaries: string[]): string {
  const reads = summaries.filter((text) => /^Read |is binary$/.test(text)).length;
  const lists = summaries.filter((text) => /^(?:Listed |No files$)/.test(text)).length;
  const searches = summaries.filter((text) => text.startsWith('search "')).length;
  const parts = [
    reads ? `read ${reads} ${reads === 1 ? "file" : "files"}` : "",
    lists ? `listed ${lists} ${lists === 1 ? "folder" : "folders"}` : "",
    searches ? `ran ${searches} ${searches === 1 ? "search" : "searches"}` : "",
  ].filter(Boolean);
  const text = parts.join(", ");
  return `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`;
}

/** A server tool as a name and what it ran on: Web search("…"), Fetch(…). */
export function toolTitle(name: string, rawArguments: unknown): { name: string; detail: string } {
  const args = parse(rawArguments);
  if (name === "web_search") return { name: "Web search", detail: `"${one(args.query)}"` };
  if (name === "fetch_url") return { name: "Fetch", detail: one(args.url, 100) };
  if (name === "remember" || name === "forget") return { name: "Memory", detail: name };
  if (name === "delegate") return { name: "Research", detail: "in parallel" };
  const app = connectorCall(name);
  if (app) return { name: `${app.app} · ${app.tool}`, detail: argumentGist(args) };
  return { name, detail: one(Object.values(args).find((value) => typeof value === "string")) };
}

export class TuiRenderer extends Renderer {
  protected readonly ui: Tui;
  protected readonly md: Markdown;
  private buffer = "";
  private answering = false;
  protected first = true;
  protected pending: { name: string; detail: string } | null = null;
  /** A change was just shown and asked about; the tool's own line then becomes its result. */
  protected changeShown = false;
  /** Reads, listings and searches in a row, shown as one line until something else comes. */
  protected looked: string[] = [];
  /** The person just ran a /command: what it says back hangs under it from a corner. */
  protected underCommand: "first" | "more" | null = null;

  constructor(io: ConstructorParameters<typeof Renderer>[0], ui: Tui) {
    super(io, "text");
    this.ui = ui;
    this.md = new Markdown(ui.paint, () => ui.columns() - 3);
  }

  protected get p() {
    return this.ui.paint;
  }

  protected color(style: Style | undefined, text: string): string {
    if (!style) return text;
    if (style === "dim") return this.p.dim(text);
    if (style === "cyan") return this.p.fg("brand", text);
    return this.p.fg(style, text);
  }

  protected print(lines: string[], detail?: string[]): void {
    this.ui.print(lines, detail);
  }

  /** Blocks get one empty line between them and never two. */
  protected get blank(): boolean {
    return this.ui.endsBlank;
  }

  /** A new block: a tool, an answer, a change, a command. */
  protected block(lines: string[], detail?: string[]): void {
    const body = lines[0] === "" ? lines.slice(1) : lines;
    const spaced = this.blank ? body : ["", ...body];
    this.print(spaced, detail && (this.blank ? detail : ["", ...detail]));
  }

  /** Before anything new is shown: the folded looks and the answer so far go out for good. */
  protected settle(): void {
    this.flushLooked();
    this.flushAnswer();
  }

  protected lookedLine(dot: string): string {
    return truncate(`${dot} ${this.p.bold(lookedLabel(this.looked))}`, this.ui.columns() - 1);
  }

  protected flushLooked(): void {
    const looked = this.looked;
    if (!looked.length) return;
    this.looked = [];
    this.ui.setPendingTool(null);
    if (looked.length === 1) {
      this.block(this.doneLines(looked[0]!, true));
      return;
    }
    const detail = looked.flatMap((text) => this.doneLines(text, true));
    this.block([`${truncate(`${this.dot("green")} ${this.p.bold(lookedLabel(looked))}`, this.ui.columns() - 22)} ${this.p.dim("(ctrl-o to expand)")}`], detail);
  }

  protected dot(color: "brand" | "green" | "red" | "gray"): string {
    return color === "gray" ? this.p.dim("●") : this.p.fg(color, "●");
  }

  /** A tool line, name in bold and what it ran on in brackets, cut to the screen. */
  protected toolLine(dot: string, name: string, detail: string): string {
    return truncate(`${dot} ${this.p.bold(name)}${detail ? `(${detail})` : ""}`, this.ui.columns() - 1);
  }

  protected result(text: string, style: Style = "dim"): string[] {
    const lines = wrap(text, this.ui.columns() - 7);
    return lines.map((line, index) => `  ${index === 0 ? this.p.dim("⎿") : " "}  ${this.color(style, line)}`);
  }

  override line(text: string, style?: Style): void {
    this.settle();
    const indent = /^ */.exec(text)![0];
    const body = text.slice(indent.length);
    if (this.underCommand && indent.length >= 2) {
      // A /command's answer: the first line hangs from a corner under the command, the rest line up with it.
      const lines = wrap(this.color(style, body), this.ui.columns() - indent.length - 4);
      const first = this.underCommand === "first";
      this.underCommand = "more";
      this.print(lines.map((line, index) => `${indent}${first && index === 0 ? this.p.dim("⎿") : " "}  ${line}`));
      return;
    }
    this.print(wrap(this.color(style, body), this.ui.columns() - indent.length - 1).map((line) => indent + line));
  }

  override endLine(): void {
    this.settle();
  }

  override clearStatus(): void {}

  override userMessage(text: string): void {
    this.settle();
    this.underCommand = text.trim().startsWith("/") ? "first" : null;
    const cols = this.ui.columns() - 1;
    const rows = text.split("\n").flatMap((line) => wrap(clean(line), cols - 4));
    const bar = rows.map((row, index) => this.p.bg("barBg", this.p.fg("text", pad(`${index === 0 ? " › " : "   "}${row}`, cols))));
    const time = new Date(this.io.now()).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
    this.block(bar, [this.p.dim(`${" ".repeat(Math.max(0, cols - time.length - 1))}${time}`), ...bar]);
  }

  protected prefixed(lines: string[], consume: boolean): string[] {
    let first = this.first;
    const out: string[] = [];
    for (const line of lines) {
      if (first && !line.trim()) continue;
      out.push(`${first ? `${this.dot("brand")} ` : "  "}${line}`);
      first = false;
    }
    if (consume) this.first = first;
    return out;
  }

  private answer(delta: string): void {
    if (!this.answering) {
      this.flushLooked();
      this.underCommand = null;
      this.answering = true;
      this.first = true;
      if (!this.blank) this.print([""]);
    }
    this.buffer += clean(delta).replace(/\r/g, "");
    this.ui.addTokens(delta.length / 4);
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      const lines = this.prefixed(this.md.push(line), true);
      if (lines.length) {
        this.ui.setPartial([]);
        this.print(lines);
      }
      newline = this.buffer.indexOf("\n");
    }
    this.ui.setPartial(this.buffer.trim() ? this.prefixed(wrap(this.md.inline(this.buffer), this.ui.columns() - 3), false) : []);
  }

  protected flushAnswer(): void {
    if (!this.answering) return;
    const rest = [...(this.buffer ? this.md.push(this.buffer) : []), ...this.md.flush()];
    this.buffer = "";
    this.answering = false;
    this.ui.setPartial([]);
    const lines = this.prefixed(rest, true);
    if (lines.length) this.print(lines);
  }

  override event(event: AgentEvent): void {
    switch (event.type) {
      case "text_delta":
        if (typeof event.text === "string" && event.text) this.answer(event.text);
        return;
      case "reasoning_delta":
        this.ui.status("thinking");
        return;
      case "status":
        if (typeof event.text === "string") this.ui.status(truncate(clean(event.text), 60));
        return;
      case "step_start":
        // Each step's words are their own block: the last step's answer ends here, so two never run together.
        this.settle();
        this.ui.status(null);
        return;
      case "tool_call": {
        if (isWorkTool(String(event.name ?? ""))) return;
        this.settle();
        this.pending = toolTitle(String(event.name ?? ""), event.arguments);
        this.ui.setPendingTool(this.toolLine(this.dot("gray"), this.pending.name, this.pending.detail));
        return;
      }
      case "tool_result": {
        if (isWorkTool(String(event.name ?? ""))) return;
        this.settle();
        const title = this.pending ?? toolTitle(String(event.name ?? ""), event.arguments);
        this.pending = null;
        this.ui.setPendingTool(null);
        const ok = event.ok !== false;
        const ms = Number(event.ms) || 0;
        const summary = typeof event.summary === "string" && event.summary ? ` · ${clean(event.summary)}` : "";
        this.block([this.toolLine(this.dot(ok ? "green" : "red"), title.name, title.detail), ...this.result(`${ok ? "" : "failed · "}${(ms / 1000).toFixed(1)}s${summary}`, ok ? "dim" : "red")]);
        return;
      }
      case "model_auto":
        // The model auto picked is named in the line under the answer.
        return;
      case "private_checks":
        this.checks(event);
        return;
      default:
        super.event(event);
    }
  }

  private checks(event: AgentEvent): void {
    this.settle();
    const checks = Array.isArray(event.checks) ? (event.checks as { label?: unknown; status?: unknown; detail?: unknown }[]) : [];
    const counted = checks.filter((check) => check.status !== "skip");
    const passed = counted.filter((check) => check.status === "pass").length;
    const provider = clean(String(event.provider ?? ""));
    const ok = event.verified === true;
    const title = ok ? `SEALED · ${provider} · ${passed} OF ${counted.length} PASSED ON THIS MACHINE` : `NOT VERIFIED · ${provider} · ${counted.length - passed} OF ${counted.length} FAILED, ANSWER HIDDEN`;
    const items = checks.map((check) => {
      const mark = check.status === "pass" ? this.p.rgb(along(0), "✓") : check.status === "skip" ? this.p.dim("–") : this.p.fg("red", "✗");
      const detail = typeof check.detail === "string" && check.detail && check.status !== "pass" ? this.p.dim(` · ${truncate(clean(check.detail), 60)}`) : "";
      const label = clean(String(check.label ?? ""));
      return `${mark} ${check.status === "pass" ? label : this.p.dim(label)}${detail}`;
    });
    const cardWidth = Math.max(40, Math.min(this.ui.columns() - 4, 104));
    const half = Math.floor((cardWidth - 4 - 3) / 2);
    const twoUp = cardWidth >= 90 && items.every((item) => width(item) <= half);
    const body: string[] = [];
    if (twoUp) for (let i = 0; i < items.length; i += 2) body.push(`${pad(items[i]!, half)}   ${items[i + 1] ?? ""}`);
    else body.push(...items);
    this.block(card(this.p, ok ? title : this.p.fg("red", title), body, cardWidth).map((line) => `  ${line}`));
  }

  override toolDone(summary: string, ok: boolean): void {
    this.flushAnswer();
    const text = clean(summary);
    if (this.changeShown) {
      this.flushLooked();
      this.changeShown = false;
      this.print(this.result(ok ? text : `failed · ${text}`, ok ? "dim" : "red"));
      return;
    }
    if (ok && LOOKED.test(text)) {
      this.looked.push(text);
      this.ui.setPendingTool(this.lookedLine(this.dot("gray")));
      return;
    }
    this.flushLooked();
    this.block(this.doneLines(text, ok));
  }

  /** A finished local tool as its line and its result: Read(src/app.ts) ⎿ 80 lines. */
  protected doneLines(text: string, ok: boolean): string[] {
    const dot = this.dot(ok ? "green" : "red");
    const shaped = /^(\w+) (.+?) \((.+)\)$/.exec(text);
    if (shaped) return [this.toolLine(dot, shaped[1]!, shaped[2]!), ...this.result(shaped[3]!, ok ? "dim" : "red")];
    const quoted = /^(\w+) ("[^"]*"): (.+)$/.exec(text);
    if (quoted) return [this.toolLine(dot, `${quoted[1]![0]!.toUpperCase()}${quoted[1]!.slice(1)}`, quoted[2]!), ...this.result(quoted[3]!, ok ? "dim" : "red")];
    const [verb = "", ...rest] = text.split(" ");
    return [truncate(`${dot} ${this.p.bold(`${verb[0]?.toUpperCase() ?? ""}${verb.slice(1)}`)} ${rest.join(" ")}`, this.ui.columns() - 1)];
  }

  override change(verb: string, target: string, stat = ""): void {
    this.settle();
    this.changeShown = true;
    this.block([`${this.toolLine(this.dot("brand"), `${verb[0]!.toUpperCase()}${verb.slice(1)}`, clean(target))}${stat ? `  ${this.p.dim(stat)}` : ""}`]);
  }

  override diff(before: string | null, after: string | null, maxRows: number): void {
    const { rows, cut } = diffRows(before, after, 2, maxRows);
    const cols = this.ui.columns() - 7;
    const lines = rows.map((row) => {
      const text = truncate(clean(row.text).replace(/\t/g, "  "), cols - 2);
      if (row.kind === "add") return `    ${this.p.bg("addBg", this.p.fg("green", pad(`+ ${text}`, cols)))}`;
      if (row.kind === "del") return `    ${this.p.bg("delBg", this.p.fg("red", pad(`- ${text}`, cols)))}`;
      if (row.kind === "gap") return `    ${this.p.dim("⋮")}`;
      return `    ${this.p.dim(`  ${text}`)}`;
    });
    if (cut) lines.push(`    ${this.p.dim(`… ${cut} more lines; /diff shows all`)}`);
    this.print(lines);
  }

  override commandStart(command: string, root: string): void {
    this.settle();
    void root;
    this.block([this.toolLine(this.dot("brand"), "Run", clean(command))]);
  }

  override commandEnd(text: string, ok: boolean): void {
    this.print(this.result(text, ok ? "dim" : "yellow"));
  }

  override commandOutput(text: string | null): void {
    const all = this.commandTail + (text ?? "");
    const lines = all.replace(/\r\n/g, "\n").split("\n");
    this.commandTail = text === null ? "" : lines.pop() ?? "";
    const shown = lines.filter((line) => text !== null || line).map((line) => `     ${this.p.dim(truncate(clean(line), this.ui.columns() - 6))}`);
    if (shown.length) this.print(shown);
  }

  override localTool(key: string, args: string): void {
    this.settle();
    this.block([this.toolLine(this.dot("brand"), `${key} (local)`, one(args, 120))]);
  }

  override localToolEnd(ok: boolean, output: string): void {
    this.print(this.result(`${ok ? "done" : "failed"} · ${one(output, 120)}`, ok ? "dim" : "yellow"));
  }

  override finish(outcome: TurnOutcome): void {
    this.settle();
    this.changeShown = false;
    const lines: string[] = [];
    if (outcome.sources.length) {
      lines.push("", `  ${this.p.dim("Sources")}`);
      for (const source of outcome.sources) lines.push(this.p.dim(`  [${source.n}] ${truncate(`${source.title ? `${clean(source.title)} · ` : ""}${clean(source.url)}`, this.ui.columns() - 10)}`));
    }
    if (outcome.stopped) lines.push(`  ${this.p.fg("yellow", clean(outcome.stopped))}`);
    // The line under the answer: how long it took, the model, the steps and the tokens.
    const parts: string[] = [];
    const done = this.ui.doneLine();
    if (done) parts.push(done);
    if (outcome.model) parts.push(clean(outcome.model));
    if (outcome.steps > 1) parts.push(`${outcome.steps} steps`);
    if (outcome.usage.input || outcome.usage.output) parts.push(`${count(outcome.usage.input)} in · ${count(outcome.usage.output)} out`);
    if (!outcome.error && parts.length) {
      const time = new Date(this.io.now()).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
      const text = truncate(parts.join(" · "), this.ui.columns() - 3);
      const note = this.p.fg("brand", "♪");
      if (lines.length || !this.blank) lines.push("");
      this.print([...lines, `${note} ${this.p.dim(text)}`], [...lines, `${note} ${this.p.dim(`${text} · ${time}`)}`]);
      return;
    }
    if (lines.length) this.print(lines);
  }
}
