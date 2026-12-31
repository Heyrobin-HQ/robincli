/** One unsent draft per folder, or per chat while others are open beside it. Its name includes the identity of the folder, so a replacement cannot inherit it. */
import { hash, randomUUID } from "node:crypto";
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { real } from "../tools/paths.ts";
import { keyOf } from "../tools/trust.ts";
import type { Picture } from "./attachments.ts";
import { sessionsRoot } from "./chats.ts";

type Draft = { text: string; pictures: Picture[] };
type StoredDraft = Draft & { folder?: string; session?: string; pid?: number };
const MAX_TEXT = 1_000_000;
const MAX_FILE = 20 * 1024 * 1024;
const isAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
};

export class Drafts {
  private readonly home: string;
  private readonly dir: string;
  private readonly folder: string;
  private session: string | undefined;
  private path: string;
  private readonly hide: (text: string) => string;
  private last: Draft = { text: "", pictures: [] };
  private mine: bigint | undefined;
  private orphan: { path: string; ino: bigint } | undefined;
  private timer: NodeJS.Timeout | undefined;
  private changed: (() => Draft) | undefined;

  constructor(home: string, cwd: string, hide: (text: string) => string, session?: string, perSession = false) {
    this.home = home; this.hide = hide; this.dir = join(home, "drafts");
    this.folder = keyOf(real(cwd)); this.session = session;
    this.path = perSession && session ? this.file(session) : this.file();
    try {
      if (!perSession && session && lstatSync(this.dir).isDirectory() && lstatSync(this.file(session)).isFile()) this.path = this.file(session);
    } catch { /* New chats and single windows still start with the folder's draft. */ }
  }

  private file(session?: string): string {
    return join(this.dir, hash("sha256", session ? `${this.folder}\0${session}` : this.folder, "hex") + ".json");
  }

  private owns(path: string, ino: bigint | undefined): boolean {
    return ino !== undefined && Boolean(lstatSync(this.dir, { throwIfNoEntry: false })?.isDirectory()) && lstatSync(path, { throwIfNoEntry: false, bigint: true })?.ino === ino;
  }

  private unlinkOwned(path: string, ino: bigint | undefined): void {
    try { if (this.owns(path, ino)) unlinkSync(path); } catch { /* Already gone. */ }
  }

  private clear(): void {
    this.unlinkOwned(this.path, this.mine);
    if (this.orphan) this.unlinkOwned(this.orphan.path, this.orphan.ino);
    this.mine = undefined; this.orphan = undefined; this.last = { text: "", pictures: [] };
  }

