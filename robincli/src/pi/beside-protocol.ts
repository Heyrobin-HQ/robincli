/** Typed IPC messages and strict runtime validation between the window and child chat processes. */
import { tmpdir } from "node:os";
import { basename, dirname, relative } from "node:path";
import type { ProgramStatus } from "@earendil-works/pi-tui";
import type { ThemeId } from "../look/themes.ts";
import { real } from "../tools/paths.ts";
import type { ChatState, OpenChat } from "./screen/open-chats.ts";

export type RemoteState = Exclude<ChatState, "here">;
export type ReportedState = "working" | "waiting" | "idle";
export type RgbColor = { r: number; g: number; b: number };
export type WireColors = { foreground?: RgbColor; background?: RgbColor; palette?: (RgbColor | undefined)[] };
export type ChatSummary = { id: string; name: string; state: RemoteState; cwd: string; path?: string };
export type WireOpenRequest =
  | { kind: "new"; cwd: string; plan?: true }
  | { kind: "resume"; cwd: string; file: string; inCopy?: boolean; plan?: true }
  | { kind: "fork"; cwd: string; file: string; entryId: string; plan?: true };

export type ChildMessage =
  | { type: "hello" | "ready" | "close" | "leave" | "suspend" }
  | { type: "state"; name: string; state: ReportedState; cwd: string; path?: string; theme?: ThemeId }
  | { type: "open"; requestId: string; request: WireOpenRequest }
  | { type: "go"; id: string } | { type: "rename"; id: string; name: string } | { type: "trust"; cwd: string }
  | { type: "title"; title: string } | { type: "status"; status?: ProgramStatus } | { type: "progress"; active: boolean }
  | { type: "notice"; words: string } | { type: "editor"; id: string; file: string } | { type: "quit-line"; line: string } | { type: "transcript"; text: string };

export type WindowMessage =
  | { type: "init"; id: string; cols: number; rows: number; colors: WireColors; scheme: "dark" | "light"; kitty: boolean; programStatus: boolean; focused: boolean; theme?: ThemeId; startedIn?: string; list: ChatSummary[]; resume?: { file: string; inCopy?: boolean }; fork?: { file: string; entryId: string } }
  | { type: "list"; chats: ChatSummary[] }
  | { type: "visible"; on: boolean; cols: number; rows: number; focused: boolean }
  | { type: "resize"; cols: number; rows: number } | { type: "focus"; on: boolean }
  | { type: "colors"; colors: WireColors; scheme: "dark" | "light" } | { type: "trust"; cwd: string }
  | { type: "rename"; name: string } | { type: "say"; text: string; ink?: "ink" | "careful" }
  | { type: "opened"; requestId: string; ok: boolean } | { type: "editor-done"; id: string; exit: number | string | null }
  | { type: "shutdown"; reason: "close" | "exit" | "lost" };

export type ShutdownOutput = { quitLine?: string; transcript?: string };

export type ChatHooks = {
  state(): { name: string; state: ReportedState; cwd: string; path?: string; theme?: ThemeId };
  onVisible(on: boolean, focused: boolean): void; onFocus(on: boolean): void;
  onColors(colors: WireColors, scheme: "dark" | "light"): void; onList(): void;
  onTrust(cwd: string): void; onRename(name: string): void; onSay(text: string, ink?: "ink" | "careful"): void;
  /** `tell` gets what stays in the terminal before the rest is closed, which can take longer than a chat is given. */
  onShutdown(reason: "close" | "exit" | "lost", tell?: (out: ShutdownOutput) => void): Promise<void>; onForceKill?(): void;
};

export type BesideDesk = {
  readonly several: boolean; readonly isChild: boolean;
  list(): OpenChat[]; open(request: WireOpenRequest): Promise<boolean>;
  closeNow(): void; leaveNow(): void; trust(cwd: string): void; report(): void;
  title(title: string): void; status(status: ProgramStatus | undefined): void; progress(active: boolean): void; notice(words: string): void;
  editExternal(file: string): Promise<number | NodeJS.Signals | null>; suspend(): void;
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 4096): v is string => typeof v === "string" && v.length <= max;
const isBool = (v: unknown): v is boolean => typeof v === "boolean";
const isPos = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v < 10_000;
const isByte = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 255;
const isState = (v: unknown): v is RemoteState => v === "working" || v === "waiting" || v === "ready" || v === "idle";
const isReported = (v: unknown): v is ReportedState => v === "working" || v === "waiting" || v === "idle";
const isScheme = (v: unknown): v is "dark" | "light" => v === "dark" || v === "light";
const isTheme = (v: unknown): v is ThemeId => v === "ember" || v === "dusk";
const rgb = (v: unknown): RgbColor | undefined => (isObj(v) && isByte(v.r) && isByte(v.g) && isByte(v.b) ? { r: v.r, g: v.g, b: v.b } : undefined);

