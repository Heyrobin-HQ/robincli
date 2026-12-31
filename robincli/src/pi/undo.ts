/**
 * Where our tools change files, and /undo, which takes back what they changed for the last message. /redo brings it back.
 *
 * A tool that changes files needs one call and nothing else. It names the files, and once they are locked it says what
 * each shall hold. All of them land or none does, and undo knows about it, inside a helper as well:
 *
 *   await files.change(ctx, [path], () => [{ path, after: Buffer.from(text), before: digest(whatTheToolRead) }]);
 *
 * A shell command changes files by itself. `files.around(ctx, command, run)` runs it and notes what it changed (held.ts).
 */
import { existsSync, type Stats, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { onlyReads, projectRoot, real, type Shell, shellOf, within } from "../tools/commands.ts";
import { changedInGit } from "../tools/git.ts";
import { Beginning, below, type Found, gathered, Held, isBuilt, type Missed } from "../tools/held.ts";
import { type Change, Journal, type Owner, type Why, type Write } from "../tools/journal.ts";
import { formatCount, type LineCounts } from "../tools/line-counts.ts";
import { isLink } from "../tools/paths.ts";
import { shut, written } from "../tools/places.ts";
import { Descriptions } from "../tools/pr-body.ts";
import { askGit } from "../tools/repo.ts";
import { ask, chatSignal, during } from "./ask.ts";
import { RestoredDraft } from "./quiet.ts";

const ENTRY = "robin-change";
/** What a command changed and undo has no way back from, so that it says so later. */
const MISSED = "robin-missed";
/** `isBlind`: the look at what it did failed. */
type Unkept = { message: string; missed: Missed[]; isBlind?: true };
/**
 * What /undo or /redo did, as an entry of the chat that the model never sees. `isOver`: the message is gone. `made`: what
 * /undo changed, and `from`: the message it took back, with the last entry of the chat before that. /redo goes
 * by them. `deleted`: whether what came back had been deleted, by itself or beside other changes.
 */
export const UNDONE = "robin-undone";
/** Marks where a forked chat began, so /undo and /redo never reach back into the old chat's journal. */
export const FORK = "robin-fork";
export type Undone = { lines: string[]; isOver: boolean; session?: string; made?: Change[]; from?: { message: string; end: string; isMany: boolean; deleted?: "all" | "some" } };
/** Where the chat ended before /undo. What nobody sees can be gone back to, a message can't. */
const END = "robin-end";
/** Index of the first entry that belongs to this chat after a fork (0 for a chat that was not forked). */
export function forkStart(branch: readonly SessionEntry[], session: string, cutoffId?: string): number {
  const mark = branch.findLastIndex((entry) => entry.type === "custom" && entry.customType === FORK && (entry.data as { session?: string } | undefined)?.session === session);
  if (mark >= 0) return mark + 1;
  if (cutoffId !== undefined) {
    const at = branch.findLastIndex((entry) => entry.id === cutoffId);
    if (at >= 0) return at + 1;
  }
  return 0;
}
/** The last user turn of this chat alone, and its own journal entries. Nothing before a fork counts. */
export function undoableTurn(sessions: Pick<ExtensionContext["sessionManager"], "getBranch" | "getSessionId"> & Partial<Pick<ExtensionContext["sessionManager"], "getHeader">>, cutoffId?: string): { work?: SessionEntry[]; made: Change[]; hasEarlier: boolean } {
  const branch = sessions.getBranch();
  const session = sessions.getSessionId();
  const start = forkStart(branch, session, cutoffId);
  const own = branch.slice(start);
  const at = own.findLastIndex((entry) => entry.type === "message" && entry.message.role === "user");
  if (at < 0) {
    const hasEarlier = branch.slice(0, start).some((entry) => entry.type === "message" && entry.message.role === "user");
    return { made: [], hasEarlier };
  }
  const work = own.slice(at);
  const isForked = Boolean(sessions.getHeader?.()?.parentSession);
  const made = work.flatMap((entry) => {
    if (entry.type !== "custom" || entry.customType !== ENTRY) return [];
    const data = entry.data as Change & { message?: string; session?: string };
    if ((data.message ?? work[0]!.id) !== work[0]!.id) return [];
    if (data.session !== undefined ? data.session !== session : isForked && start === 0) return [];
    return [data as Change];
  });
  return { work, made, hasEarlier: false };
}
/** What /undo did last in this chat, as long as nothing was said since. */
export function lastUndone(branch: SessionEntry[], session?: string): Required<Undone> | undefined {
  const last = branch.findLast((entry) => (entry.type === "custom" ? entry.customType === FORK || (entry.customType === UNDONE && (entry.data as Undone).from) : /^(message|custom_message|compaction|branch_summary)$/.test(entry.type)));
  if (last?.type !== "custom" || last.customType !== UNDONE) return undefined;
  const data = last.data as Required<Undone>;
  return session && data.session && data.session !== session ? undefined : data;
}
/** `call`: the one that started it. `id`: its number, once it is known. */
type Job = { cwd: string; owner: Owner; watch: () => Promise<() => Promise<Found>>; changed: () => Promise<Found>; call?: string; id?: string };
/** Tools whose changes the journal knows, or that change nothing. What any other tool did stays. */
const COVERED = new Set(["read", "grep", "find", "ls", "edit", "write", "apply_patch", "websearch", "webfetch", "helper", "bg_status", "bg_kill"]);
const SHELLS = new Set(["bash", "powershell", "bg_run"]);
const REASONS: Record<Why, string> = {
  changed: "it changed since",
  gone: "its copy is gone or damaged",
  large: "it was too large to keep a copy of",
  locked: "another program has it open or protects it",
  full: "the disk is full",
  link: "Windows makes links only for an administrator",
};
/** Without Git the files of the project are looked through, up to this many. */
const MOST_FILES = 3000;
/** Clocks of a disk are not finer than this. */
const TICK_MS = 100;

const number = (count: number) => count.toLocaleString("en-US");
const list = (names: string[]) => names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${number(names.length - 5)} more` : "");
const short = (cwd: string, path: string) => relative(cwd, path).replaceAll("\\", "/");
const inside = (cwd: string, paths: string[], counts?: ReadonlyMap<string, LineCounts>) => {
  const at = real(cwd);
  return list(paths.map((path) => formatCount(short(at, path), counts?.get(path))));
};
/** A deletion in the original turn is an addition when its file comes back. Group a batch by its common folder. */
const restoredFiles = (cwd: string, paths: string[], counts?: ReadonlyMap<string, LineCounts>) => {
  const at = real(cwd);
  if (paths.length <= 2) return paths.map((path) => {
    const change = counts?.get(path);
    return formatCount(short(at, path), change && { added: change.removed, removed: 0 });
  }).join(", ");
  const common = short(at, paths[0]!).split("/").slice(0, -1);
  for (const path of paths.slice(1)) {
    if (!common.length) break;
    const parts = short(at, path).split("/");
    let i = 0;
    while (i < common.length && i < parts.length - 1 && common[i] === parts[i]) i++;
    common.length = i;
  }
  return `${number(paths.length)} files${common.length ? ` in ${common.join("/")}/` : ""}`;
};
const isGone = (path: string) => !existsSync(path) && !isLink(path);
/** "6,000 files in cache/", "node_modules" or "film.mp4". */
const counted = (cwd: string, { path, count, isMore }: Missed) => {
  const name = short(real(cwd), path);
  return count === undefined ? name : `${isMore ? "more than " : ""}${number(count)} files in ${name ? `${name}/` : "this folder"}`;
};

/** Whether the model ran a command that commits. */
const commits = (entry: SessionEntry) => entry.type === "message" && entry.message.role === "assistant" && entry.message.content.some((part) => part.type === "toolCall" && SHELLS.has(part.name) && /\bgit\b[^\n]*\bcommit\b/.test(String(part.arguments.command)));

export class Files {
  private readonly backgroundShell: Shell;
  readonly descriptions = new Descriptions();
  private readonly journal: Journal;
  private readonly tookBack: (paths: string[]) => void;
  private readonly open: ReadonlySet<string>;
  private readonly restored: RestoredDraft;
  private readonly held = new Held();
  private pi: ExtensionAPI | undefined;
  /** Commands that go on in the background, and what they change until somebody looks. */
  private jobs: Job[] = [];
  /** The numbers of those that have ended and are looked at once more. */
  private readonly over = new Set<string>();
  /** What our own tools are changing right now, which is nothing that a job did. */
  private readonly ours = new Set<string[]>();
  /** The times that folders had before our own tools changed something in them. They tell when a command took a file away there. */
  private readonly times = new Map<string, number[]>();
  /** Files without a copy that the chat has noted. A job in the background writes to the same one again and again. */
  private readonly noted = new Set<string>();
  /** Fallback fork boundary when the disk couldn't take the FORK entry on session_start. */
  private readonly cutoffs = new Map<string, string>();
  /** In-flight change()/around() operations drained before session_shutdown clears pi. */
  private readonly active = new Set<Promise<unknown>>();

  private track<T>(work: Promise<T>): Promise<T> {
    this.active.add(work);
    return work.finally(() => this.active.delete(work));
  }

  /** `tookBack`: hears which files hold their old content again. `open`: the places outside the project or in .git with a yes. */
  constructor(dir: string, tookBack: (paths: string[]) => void, open: ReadonlySet<string>, restored = new RestoredDraft(), backgroundShell: Shell = "bash") {
    this.backgroundShell = backgroundShell;
    this.journal = new Journal(dir);
    this.journal.onWrite = this.descriptions.wrote.bind(this.descriptions);
    this.tookBack = tookBack;
    this.open = open;
    this.restored = restored;
  }

  /** Line counts for up to the first displayed files of `message`, before undo runs. */
  counts(ctx: ExtensionContext, message: string, paths: readonly string[]): Promise<Map<string, LineCounts>> {
    return this.journal.counts({ session: ctx.sessionManager.getSessionId(), message }, paths);
  }

  /** Clears the copies that no /undo needs any more, also where a chat changes nothing. */
  clearOld(): void {
    void this.journal.clearOld().catch(() => undefined);
  }

  /** Whether a command of this chat made this file, so that nobody else would miss it. */
  readonly isOwn = (path: string): Promise<boolean> => this.held.isOwn(path);

  /** Whether a rule of the person's opens a place outside the project (rules.ts). */
  mayWrite: (path: string, cwd: string) => boolean = () => false;

  /** Why a command that is about to run may not. A question to the person can lie between the yes for it and its start (start.ts). */
  refuses: (command: string, shell: Shell) => string | undefined = () => undefined;

  /** The one way our tools change files. See the top of this file. */
  onUnasked?: (id: string) => void;
  /** Only the editor connection needs the text of a change. Called after it lands, with the bytes already in hand. */
  onEdit?: (ctx: ExtensionContext, id: string | undefined, path: string, old: Buffer | null, after: Buffer | null) => void;
  async change(ctx: ExtensionContext, paths: string[], plan: () => Promise<Write[]> | Write[], id?: string): Promise<void> {
    return this.track(this.runChange(ctx, paths, plan, id));
  }

  private async runChange(ctx: ExtensionContext, paths: string[], plan: () => Promise<Write[]> | Write[], id?: string): Promise<void> {
    const reason = paths.map((path) => shut(path, ctx.cwd, this.open, (each) => this.mayWrite(each, ctx.cwd))).find(Boolean);
    if (reason && id && !ctx.hasUI) this.onUnasked?.(id);
    if (reason) throw new Error(reason);
    await this.look();
    const mine = paths.map(real);
    this.ours.add(mine);
    this.keepTimes(mine);
    try {
      const owner = this.owner(ctx);
      const made = await this.journal.change(owner, paths, plan, (path) => this.lost(ctx, `${inside(ctx.cwd, [path])} is too large to keep a copy of, so /undo can't bring it back.`));
      if (made) this.pi?.appendEntry(ENTRY, { ...made, session: owner.session });
      await this.look();
    } finally {
      this.ours.delete(mine);
    }
    void this.held.meet(paths);
  }

  /** Runs a shell command, and notes what it changed so that undo can take it back. Never the reason why a command fails. */
  async around<T>(ctx: ExtensionContext, command: string, run: () => Promise<T>, shell: Shell = "bash"): Promise<T> {
    return this.track(this.runAround(ctx, command, run, shell));
  }

  private async runAround<T>(ctx: ExtensionContext, command: string, run: () => Promise<T>, shell: Shell = "bash"): Promise<T> {
    // A job is looked at once more when its chat may be gone, and that one answers nothing any more.
    const { cwd } = ctx;
    await this.look();
    const reason = this.refuses(command, shell);
    if (reason) throw new Error(reason);
    const beginning = new Beginning();
    // Where the look before fails, the one after it does too, and the person hears of it.
    const changed = await this.held.watch(command, cwd, shell, false, beginning).catch((error: unknown) => () => Promise.reject(error));
    let result: T | undefined;
    try {
      return (result = await run());
    } finally {
      const owner = this.owner(ctx);
      // It took too long and goes on by itself (background.ts).
      const text = (result as { content?: { text?: string }[] } | undefined)?.content?.[0]?.text ?? "";
      const goOn = () => this.held.watch(command, cwd, shell, true, beginning);
      const later = /^Still running after /.test(text) ? await goOn().catch(() => undefined) : undefined;
      await this.note(cwd, owner, changed).then(
        (missed) => {
          const lost = missed.filter(({ kind }) => kind === "lost");
          if (lost.length) this.lost(ctx, `I kept no copy of ${list(lost.map((each) => counted(cwd, each)))}, so /undo can't bring ${lost.length > 1 || lost[0]!.count ? "them" : "it"} back.`);
        },
        () => {
          this.pi?.appendEntry(MISSED, { message: owner.message, missed: [], isBlind: true } satisfies Unkept);
          this.lost(ctx, "I couldn't keep a copy of what this command changed, so /undo can't bring it back.");
        },
      );
      await this.look();
      if (later) {
        const job: Job = { cwd, owner, watch: goOn, changed: later };
        this.jobs.push(job);
        await this.number(job, /\bbg\d+\b/.exec(text)?.[0]);
      }
    }
  }

  /** What it gives back nobody has a copy of. */
  private async note(cwd: string, owner: Owner, changed: () => Promise<Found>): Promise<Missed[]> {
    const { sure, unsure, missed, isBlind } = await changed();
    for (const [files, isUnsure] of [[sure, false], [unsure, true]] as const) {
      try {
        const made = await this.journal.record(owner, files, isUnsure);
        if (made) this.pi?.appendEntry(ENTRY, { ...made, message: owner.message, session: owner.session });
      } catch {
        // The disk is full, or somebody has taken the folder of the copies away.
        for (const kind of ["lost", "new"] as const) missed.push(...gathered(files.flatMap(({ path, before }) => (Boolean(before) === (kind === "lost") ? [path] : [])), projectRoot(cwd), kind));
      }
    }
    const key = ({ path, kind }: Missed) => `${owner.message} ${kind} ${path}`;
    const news = missed.filter((each) => each.count !== undefined || !this.noted.has(key(each)));
    for (const each of news) this.noted.add(key(each));
    if (news.length || isBlind) this.pi?.appendEntry(MISSED, { message: owner.message, missed: news, ...(isBlind ? { isBlind } : {}) } satisfies Unkept);
    return news;
  }

  /** Notes what the commands in the background have changed by now, before something else changes the same files. */
  private look(): Promise<void> {
    // Every command waits for this one. A look that fails must not be the end of them all.
    return (this.looking = this.looking.then(() => this.lookOnce()).catch(() => undefined));
  }
  /** It can have ended before anybody knew its number. */
  private async number(job: Job, id: string | undefined): Promise<void> {
    if (id === undefined) return;
    job.id = id;
    if (this.over.has(id)) await this.look();
  }
  /** A command in the background has ended. Whatever changes from now on is somebody else's work. */
  ended(id: string): Promise<void> {
    this.over.add(id);
    return this.look();
  }
  /** One look after the other, so that no change is noted twice. */
  private looking: Promise<void> = Promise.resolve();
  private async lookOnce(): Promise<void> {
    for (const job of this.jobs) {
      if (job.id !== undefined && this.over.delete(job.id)) this.jobs = this.jobs.filter((each) => each !== job);
      // The next look begins before this one ends. What the job writes in between is in both, and undo takes it back once.
      const next = await job.watch().catch(() => job.changed);
      const byJob = async () => {
        const found = await job.changed();
        const ours = new Set([...this.ours].flat());
        const theirs = (files: Found["sure"]) => (ours.size ? files.filter(({ path }) => !ours.has(real(path))) : files);
        return { ...found, sure: theirs(found.sure), unsure: theirs(found.unsure) };
      };
      await this.note(job.cwd, job.owner, byJob).catch(() => undefined);
      job.changed = next;
    }
  }

  private owner(ctx: ExtensionContext): Owner {
    const message = ctx.sessionManager.getBranch().findLast((entry) => entry.type === "message" && entry.message.role === "user");
    return { session: ctx.sessionManager.getSessionId(), message: message?.id ?? "start" };
  }

  private lost(ctx: ExtensionContext, text: string): void {
    if (ctx.hasUI) ctx.ui.notify(text, "warning");
    else process.stderr.write(`${text}\n`);
  }

  /** What the commands and other programs of a message are called that may have changed files, and when each ran. */
  private othersOf(work: SessionEntry[]): { names: Set<string>; spans: { from: number; to: number }[] } {
    const spans: { from: number; to: number }[] = [];
    const names = new Set<string>();
    const ends = new Map(work.flatMap((entry) => (entry.type === "message" && entry.message.role === "toolResult" ? [[entry.message.toolCallId, entry.message.timestamp] as const] : [])));
    for (const entry of work) {
      if (entry.type !== "message" || entry.message.role !== "assistant") continue;
      for (const part of entry.message.content) {
        if (part.type !== "toolCall" || COVERED.has(part.name)) continue;
        const isShell = SHELLS.has(part.name);
        if (isShell && onlyReads(String(part.arguments.command), shellOf(part.name, this.backgroundShell))) continue;
        names.add(isShell ? "shell commands" : part.name);
        // A command in the background can still be at work.
        spans.push({ from: entry.message.timestamp - TICK_MS, to: part.name === "bg_run" ? Infinity : (ends.get(part.id) ?? Infinity) + TICK_MS });
      }
    }
    return { names, spans };
  }

  /** Our own change gives a folder a new time. */
  private keepTimes(paths: string[]): void {
    for (const folder of new Set(paths.map((path) => dirname(path)))) this.times.set(folder, [...(this.times.get(folder) ?? []), statSync(folder, { throwIfNoEntry: false })?.ctimeMs ?? 0]);
  }
  /** What Git or the disk has as changed while the commands of a message ran, and what lies there now. Undefined where nobody can tell. */
  private async changedBy(cwd: string, work: SessionEntry[], made: Change[]): Promise<Map<string, Stats | undefined> | undefined> {
    const { spans } = this.othersOf(work);
    if (!spans.length) return undefined;
    const root = projectRoot(cwd);
    const isDuring = (time: number) => spans.some(({ from, to }) => time >= from && time <= to);
    const allBelow = async (folder: string) => below(folder, MOST_FILES).then(({ files, isAll }) => (isAll ? files : undefined));
    /** Git names a folder that it doesn't know in one line. That says enough when all of it is new and nothing in it comes back. */
    const inside = async (folder: string) => {
      const isWhole = isBuilt(folder) || (isDuring(statSync(folder, { throwIfNoEntry: false })?.birthtimeMs ?? 0) && !made.some(({ paths }) => paths.some((path) => within(real(folder), path))));
      return (isWhole ? undefined : await allBelow(folder)) ?? [folder];
    };
    const names = await changedInGit(cwd);
    const paths = names ? (await Promise.all(names.map((name) => (name.endsWith("/") ? inside(join(root, name.slice(0, -1))) : [join(root, name)])))).flat() : await allBelow(root);
    return paths && new Map(paths.flatMap((path) => {
      const seen = statSync(path, { throwIfNoEntry: false });
      // The folder of a file that is gone was changed when it went.
      const folder = dirname(path);
      const times = seen ? [seen.ctimeMs] : [statSync(folder, { throwIfNoEntry: false })?.ctimeMs ?? 0, ...(this.times.get(real(folder)) ?? [])];
      return times.some(isDuring) ? [[path, seen] as const] : [];
    }));
  }

  /** What stays as it is, because no copy was kept: what was noted when it went, and what else has changed (`changedBy`). */
  private async unkept(cwd: string, work: SessionEntry[], made: Change[], changed: Map<string, Stats | undefined> | undefined): Promise<string[]> {
    const { names, spans } = this.othersOf(work);
    if (!spans.length) return [];
    // The same folder can lose files to several commands.
    const missed = new Map<string, Missed>();
    let isBlind = false;
    for (const entry of work) {
      if (entry.type !== "custom" || entry.customType !== MISSED || (entry.data as Unkept).message !== work[0]!.id) continue;
      isBlind ||= (entry.data as Unkept).isBlind ?? false;
      for (const each of (entry.data as Unkept).missed) {
        const known = missed.get(`${each.kind} ${each.path}`);
        missed.set(`${each.kind} ${each.path}`, known?.count && each.count ? { ...each, count: known.count + each.count } : each);
      }
    }
    const isThere = (path: string) => statSync(path, { throwIfNoEntry: false });
    const [gone, came]: [Missed[], Missed[]] = [[], []];
    for (const each of missed.values()) {
      if (each.kind === "new") isThere(each.path) && came.push(each);
      // node_modules, which the next command installed again.
      else if (each.kind === "lost" || each.count !== undefined || !isThere(each.path)) gone.push(each);
    }
    const known = new Set(made.flatMap(({ paths }) => paths));
    const isDuring = (time: number) => spans.some(({ from, to }) => time >= from && time <= to);
    const isNamed = (path: string, seen: Stats | undefined) => (seen && isDuring(seen.birthtimeMs) ? came : seen ? gone.filter(({ count }) => count === undefined) : gone).some((each) => within(each.path, path));
    const left = [...(changed ?? [])].filter(([path, seen]) => !known.has(real(path)) && !isNamed(path, seen) && Boolean(isThere(path)) === Boolean(seen)).map(([path]) => path);
    const without = [...gone.map((each) => counted(cwd, each)), ...left.map((path) => short(real(cwd), path))];
    // Undo takes back files. What the message has committed is still in the history.
    const [, seconds, title] = /^(\d+) (.*)/.exec((work.some(commits) && (await askGit(cwd, ["log", "-1", "--format=%ct %s"]))) || "") ?? [];
    // Git counts in whole seconds.
    const isOurs = title !== undefined && spans.some(({ from, to }) => (Number(seconds) + 1) * 1000 > from && Number(seconds) * 1000 <= to);
    return [
      ...(without.length ? [`Left alone, because I kept no copy: ${list(without)}.`] : []),
      ...(came.length ? [`New and still there: ${list(came.map((each) => counted(cwd, each)))}.`] : []),
      ...(isOurs ? [`The commit "${title}" is still there.`] : []),
      // Git is asked without looking into a repository that lies inside, so what changed in one is not among the files.
      ...(changed && !isBlind && !existsSync(join(projectRoot(cwd), ".gitmodules")) && ![...changed.keys()].some((path) => existsSync(join(path, ".git"))) ? [] : [`I can't tell what else ${[...names].join(" and ")} changed.`]),
    ];
  }

  /** Why files stayed as they are. `later`: how it goes on, when that is only for now. */
  private stayed(cwd: string, left: Map<string, Why>, rest: string): { lines: string[]; later?: string } {
    const lines = Object.entries(REASONS).flatMap(([why, reason]) => {
      const paths = [...left].filter(([, found]) => found === why).map(([path]) => path);
      return paths.length ? [`Left alone, because ${reason}: ${inside(cwd, paths)}.`] : [];
    });
    const reasons = new Set(left.values());
    return { lines, ...(reasons.has("locked") || reasons.has("full") ? { later: `${reasons.has("full") ? "Make some room" : "Close what uses it"}, then ${rest}.` } : {}) };
  }

  readonly extension = (pi: ExtensionAPI): void => {
    this.pi = pi;
    // Drain a restore and the journal it belongs to before Pi replaces this
    // session. A question still awaiting a decision cancels before the write.
    let restoring: Promise<void> | undefined;
    const restore = (title: string, work: () => Promise<void>) => {
      restoring ??= during(title, work).finally(() => { restoring = undefined; });
      return restoring;
    };
    pi.on("session_shutdown", async () => {
      await restoring;
      if (this.active.size) await Promise.allSettled([...this.active]);
      await this.looking;
      if (this.pi === pi) this.pi = undefined;
    });
    // Looks into one folder of our own, which is empty unless a window crashed in the middle of a change.
    pi.on("session_start", () => void this.journal.recover().catch(() => undefined));
    pi.on("session_start", () => void ((this.jobs = []), this.over.clear(), this.times.clear(), this.restored.clear()));
    pi.on("session_start", (_event, ctx) => {
      this.held.forget();
      this.noted.clear();
      this.descriptions.begin(ctx.sessionManager.getSessionId());
    });
    // A forked chat keeps the old chat's history, but the old chat's undo journal stays with the old chat.
    pi.on("session_start", (_event, ctx) => {
      if (!ctx.sessionManager.getHeader?.()?.parentSession) return;
      const session = ctx.sessionManager.getSessionId();
      const branch = ctx.sessionManager.getBranch();
      if (!branch.length || branch.some((entry) => entry.type === "custom" && entry.customType === FORK && (entry.data as { session?: string } | undefined)?.session === session)) return;
      try {
        pi.appendEntry(FORK, { session });
      } catch {
        this.cutoffs.set(session, branch.at(-1)!.id);
      }
    });
    // A job is only started by its tool, and what it writes comes later.
    pi.on("tool_call", async (event, ctx) => {
      if (event.toolName !== "bg_run") return;
      const { command, cwd } = event.input as { command?: string; cwd?: string };
      const at = resolve(ctx.cwd, cwd ?? ".");
      const beginning = new Beginning();
      const watch = () => this.held.watch(String(command), at, this.backgroundShell, true, beginning);
      try {
        this.jobs.push({ cwd: at, owner: this.owner(ctx), changed: await watch(), watch, call: event.toolCallId });
      } catch {
        // Undo then names what Git sees.
      }
    });
    pi.on("agent_settled", () => this.look());
    pi.on("tool_result", async (event, ctx) => {
      const job = event.toolName === "bg_run" ? this.jobs.find(({ call }) => call === event.toolCallId) : undefined;
      if (job && event.isError) this.jobs = this.jobs.filter((each) => each !== job);
      else if (job) await this.number(job, (event.details as { id?: string } | undefined)?.id);
      if (event.toolName === "read" && !event.isError) void this.held.meet([written(String(event.input.path), ctx.cwd)]);
    });
    pi.registerCommand("undo", {
      description: "Undo the last message's changes",
      handler: (_args, ctx) => restore("Taking it back", async () => {
        const chat = chatSignal(ctx);
        await ctx.waitForIdle();
        await this.look();
        if (chat?.aborted) return;
        const session = ctx.sessionManager.getSessionId();
        const { work, made, hasEarlier } = undoableTurn(ctx.sessionManager, this.cutoffs.get(session));
        if (!work) return ctx.ui.notify(hasEarlier ? "There is nothing in this chat to undo." : "There is no message to undo.");
        try {
          // Undo gives every folder it writes in a new time, so this comes first.
          const changed = await this.changedBy(ctx.cwd, work, made);
          const paths = made.flatMap(({ paths }) => paths);
          this.keepTimes(paths);
          const gone = new Set(paths.filter(isGone));
          const unique = [...new Set(paths)];
          const keptPaths = unique.filter((path) => !gone.has(path));
          const gonePaths = unique.filter((path) => gone.has(path));
          const endsOf = (items: string[]) => (items.length <= 20 ? items : [...items.slice(0, 10), ...items.slice(-10)]);
          // Only displayed files need line counts, so large batch deletes stay fast.
          const counted = [...new Set([...endsOf(keptPaths), ...endsOf(gonePaths)])];
          const owner = { session: ctx.sessionManager.getSessionId(), message: work[0]!.id };
          const rowCounts = await this.journal.counts(owner, counted);
          if (chat?.aborted) return;
          const { back, left, made: ours } = await this.journal.undo(owner, made, async (paths) => {
            const title = `Shall I take back the changes to ${inside(ctx.cwd, paths)} too? ${paths.length > 1 ? "They were" : "It was"} changed while a command ran, and it could have been you.`;
            const answer = await ask(ctx, { title, choices: [{ id: "no", label: paths.length > 1 ? "Leave them" : "Leave it" }, { id: "yes", label: paths.length > 1 ? "Take them back" : "Take it back" }] });
            chat?.throwIfAborted();
            return answer === "yes";
          });
          this.tookBack(back);
          const { lines, later } = this.stayed(ctx.cwd, left, "/undo takes back the rest");
          lines.push(...(await this.unkept(ctx.cwd, work, made, changed)));
          // Only where nothing but our own tools was at work it is known that no file changed.
          const nothing = !lines.length && !this.othersOf(work).spans.length;
          const [deleted, others] = [back.filter((path) => gone.has(path)), back.filter((path) => !gone.has(path))];
          const files = [others.length ? `Took back ${inside(ctx.cwd, others, rowCounts)}.` : "", deleted.length ? `Brought back ${restoredFiles(ctx.cwd, deleted, rowCounts)}.` : ""].filter(Boolean).join(" ");
          // With something locked and nothing else to take back, the message stays, and nothing is said to be taken back.
          if (files || !later) lines.unshift(files || `Took back the message.${nothing ? " No file needed restoring." : ""}`);
          const before = work.flatMap((entry) => (entry.type === "custom" && entry.customType === UNDONE ? [entry.data as Undone] : []));
          // The first half of it, when something was locked.
          const all = [...before.flatMap(({ isOver, made }) => (isOver ? [] : (made ?? []))), ...ours];
          if (!later) pi.appendEntry(END, {});
          const end = ctx.sessionManager.getLeafId()!;
          // The message stays, so the same command goes on with what is locked now.
          if (later) lines.push(later);
          else {
            const box = ctx.mode === "tui" ? ctx.ui.getEditorText() : "";
            const wasRestored = ctx.mode === "tui" && this.restored.isUntouched(box);
            if (wasRestored) ctx.ui.setEditorText("");
            this.restored.clear();
            await ctx.navigateTree(work[0]!.id, { summarize: false });
            if (ctx.mode === "tui" && (wasRestored || !box.trim())) this.restored.keep(ctx.ui.getEditorText());
          }
          if (ctx.mode !== "tui") ctx.ui.notify(lines.join("\n"), left.size ? "warning" : "info");
          // What was said about messages after this one left the chat with them.
          for (const each of before) if (each.isOver) pi.appendEntry(UNDONE, each);
          pi.appendEntry(UNDONE, { lines, isOver: !later, session, made: all, ...(later ? {} : { from: { message: work[0]!.id, end, isMany: back.length > 1, ...(deleted.length ? { deleted: others.length ? "some" : "all" } : {}) } }) } satisfies Undone);
        } catch (error) {
          // The message stays, so the same command goes on where this one stopped.
          if (chat?.aborted) return;
          ctx.ui.notify(`Undo stopped. ${error instanceof Error ? error.message : String(error)}`, "warning");
        }
      }),
    });
    pi.registerCommand("redo", {
      description: "Bring back what /undo took away",
      handler: (_args, ctx) => restore("Bringing it back", async () => {
        const chat = chatSignal(ctx);
        await ctx.waitForIdle();
        await this.look();
        if (chat?.aborted) return;
        const last = lastUndone(ctx.sessionManager.getBranch(), ctx.sessionManager.getSessionId());
        if (!last) return ctx.ui.notify("There is nothing to bring back.");
        try {
          this.keepTimes(last.made.flatMap(({ paths }) => paths));
          const { back, left } = await this.journal.redo({ session: ctx.sessionManager.getSessionId(), message: last.from.message }, last.made);
          this.tookBack(back);
          const { lines, later } = this.stayed(ctx.cwd, left, "/redo brings back the rest");
          const [deleted, others] = [back.filter(isGone), back.filter((path) => !isGone(path))];
          const files = [others.length ? `Brought back ${inside(ctx.cwd, others)}.` : "", deleted.length ? `Deleted ${restoredFiles(ctx.cwd, deleted)} again.` : ""].filter(Boolean).join(" ");
          if (files) lines.unshift(files);
          if (later) lines.push(later);
          else {
            await ctx.navigateTree(last.from.end, { summarize: false });
            if (ctx.mode === "tui" && this.restored.isUntouched(ctx.ui.getEditorText())) ctx.ui.setEditorText("");
            this.restored.clear();
          }
          if (ctx.mode !== "tui") ctx.ui.notify(lines.join("\n") || "Brought back the message.", left.size ? "warning" : "info");
          // Where only the message came back, everybody sees that.
          if (lines.length) pi.appendEntry(UNDONE, { lines, isOver: false } satisfies Undone);
        } catch (error) {
          // What is back already is no work for the next time.
          if (chat?.aborted) return;
          ctx.ui.notify(`Redo stopped. ${error instanceof Error ? error.message : String(error)}`, "warning");
        }
      }),
    });
  };
}
