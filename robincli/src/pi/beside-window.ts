/** Window multiplexer for multi-chat sessions. Loaded lazily only when a second chat opens. */
import { type ChildProcess, spawn } from "node:child_process";
import { matchesKey, parseTerminalColorSchemeReport, type ProgramStatus, StdinBuffer, type TUI } from "@earendil-works/pi-tui";
import { killTree } from "../../../cli/src/project/shell.ts";
import { fullDisk, log, stopped } from "../diagnostics.ts";
import { startedIn } from "../last.ts";
import { windowTitle } from "../look/signals.ts";
import type { ThemeId } from "../look/themes.ts";
import { inOneGo } from "../tools/paths.ts";
import { folderOf, rehear, vouchedFolder } from "../tools/trust.ts";
import { DISK_FULL } from "../words.ts";
import { storedChat } from "./chats.ts";
import { type BesideDesk, type ChatHooks, type ChatSummary, parseChildMessage, type RemoteState, type ReportedState, type WireColors, type WireOpenRequest, type WindowMessage } from "./beside-protocol.ts";
import { BesideTty } from "./beside-tty.ts";
import { crashWords } from "./screen/around.ts";
import { chatRow, type OpenChat, shortName } from "./screen/open-chats.ts";

const DEAD_CODES = new Set(["EIO", "EPIPE", "ENOTTY", "ENXIO", "EBADF", "EOF"]);
const CLOSE_WAIT_MS = 3_500, START_WAIT_MS = 25_000;
const keepWhileOpening = (seq: string) =>
  seq.startsWith("\x1b[200~") || seq === "\x7f" || seq === "\x08" || (seq.length > 0 && !/[\x00-\x1f\x7f-\x9f]/.test(seq));

export type FirstHost = {
  renderer: TUI;
  runtimeHost: { dispose(): Promise<void>; services: { modelRuntime?: { dispose?(): void } } };
  themeController?: { terminalColors?: WireColors; getTerminalTheme?(): "dark" | "light"; applyTerminalColors?(c: WireColors): void; applyTerminalColorSchemeChange?(s: "dark" | "light"): void; disableAutoSync?(): void; dispose?(): void };
  updateEditorBorderColor?(): void; unregisterSignalHandlers(): void; handleTerminalLost(error: unknown): void; handleCtrlZ(): void;
};

export type FirstChatHandle = ChatHooks & {
  host: FirstHost; home: string; startEnv: NodeJS.ProcessEnv; noSession: boolean; leave?: () => Promise<void>;
  editor(): string | undefined; detachStdin(): void; quitAll(): void;
};

type Slot = {
  id: string; kind: "first" | "child"; child?: ChildProcess; name: string; reported: ReportedState; mark: RemoteState;
  cwd: string; path?: string; theme?: ThemeId; title: string; status?: ProgramStatus; progress: boolean; ready: boolean;
  closing?: Promise<void>; exited?: Promise<void>; quitLine?: string; transcript?: string;
};

export class BesideWindow implements BesideDesk {
  private readonly first: FirstChatHandle; private readonly tty: BesideTty; private readonly slots: Slot[] = [];
  private readonly closing = new Set<Slot>();
  private active!: Slot; private currentTheme: ThemeId; private nextId = 1; private leaving = false; private firstAlive = true;
  private opening?: { keys: string[]; cancel: () => void };
  private readonly buffer: StdinBuffer; private readonly onStdinData: (data: Buffer | string) => void; private readonly onResize: () => void;
  readonly isChild = false;