function parseColors(v: unknown): WireColors | undefined {
  if (!isObj(v)) return undefined;
  const fg = v.foreground === undefined ? undefined : rgb(v.foreground), bg = v.background === undefined ? undefined : rgb(v.background);
  if ((v.foreground !== undefined && !fg) || (v.background !== undefined && !bg) || (v.palette !== undefined && (!Array.isArray(v.palette) || v.palette.length > 16))) return undefined;
  const palette = Array.isArray(v.palette) ? v.palette.map((c) => (c == null ? undefined : rgb(c))) : undefined;
  return { ...(fg ? { foreground: fg } : {}), ...(bg ? { background: bg } : {}), ...(palette ? { palette } : {}) };
}

const parseSummary = (v: unknown): ChatSummary | undefined =>
  isObj(v) && isStr(v.id, 64) && isStr(v.name, 256) && isState(v.state) && isStr(v.cwd) && (v.path === undefined || isStr(v.path))
    ? { id: v.id, name: v.name, state: v.state, cwd: v.cwd, ...(v.path !== undefined ? { path: v.path } : {}) } : undefined;

function parseOpenRequest(v: unknown): WireOpenRequest | undefined {
  if (!isObj(v) || !isStr(v.cwd) || (v.plan !== undefined && !isBool(v.plan))) return undefined;
  const plan = v.plan === true ? { plan: true as const } : {};
  if (v.kind === "new") return { kind: "new", cwd: v.cwd, ...plan };
  if (v.kind === "resume" && isStr(v.file)) return { kind: "resume", cwd: v.cwd, file: v.file, ...(v.inCopy === true ? { inCopy: true } : {}), ...plan };
  if (v.kind === "fork" && isStr(v.file) && isStr(v.entryId, 128)) return { kind: "fork", cwd: v.cwd, file: v.file, entryId: v.entryId, ...plan };
  return undefined;
}

const isStatusState = (v: unknown): v is ProgramStatus["state"] => v === "idle" || v === "working" || v === "blocked" || v === "done" || v === "error" || v === "clear";
const isStatusKind = (v: unknown): v is NonNullable<ProgramStatus["kind"]> => v === "permission" || v === "question" || v === "auth";
function parseStatus(v: unknown): ProgramStatus | undefined {
  if (!isObj(v) || !isStatusState(v.state) || (v.app !== undefined && !isStr(v.app, 64)) || (v.kind !== undefined && !isStatusKind(v.kind)) || (v.message !== undefined && !isStr(v.message, 512))) return undefined;
  return { state: v.state, ...(v.app !== undefined ? { app: v.app } : {}), ...(v.kind !== undefined ? { kind: v.kind } : {}), ...(v.message !== undefined ? { message: v.message } : {}) };
}

export function isSafeEditorFile(file: string): boolean {
  if (!file || basename(file) !== "prompt.md" || !basename(dirname(file)).startsWith("robin-editor-")) return false;
  const rel = relative(real(tmpdir()), real(dirname(file)));
  return Boolean(rel) && !rel.startsWith("..") && !rel.includes("/") && !rel.includes("\\");
}

export function parseChildMessage(raw: unknown): ChildMessage | undefined {
  if (!isObj(raw) || !isStr(raw.type, 32)) return undefined;
  switch (raw.type) {
    case "hello": case "ready": case "close": case "leave": case "suspend": return { type: raw.type };
    case "state": return isStr(raw.name, 256) && isReported(raw.state) && isStr(raw.cwd) && (raw.path === undefined || isStr(raw.path)) && (raw.theme === undefined || isTheme(raw.theme))
      ? { type: "state", name: raw.name, state: raw.state, cwd: raw.cwd, ...(raw.path !== undefined ? { path: raw.path } : {}), ...(isTheme(raw.theme) ? { theme: raw.theme } : {}) } : undefined;
    case "open": { const request = parseOpenRequest(raw.request); return isStr(raw.requestId, 64) && request ? { type: "open", requestId: raw.requestId, request } : undefined; }
    case "go": return isStr(raw.id, 64) ? { type: "go", id: raw.id } : undefined;
    case "rename": return isStr(raw.id, 64) && isStr(raw.name, 256) ? { type: "rename", id: raw.id, name: raw.name } : undefined;
    case "trust": return isStr(raw.cwd) ? { type: "trust", cwd: raw.cwd } : undefined;
    case "title": return isStr(raw.title, 256) ? { type: "title", title: raw.title } : undefined;
    case "status": { const status = raw.status === undefined ? undefined : parseStatus(raw.status); return raw.status === undefined || status ? { type: "status", ...(status ? { status } : {}) } : undefined; }
    case "progress": return isBool(raw.active) ? { type: "progress", active: raw.active } : undefined;
    case "notice": return isStr(raw.words, 512) ? { type: "notice", words: raw.words } : undefined;
    case "editor": return isStr(raw.id, 64) && isStr(raw.file) ? { type: "editor", id: raw.id, file: raw.file } : undefined;
    case "quit-line": return isStr(raw.line, 512) ? { type: "quit-line", line: raw.line } : undefined;
    case "transcript": return isStr(raw.text, 4 * 1024 * 1024) ? { type: "transcript", text: raw.text } : undefined;
    default: return undefined;
  }
}

