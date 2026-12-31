/** Input guards, cross-terminal key fixes, search field styling, and quiet external editor for RobinCLI. */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CURSOR_MARKER, decodePrintableKey, matchesKey, renderFakeCursor, type TUI, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { inOneGo } from "../../tools/paths.ts";
import { envFor } from "../../tools/secret-names.ts";
import { folderOf, standing, trusted } from "../../tools/trust.ts";
import type { Look } from "./look.ts";
import { commandBurst, replayTime } from "../escape.ts";
import { INDENT } from "./sheet.ts";
import { ends, fit, fitEnd } from "./text.ts";

const PASTE_START = "\x1b[200~";

/** With extended keys, ConPTY may send an LF inside a paste as Ctrl+Enter and the release of Ctrl. */
export function pastedLines(text: string): string {
  return text.replace(/\x1b\[13;5(?::1)?u(?:\x1b\[(?:57442|57448);1:3u)?/g, "\n");
}
const PASTE_END = "\x1b[201~";
const COMMAND_HEAD = /^\s*[!/]/;
const QUIT_WORD = /^\s*(exit|quit)\s*$/i;

/** Characters closer than this arrived in one chunk from a terminal without paste brackets. */
const SYNC_GAP_MS = 3;
/** Consecutive characters closer than this, starting at ! or /, are an unbracketed paste burst. */
const BURST_GAP_MS = 10;
const BURST_SPAN_MS = 20;

/** A cleared line shorter than this is not kept in past prompts. */
export const MIN_KEPT_CLEAR = 20;

export const hasCommandHead = (text: string): boolean => COMMAND_HEAD.test(text);
export const isQuitWord = (text: string): boolean => QUIT_WORD.test(text);
/** Real Enter (\r or terminal Enter report), never LF (\n / Ctrl+J). */
export const isEnterKey = (data: string): boolean => data !== "\n" && matchesKey(data, "enter");
/** Line break in an unbracketed paste: Enter, LF, or ConPTY's Ctrl+Enter encoding of LF. */
const isLineBreak = (data: string): boolean => data === "\n" || isEnterKey(data) || matchesKey(data, "ctrl+enter");

function printableOf(data: string): string | undefined {
  const decoded = decodePrintableKey(data);
  if (decoded !== undefined) return decoded;
  if (data.length === 1 && data.charCodeAt(0) >= 32 && data !== "\x7f") return data;
  return undefined;
}

/**
 * Normalizes terminal-specific key sequences that Pi's matcher misses:
 * - BS codepoint 8 in CSI-u / modifyOtherKeys for Ctrl/Alt+Backspace
 * - Raw 0x08 on local Windows consoles without WT_SESSION (ConPTY always sends 0x7f for plain Backspace)
 * - Legacy ESC+d when Kitty keyboard protocol happens to be active
 */
export function normalizeEditingKey(data: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  if (data === "\x1b[27;5;8~" || data === "\x1b[8;5u") return "\x1b[127;5u";
  if (data === "\x1b[27;3;8~" || data === "\x1b[8;3u") return "\x1b[127;3u";
  if (data === "\x08" && platform === "win32" && !env.SSH_CONNECTION && !env.SSH_CLIENT && !env.SSH_TTY) return "\x1b[127;5u";
  if (data === "\x1bd") return "\x1b[100;3u";
  return data;
}

/**
 * Tracks whether a leading ! or / in the draft came from paste rather than typing.
 * Covers bracketed paste, clipboard insertion, and fast-letter bursts without brackets.
 */
export class PasteGuard {
  /** Marked by the terminal, or only guessed because the keys came at once, as they also do when the program was busy for a moment. */
  private pasted: false | "marked" | "guessed" = false;
  private inBracket = false;
  private bracketAtHead = false;
  private bracketSeen = false;
  private headAt: number | undefined;
  private headFast = 0;
  private lastAt: number | undefined;
  private readonly now: () => number;

  constructor(now: () => number = () => replayTime ?? performance.now()) {
    this.now = now;
  }

  get isPasted(): boolean {
    return this.pasted !== false;
  }

  get isGuess(): boolean {
    return this.pasted === "guessed";
  }

  reset(): void {
    this.pasted = false;
    this.inBracket = false;
    this.bracketAtHead = false;
    this.bracketSeen = false;
    this.headAt = undefined;
    this.headFast = 0;
    this.lastAt = undefined;
  }

  /** Called before programmatic or clipboard text insertion at the cursor. */
  noteInsert(text: string, atHead: boolean): void {
    if (atHead && hasCommandHead(text)) this.pasted = "marked";
    this.headAt = undefined;
    this.headFast = 0;
  }

  /** Called before Editor.handleInput processes `data`. Returns true when an unbracketed paste was just detected. */
  noteInput(data: string, atHead: boolean): boolean {
    if (this.inBracket || data.includes(PASTE_START)) {
      this.noteBracket(data, atHead);
      return false;
    }
    if (atHead && data.length > 1 && !data.startsWith("\x1b") && hasCommandHead(data)) {
      this.noteInsert(data, true);
      this.lastAt = this.now();
      this.pasted = /[\r\n]/.test(data) ? "marked" : "guessed";
      return true;
    }
    const ch = printableOf(data);
    if (ch === undefined) {
      // An Enter or line feed in the same burst was pasted too. Nobody pressed it.
      const now = this.now();
      const was = this.pasted;
      if (isLineBreak(data) && this.lastAt !== undefined && now - this.lastAt <= BURST_GAP_MS && (this.pasted || this.headAt !== undefined)) {
        this.pasted = "marked";
      }
      if (data === "\n" || matchesKey(data, "ctrl+enter")) this.lastAt = now;
      this.headAt = undefined;
      this.headFast = 0;
      return !was && this.pasted !== false;
    }
    const now = this.now();
    const gap = this.lastAt === undefined ? Infinity : now - this.lastAt;
    this.lastAt = now;
    if (atHead && (ch === "!" || ch === "/")) {
      this.pasted = false;
      if (commandBurst || gap <= SYNC_GAP_MS) {
        this.pasted = "guessed";
        this.headAt = undefined;
        return true;
      }
      this.headAt = now;
      this.headFast = 0;
      return false;
    }
    if (this.headAt === undefined) return false;
    if (gap <= SYNC_GAP_MS) {
      this.pasted = "guessed";
      this.headAt = undefined;
      return true;
    }
    if (gap <= BURST_GAP_MS) {
      this.headFast++;
      if (this.headFast >= 2 && now - this.headAt <= BURST_SPAN_MS) {
        this.pasted = "guessed";
        this.headAt = undefined;
        return true;
      }
      return false;
    }
    this.headAt = undefined;
    this.headFast = 0;
    return false;
  }

  /** Keeps state aligned after the editor mutates its text. */
  sync(expanded: string, before?: string, data?: string): void {
    if (!hasCommandHead(expanded)) {
      this.pasted = false;
      this.headAt = undefined;
      this.headFast = 0;
    } else if (before !== undefined && !hasCommandHead(before) && !["!", "/"].includes(printableOf(data ?? "") ?? "")) {
      // Undo, a history recall, or deleting a prefix can expose a command sign nobody typed.
      this.pasted = "marked";
    }
  }

  private noteBracket(data: string, atHead: boolean): void {
    let rest = data;
    if (!this.inBracket) {
      const start = rest.indexOf(PASTE_START);
      rest = rest.slice(start + PASTE_START.length);
      this.inBracket = true;
      this.bracketAtHead = atHead;
      this.bracketSeen = false;
    }
    const end = rest.indexOf(PASTE_END);
    const body = end < 0 ? rest : rest.slice(0, end);
    if (this.bracketAtHead && !this.bracketSeen) {
      const first = body.trimStart()[0];
      if (first !== undefined) {
        this.bracketSeen = true;
        if (first === "!" || first === "/") this.pasted = "marked";
      }
    }
    if (end >= 0) {
      this.inBracket = false;
      this.bracketAtHead = false;
      this.bracketSeen = false;
      this.headAt = undefined;
      this.headFast = 0;
    }
  }
}

type SearchComponent = {
  focused: boolean;
  input: { getValue(): string };
  resultIndex: number;
  resultCount: number;
  render(width: number): string[];
  handleInput(data: string): void;
  getNavigationDirectionAt(row: number, column: number): number | undefined;
};

const QUESTION_KEYS = ["up", "down", "left", "right", "escape", "space", "tab"] as const;

/** Keys an open question owns before whole-screen shortcuts may intercept them. */
export function isQuestionKey(data: string): boolean {
  if (data === "\n" || data === "\x1b\x1b" || isEnterKey(data)) return true;
  if (QUESTION_KEYS.some((key) => matchesKey(data, key))) return true;
  const ch = decodePrintableKey(data) ?? data;
  return ch === " " || /^[0-9]$/.test(ch);
}

const attached = new WeakSet<TUI>();

/** Disables Pi's Ctrl+Shift+D debug dump, lets open questions win viewport keys, and restyles Ctrl+Shift+F search. */
export function attachKeyFixes(tui: TUI, look: Look): void {
  tui.onDebug = undefined;
  if (!(tui instanceof TuiAltScreen) || attached.has(tui)) return;
  attached.add(tui);
  const alt = tui as unknown as { isOverlayFocused(): boolean; handleViewportInput(data: string): unknown };
  const viewport = alt.handleViewportInput.bind(tui);
  alt.handleViewportInput = (data: string) => {
    if (look.question && !alt.isOverlayFocused() && isQuestionKey(data)) return undefined;
    return viewport(data);
  };
  const toggle = (tui as unknown as { toggleSearch(): void }).toggleSearch.bind(tui);
  (tui as unknown as { toggleSearch(): void }).toggleSearch = () => {
    const active = tui as unknown as { activeSearch?: { component: SearchComponent }; overlayStack: { options?: Record<string, unknown> }[] };
    if (!active.activeSearch && (look.isHome() || look.choosing)) return;
    toggle();
    if (!active.activeSearch) return;
    styleSearch(active.activeSearch.component, look);
    const entry = active.overlayStack.at(-1);
    if (entry) {
      entry.options = {
        anchor: "top-right",
        get width() {
          return Math.min(48, Math.max(20, look.dock().width));
        },
        get margin() {
          const { col, width } = look.dock();
          return { top: 1 + look.topRows, right: Math.max(1, look.window().columns - col - width), left: col };
        },
      };
    }
  };
}

/** Draws Pi's transcript search field like the search line of one of our sheets. */
export function styleSearch(component: SearchComponent, look: Look): void {
  const take = component.handleInput.bind(component);
  component.handleInput = (data) => take(normalizeEditingKey(data));
  component.getNavigationDirectionAt = () => undefined;
  component.render = (width) => {
    const { paint } = look;
    const safe = Math.max(8, width);
    const inner = Math.max(1, safe - INDENT * 2);
    const query = component.input.getValue();
    const status = !query ? "" : component.resultCount === 0 ? "No match" : `${component.resultIndex + 1}/${component.resultCount}`;
    const right = status ? paint.fg("muted", status, "sheet") : "";
    const room = Math.max(1, inner - (right ? visibleWidth(right) + 2 : 0));
    const cursor = (ch: string) => (component.focused ? CURSOR_MARKER : "") + renderFakeCursor(ch);
    const hint = fit("Find in chat", room);
    const field = query
      ? paint.fg("ink", fitEnd(query, Math.max(1, room - 1)), "sheet") + cursor(" ")
      : cursor(paint.fg("muted", hint.slice(0, 1) || " ", "sheet")) + paint.fg("muted", hint.slice(1), "sheet");
    return paint.cushion("sheet", [`  ${ends(field, right, inner)}`], safe);
  };
}

/** Splits a command line into executable and arguments while preserving quoted paths. */
export function splitEditorCommand(command: string): string[] {
  const parts: string[] = [];
  for (const match of command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) parts.push(match[1] ?? match[2] ?? match[3]!);
  return parts;
}

/** Starts the configured external editor on `file` with the same environment and folder as a single chat. */
export function runEditorCommand(file: string, cwd: string, configured?: string): Promise<number | NodeJS.Signals | null> {
  const command = (configured?.trim() || process.env.VISUAL || process.env.EDITOR || (process.platform === "win32" ? "notepad" : "nano")).trim();
  const { isKnown, env } = inOneGo(() => {
    const known = trusted(cwd);
    return { isKnown: known, env: envFor(known, standing(cwd) === "home" ? undefined : folderOf(cwd)) };
  });
  const runCwd = isKnown ? cwd : dirname(file);
  return new Promise<number | NodeJS.Signals | null>((resolve) => {
    const child =
      process.platform === "win32"
        ? spawn(`${command} "${file}"`, { stdio: "inherit", shell: true, cwd: runCwd, env })
        : (() => {
            const [bin = command, ...args] = splitEditorCommand(command);
            return spawn(bin, [...args, file], { stdio: "inherit", cwd: runCwd, env });
          })();
    child.on("error", () => resolve(null));
    child.on("close", (code, signal) => resolve(code ?? signal));
  });
}

let isEditing = false;

/** Opens the configured external editor on the current draft without writing Pi's banner to stdout. */
export async function openExternalEditor(
  tui: TUI,
  getText: () => string,
  setText: (text: string) => void,
  look: Look,
  cwd: string,
  configured?: string,
  runExternal?: (file: string) => Promise<number | NodeJS.Signals | null>,
): Promise<void> {
  if (isEditing) return;
  isEditing = true;
  let dir: string | undefined;
  try {
    dir = mkdtempSync(join(tmpdir(), "robin-editor-"));
    const file = join(dir, "prompt.md");
    writeFileSync(file, getText(), { mode: 0o600, flag: "wx" });
    let exit: number | NodeJS.Signals | null;
    if (runExternal) {
      exit = await runExternal(file);
    } else {
      if (tui instanceof TuiAltScreen) tui.stop({ preserveScreen: true });
      else tui.stop();
      exit = await runEditorCommand(file, cwd, configured);
    }
    if (exit === 0) {
      const text = readFileSync(file, "utf8").replace(/^\uFEFF/, "").replace(/\r?\n$/, "");
      setText(text);
    } else {
      look.hint(exit === null ? "I couldn't open your editor." : "The editor closed with an error, so I kept your draft.", 5000);
    }
  } catch {
    look.hint("I couldn't open your editor.", 5000);
  } finally {
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best effort cleanup of the temporary prompt file.
      }
    }
    if (!runExternal) tui.start();
    tui.requestRender(true);
    isEditing = false;
  }
}