  constructor(first: FirstChatHandle) {
    this.first = first;
    this.tty = new BesideTty(first.host.renderer, first.host.themeController?.terminalColors, first.host.themeController?.getTerminalTheme?.() ?? "dark");
    const cur = first.state();
    this.currentTheme = cur.theme ?? "ember";
    this.active = { id: "c1", kind: "first", name: cur.name, reported: cur.state, mark: "idle", cwd: cur.cwd, ...(cur.path ? { path: cur.path } : {}), theme: this.currentTheme, title: windowTitle(cur.name), progress: false, ready: true };
    this.slots.push(this.active);

    const term = first.host.renderer.terminal as unknown as { stdinDataHandler?: (d: string | Buffer) => void; clearProgressInterval?(): void };
    if (term.stdinDataHandler) process.stdin.off("data", term.stdinDataHandler);
    term.clearProgressInterval?.();
    first.detachStdin();
    const escMs = Number(process.env.PI_TUI_ESC_TIMEOUT) || (process.env.SSH_CONNECTION || process.env.SSH_TTY ? 100 : 10);
    this.buffer = new StdinBuffer({ escapeTimeout: escMs });
    this.buffer.on("data", (seq) => this.handleInput(seq));
    this.buffer.on("paste", (content) => this.handleInput(`\x1b[200~${content}\x1b[201~`));
    this.onStdinData = (data) => { if (!this.tty.muted) this.buffer.process(data); };
    process.stdin.on("data", this.onStdinData);
    this.onResize = () => { this.tty.cols = process.stdout.columns || 80; this.tty.rows = process.stdout.rows || 24; for (const s of this.slots) this.sendChild(s, { type: "resize", cols: this.tty.cols, rows: this.tty.rows }); };
    process.stdout.on("resize", this.onResize);

    // Window-wide lifecycle handlers survive closing Chat 1 while other chats remain open.
    first.host.unregisterSignalHandlers();
    first.host.handleTerminalLost = () => void this.terminateAll(true);
    process.prependListener("uncaughtException", this.onUncaught);
    for (const sig of (process.platform === "win32" ? ["SIGTERM", "SIGHUP", "SIGBREAK"] : ["SIGTERM", "SIGHUP"]) as NodeJS.Signals[]) process.prependListener(sig, () => void this.terminateAll(false));
    const onErr = (err: NodeJS.ErrnoException) => { if (err.code && DEAD_CODES.has(err.code)) void this.terminateAll(true); };
    for (const s of [process.stdin, process.stdout, process.stderr]) s.on("error", onErr);
    process.stdin.once("end", () => void this.terminateAll(true));
    process.stdin.once("close", () => void this.terminateAll(true));
  }

  get several(): boolean { return this.slots.length > 1; }
  private allSlots(): Slot[] { return [...this.slots, ...this.closing]; }
  private firstSlot(): Slot | undefined { return this.slots.find((s) => s.kind === "first"); }
  private sendChild(slot: Slot, msg: WindowMessage): void { if (slot.kind === "child" && slot.child?.connected) try { slot.child.send(msg); } catch { /* Closing. */ } }
  private toSlot(slot: Slot, onFirst: () => void, msg: WindowMessage): void { if (slot.kind === "first") { if (this.firstAlive) onFirst(); } else this.sendChild(slot, msg); }
  private summaries(): ChatSummary[] { return this.slots.map((s) => ({ id: s.id, name: s.name, state: s === this.active ? s.reported : s.mark, cwd: s.cwd, ...(s.path ? { path: s.path } : {}) })); }

  list(): OpenChat[] {
    return this.slots.length < 2 ? [] : this.slots.map((s) => ({
      id: s.id, name: s.name, state: s === this.active ? "here" : s.mark, cwd: s.cwd, ...(s.path ? { path: s.path } : {}),
      show: () => void this.show(s), rename: (text: string) => this.renameSlot(s.id, text),
    }));
  }

  private syncChrome(): void {
    if (this.leaving) return;
    this.tty.setTitle(this.active.title, this.slots.some((s) => s !== this.active && s.mark === "waiting"));
    this.tty.setStatus(this.active.status); this.tty.setProgress(this.active.progress);
  }

  private broadcastList(): void {
    const chats = this.summaries();
    for (const s of this.slots) this.toSlot(s, () => this.first.onList(), { type: "list", chats });
    this.syncChrome();
  }

  private updateState(slot: Slot, name: string, reported: ReportedState, cwd: string, path?: string, theme?: ThemeId): void {
    Object.assign(slot, { name, reported, cwd, path });
    if (theme && theme !== slot.theme) { slot.theme = theme; this.currentTheme = theme; }
    if (slot !== this.active) slot.mark = reported === "waiting" ? "waiting" : reported === "working" ? "working" : slot.mark === "working" || slot.mark === "waiting" ? "ready" : slot.mark;
    this.broadcastList();
  }

