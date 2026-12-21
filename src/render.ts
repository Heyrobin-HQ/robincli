/**
 * How a turn looks. stdout carries the answer and nothing else; progress, tool lines, notices and the usage line go
 * to stderr. In stream-json mode every event goes to stdout as one JSON line instead.
 */
import type { AgentEvent, TurnOutcome } from "./agent-turn.ts";
import { argumentGist, connectorCall } from "./calls.ts";
import { clean, colorOn, paint, type Io } from "./io.ts";
import { streamLine, type OutputMode } from "./output.ts";
import { diffRows } from "./project/diff.ts";
import { isWorkTool } from "./project/tools.ts";

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function parseArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string") return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** One line for a tool call: what ran, on what. */
export function describeCall(name: string, rawArguments: unknown): string {
  const args = parseArguments(rawArguments);
  if (name === "web_search") return `search  ${typeof args.query === "string" ? `"${short(args.query, 80)}"` : ""}`;
  if (name === "fetch_url") return `fetch   ${typeof args.url === "string" ? short(args.url, 100) : ""}`;
  if (name === "remember" || name === "forget") return `memory  ${name}`;
  if (name === "delegate") return "delegate  research in parallel";
  if (name === "read_file") return `read    ${typeof args.path === "string" ? short(args.path, 100) : ""}`;
  if (name === "list_files") return `list    ${typeof args.path === "string" && args.path ? short(args.path, 100) : "the project"}`;
  if (name === "search_files") return `search  ${typeof args.query === "string" ? `"${short(args.query, 80)}"` : ""}`;
  if (name === "write_file" || name === "edit_file") return `edit    ${typeof args.path === "string" ? short(args.path, 100) : ""}`;
  if (name === "move_file") return `move    ${String(args.from ?? "")} → ${String(args.to ?? "")}`;
  if (name === "delete_file") return `delete  ${typeof args.path === "string" ? short(args.path, 100) : ""}`;
  if (name === "run") return `run     ${typeof args.command === "string" ? short(args.command, 100) : ""}`;
  const app = connectorCall(name);
  if (app) return `${app.app} · ${app.tool}${argumentGist(args) ? `  ${argumentGist(args)}` : ""}`;
  const first = Object.values(args).find((value) => typeof value === "string") as string | undefined;
  return `${name}${first ? `  ${short(first.replace(/\s+/g, " "), 80)}` : ""}`;
}

export class Renderer {
  protected readonly io: Io;
  protected readonly mode: OutputMode;
  private readonly errColor: boolean;
  private readonly statusOn: boolean;
  private midLine = false;
  /** Whether this step wrote words, so the next step's start on a line of its own after a blank one. */
  private stepWords = false;
  protected commandTail = "";
  private status: { label: string; started: number; timer: ReturnType<typeof setInterval> } | null = null;

  constructor(io: Io, mode: OutputMode) {
    this.io = io;
    this.mode = mode;
    this.errColor = colorOn(io.stderr, io.env);
    this.statusOn = Boolean(io.stderr.isTTY) && mode !== "stream-json";
  }

  dim(text: string): string {
    return paint(this.errColor, "dim", text);
  }

  /** A line on stderr, after the answer's current line is ended when both share a terminal. */
  line(text: string, style?: "dim" | "yellow" | "red" | "green" | "cyan"): void {
    this.clearStatus();
    if (this.midLine && this.io.stdout.isTTY && this.io.stderr.isTTY) {
      this.io.stdout.write("\n");
      this.midLine = false;
    }
    this.io.stderr.write(`${style ? paint(this.errColor, style, text) : text}\n`);
  }

  private startStatus(label: string): void {
    if (!this.statusOn || this.midLine) return;
    if (this.status) {
      this.status.label = label;
      return;
    }
    const started = this.io.now();
    const draw = () => {
      if (!this.status) return;
      const seconds = Math.floor((this.io.now() - this.status.started) / 1000);
      this.io.stderr.write(`\r\u001b[2K${this.dim(`  ${this.status.label} ${seconds}s`)}`);
    };
    this.status = { label, started, timer: setInterval(draw, 1000) };
    draw();
  }

  clearStatus(): void {
    if (!this.status) return;
    clearInterval(this.status.timer);
    this.status = null;
    this.io.stderr.write("\r\u001b[2K");
  }

  /** Ends the answer's line so a prompt starts on its own. */
  endLine(): void {
    this.clearStatus();
    if (this.midLine && this.mode === "text") this.io.stdout.write("\n");
    this.midLine = false;
  }