  private writeFile(target: string, value: string, linkOnly: boolean): bigint {
    let temp: string | undefined;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      if (!lstatSync(this.dir).isDirectory()) throw new Error("not a directory");
      temp = join(this.dir, randomUUID() + ".tmp");
      writeFileSync(temp, value, { flag: "wx", mode: 0o600 });
      const own = lstatSync(temp, { bigint: true });
      if (linkOnly) { linkSync(temp, target); unlinkSync(temp); } else renameSync(temp, target);
      temp = undefined;
      return own.ino;
    } finally {
      if (temp) try { unlinkSync(temp); } catch { /* Already moved or gone. */ }
    }
  }

  /** True when `read()` loaded this session's own per-session draft file. */
  get hasOwn(): boolean {
    return this.session !== undefined && this.path === this.file(this.session) && this.mine !== undefined;
  }

  /** Leave a recovered orphan untouched on disk when the box keeps newer carried text. */
  forgetOrphan(): void {
    this.orphan = undefined;
  }

  /** Keep a chat's draft with it before another chat needs the folder's slot. `alive=false` releases an unpersisted draft so `read()` can find it while this process still lives. */
  keepWith(session: string, alive = true, fallback?: Draft): void {
    this.session = session;
    const target = this.file(session);
    this.flush();
    if (!this.last.text && fallback?.text.trim()) {
      const text = fallback.text.length <= MAX_TEXT ? this.hide(fallback.text) : "";
      if (text) this.last = { text, pictures: fallback.pictures };
    }
    try {
      const old = this.path, owned = this.owns(old, this.mine);
      this.path = target;
      if (this.last.text) {
        const entry: StoredDraft = { ...this.last, folder: this.folder, ...(alive ? { pid: process.pid } : {}), session };
        this.mine = this.writeFile(target, JSON.stringify(entry), false);
        if (owned && old !== target) try { unlinkSync(old); } catch { /* Already gone. */ }
        if (this.orphan && this.orphan.path !== target) this.unlinkOwned(this.orphan.path, this.orphan.ino);
        this.orphan = undefined;
      } else if (owned && old !== target) renameSync(old, target);
      else if (!owned) this.mine = undefined;
    } catch { /* Keep live draft. */ }
  }

  /** Removes an unpersisted chat's own draft on explicit /close so a later /new does not inherit it. */
  discard(): void {
    clearTimeout(this.timer);
    this.changed = undefined;
    this.clear();
  }

  private readFile(path: string): { draft: StoredDraft; ino: bigint; mtimeMs: number } | undefined {
    try {
      const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
      if (!file?.isFile() || file.nlink !== 1n || file.size > MAX_FILE) return;
      const draft = JSON.parse(readFileSync(path, "utf8")) as StoredDraft;
      if (typeof draft.text !== "string" || draft.text.length > MAX_TEXT || !Array.isArray(draft.pictures) || draft.pictures.length > 32) return;
      return { draft, ino: file.ino, mtimeMs: Number(file.mtimeMs) };
    } catch { return; }
  }

  private hasSessionFile(sessionId: string): boolean {
    try {
      const root = sessionsRoot(this.home);
      if (!existsSync(root)) return false;
      const suffix = `_${sessionId}.jsonl`;
      for (const dir of readdirSync(root, { withFileTypes: true })) {
        if (dir.isDirectory() && readdirSync(join(root, dir.name)).some((name) => name.endsWith(suffix))) return true;
      }
    } catch { /* Ignore. */ }
    return false;
  }

  /** A bad save or another window must not keep the box from opening. */
  read(): Draft | undefined {
    try {
      if (!lstatSync(this.dir, { throwIfNoEntry: false })?.isDirectory()) return;
      const direct = this.readFile(this.path);
      if (direct) { this.mine = direct.ino; return (this.last = { text: direct.draft.text, pictures: direct.draft.pictures }); }
      // Recover the newest orphaned draft from an unpersisted dead chat of this folder after a kill.
      let best: { path: string; draft: StoredDraft; ino: bigint; mtimeMs: number } | undefined;
      for (const name of readdirSync(this.dir)) {
        if (!name.endsWith(".json")) continue;
        const candidate = join(this.dir, name);
        const found = this.readFile(candidate);
        if (!found || found.draft.folder !== this.folder || !found.draft.text) continue;
        if (typeof found.draft.pid === "number" && found.draft.pid > 0 && isAlive(found.draft.pid)) continue;
        if (found.draft.session && this.hasSessionFile(found.draft.session)) continue;
        if (!best || found.mtimeMs > best.mtimeMs) best = { path: candidate, ...found };
      }
      if (!best) return;
      this.orphan = { path: best.path, ino: best.ino }; this.mine = undefined;
      return (this.last = { text: best.draft.text, pictures: best.draft.pictures });
    } catch { return; }
  }

  schedule(current: () => Draft): void {
    this.changed = current;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 650).unref();
  }

  flush(closing = false): void {
    clearTimeout(this.timer);
    const current = this.changed;
    this.changed = undefined;
    if (!current && (!closing || !this.last.text)) return;
    try {
      const { text: raw, pictures } = current?.() ?? this.last;
      const text = !current ? raw : raw.length <= MAX_TEXT && raw.trim() ? this.hide(raw) : "";
      const same = text === this.last.text && pictures.length === this.last.pictures.length && pictures.every((item, i) => this.last.pictures[i] === item);
      // Another window can send its draft after our timer fired. Restore the remaining words only in a free slot.
      if (same && (!closing || !text || !lstatSync(this.dir, { throwIfNoEntry: false })?.isDirectory() || lstatSync(this.path, { throwIfNoEntry: false }))) return;
      if (!text) return this.clear();
      const value = JSON.stringify({ text, pictures, folder: this.folder, pid: process.pid, ...(this.session ? { session: this.session } : {}) });
      if (Buffer.byteLength(value) > MAX_FILE) return;
      this.mine = this.writeFile(this.path, value, same);
      if (this.orphan && this.orphan.path !== this.path) this.unlinkOwned(this.orphan.path, this.orphan.ino);
      this.orphan = undefined;
      this.last = { text, pictures };
    } catch { /* A full or read-only disk must not take the live draft away. */ }
  }
}