  report(): void {
    const f = this.firstSlot();
    if (!f || !this.firstAlive) return;
    const cur = this.first.state();
    if (cur.name !== f.name || cur.state !== f.reported || cur.cwd !== f.cwd || cur.path !== f.path || (cur.theme && cur.theme !== f.theme)) this.updateState(f, cur.name, cur.state, cur.cwd, cur.path, cur.theme);
  }

  title(title: string): void { const f = this.firstSlot(); if (f) { f.title = title; this.syncChrome(); } }
  status(status: ProgramStatus | undefined): void { const f = this.firstSlot(); if (f) { f.status = status; this.syncChrome(); } }
  progress(active: boolean): void { const f = this.firstSlot(); if (f) { f.progress = active; this.syncChrome(); } }
  notice(words: string): void { if (!this.leaving) this.tty.notify(words); }
  trust(cwd: string): void { this.broadcastTrust(cwd, "c1"); }
  closeNow(): void { void this.closeSlot(this.active); }
  leaveNow(): void { void this.endAll(); }

  private broadcastTrust(cwd: string, exceptId: string): void {
    for (const s of this.slots) if (s.id !== exceptId) this.toSlot(s, () => this.first.onTrust(cwd), { type: "trust", cwd });
    if (exceptId !== "c1") inOneGo(() => rehear(cwd));
  }
  private renameSlot(id: string, name: string): void { const t = this.slots.find((s) => s.id === id); if (t) this.toSlot(t, () => this.first.onRename(name), { type: "rename", name }); }
  private sayInActive(text: string, ink?: "ink" | "careful"): void { this.toSlot(this.active, () => this.first.onSay(text, ink), { type: "say", text, ...(ink ? { ink } : {}) }); }

