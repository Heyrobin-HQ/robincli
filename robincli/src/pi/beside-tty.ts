/** Real terminal ownership for multi-chat mode, reusing Pi's terminal and alt-screen primitives. */
import { isViewportTUI, ProcessTerminal, type ProgramStatus, type TUI } from "@earendil-works/pi-tui";
import { isSafeEditorFile, type WireColors } from "./beside-protocol.ts";
import { sendNotice } from "./screen/around.ts";
import { runEditorCommand } from "./screen/keys.ts";

const COLOR_QUERY = `\x1b]10;?\x07\x1b]11;?\x07${Array.from({ length: 16 }, (_, i) => `\x1b]4;${i};?\x07`).join("")}\x1b[c`;
const DA1_REPLY = /^\x1b\[\?[\d;]*c$/;
const OSC_RGB = /^\x1b\](10|11|4;(\d+));rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})(?:\x07|\x1b\\)$/i;
const scaleHex = (h: string) => Math.round((parseInt(h, 16) / ((1 << (h.length * 4)) - 1)) * 255);
const cleanTitle = (s: string) => s.replace(/[\p{Cc}\p{Cf}]/gu, " ");
type AltHooks = { ownsTerminal?: boolean; updateSuspendSignalListener?(): void; beforeTerminalStart?(): void; beforeTerminalStop?(o: object): void; afterTerminalStop?(o: { preserveScreen?: boolean }): void };
type TermInternals = Record<string, unknown> & { enableWindowsVTInput?(): void; progressInterval?: NodeJS.Timeout };

export class BesideTty {
  readonly rawWrite = process.stdout.write.bind(process.stdout);
  readonly fullscreen: boolean; readonly kitty: boolean; readonly modifyOtherKeys: boolean; readonly programStatusSupported: boolean;
  private readonly renderer: AltHooks; private readonly terminal: TermInternals;
  cols = process.stdout.columns || 80; rows = process.stdout.rows || 24;
  colors: WireColors; scheme: "dark" | "light";
  focused = true; editing = false; suspended = false;
  private kittyPushed: boolean;
  private lastTitle = ""; private lastStatus = ""; private progressOn = false;
  private colorQuery?: { colors: WireColors; palette: (WireColors["foreground"])[]; timer: NodeJS.Timeout; done: (c: WireColors) => void };

  constructor(renderer: TUI, initialColors: WireColors | undefined, initialScheme: "dark" | "light") {
    this.renderer = renderer as unknown as AltHooks; this.terminal = renderer.terminal as unknown as TermInternals;
    this.fullscreen = isViewportTUI(renderer);
    this.colors = initialColors ? { ...initialColors, ...(initialColors.palette ? { palette: [...initialColors.palette] } : {}) } : {};
    this.scheme = initialScheme;
    this.kitty = Boolean(this.terminal.kittyProtocolActive);
    this.kittyPushed = this.kitty || Boolean(this.terminal.keyboardProtocolPushed);
    this.modifyOtherKeys = Boolean(this.terminal.modifyOtherKeysActive);
    this.programStatusSupported = Boolean(this.terminal.programStatusSupported);
  }

  get muted(): boolean { return this.editing || this.suspended; }

  takeColorReply(seq: string): boolean {
    if (!this.colorQuery) return false;
    if (DA1_REPLY.test(seq)) return this.finishColorQuery(), true;
    const m = OSC_RGB.exec(seq);
    if (!m) return false;
    const rgb = { r: scaleHex(m[3]!), g: scaleHex(m[4]!), b: scaleHex(m[5]!) };
    if (m[1] === "10") this.colorQuery.colors.foreground = rgb;
    else if (m[1] === "11") this.colorQuery.colors.background = rgb;
    else if (Number(m[2]) < 16) this.colorQuery.palette[Number(m[2])] = rgb;
    return true;
  }

  queryColors(scheme: "dark" | "light", onDone: (colors: WireColors) => void): void {
    this.scheme = scheme; clearTimeout(this.colorQuery?.timer);
    this.colorQuery = { colors: {}, palette: Array<WireColors["foreground"]>(16).fill(undefined), timer: setTimeout(() => this.finishColorQuery(), 100), done: onDone };
    this.rawWrite(COLOR_QUERY);
  }

  private finishColorQuery(): void {
    const q = this.colorQuery;
    if (!q) return;
    this.colorQuery = undefined; clearTimeout(q.timer);
    this.colors = {
      foreground: q.colors.foreground ?? this.colors.foreground, background: q.colors.background ?? this.colors.background,
      ...(q.palette.every(Boolean) ? { palette: q.palette } : this.colors.palette ? { palette: this.colors.palette } : {}),
    };
    q.done(this.colors);
  }