export function parseWindowMessage(raw: unknown): WindowMessage | undefined {
  if (!isObj(raw) || !isStr(raw.type, 32)) return undefined;
  switch (raw.type) {
    case "init": {
      const colors = parseColors(raw.colors), list = Array.isArray(raw.list) ? raw.list.map(parseSummary) : undefined;
      if (!isStr(raw.id, 64) || !isPos(raw.cols) || !isPos(raw.rows) || !colors || !isScheme(raw.scheme) || !isBool(raw.kitty) || !isBool(raw.programStatus) || !isBool(raw.focused) || !list || list.some((x) => !x)) return undefined;
      const resume = isObj(raw.resume) && isStr(raw.resume.file) ? { file: raw.resume.file, ...(raw.resume.inCopy === true ? { inCopy: true } : {}) } : undefined;
      const fork = isObj(raw.fork) && isStr(raw.fork.file) && isStr(raw.fork.entryId, 128) ? { file: raw.fork.file, entryId: raw.fork.entryId } : undefined;
      return { type: "init", id: raw.id, cols: raw.cols, rows: raw.rows, colors, scheme: raw.scheme, kitty: raw.kitty, programStatus: raw.programStatus, focused: raw.focused, ...(isTheme(raw.theme) ? { theme: raw.theme } : {}), ...(isStr(raw.startedIn) ? { startedIn: raw.startedIn } : {}), list: list as ChatSummary[], ...(resume ? { resume } : {}), ...(fork ? { fork } : {}) };
    }
    case "list": { const chats = Array.isArray(raw.chats) ? raw.chats.map(parseSummary) : undefined; return chats?.every(Boolean) ? { type: "list", chats: chats as ChatSummary[] } : undefined; }
    case "visible": return isBool(raw.on) && isPos(raw.cols) && isPos(raw.rows) && isBool(raw.focused) ? { type: "visible", on: raw.on, cols: raw.cols, rows: raw.rows, focused: raw.focused } : undefined;
    case "resize": return isPos(raw.cols) && isPos(raw.rows) ? { type: "resize", cols: raw.cols, rows: raw.rows } : undefined;
    case "focus": return isBool(raw.on) ? { type: "focus", on: raw.on } : undefined;
    case "colors": { const colors = parseColors(raw.colors); return colors && isScheme(raw.scheme) ? { type: "colors", colors, scheme: raw.scheme } : undefined; }
    case "trust": return isStr(raw.cwd) ? { type: "trust", cwd: raw.cwd } : undefined;
    case "rename": return isStr(raw.name, 256) ? { type: "rename", name: raw.name } : undefined;
    case "say": return isStr(raw.text, 512) && (raw.ink === undefined || raw.ink === "ink" || raw.ink === "careful") ? { type: "say", text: raw.text, ...(raw.ink ? { ink: raw.ink } : {}) } : undefined;
    case "opened": return isStr(raw.requestId, 64) && isBool(raw.ok) ? { type: "opened", requestId: raw.requestId, ok: raw.ok } : undefined;
    case "editor-done": return isStr(raw.id, 64) && (raw.exit === null || typeof raw.exit === "number" || isStr(raw.exit, 32)) ? { type: "editor-done", id: raw.id, exit: raw.exit } : undefined;
    case "shutdown": return raw.reason === "close" || raw.reason === "exit" || raw.reason === "lost" ? { type: "shutdown", reason: raw.reason } : undefined;
    default: return undefined;
  }
}