  private handleInput(seq: string): void {
    if (this.leaving || this.tty.muted || this.tty.takeColorReply(seq)) return;
    const scheme = parseTerminalColorSchemeReport(seq);
    if (scheme) return this.tty.queryColors(scheme, (colors) => { for (const s of this.slots) this.toSlot(s, () => this.first.onColors(colors, scheme), { type: "colors", colors, scheme }); });
    if (seq === "\x1b[I" || seq === "\x1b[O") { this.tty.focused = seq === "\x1b[I"; return this.toSlot(this.active, () => this.first.onFocus(this.tty.focused), { type: "focus", on: this.tty.focused }); }
    if (this.opening) {
      if (seq === "\x03" || matchesKey(seq, "ctrl+c")) { this.opening.keys.length = 0; this.opening.cancel(); return; }
      if (keepWhileOpening(seq)) this.opening.keys.push(seq);
      return;
    }
    if (this.slots.length > 1) {
      const forward = matchesKey(seq, "ctrl+tab");
      if (forward || matchesKey(seq, "ctrl+shift+tab")) return void this.show(this.slots[(this.slots.indexOf(this.active) + (forward ? 1 : -1) + this.slots.length) % this.slots.length]!);
      if (seq[0] === "\x1b") {
        const kitty = /^\x1b\[(49|5[0-7]);3(?::([123]))?u$/.exec(seq);
        if (kitty?.[2] === "3") return;
        const d = /^\x1b([1-9])$/.exec(seq)?.[1] ?? /^\x1b\[27;3;(49|5[0-7])~$/.exec(seq)?.[1] ?? kitty?.[1];
        if (d) {
          const width = this.tty.fullscreen ? Math.max(1, Math.min(120, this.tty.cols - 4)) : this.tty.cols;
          const hit = chatRow(this.list(), width).names[Number(d) - (d.length > 1 ? 49 : 1)]?.chat;
          const slot = hit && this.slots.find((s) => s.id === hit.id);
          if (slot) this.show(slot);
          return;
        }
      }
    }
    if (this.active.kind === "first") {
      if (!this.firstAlive) return;
      const term = this.first.host.renderer.terminal as unknown as { forwardInputSequence?(s: string): void; inputHandler?(s: string): void };
      seq.startsWith("\x1b[200~") ? term.inputHandler?.(seq) : term.forwardInputSequence?.(seq);
    } else if (this.active.child?.stdin?.writable) this.active.child.stdin.write(seq);
  }

  private show(next: Slot): boolean {
    if (next === this.active) return true;
    if (this.leaving || next.closing || !next.ready) return false;
    const before = this.active;
    this.toSlot(before, () => this.first.onVisible(false, this.tty.focused), { type: "visible", on: false, cols: this.tty.cols, rows: this.tty.rows, focused: this.tty.focused });
    before.mark = before.reported === "waiting" ? "waiting" : before.reported === "working" ? "working" : "idle";
    this.active = next; next.mark = "idle";
    this.broadcastList();
    this.toSlot(next, () => this.first.onVisible(true, this.tty.focused), { type: "visible", on: true, cols: this.tty.cols, rows: this.tty.rows, focused: this.tty.focused });
    return true;
  }

  async open(request: WireOpenRequest): Promise<boolean> {
    if (this.opening || this.leaving) return false;
    if ((request.kind === "resume" || request.kind === "fork") && !storedChat(this.first.home, request.file)) return false;
    let cancelled = false;
    const pending = this.opening = { keys: [], cancel: () => { cancelled = true; } }, id = `c${++this.nextId}`;
    const shouldTrust = inOneGo(() => { const vouched = vouchedFolder(); return vouched !== undefined && folderOf(request.cwd) === vouched; });
    const args = [...process.execArgv.filter((a) => !/^--(inspect|debug)/.test(a)), process.argv[1]!, "--beside", ...(this.first.noSession ? ["--no-session"] : []), ...(shouldTrust ? ["--trust"] : []), ...(request.plan ? ["--plan"] : [])];
    let child: ChildProcess;
    try { child = spawn(process.execPath, args, { cwd: request.cwd, env: this.first.startEnv, stdio: ["pipe", "pipe", "pipe", "ipc"], windowsHide: true, detached: true }); }
    catch { this.opening = undefined; return false; }
    const slot: Slot = { id, kind: "child", child, name: "New chat", reported: "idle", mark: "idle", cwd: request.cwd, theme: this.currentTheme, title: windowTitle("New chat"), progress: false, ready: false };
    child.stderr?.resume(); child.stdout?.setEncoding("utf8"); child.stdin?.on("error", () => undefined);
    child.stdout?.on("data", (chunk: string) => { if (this.active === slot && !this.leaving && !this.tty.muted) this.tty.rawWrite(chunk); });
    slot.exited = new Promise<void>((r) => { child.once("close", r); child.once("error", r); });

    const ok = await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (v: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
      pending.cancel = () => { cancelled = true; finish(false); };
      const timer = setTimeout(() => finish(false), START_WAIT_MS);
      child.on("message", (raw: unknown) => {
        const msg = parseChildMessage(raw);
        if (!msg) return;
        if (msg.type === "hello") {
          const list: ChatSummary[] = [...this.summaries(), { id, name: slot.name, state: "idle", cwd: slot.cwd }];
          return this.sendChild(slot, {
            type: "init", id, cols: this.tty.cols, rows: this.tty.rows, colors: this.tty.colors, scheme: this.tty.scheme,
            kitty: this.tty.kitty, programStatus: this.tty.programStatusSupported, focused: this.tty.focused, theme: this.currentTheme, startedIn, list,
            ...(request.kind === "resume" ? { resume: { file: request.file, ...(request.inCopy ? { inCopy: true } : {}) } } : {}),
            ...(request.kind === "fork" ? { fork: { file: request.file, entryId: request.entryId } } : {}),
          });
        }
        if (msg.type === "ready") { slot.ready = true; return finish(true); }
        this.onChildMessage(slot, msg);
      });
      child.once("error", () => finish(false));
      child.once("exit", () => (settled ? this.onChildExit(slot) : finish(false)));
    });
    this.opening = undefined;
    if (!ok || this.leaving) {
      if (!this.leaving && !cancelled) stopped(this.first.home, "fatal_error");
      if (child.exitCode === null && child.signalCode === null && child.pid) killTree(child.pid, process.platform);
      return false;
    }
    this.slots.push(slot); this.show(slot);
    if (slot.child?.stdin?.writable) for (const key of pending.keys) slot.child.stdin.write(key);
    return true;
  }

  private onChildMessage(slot: Slot, msg: NonNullable<ReturnType<typeof parseChildMessage>>): void {
    const isActive = slot === this.active;
    switch (msg.type) {
      case "state": this.updateState(slot, msg.name, msg.state, msg.cwd, msg.path, msg.theme); break;
      case "open": if (!isActive) return this.sendChild(slot, { type: "opened", requestId: msg.requestId, ok: false }); void this.open(msg.request).then((ok) => this.sendChild(slot, { type: "opened", requestId: msg.requestId, ok })); break;
      case "go": if (isActive) { const t = this.slots.find((s) => s.id === msg.id); if (t) this.show(t); } break;
      case "rename": if (isActive) this.renameSlot(msg.id, msg.name); break;
      case "close": if (isActive) void this.closeSlot(slot); break;
      case "leave": if (isActive) void this.endAll(); break;
      case "trust": if (inOneGo(() => folderOf(msg.cwd) === folderOf(slot.cwd))) this.broadcastTrust(msg.cwd, slot.id); break;
      case "title": slot.title = msg.title; this.syncChrome(); break;
      case "status": slot.status = msg.status; this.syncChrome(); break;
      case "progress": slot.progress = msg.active; this.syncChrome(); break;
      case "notice": this.notice(msg.words); break;
      case "editor": if (!isActive) return this.sendChild(slot, { type: "editor-done", id: msg.id, exit: null }); void this.editExternalFor(msg.file, slot.cwd).then((exit) => this.sendChild(slot, { type: "editor-done", id: msg.id, exit })); break;
      case "suspend": if (isActive) this.suspend(); break;
      case "quit-line": slot.quitLine = msg.line; break;
      case "transcript": slot.transcript = msg.text; break;
      case "hello": case "ready": break;
    }
  }

  private leaveWorktree(): Promise<void> { return this.first.leave ? Promise.race([this.first.leave(), new Promise<void>((r) => setTimeout(r, 3_000))]) : Promise.resolve(); }

  private onChildExit(slot: Slot): void {
    if (slot.closing || this.leaving) return;
    const index = this.slots.indexOf(slot);
    if (index < 0) return;
    stopped(this.first.home, "fatal_error");
    const name = shortName(slot.name);
    if (slot === this.active) {
      const next = this.slots[index + 1] ?? this.slots[index - 1];
      if (!next) { this.leaving = true; this.cleanupListeners(); this.tty.restore(); this.tty.rawWrite(`${crashWords(slot.path)}\n`); void Promise.allSettled([...this.closing].map((s) => this.stopSlot(s, "lost"))).then(() => this.leaveWorktree()).finally(() => process.exit(1)); return; }
      this.slots.splice(index, 1); this.show(next);
    } else { this.slots.splice(index, 1); this.broadcastList(); }
    this.sayInActive(`${name} stopped unexpectedly. /resume opens it again.`, "careful");
  }

  private async closeSlot(slot: Slot): Promise<void> {
    if (this.slots.length < 2 || this.leaving || slot.closing) return;
    const index = this.slots.indexOf(slot), next = index >= 0 ? (this.slots[index + 1] ?? this.slots[index - 1]) : undefined;
    if (!next || (slot === this.active && !this.show(next))) return;
    this.closing.add(slot);
    this.slots.splice(this.slots.indexOf(slot), 1); this.broadcastList();
    try { await this.stopSlot(slot, "close"); } finally { this.closing.delete(slot); }
  }

  private stopSlot(slot: Slot, reason: "close" | "exit" | "lost"): Promise<void> {
    return slot.closing ??= (async () => {
      if (slot.kind === "first") { if (this.firstAlive) { this.firstAlive = false; await this.first.onShutdown(reason); } return; }
      const { child } = slot;
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      // The end of its input takes another way than this word and can come first. The chat would think its window is gone,
      // and say nothing of what stays in the terminal. So only a chat that no word reaches is told that way.
      if (child.connected) this.sendChild(slot, { type: "shutdown", reason });
      else try { child.stdin?.end(); } catch { /* Closed. */ }
      const done = slot.exited ?? Promise.resolve();
      const timed = await Promise.race([done.then(() => false), new Promise<boolean>((r) => setTimeout(r, CLOSE_WAIT_MS, true))]);
      if (timed && child.exitCode === null && child.signalCode === null && child.pid) {
        killTree(child.pid, process.platform);
        await Promise.race([done, new Promise<void>((r) => setTimeout(r, 1_500))]);
      }
    })();
  }

  private async endAll(): Promise<void> {
    if (this.leaving) return;
    this.leaving = true;
    const active = this.active;
    await Promise.allSettled(this.allSlots().filter((s) => s !== active).map((s) => this.stopSlot(s, "exit")));
    if (active.kind === "first" && this.firstAlive) { this.tty.clearProgress(); this.cleanupListeners(); this.first.quitAll(); return; }
    await this.stopSlot(active, "exit"); await this.leaveWorktree();
    this.cleanupListeners(); this.tty.restore();
    if (active.transcript) this.tty.rawWrite(active.transcript);
    if (active.quitLine) this.tty.rawWrite(`${active.quitLine}\n`);
    process.exit(0);
  }

  private async terminateAll(deadTerminal: boolean): Promise<void> {
    if (this.leaving) return;
    this.leaving = true;
    const code = deadTerminal ? 129 : 0;
    setTimeout(() => { for (const s of this.allSlots()) if (s.child?.pid && s.child.exitCode === null) killTree(s.child.pid, process.platform); process.exit(code); }, CLOSE_WAIT_MS + 3_000).unref();
    if (deadTerminal) stopped(this.first.home, "terminal_lost");
    await Promise.allSettled(this.allSlots().map((s) => this.stopSlot(s, "lost")));
    await this.leaveWorktree(); this.cleanupListeners();
    if (!deadTerminal) this.tty.restore();
    process.exit(code);
  }

  private onUncaught = (error: unknown): void => {
    if (this.leaving) process.exit(1);
    this.leaving = true; this.cleanupListeners();
    const exits = this.allSlots().flatMap((s) => s.child?.pid && s.child.exitCode === null && s.child.signalCode === null ? (killTree(s.child.pid, process.platform), s.exited ? [s.exited] : []) : []);
    try { this.first.onForceKill?.(); } catch { /* Closing. */ }
    try { this.tty.restore(); } catch { /* Gone. */ }
    const isFull = fullDisk(error);
    if (isFull) log(this.first.home, "disk_full"); else stopped(this.first.home, "fatal_error");
    const words = isFull ? DISK_FULL : crashWords(this.active.path);
    try { process.stderr.write(`\n${words}\n`); } catch { /* Gone. */ }
    void (async () => { if (exits.length) await Promise.race([Promise.allSettled(exits), new Promise<void>((r) => setTimeout(r, 1_500))]); await this.leaveWorktree(); })().finally(() => process.exit(1));
  };

  private cleanupListeners(): void { process.stdin.off("data", this.onStdinData); process.stdout.off("resize", this.onResize); process.off("uncaughtException", this.onUncaught); this.buffer.destroy(); }
  private repaintActive = () => { this.syncChrome(); this.toSlot(this.active, () => this.first.onVisible(true, this.tty.focused), { type: "visible", on: true, cols: this.tty.cols, rows: this.tty.rows, focused: this.tty.focused }); };
  editExternal(file: string): Promise<number | NodeJS.Signals | null> { return this.editExternalFor(file, this.active.cwd); }
  private editExternalFor(file: string, cwd: string): Promise<number | NodeJS.Signals | null> {
    return this.tty.runEditor(file, cwd, this.first.editor(), () => { if (this.active.kind === "first" && this.firstAlive) this.first.onVisible(false, this.tty.focused); }, this.repaintActive);
  }
  suspend(): void {
    const stoppedPids: number[] = [];
    const before = () => {
      for (const s of this.slots) {
        const pid = s.kind === "child" && !s.closing && s.child?.exitCode === null && s.child.signalCode === null ? s.child.pid : undefined;
        if (!pid) continue;
        try { process.kill(-pid, "SIGSTOP"); stoppedPids.push(pid); } catch { /* Gone. */ }
      }
    };
    const after = () => {
      for (const pid of stoppedPids) try { process.kill(-pid, "SIGCONT"); } catch { /* Gone. */ }
      for (const s of this.slots) this.sendChild(s, { type: "resize", cols: this.tty.cols, rows: this.tty.rows });
      this.repaintActive();
    };
    this.tty.suspend(before, after, () => this.sayInActive("Suspend to background is not supported on Windows"));
  }
}
