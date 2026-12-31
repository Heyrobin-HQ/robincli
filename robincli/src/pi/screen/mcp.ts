/**
 * `/mcp` sheets: server list, server detail (error or tools + actions), full tool search for large servers, and OAuth
 * sign-in. Uses the exact sheet material of `sheet.ts` and `picker.ts` so every colour, width, narrow layout, light
 * mode, `NO_COLOR`, keyboard and mouse interaction matches the rest of RobinCLI.
 */
import type { ExtensionUIContext, KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { type Component, CURSOR_MARKER, decodePrintableKey, type Focusable, getCapabilities, matchesKey, renderFakeCursor, type TUI, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { CALLED } from "../../called.ts";
import type { McpServerDetail, McpServerRow, McpToolEntry } from "../mcp.ts";
import type { Look } from "./look.ts";
import { cover, inTurn, list, matching, type Open } from "./picker.ts";
import { type Air, EDGES, emptyField, INDENT, keyLine, listEdge, listRow, sheet, sheetWidth, signInKeys, stacked } from "./sheet.ts";
import { ends, fit, fitEnd, oneLine, wrap, wrapEven } from "./text.ts";
import { opensBrowserHere } from "./open.ts";

export type McpAction = "signin" | "reconnect" | "signout" | "disable" | "enable";
export const NO_SERVERS = `I also use the servers of Claude Code, OpenCode and this folder, once you allow them. Add one with ${CALLED} mcp add.`;
type DetailChoice = McpAction | "all-tools";

const ACTION_LABELS: Record<McpAction, string> = {
  signin: "Sign in",
  reconnect: "Try again",
  signout: "Sign out",
  disable: "Switch off",
  enable: "Switch on",
};

const MOST_ROWS = 14;
const LEAST_ROWS = 3;
const SEARCH_FROM = 9;
const MAX_SUMMARY_LINES = 3;
const COPIED_MS = 2500;

const canCopy = (env: NodeJS.ProcessEnv): boolean => env.TERM !== "dumb" && !(env.TERM === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY);
const linked = (url: string, text: string): string => (url && getCapabilities().hyperlinks ? `\x1b]8;id=robin-mcp-signin;${url}\x07${text}\x1b]8;;\x07` : text);
const pieces = (text: string, width: number): string[] => Array.from({ length: Math.max(1, Math.ceil(text.length / Math.max(1, width))) }, (_, i) => text.slice(i * width, (i + 1) * width));

async function copyUrl(text: string): Promise<void> {
  const bySequence = () => void process.stdout.write(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
  if (process.env.ROBINCODE_CLIPBOARD === "osc52") return bySequence();
  const { copyToClipboard } = await import("@earendil-works/pi-coding-agent");
  await copyToClipboard(text).catch(bySequence);
}

/** Packs tool names into at most `maxLines` comma-separated rows, returning how many overflowed. */
export function packToolSummary(tools: readonly McpToolEntry[], width: number, maxLines = MAX_SUMMARY_LINES): { lines: string[]; overflow: number } {
  if (!tools.length) return { lines: [], overflow: 0 };
  const names = tools.map((tool) => oneLine(tool.name));
  const full = wrap(names.join(", "), Math.max(1, width));
  if (full.length <= maxLines) return { lines: full, overflow: 0 };
  // Fit as many names as possible into `maxLines` leaving room for `, and N more`.
  const kept: string[] = [];
  for (let i = 0; i < names.length; i++) {
    const remaining = names.length - (i + 1);
    const suffix = remaining > 0 ? `, and ${remaining} more` : "";
    const candidate = [...kept, names[i]!].join(", ") + suffix;
    if (wrap(candidate, Math.max(1, width)).length > maxLines) break;
    kept.push(names[i]!);
  }
  const overflow = names.length - kept.length;
  if (!kept.length) {
    const first = fit(names[0]!, Math.max(1, width));
    const tail = overflow > 1 ? `and ${overflow - 1} more` : "";
    return { lines: tail ? [first, tail] : [first], overflow: Math.max(1, overflow - 1) };
  }
  const text = `${kept.join(", ")}, and ${overflow} more`;
  return { lines: wrap(text, Math.max(1, width)).slice(0, maxLines), overflow };
}

/** Wraps error lines to `width` and keeps the server's last `maxLines` visual lines. */
export function wrapLastLines(lines: readonly string[], width: number, maxLines = MAX_SUMMARY_LINES): string[] {
  const wrapped = lines.flatMap((line) => wrap(line, Math.max(1, width)));
  return wrapped.slice(-maxLines);
}

// ---------------------------------------------------------------------------
// Sheet 1: `MCP servers` list (live-updating via subscribe)
// ---------------------------------------------------------------------------

class ServersSheet implements Component, Focusable {
  focused = false;
  private query = "";
  private selectedKey: string | undefined;
  private first = 0;
  private listTop = 2;
  private visible = 1;
  private shownRows: McpServerRow[] = [];
  private unsubscribe: (() => void) | undefined;
  private readonly tui: TUI;
  private readonly look: Look;
  private readonly keys: KeybindingsManager;
  private readonly read: () => McpServerRow[];
  private readonly done: (key: string | undefined) => void;

  constructor(tui: TUI, look: Look, keys: KeybindingsManager, read: () => McpServerRow[], subscribe: ((cb: () => void) => () => void) | undefined, initialKey: string | undefined, done: (key: string | undefined) => void) {
    this.tui = tui;
    this.look = look;
    this.keys = keys;
    this.read = read;
    this.selectedKey = initialKey;
    this.done = done;
    this.unsubscribe = subscribe?.(() => this.tui.requestRender());
  }

  private finish(value: string | undefined): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.done(value);
  }

  invalidate(): void {}

  private filtered(all: readonly McpServerRow[]): McpServerRow[] {
    if (!this.query.trim()) return [...all];
    return matching(
      all.map((row) => ({ value: row, label: row.label, also: row.status.toLowerCase() })),
      this.query,
    ).map((choice) => choice.value);
  }

  render(room: number): string[] {
    const { paint } = this.look;
    const width = Math.min(room, sheetWidth(this.look));
    const inner = width - INDENT * 2;
    const all = this.read();
    const top = [""];

    if (all.length === 0) {
      const body = wrapEven(NO_SERVERS, inner).map((line) => `  ${paint.fg("ink", line, "sheet")}`);
      const head = [`  \x1b[1m${paint.fg("ink", "MCP servers", "sheet")}\x1b[22m`, ""];
      return sheet(this.look, [...top, ...head, ...body], width, room);
    }

    const rows = this.filtered(all);
    this.shownRows = rows;
    let selectedIndex = this.selectedKey ? rows.findIndex((row) => row.key === this.selectedKey) : 0;
    if (selectedIndex < 0) selectedIndex = 0;
    this.selectedKey = rows[selectedIndex]?.key;

    const maxVisible = Math.max(LEAST_ROWS, Math.min(MOST_ROWS, this.look.dock().row - this.look.topRows - 5 - top.length));
    this.visible = Math.max(1, Math.min(Math.max(all.length, 1), maxVisible));
    this.first = Math.max(0, Math.min(this.first, Math.max(0, rows.length - this.visible)));
    if (selectedIndex < this.first) this.first = selectedIndex;
    if (selectedIndex >= this.first + this.visible) this.first = selectedIndex - this.visible + 1;

    const below = rows.length - this.first - this.visible;
    const more = below > 0 ? `↓ ${below} more` : this.first > 0 ? `↑ ${this.first} more` : "";
    const cursor = (letter: string) => (this.focused ? CURSOR_MARKER : "") + renderFakeCursor(letter);
    const showSearch = this.query.length > 0 || all.length >= SEARCH_FROM;
    const header = showSearch
      ? `  ${ends(this.query ? paint.fg("ink", fitEnd(this.query, Math.max(1, inner - 1)), "sheet") + cursor(" ") : cursor(paint.fg("muted", "M", "sheet")) + paint.fg("muted", "CP servers", "sheet"), paint.fg("muted", more, "sheet"), inner)}`
      : `  ${ends(`\x1b[1m${paint.fg("ink", "MCP servers", "sheet")}\x1b[22m`, paint.fg("muted", more, "sheet"), inner)}`;
    const head = [...top, header, ""];
    this.listTop = head.length + listEdge(this.look);

    const list = rows.slice(this.first, this.first + this.visible).map((row, index) => {
      const chosen = this.first + index === selectedIndex;
      const on = chosen ? "button" : "sheet";
      const words = chosen ? "ink" : "soft";
      const statusText = paint.fg(row.ink, row.status, on);
      const label = fit(oneLine(row.label), Math.max(1, inner - visibleWidth(statusText) - 2));
      return listRow(paint, ends(paint.fg(words, label, on), statusText, inner), chosen, width);
    });
    if (rows.length === 0) list.push(`  ${paint.fg("muted", "No match", "sheet")}`);
    while (list.length < this.visible) list.push("");
    return sheet(this.look, [...head, ...list], width, room);
  }

  private move(step: number): void {
    const count = this.shownRows.length;
    if (!count) return;
    const at = Math.max(0, this.shownRows.findIndex((row) => row.key === this.selectedKey));
    this.selectedKey = this.shownRows[(at + step + count) % count]!.key;
  }

  handleInput(data: string): void {
    if (this.read().length === 0) return this.finish(undefined);
    const is = (id: Parameters<KeybindingsManager["matches"]>[1]) => this.keys.matches(data, id);
    if (is("tui.select.cancel") || data === "\x1b\x1b") {
      if (this.query) {
        this.query = "";
        this.first = 0;
        return void this.tui.requestRender();
      }
      return this.finish(undefined);
    }
    if (is("tui.select.confirm")) {
      const chosen = this.shownRows.find((row) => row.key === this.selectedKey) ?? this.shownRows[0];
      return this.finish(chosen?.key);
    }
    if (is("tui.select.up")) this.move(-1);
    else if (is("tui.select.down")) this.move(1);
    else if (is("tui.select.pageUp")) {
      const at = Math.max(0, this.shownRows.findIndex((row) => row.key === this.selectedKey) - this.visible);
      this.selectedKey = this.shownRows[at]?.key;
    } else if (is("tui.select.pageDown")) {
      const at = Math.min(this.shownRows.length - 1, Math.max(0, this.shownRows.findIndex((row) => row.key === this.selectedKey)) + this.visible);
      this.selectedKey = this.shownRows[at]?.key;
    } else if (is("tui.editor.deleteCharBackward")) {
      this.query = [...this.query].slice(0, -1).join("");
      this.first = 0;
    } else if (is("tui.editor.deleteToLineStart")) {
      this.query = "";
      this.first = 0;
    } else {
      const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)?.[1];
      const typed = (pasted === undefined ? undefined : oneLine(pasted)) ?? decodePrintableKey(data) ?? (data.charCodeAt(0) >= 32 && !data.startsWith("\x7f") ? data : undefined);
      if (!typed) return;
      this.query += typed;
      this.first = 0;
    }
    this.tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type === "wheel" && event.wheelDelta) {
      this.move(Math.sign(event.wheelDelta));
      return { handled: true, render: true };
    }
    const index = this.first + event.y - this.listTop;
    if (event.type !== "click" || event.button !== "left" || event.y < this.listTop || event.x >= sheetWidth(this.look) || !this.shownRows[index]) return undefined;
    this.finish(this.shownRows[index]!.key);
    return { handled: true };
  }
}

// ---------------------------------------------------------------------------
// Sheet 2: Server detail (name, last error lines or tools, actions)
// ---------------------------------------------------------------------------

class ServerDetailSheet implements Component, Focusable {
  focused = false;
  private selectedAction: DetailChoice | undefined;
  private userMoved = false;
  private listTop = 2;
  private shownActions: { value: DetailChoice; label: string }[] = [];
  private unsubscribe: (() => void) | undefined;
  private readonly tui: TUI;
  private readonly look: Look;
  private readonly keys: KeybindingsManager;
  private readonly read: () => McpServerDetail;
  private readonly done: (action: DetailChoice | undefined) => void;

  constructor(tui: TUI, look: Look, keys: KeybindingsManager, read: () => McpServerDetail, subscribe: ((cb: () => void) => () => void) | undefined, done: (action: DetailChoice | undefined) => void) {
    this.tui = tui;
    this.look = look;
    this.keys = keys;
    this.read = read;
    this.done = done;
    this.unsubscribe = subscribe?.(() => this.tui.requestRender());
  }

  private finish(action: DetailChoice | undefined): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.done(action);
  }

  invalidate(): void {}

  render(room: number): string[] {
    const { paint } = this.look;
    const width = Math.min(room, sheetWidth(this.look));
    const inner = width - INDENT * 2;
    const detail = this.read();

    const statusText = paint.fg(detail.ink, detail.status, "sheet");
    const titleLabel = fit(oneLine(detail.label), Math.max(1, inner - visibleWidth(statusText) - 2));
    const head = [`  ${ends(`\x1b[1m${paint.fg("ink", titleLabel, "sheet")}\x1b[22m`, statusText, inner)}`];

    let hasOverflowTools = false;
    const body: string[] = [];
    if (detail.errorLines.length > 0) {
      for (const line of wrapLastLines(detail.errorLines, inner, MAX_SUMMARY_LINES)) {
        body.push(`  ${paint.fg("soft", line, "sheet")}`);
      }
    } else if (detail.state === "connected") {
      if (detail.tools.length === 0) {
        body.push(`  ${paint.fg("muted", "No tools", "sheet")}`);
      } else {
        const { lines, overflow } = packToolSummary(detail.tools, inner, MAX_SUMMARY_LINES);
        hasOverflowTools = overflow > 0;
        for (const line of lines) {
          const match = /(, and \d+ more|^and \d+ more)$/.exec(line);
          if (match) {
            const before = line.slice(0, match.index);
            body.push(`  ${before ? paint.fg("soft", before, "sheet") : ""}${paint.fg("muted", match[1]!, "sheet")}`);
          } else {
            body.push(`  ${paint.fg("soft", line, "sheet")}`);
          }
        }
      }
    } else if (detail.state === "starting") {
      body.push(`  ${paint.fg("muted", "Connecting…", "sheet")}`);
    }

    const actions: { value: DetailChoice; label: string }[] = [];
    for (const action of detail.actions) {
      if (action === "signin") actions.push({ value: "signin", label: ACTION_LABELS.signin });
    }
    if (hasOverflowTools) actions.push({ value: "all-tools", label: `All ${detail.tools.length} tools` });
    for (const action of detail.actions) {
      if (action !== "signin") actions.push({ value: action, label: ACTION_LABELS[action] });
    }
    this.shownActions = actions;

    let selectedIndex = this.userMoved && this.selectedAction ? actions.findIndex((item) => item.value === this.selectedAction) : 0;
    if (selectedIndex < 0) selectedIndex = 0;
    this.selectedAction = actions[selectedIndex]?.value;

    const top = ["", ...head, "", ...(body.length ? [...body, ""] : [])];
    this.listTop = top.length + listEdge(this.look);

    const rows = actions.map((item, index) => {
      const chosen = index === selectedIndex;
      const on = chosen ? "button" : "sheet";
      const words = chosen ? "ink" : "soft";
      return listRow(paint, paint.fg(words, fit(item.label, inner), on), chosen, width);
    });
    return sheet(this.look, [...top, ...rows], width, room);
  }

  private move(step: number): void {
    const count = this.shownActions.length;
    if (!count) return;
    this.userMoved = true;
    const at = Math.max(0, this.shownActions.findIndex((item) => item.value === this.selectedAction));
    this.selectedAction = this.shownActions[(at + step + count) % count]!.value;
  }

  handleInput(data: string): void {
    const is = (id: Parameters<KeybindingsManager["matches"]>[1]) => this.keys.matches(data, id);
    if (is("tui.select.cancel") || data === "\x1b\x1b") return this.finish(undefined);
    if (is("tui.select.confirm")) {
      const chosen = this.shownActions.find((item) => item.value === this.selectedAction) ?? this.shownActions[0];
      return this.finish(chosen?.value);
    }
    if (is("tui.select.up")) this.move(-1);
    else if (is("tui.select.down")) this.move(1);
    else return;
    this.tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type === "wheel" && event.wheelDelta) {
      this.move(Math.sign(event.wheelDelta));
      return { handled: true, render: true };
    }
    const index = event.y - this.listTop;
    if (event.type !== "click" || event.button !== "left" || event.y < this.listTop || event.x >= sheetWidth(this.look) || !this.shownActions[index]) return undefined;
    this.finish(this.shownActions[index]!.value);
    return { handled: true };
  }
}

// ---------------------------------------------------------------------------
// Sheet 4: OAuth sign-in sheet (matches `src/pi/signin.ts` look and keys)
// ---------------------------------------------------------------------------

export type McpSignInView = {
  setStatus(name: string, message: string, onCancel?: () => void): void;
  askRedirect(name: string, url: string, signal: AbortSignal, onCancel?: () => void): Promise<string | undefined>;
  close(): void;
};

class SignInSheet implements Component, Focusable {
  focused = false;
  private title = "Sign in";
  private status = "";
  private url = "";
  private field = "";
  private note = "";
  private showUrl = false;
  private waitingRedirect = false;
  private onCancel: (() => void) | undefined;
  private resolveRedirect: ((value: string | undefined) => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private readonly copies = canCopy(process.env);
  private readonly opensHere = opensBrowserHere(process.env);
  private readonly tui: TUI;
  private readonly look: Look;

  constructor(tui: TUI, look: Look, name: string, message: string, onCancel?: () => void) {
    this.tui = tui;
    this.look = look;
    this.title = `Sign in to ${name}`;
    this.status = message;
    this.onCancel = onCancel;
  }

  invalidate(): void {}

  setStatus(name: string, message: string, onCancel?: () => void): void {
    this.title = `Sign in to ${name}`;
    this.status = message;
    this.waitingRedirect = false;
    this.onCancel = onCancel;
    this.tui.requestRender();
  }

  askRedirect(name: string, url: string, signal: AbortSignal, onCancel?: () => void): Promise<string | undefined> {
    this.title = `Sign in to ${name}`;
    this.url = url;
    this.field = "";
    this.note = "";
    this.showUrl = false;
    this.waitingRedirect = true;
    this.onCancel = onCancel;
    this.tui.requestRender();
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value: string | undefined) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        this.resolveRedirect = undefined;
        this.waitingRedirect = false;
        resolve(value);
      };
      const onAbort = () => finish(undefined);
      if (signal.aborted) return finish(undefined);
      signal.addEventListener("abort", onAbort, { once: true });
      this.resolveRedirect = finish;
    });
  }

  close(): void {
    clearTimeout(this.timer);
    this.resolveRedirect?.(undefined);
    this.resolveRedirect = undefined;
  }

  private say(note: string, ms?: number): void {
    clearTimeout(this.timer);
    this.note = note;
    if (ms) this.timer = setTimeout(() => this.say(""), ms).unref();
    this.tui.requestRender();
  }

  render(room: number): string[] {
    const { paint } = this.look;
    const columns = Math.min(room, sheetWidth(this.look));
    const width = Math.max(4, columns - INDENT * 2);
    const ink = (name: "ink" | "soft" | "muted" | "typed", text: string) => paint.fg(name, text, "sheet");

    const parts: string[][] = [];
    if (!this.waitingRedirect) {
      parts.push([`\x1b[1m${ink("ink", fit(this.title, width))}\x1b[22m`, ...wrapEven(ink("soft", this.status || "Connecting…"), width)]);
      parts.push([signInKeys(paint, false, true)]);
    } else {
      const lead = this.opensHere ? "Your browser is open now." : "Open this address in your browser:";
      const isWhole = this.showUrl || !this.opensHere || !this.copies;
      const prompt = this.opensHere ? "Paste redirect URL if on another machine" : "Paste the redirect URL here";
      const typed = this.field ? `${ink("ink", fitEnd(this.field, Math.max(1, width - 1)))}${CURSOR_MARKER}${renderFakeCursor(" ")}` : emptyField(paint, fit(prompt, width), "sheet");
      const foot = this.note ? ink("ink", this.note) : signInKeys(paint, this.copies, isWhole);
      parts.push([linked(this.url, `\x1b[1m${ink("ink", fit(this.title, width))}\x1b[22m`), ...wrapEven(ink("soft", lead), width)]);
      if (isWhole && this.url) parts.push(pieces(this.url, width).map((piece) => linked(this.url, ink("typed", piece))));
      parts.push([typed]);
      if (foot) parts.push(wrapEven(foot, width));
    }

    const drawn = (air: Air) => stacked(parts, columns, air);
    const { rows, width: boxWidth } = (["around", "between"] as const).map(drawn).find(({ rows }) => rows.length + EDGES <= this.look.dock().row + this.look.composerRows) ?? drawn("none");
    return sheet(this.look, rows, boxWidth, room);
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || data === "\x1b\x1b" || matchesKey(data, "ctrl+c")) {
      this.onCancel?.();
      this.resolveRedirect?.(undefined);
      return;
    }
    if (!this.waitingRedirect) return;
    if (this.note) this.say("");
    if (matchesKey(data, "backspace")) this.field = [...this.field].slice(0, -1).join("");
    else if (matchesKey(data, "ctrl+u")) this.field = "";
    else if (matchesKey(data, "enter")) {
      const value = this.field.trim();
      if (value) this.resolveRedirect?.(value);
      return;
    } else if (matchesKey(data, "tab")) {
      this.showUrl = true;
    } else {
      const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)?.[1];
      const typed = pasted ?? decodePrintableKey(data) ?? (data.charCodeAt(0) >= 32 && !data.startsWith("\x7f") ? data : undefined);
      if (typed === "c" && this.field === "" && this.copies && this.url) {
        void copyUrl(this.url).then(() => this.say("Copied.", COPIED_MS));
      } else if (typed && !typed.startsWith("\x1b")) {
        this.field += typed.replace(/[\r\n]+$/, "");
        if (/[\r\n]$/.test(typed) && this.field.trim()) {
          this.resolveRedirect?.(this.field.trim());
          return;
        }
      }
    }
    this.tui.requestRender();
  }
}