  event(event: AgentEvent): void {
    if (this.mode === "stream-json") {
      if (event.type === "image" || event.type === "media") {
        const { dataUrl: _dropped, ...rest } = event;
        this.io.stdout.write(streamLine({ ...rest, dataUrl: null }));
      } else {
        this.io.stdout.write(streamLine(event));
      }
      return;
    }
    switch (event.type) {
      case "text_delta":
        if (typeof event.text !== "string" || !event.text) return;
        this.clearStatus();
        if (this.mode === "text") {
          this.io.stdout.write(clean(event.text).replace(/\r/g, ""));
          this.midLine = !event.text.endsWith("\n");
          this.stepWords = true;
        }
        return;
      case "reasoning_delta":
        this.startStatus("thinking");
        return;
      case "status":
        if (typeof event.text === "string") this.startStatus(short(clean(event.text), 60));
        return;
      case "step_start":
        if (this.stepWords && this.mode === "text") this.io.stdout.write(this.midLine ? "\n\n" : "\n");
        if (this.stepWords) this.midLine = false;
        this.stepWords = false;
        this.startStatus("working");
        return;
      case "tool_call":
        // A project tool prints its own line when it runs here, with what it did.
        if (isWorkTool(String(event.name ?? ""))) return;
        this.line(`  ${clean(describeCall(String(event.name ?? ""), event.arguments))}`, "cyan");
        this.startStatus("running");
        return;
      case "tool_result": {
        if (isWorkTool(String(event.name ?? ""))) return;
        const ms = Number(event.ms) || 0;
        const summary = typeof event.summary === "string" && event.summary ? ` · ${short(clean(event.summary), 100)}` : "";
        this.line(`    ${event.ok === false ? "failed" : "ok"} · ${(ms / 1000).toFixed(1)}s${summary}`, event.ok === false ? "red" : "dim");
        return;
      }
      case "model_auto":
        if (typeof event.model === "string") this.line(`  Auto picked ${clean(event.model)}`, "dim");
        return;
      case "model_switch":
        if (typeof event.to === "string") this.line(`  Using ${clean(event.to)}, which can ${event.reason === "vision" ? "read images" : "use tools"}`, "dim");
        return;
      case "notice":
        if (typeof event.text === "string") this.line(`  ${clean(event.text)}`, "yellow");
        return;
      case "memory":
        this.line("  memory updated", "dim");
        return;
      case "artifact":
        this.artifact(event.artifact);
        return;
      case "automation":
        this.automation(event);
        return;
      case "image":
      case "media":
      case "video_job":
        this.line("  HeyRobin made a picture or a clip. The CLI shows media in a later version; open the web app to see it.", "yellow");
        return;
      case "error":
        this.line(`  ${clean(String(event.message ?? "The agent couldn't answer."))}`, "red");
        return;
      case "private_checks":
        this.privateChecks(event);
        return;
      default:
        return;
    }
  }

  /** What was checked on this machine for a sealed answer: a summary line, then each check. */
  private privateChecks(event: AgentEvent): void {
    const checks = Array.isArray(event.checks) ? (event.checks as { label?: unknown; status?: unknown; detail?: unknown }[]) : [];
    const counted = checks.filter((check) => check.status !== "skip");
    const passed = counted.filter((check) => check.status === "pass").length;
    this.endLine();
    const provider = clean(String(event.provider ?? ""));
    if (event.verified === true) this.line(`  ◆ Sealed · ${provider} · ${passed} of ${counted.length} checks passed on this machine`, "green");
    else this.line(`  ◆ Sealed · ${provider} · not verified: ${counted.length - passed} of ${counted.length} checks failed, so the answer is not shown`, "red");
    for (const check of checks) {
      const mark = check.status === "pass" ? "✓" : check.status === "skip" ? "–" : "✗";
      const detail = typeof check.detail === "string" && check.detail && check.status !== "pass" ? ` (${short(clean(check.detail), 120)})` : "";
      this.line(`    ${mark}  ${clean(String(check.label ?? ""))}${detail}`, check.status === "pass" ? "dim" : check.status === "skip" ? "dim" : "red");
    }
  }

  /** The person's message, shown back on the interactive screen; a plain terminal has already echoed it. */
  userMessage(_text: string): void {}

  /** What a project tool did, such as "Read README.md (42 lines)". */
  toolDone(summary: string, ok: boolean): void {
    this.line(`  ${clean(summary)}`, ok ? "cyan" : "red");
  }