  setTitle(title: string, waiting: boolean): void {
    const next = `${waiting ? "? " : ""}${title}`;
    if (!this.muted && next !== this.lastTitle) { this.lastTitle = next; this.rawWrite(`\x1b]0;${cleanTitle(next)}\x07`); }
  }

  setStatus(status: ProgramStatus | undefined): void {
    if (!this.programStatusSupported || this.muted) return;
    const next: ProgramStatus = status ?? { state: "clear" }, key = `${next.state}:${next.kind ?? ""}:${next.message ?? ""}`;
    if (key !== this.lastStatus) { this.lastStatus = key; ProcessTerminal.prototype.setProgramStatus.call(this.terminal, next); }
  }

  clearProgress(): void { if (this.progressOn) { this.progressOn = false; ProcessTerminal.prototype.setProgress.call(this.terminal, false); } }

  setProgress(active: boolean): void {
    const want = !this.muted && active;
    if (want === this.progressOn) return;
    if (!want) return this.clearProgress();
    this.progressOn = true; ProcessTerminal.prototype.setProgress.call(this.terminal, true); this.terminal.progressInterval?.unref();
  }

  notify(words: string): void { if (!this.focused && !this.programStatusSupported) sendNotice(words, this.rawWrite); }

  pause(): void {
    this.clearProgress();
    if (this.programStatusSupported) ProcessTerminal.prototype.setProgramStatus.call(this.terminal, { state: "clear" });
    this.renderer.beforeTerminalStop?.({});
    const popKitty = this.kittyPushed;
    this.kittyPushed = false;
    this.terminal.keyboardProtocolPushed = false;
    this.terminal._kittyProtocolActive = false;
    this.rawWrite(`\x1b[?2031l\x1b[?2004l${popKitty ? "\x1b[<u" : ""}${this.modifyOtherKeys ? "\x1b[>4;0m" : ""}\x1b[?25h`);
    this.renderer.afterTerminalStop?.({ preserveScreen: true });
    process.stdin.pause(); process.stdin.setRawMode?.(false);
    this.own(false);
  }

  /** Pi hears SIGTSTP itself while it owns the terminal. Kept beyond that, its listener would hold off the very stop that ctrl+z asks for, here and in an editor. */
  private own(on: boolean): void { this.renderer.ownsTerminal = on; this.renderer.updateSuspendSignalListener?.(); }

  resume(after: () => void): void {
    this.own(true);
    process.stdin.setRawMode?.(true); process.stdin.resume(); this.terminal.enableWindowsVTInput?.();
    this.renderer.beforeTerminalStart?.();
    if (this.kitty) {
      this.kittyPushed = true;
      this.terminal.keyboardProtocolPushed = true;
      this.terminal._kittyProtocolActive = true;
    }
    this.rawWrite(`\x1b[?2004h\x1b[?2031h${this.kitty ? "\x1b[>7u" : this.modifyOtherKeys ? "\x1b[>4;2m" : ""}${this.fullscreen ? "" : "\x1b[2J\x1b[H\x1b[?25l"}`);
    (process.stdout as unknown as { _refreshSize?(): void })._refreshSize?.();
    if (process.platform !== "win32" && process.pid > 0) try { process.kill(process.pid, "SIGWINCH"); } catch { /* Restricted environment. */ }
    this.cols = process.stdout.columns || 80; this.rows = process.stdout.rows || 24;
    this.lastTitle = this.lastStatus = ""; this.progressOn = false;
    after();
  }

  restore(): void { try { this.pause(); } catch { /* Gone. */ } }

  async runEditor(file: string, cwd: string, configured: string | undefined, before: () => void, after: () => void): Promise<number | NodeJS.Signals | null> {
    if (this.editing || !isSafeEditorFile(file)) return null;
    this.editing = true; before(); this.pause();
    try { return await runEditorCommand(file, cwd, configured); }
    finally { this.editing = false; this.resume(after); }
  }

  suspend(beforeStop: () => void, onResume: () => void, onUnsupported: () => void): void {
    if (process.platform === "win32") return onUnsupported();
    if (this.suspended || this.editing) return;
    this.suspended = true;
    const keep = setInterval(() => undefined, 2 ** 30), ignore = () => undefined;
    process.on("SIGINT", ignore);
    const done = () => { clearInterval(keep); process.removeListener("SIGINT", ignore); this.suspended = false; this.resume(onResume); };
    process.once("SIGCONT", done);
    try { beforeStop(); this.pause(); process.kill(0, "SIGTSTP"); } catch { process.off("SIGCONT", done); done(); }
  }
}