// ---------------------------------------------------------------------------
// Sheet host for `src/pi/mcp.ts`
// ---------------------------------------------------------------------------

export type McpManagerDriver = {
  servers(read: () => McpServerRow[], subscribe?: (cb: () => void) => () => void): Promise<string | undefined>;
  server(read: () => McpServerDetail, subscribe?: (cb: () => void) => () => void): Promise<McpAction | undefined>;
  signIn(name: string, message: string, onCancel?: () => void): McpSignInView;
};

/** Opens one continuous `inTurn` sheet stack for `/mcp` so switching between list, detail, tools and sign-in never flashes. */
export async function openMcpManager(ui: ExtensionUIContext, look: Look, run: (driver: McpManagerDriver) => Promise<void>): Promise<void> {
  await inTurn(ui, look, async (open: Open) => {
    const previous = look.sheetFooter;
    const arrows = ["↑ ↓", "choose"] as const;
    const back = ["esc", "back"] as const;
    const enter = ["enter", "open"] as const;
    const close = ["esc", "close"] as const;
    let lastServerKey: string | undefined;
    let activeSignIn: SignInSheet | undefined;
    const closeSignIn = () => {
      activeSignIn?.close();
      activeSignIn = undefined;
    };
    const driver: McpManagerDriver = {
      async servers(read, subscribe) {
        closeSignIn();
        look.sheetFooter = (width) => keyLine(look.paint, width, ...(read().length ? [[arrows, enter, close], [enter, close]] : []), [close]);
        const picked = await open<string | undefined>((tui, keys, done) => new ServersSheet(tui, look, keys, read, subscribe, lastServerKey, done));
        if (picked) lastServerKey = picked;
        return picked;
      },
      async server(read, subscribe) {
        closeSignIn();
        for (;;) {
          const choose = ["enter", "choose"] as const;
          look.sheetFooter = (width) => keyLine(look.paint, width, [choose, back], [back]);
          const action = await open<DetailChoice | undefined>((tui, keys, done) => new ServerDetailSheet(tui, look, keys, read, subscribe, done));
          if (action !== "all-tools") return action;
          const detail = read();
          look.sheetFooter = (width) => keyLine(look.paint, width, [["↑ ↓", "scroll"], back], [back]);
          await open(list(look, {
            title: detail.label,
            beside: `${detail.tools.length} tools`,
            search: "Search tools",
            typed: () => [],
            choices: detail.tools.map(({ name, description }) => ({
              value: name, label: name, also: description.toLowerCase(),
              lit: [fit(description, 16), fit(description, 36)],
            })),
          }));
        }
      },
      signIn(name, message, onCancel) {
        closeSignIn();
        look.sheetFooter = () => "";
        let sheetRef: SignInSheet | undefined;
        // Mount into the current `inTurn` slot; resolved when another sheet replaces it or `inTurn` ends.
        void open<void>((tui, _keys, _done) => {
          sheetRef = new SignInSheet(tui, look, name, message, onCancel);
          activeSignIn = sheetRef;
          return sheetRef;
        });
        return {
          setStatus: (n, m, c) => sheetRef?.setStatus(n, m, c),
          askRedirect: (n, u, s, c) => (sheetRef ? sheetRef.askRedirect(n, u, s, c) : Promise.resolve(undefined)),
          close: () => closeSignIn(),
        };
      },
    };
    try {
      await run(driver);
    } finally {
      closeSignIn();
      look.sheetFooter = previous;
    }
  });
}

/** Standalone sign-in sheet for `/mcp login <name>`. */
export async function openMcpSignIn(ui: ExtensionUIContext, look: Look, run: (view: McpSignInView) => Promise<void>): Promise<void> {
  await cover<void>(ui, look, (tui, _keys, done) => {
    const view = new SignInSheet(tui, look, "MCP server", "Contacting the server…");
    void run({
      setStatus: (n, m, c) => view.setStatus(n, m, c),
      askRedirect: (n, u, s, c) => view.askRedirect(n, u, s, c),
      close: () => view.close(),
    }).finally(() => {
      view.close();
      done();
    });
    return view;
  });
}