  /** A change about to be made or asked about: create, edit, move or delete, on what, and its line count. */
  change(verb: string, target: string, stat = ""): void {
    this.line(`  ${verb}  ${clean(target)}${stat ? `  ${stat}` : ""}`, "cyan");
  }

  /** A command the agent wants to run, and where. */
  commandStart(command: string, root: string): void {
    this.line(`  run   ${clean(command)}`, "cyan");
    this.line(`        in ${clean(root)}`, "dim");
  }

  /** How a command ended, such as "exit 0 · 1.2s". */
  commandEnd(text: string, ok: boolean): void {
    this.line(`        ${text}`, ok ? "dim" : "yellow");
  }

  /** A local MCP tool call, before it is asked about or run. */
  localTool(key: string, args: string): void {
    this.line(`  tool  ${clean(key)}  ${clean(args).replace(/\s+/g, " ").slice(0, 300)}`, "cyan");
  }

  localToolEnd(ok: boolean, output: string): void {
    this.line(`        ${ok ? "done" : "failed"} · ${clean(output).replace(/\s+/g, " ").slice(0, 120)}`, ok ? "dim" : "yellow");
  }

  /** A change as coloured rows on stderr: at most `maxRows`, then how many more. */
  diff(before: string | null, after: string | null, maxRows: number): void {
    if (this.mode === "stream-json") return;
    const { rows, cut } = diffRows(before, after, 2, maxRows);
    for (const row of rows) {
      const text = short(clean(row.text).replace(/\t/g, "  "), 200);
      if (row.kind === "add") this.line(`    + ${text}`, "green");
      else if (row.kind === "del") this.line(`    - ${text}`, "red");
      else if (row.kind === "gap") this.line("    …", "dim");
      else this.line(`      ${text}`, "dim");
    }
    if (cut) this.line(`    (${cut} more lines; /diff shows all)`, "dim");
  }

  /** A running command's output, line by line on stderr; null flushes the last partial line. */
  commandOutput(text: string | null): void {
    if (this.mode === "stream-json") return;
    const all = this.commandTail + (text ?? "");
    const lines = all.replace(/\r\n/g, "\n").split("\n");
    this.commandTail = text === null ? "" : lines.pop() ?? "";
    for (const line of lines) if (text !== null || line) this.line(`      ${short(clean(line), 240)}`, "dim");
  }

  private artifact(raw: unknown): void {
    const artifact = raw as { title?: unknown; kind?: unknown; version?: unknown; content?: unknown; files?: unknown } | null;
    if (!artifact) return;
    this.line(`  artifact · ${clean(String(artifact.title ?? "untitled"))} (${clean(String(artifact.kind ?? ""))}, version ${Number(artifact.version) || 1})`, "cyan");
    if (this.mode !== "text") return;
    if (Array.isArray(artifact.files)) {
      for (const file of artifact.files as { path?: unknown }[]) this.line(`    ${clean(String(file?.path ?? ""))}`, "dim");
      return;
    }
    if (typeof artifact.content === "string" && artifact.content) {
      this.endLine();
      this.io.stdout.write(`${clean(artifact.content.replace(/\r/g, ""))}\n`);
    }
  }

  private automation(event: AgentEvent): void {
    const card = event.card as { name?: unknown; title?: unknown } | undefined;
    this.line(`  automation · ${clean(String(card?.title ?? card?.name ?? "saved"))}`, "cyan");
    const secret = event.secret as Record<string, unknown> | undefined;
    if (!secret) return;
    this.line("  The trigger's secret, shown once and not saved by the CLI:", "yellow");
    for (const [key, value] of Object.entries(secret)) if (typeof value === "string") this.line(`    ${key}: ${clean(value)}`);
  }

  finish(outcome: TurnOutcome): void {
    this.endLine();
    if (this.mode === "stream-json") return;
    if (outcome.sources.length) {
      this.line("  Sources", "dim");
      for (const source of outcome.sources) this.line(`    [${source.n}] ${clean(source.title ? `${short(source.title, 80)} · ` : "")}${clean(source.url)}`, "dim");
    }
    if (outcome.stopped) this.line(`  ${outcome.stopped}`, "yellow");
    const parts = [`${outcome.steps} ${outcome.steps === 1 ? "step" : "steps"}`];
    if (outcome.usage.input || outcome.usage.output) parts.push(`${outcome.usage.input.toLocaleString("en-US")} in, ${outcome.usage.output.toLocaleString("en-US")} out`);
    if (outcome.model) parts.push(clean(outcome.model));
    if (!outcome.error) this.line(`  ${parts.join(" · ")}`, "dim");
  }
}
