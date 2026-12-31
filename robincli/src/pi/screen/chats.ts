/** Past chats (/resume), going on from an earlier message (/fork), stopping a running answer, and the quit line. */
import { basename, join, relative } from "node:path";
import { type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext, type SessionEntry, type SessionInfo, SessionManager } from "@earendil-works/pi-coding-agent";
import { type Component, CURSOR_MARKER, decodePrintableKey, type Focusable, matchesKey, renderFakeCursor, type TUI, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import { CALLED } from "../../called.ts";
import { lastHere, shortSessionId, startedIn } from "../../last.ts";
import { fromHome, look as lookPath, memo, real, within } from "../../tools/paths.ts";
import { askGit, leadsAway } from "../../tools/repo.ts";
import { visible } from "../../tools/safety.ts";
import { trusted } from "../../tools/trust.ts";
import { claim, copy, dayGroup, deleteChatFile, formatHour, isHeld, parseWorktrees, release, sayCopied, storedChat, type Worktree } from "../chats.ts";
import type { WireOpenRequest } from "../beside-protocol.ts";
import type { OpenChat } from "./open-chats.ts";
import type { Look } from "./look.ts";
import { cover, matching, pick } from "./picker.ts";
import { INDENT, listEdge, listRow, sheet, sheetWidth } from "./sheet.ts";
import { asSaid, ends, fit, fitEnd, oneLine, plain } from "./text.ts";

const MOST_ROWS = 14;
const LEAST_ROWS = 3;
const AWAY = "Opening this folder would connect you to another computer. If you know who made the folder, start me with --trust.";

type Scope = "here" | "all";
type Status = { kind: "open" } | { kind: "deleted" } | { kind: "error"; text: string };
type ChatEntry = {
  info?: SessionInfo;
  open?: OpenChat;
  path: string;
  cwd: string;
  label: string;
  tag: string;
  hour: string;
  day: string;
  modified: number;
  also: string;
  current: boolean;
};
type Row = { kind: "day"; label: string } | { kind: "chat"; chat: ChatEntry };
type PickResult = { kind: "pick"; chat: ChatEntry; mutated: boolean } | { kind: "cancel"; mutated: boolean };

/** A finished answer may have left a command or helper at work in this chat. */
export async function confirmStop(ctx: ExtensionContext, look: Look, allowBeside = true): Promise<"beside" | "replace" | undefined> {
  if (ctx.isIdle() && !look.hasRunningJobs() && !look.runsShell()) return "replace";
  const choices = allowBeside
    ? [
        { id: "beside", label: "Let it work on" },
        { id: "replace", label: "Stop and switch" },
        { id: "no", label: "Stay here" },
      ]
    : [
        { id: "no", label: "Go on working" },
        { id: "replace", label: "Stop and switch" },
      ];
  const answer = await look.ask({ title: "I'm still working. Shall I stop?", choices, holds: true });
  return answer === "beside" || answer === "replace" ? answer : undefined;
}

/** Extracts the plain text of a user message entry. */
export function userMessageText(content: string | readonly { type: string; text?: string }[]): string {
  return typeof content === "string" ? content : content.filter((part) => part.type === "text").map((part) => part.text ?? "").join("");
}

/** First user message on a branch, for naming an unnamed chat on exit. */
function firstUserMessage(branch: readonly SessionEntry[]): string {
  const first = branch.find((entry) => entry.type === "message" && entry.message.role === "user");
  return first?.type === "message" && first.message.role === "user" ? userMessageText(first.message.content) : "";
}

/** Line printed on quit: `robin -c` for the newest chat, or `<name>  robin -s <id>` for an older one. */
export function formatQuitLine(sessions: Pick<ExtensionContext["sessionManager"], "getCwd" | "getSessionFile" | "getSessionId" | "getSessionName" | "getBranch">, home: string, told: (text: string) => string, shellDir = startedIn): string {
  const cwd = sessions.getCwd();
  const file = sessions.getSessionFile();
  const newest = lastHere(home, cwd);
  const isNewest = file !== undefined && newest !== undefined && real(newest) === real(file);
  if (isNewest) {
    if (real(cwd) !== real(shellDir)) return `Run ${CALLED} -c in ${visible(oneLine(cwd))} to go on with this chat.`;
    return `${CALLED} -c goes on with this chat.`;
  }
  const shortId = visible(oneLine(shortSessionId(home, sessions.getSessionId())));
  const raw = sessions.getSessionName() ?? firstUserMessage(sessions.getBranch());
  const title = raw ? fit(visible(oneLine(told(asSaid(raw)))), 60) : "";
  return `${title ? `${title}  ` : ""}${CALLED} -s ${shortId}`;
}

/** Worktrees of the Git repository around `cwd`, read safely through `askGit`. */
async function worktreesOf(cwd: string): Promise<Worktree[]> {
  const out = await askGit(cwd, ["worktree", "list", "--porcelain", "-z"], 1500);
  return out ? parseWorktrees(out) : [];
}

/** Flattens sorted chats into day headers and selectable chat rows. */
export function groupChatsByDay(chats: readonly ChatEntry[]): Row[] {
  const rows: Row[] = [];
  let currentDay = "";
  for (const chat of chats) {
    if (chat.day !== currentDay) {
      currentDay = chat.day;
      rows.push({ kind: "day", label: currentDay });
    }
    rows.push({ kind: "chat", chat });
  }
  return rows;
}

/** Grapheme segments, so cursor movement and backspace never split an emoji or wide letter. */
const graphemes = (text: string): string[] => Array.from(new Intl.Segmenter().segment(text), ({ segment }) => segment);

/** Renders an editable single-line field with cursor inside `room` columns. */
function drawEditField(text: string, cursor: number, focused: boolean, room: number, fg: (s: string) => string): string {
  const letters = graphemes(text);
  const at = Math.max(0, Math.min(cursor, letters.length));
  let left = letters.slice(0, at).join("");
  const under = letters[at] ?? " ";
  let right = letters.slice(at + 1).join("");
  const cursorWidth = Math.max(1, visibleWidth(under));
  const maxLeft = Math.max(0, room - cursorWidth);
  if (visibleWidth(left) > maxLeft) left = fitEnd(left, maxLeft);
  const rest = Math.max(0, room - visibleWidth(left) - cursorWidth);
  if (visibleWidth(right) > rest) right = fit(right, rest);
  const mark = (focused ? CURSOR_MARKER : "") + renderFakeCursor(fg(under));
  return fg(left) + mark + fg(right);
}

/** Deletes the last word before `cursor`, returning the new text and cursor index. */
function deleteWordBefore(text: string, cursor: number): { text: string; cursor: number } {
  const letters = graphemes(text);
  let at = Math.max(0, Math.min(cursor, letters.length));
  while (at > 0 && /\s/.test(letters[at - 1]!)) at--;
  while (at > 0 && !/\s/.test(letters[at - 1]!)) at--;
  return { text: [...letters.slice(0, at), ...letters.slice(cursor)].join(""), cursor: at };
}

/** One key hint in the footer: key in full ink, words muted. */
const keyHint = (look: Look, key: string, words: string): string => look.paint.fg("ink", key, "page") + look.paint.fg("muted", words, "page");

/** Picks the first footer variant that fits `inner` columns. */
function fitFooter(candidates: readonly string[], inner: number): string {
  return candidates.find((line) => visibleWidth(plain(line)) <= inner) ?? fit(candidates.at(-1) ?? "", inner);
}

type ResumeActions = {
  openBeside?: (request: WireOpenRequest) => Promise<boolean>;
  pi: ExtensionAPI;
  ctx: ExtensionCommandContext;
  look: Look;
  home: string;
  wanted: string;
  onNamed(ctx: ExtensionContext): void;
  onRefreshLast(): void;
  hideTyped(text: string): string;
};

/** Opens the searchable, day-grouped Past Chats sheet (`/resume`, `robin -r`). */
export async function openResume(actions: ResumeActions): Promise<void> {
  const { pi, ctx, look, home, wanted, onNamed, onRefreshLast, hideTyped } = actions;
  const here = ctx.sessionManager.getSessionFile();
  const hereReal = real(ctx.cwd);
  const realOf = memo(real);
  const pendingDeletes: string[] = [];
  const pendingSet = new Set<string>();
  const controllers: AbortController[] = [];

  let result: PickResult = { kind: "cancel", mutated: false };
  try {
    result = await cover<PickResult>(ctx.ui, look, (tui, keys, done) => {
      const sheetPart = new PastChatsSheet({
        tui,
        keys,
        look,
        cwd: ctx.cwd,
        here,
        hereReal,
        realOf,
        wanted,
        pendingDeletes,
        pendingSet,
        controllers,
        renameChat: (path, nextName) => {
          const stored = hideTyped(nextName);
          const open = look.openChats().find((chat) => (chat.path ? realOf(chat.path) === realOf(path) : chat.id === path));
          if (open) {
            open.rename(nextName);
          } else if (here && realOf(path) === realOf(here)) {
            pi.setSessionName(stored);
            onNamed(ctx);
          } else {
            if (!storedChat(home, path) || !claim(path)) throw new Error("Chat unavailable");
            try {
              SessionManager.open(path).appendSessionInfo(stored);
            } finally {
              release(path);
            }
          }
          onRefreshLast();
          return stored;
        },
        done,
      });
      look.sheetFooter = (width) => sheetPart.footer(width);
      return sheetPart;
    });
  } finally {
    for (const controller of controllers) controller.abort();
    look.sheetFooter = undefined;
    let deletedAny = false;
    for (const path of pendingDeletes) {
      if (deleteChatFile(home, path, here) === "deleted") deletedAny = true;
    }
    if (deletedAny || result.mutated) onRefreshLast();
    look.refresh();
  }

  if (result.kind === "cancel") {
    // It was a sentence that begins with `/resume`, when nothing was changed in the list.
    if (!result.mutated && /\s/.test(wanted)) ctx.ui.setEditorText(`/resume ${wanted}`);
    return;
  }

  const { chat } = result;
  if (chat.open) return chat.open.show();
  if (here && realOf(chat.path) === realOf(here)) return;
  if (!storedChat(home, chat.path)) return look.hint("That chat is gone.");
  const next = await confirmStop(ctx, look);
  if (!next) return;

  const chatCwd = chat.cwd;
  const isOther = Boolean(chatCwd && realOf(chatCwd) !== hereReal);
  const open = async (cwd: string, inCopy = false) => {
    if (next === "beside" && actions.openBeside) {
      if (!storedChat(home, chat.path)) return look.hint("That chat is gone.");
      if (!(await actions.openBeside({ kind: "resume", cwd, file: chat.path, ...(inCopy ? { inCopy: true } : {}), ...(look.mode === "plan" ? { plan: true } : {}) }))) {
        look.hint("I couldn't open that chat.");
      }
      return;
    }
    const previous = process.cwd();
    let held = false;
    let opened = false;
    try {
      if (!storedChat(home, chat.path)) return look.hint("That chat is gone.");
      held = !inCopy && claim(chat.path);
      const target = held ? chat.path : SessionManager.forkFrom(chat.path, cwd).getSessionFile();
      if (!target) return look.hint("I couldn't copy that chat.");
      if (!held && !inCopy) copy(target);
      if (cwd !== previous) process.chdir(cwd);
      opened = !(await ctx.switchSession(target)).cancelled;
    } catch {
      look.hint("I couldn't open that chat.");
    } finally {
      if (!opened) {
        if (held) release(chat.path);
        sayCopied();
        if (process.cwd() !== previous) process.chdir(previous);
      }
    }
  };
  if (!isOther) return open(ctx.cwd);

  const where = visible(fromHome(chatCwd));
  const exists = Boolean(lookPath(chatCwd)?.isDirectory());
  if (!exists) {
    const answer = await look.ask({
      title: `${where} is no longer there. Shall I go on here, in a copy?`,
      choices: [
        { id: "no", label: "Don't" },
        { id: "copy", label: "Here, in a copy" },
      ],
      holds: true,
    });
    if (answer === "copy") await open(ctx.cwd, true);
    return;
  }

  const answer = await look.ask({
    title: `This chat belongs to ${where}. Where shall I go on?`,
    choices: [
      { id: "there", label: `In ${where}` },
      { id: "copy", label: "Here, in a copy" },
    ],
    holds: true,
  });
  if (answer === "copy") return open(ctx.cwd, true);
  if (answer !== "there") return;
  if (!trusted(chatCwd) && (await leadsAway(chatCwd))) {
    look.say(AWAY, "careful");
    return;
  }
  await open(chatCwd);
}

type SheetDeps = {
  tui: TUI;
  keys: { matches(data: string, id: never): boolean };
  look: Look;
  cwd: string;
  here: string | undefined;
  hereReal: string;
  realOf: (path: string) => string;
  wanted: string;
  pendingDeletes: string[];
  pendingSet: Set<string>;
  controllers: AbortController[];
  renameChat: (path: string, nextName: string) => string;
  done: (result: PickResult) => void;
};

class PastChatsSheet implements Component, Focusable {
  focused = false;
  private readonly deps: SheetDeps;
  private scope: Scope = "here";
  private query: string;
  private status: Status | undefined;
  private renaming: { path: string; text: string; cursor: number } | undefined;
  private mutated = false;

  /** Loaded sessions by source. `hereByPath` holds this folder plus sibling git worktrees. */
  private readonly hereByPath = new Map<string, SessionInfo>();
  private allSessions: SessionInfo[] | undefined;
  private readonly branchByPath = new Map<string, string>();
  private readonly renamedNames = new Map<string, string>();
  private readonly entryCache = new Map<string, ChatEntry>();

  private hereLoading = true;
  private allLoading = false;
  private readonly now = new Date();

  private rows: Row[] = [];
  private selectedRow = -1;
  private selectedPath: string | undefined;
  private selectionTouched = false;
  private first = 0;
  private visible = 1;
  private listTop = 0;
  private readonly heightFloor = { here: 0, all: 0 };

  constructor(deps: SheetDeps) {
    this.deps = deps;
    this.query = deps.wanted;
    this.startHereLoad();
  }

  private startHereLoad(): void {
    const { cwd, hereReal, realOf, controllers, tui } = this.deps;
    const ctrl = new AbortController();
    controllers.push(ctrl);

    const ingest = (sessions: readonly SessionInfo[], filter: (info: SessionInfo) => boolean, branch?: string) => {
      let changed = false;
      for (const info of sessions) {
        if (info.messageCount <= 0 || !filter(info)) continue;
        if (branch !== undefined) this.branchByPath.set(info.path, branch);
        const before = this.hereByPath.get(info.path);
        if (!before || before.modified.getTime() !== info.modified.getTime() || before.name !== info.name) {
          this.hereByPath.set(info.path, info);
          this.entryCache.delete(`here\0${info.path}`);
          changed = true;
        }
      }
      if (changed) {
        this.rebuild();
        tui.requestRender();
      }
    };

    const ownLoad = SessionManager.list(
      cwd,
      undefined,
      (_loaded, _total, partial) => {
        if (partial && !ctrl.signal.aborted) ingest(partial, (info) => Boolean(info.cwd) && realOf(info.cwd) === hereReal);
      },
      ctrl.signal,
    )
      .then((sessions) => {
        if (!ctrl.signal.aborted) ingest(sessions, (info) => Boolean(info.cwd) && realOf(info.cwd) === hereReal);
      })
      .catch(() => undefined);

    const wtLoad = worktreesOf(cwd)
      .then(async (worktrees) => {
        if (ctrl.signal.aborted || worktrees.length < 2) return;
        const mine = worktrees.find((wt) => within(wt.root, hereReal));
        const sub = mine ? relative(mine.root, hereReal) : "";
        const others = worktrees.filter((wt) => wt.root !== mine?.root);
        await Promise.all(
          others.flatMap((wt) => {
            const dirs = [...new Set([wt.root, ...(sub ? [join(wt.root, sub)] : [])])];
            return dirs.map((dir) =>
              SessionManager.list(
                dir,
                undefined,
                (_loaded, _total, partial) => {
                  if (partial && !ctrl.signal.aborted) ingest(partial, (info) => Boolean(info.cwd) && within(wt.root, realOf(info.cwd)), wt.branch);
                },
                ctrl.signal,
              )
                .then((sessions) => {
                  if (!ctrl.signal.aborted) ingest(sessions, (info) => Boolean(info.cwd) && within(wt.root, realOf(info.cwd)), wt.branch);
                })
                .catch(() => undefined),
            );
          }),
        );
      })
      .catch(() => undefined);

    void Promise.all([ownLoad, wtLoad]).finally(() => {
      if (ctrl.signal.aborted) return;
      this.hereLoading = false;
      this.rebuild();
      tui.requestRender();
    });
  }

  private startAllLoad(): void {
    if (this.allLoading || this.allSessions !== undefined) return;
    this.allLoading = true;
    // Seed with what we already know so switching to everywhere never flashes empty.
    this.allSessions = [...this.hereByPath.values()].sort((a, b) => b.modified.getTime() - a.modified.getTime());
    const ctrl = new AbortController();
    this.deps.controllers.push(ctrl);

    void SessionManager.listAll((_loaded, _total, partial) => {
      if (!partial || ctrl.signal.aborted) return;
      this.allSessions = partial.filter((info) => info.messageCount > 0);
      this.rebuild();
      this.deps.tui.requestRender();
    }, ctrl.signal)
      .then((sessions) => {
        if (ctrl.signal.aborted) return;
        this.allSessions = sessions.filter((info) => info.messageCount > 0);
      })
      .catch(() => undefined)
      .finally(() => {
        if (ctrl.signal.aborted) return;
        this.allLoading = false;
        this.rebuild();
        this.deps.tui.requestRender();
      });
  }

  private entryOf(info: SessionInfo, scope: Scope): ChatEntry {
    const key = `${scope}\0${info.path}`;
    const cached = this.entryCache.get(key);
    if (cached) return cached;
    const { look, here, realOf } = this.deps;
    const name = this.renamedNames.get(info.path) ?? info.name;
    const label = visible(oneLine(look.told(name ?? asSaid(info.firstMessage), "")));
    const folder = info.cwd ? visible(oneLine(basename(info.cwd) || info.cwd)) : "";
    const tag = scope === "all" ? folder : (this.branchByPath.get(info.path) ?? "");
    const modified = info.modified.getTime();
    const entry: ChatEntry = {
      info,
      path: info.path,
      cwd: info.cwd,
      label,
      tag,
      hour: formatHour(info.modified),
      day: dayGroup(info.modified, this.now),
      modified,
      also: `${info.allMessagesText} ${tag}`.toLowerCase(),
      current: here !== undefined && realOf(info.path) === realOf(here),
    };
    this.entryCache.set(key, entry);
    return entry;
  }

  private rebuild(): void {
    const source = this.scope === "here" ? [...this.hereByPath.values()].sort((a, b) => b.modified.getTime() - a.modified.getTime()) : (this.allSessions ?? []);
    const open = this.deps.look.openChats();
    const { realOf } = this.deps;
    const paths = new Set(open.flatMap((chat) => (chat.path ? [realOf(chat.path)] : [])));
    const entries = source.filter(({ path }) => !paths.has(realOf(path))).map((info) => this.entryOf(info, this.scope));
    entries.unshift(...open.map((chat): ChatEntry => ({
      path: chat.path ?? chat.id, cwd: chat.cwd, label: chat.name, current: chat.state === "here", open: chat,
      tag: this.scope === "all" && chat.cwd ? visible(oneLine(basename(chat.cwd) || chat.cwd)) : "", hour: "", day: "Open", modified: 0, also: chat.cwd.toLowerCase(),
    })));
    const query = this.query.trim().toLowerCase();
    const matched = query ? matching(entries.map((entry) => ({ value: entry, label: entry.label, also: entry.also })), query).map(({ value }) => value) : entries;
    if (query.includes(" ")) {
      // A fork shares an opening with its parent. Prefer the complete phrase to separate words scattered through a chat.
      const rank = (entry: ChatEntry) => entry.label.toLowerCase().includes(query) ? 0 : entry.also.includes(query) ? 1 : 2;
      matched.sort((a, b) => rank(a) - rank(b));
    }
    if (open.length && query) matched.sort((a, b) => Number(!!b.open) - Number(!!a.open));
    this.rows = groupChatsByDay(matched);
    if (!this.query.trim()) this.heightFloor[this.scope] = Math.max(this.heightFloor[this.scope], Math.min(MOST_ROWS, this.rows.length));

    const firstChat = this.rows.findIndex((row) => row.kind === "chat");
    if (firstChat < 0) {
      this.selectedRow = -1;
      return;
    }
    if (this.selectionTouched && this.selectedPath) {
      const kept = this.rows.findIndex((row) => row.kind === "chat" && row.chat.path === this.selectedPath);
      if (kept >= 0) {
        this.selectedRow = kept;
        return;
      }
    }
    if (!this.selectionTouched && !this.query.trim()) {
      const current = this.rows.findIndex((row) => row.kind === "chat" && row.chat.current);
      this.selectedRow = current >= 0 ? current : firstChat;
    } else {
      this.selectedRow = firstChat;
    }
    const chosen = this.rows[this.selectedRow];
    this.selectedPath = chosen?.kind === "chat" ? chosen.chat.path : undefined;
  }

  private selectedChat(): ChatEntry | undefined {
    const row = this.rows[this.selectedRow];
    return row?.kind === "chat" ? row.chat : undefined;
  }

  private isLoading(): boolean {
    return this.scope === "here" ? this.hereLoading : this.allLoading;
  }

  invalidate(): void {}

  footer(inner: number): string | string[] {
    const { look, pendingSet } = this.deps;
    const { paint } = look;
    const close = keyHint(look, "esc", " close");
    const tab = keyHint(look, "tab", this.scope === "here" ? " everywhere" : " this folder");
    const first = `${tab}   ${keyHint(look, "ctrl+r", " rename")}`;
    const second = `${keyHint(look, "ctrl+d", " delete")}   ${close}`;
    const two = visibleWidth(first) + 3 + visibleWidth(second) > inner && Math.max(visibleWidth(first), visibleWidth(second)) <= inner;
    // Keep the box and the list at the same height during a rename, deletion or undo.
    const note = (words: string) => two ? [fit(words, inner), ""] : fit(words, inner);
    if (this.renaming) {
      const cancel = keyHint(look, "esc", " cancel");
      return note(fitFooter([`${keyHint(look, "enter", " keep")}   ${cancel}`, cancel], inner));
    }
    if (this.status?.kind === "open") return note(paint.fg("ink", "This chat is open.", "page"));
    if (this.status?.kind === "error") return note(paint.fg("careful", this.status.text, "page"));
    const chat = this.selectedChat();
    if (this.status?.kind === "deleted" || (chat && pendingSet.has(chat.path))) return note(keyHint(look, "ctrl+z", " brings it back"));
    if (two) return [first, second];
    return fitFooter([`${first}   ${second}`, `${tab}   ${close}`, close], inner);
  }

  render(room: number): string[] {
    const { look, cwd, pendingSet } = this.deps;
    const { paint } = look;
    const width = Math.min(room, sheetWidth(look));
    const inner = width - INDENT * 2;
    const maxRows = Math.max(LEAST_ROWS, look.dock().row - look.topRows - 7);
    const targetRows = Math.max(this.rows.length, this.heightFloor[this.scope], 1);
    this.visible = Math.max(1, Math.min(targetRows, MOST_ROWS, maxRows));

    this.keepInView();

    const scopeLabel = this.scope === "here" ? visible(oneLine(basename(cwd) || cwd)) : "everywhere";
    const below = Math.max(0, this.rows.length - this.first - this.visible);
    const more = below > 0 ? `↓ ${below} more` : this.first > 0 ? `↑ ${this.first} more` : "";
    const placeholder = "Search past chats";
    const cursor = (letter: string) => (this.focused && !this.renaming ? CURSOR_MARKER : "") + renderFakeCursor(letter);
    const rightFull = [scopeLabel, more].filter(Boolean).join("  ");
    const minLeft = this.query ? Math.min(visibleWidth(this.query) + 1, Math.max(8, inner - visibleWidth(scopeLabel) - 2)) : Math.min(placeholder.length, Math.max(10, inner - visibleWidth(scopeLabel) - 2));
    const right = visibleWidth(rightFull) + minLeft + 2 <= inner ? rightFull : visibleWidth(scopeLabel) + minLeft + 2 <= inner ? scopeLabel : visibleWidth(more) + minLeft + 2 <= inner ? more : "";
    const fieldRoom = Math.max(4, inner - (right ? visibleWidth(right) + 2 : 0));
    const shownPlaceholder = fit(placeholder, fieldRoom);
    const field = this.query
      ? paint.fg("ink", fitEnd(this.query, Math.max(1, fieldRoom - 1)), "sheet") + (this.renaming ? "" : cursor(" "))
      : (this.renaming ? paint.fg("muted", shownPlaceholder, "sheet") : cursor(paint.fg("muted", shownPlaceholder.slice(0, 1), "sheet")) + paint.fg("muted", shownPlaceholder.slice(1), "sheet"));
    const head = ["", `  ${ends(field, paint.fg("muted", right, "sheet"), inner)}`, ""];
    this.listTop = head.length + listEdge(look);

    const isMarked = this.rows.some((row) => row.kind === "chat" && row.chat.current);
    const list = this.rows.slice(this.first, this.first + this.visible).map((row, index) => {
      if (row.kind === "day") return `  ${paint.fg("muted", fit(row.label, inner), "sheet")}`;
      const { chat } = row;
      const chosen = this.first + index === this.selectedRow;
      const on = chosen ? "button" : "sheet";
      if (this.renaming && this.renaming.path === chat.path) {
        const edited = drawEditField(this.renaming.text, this.renaming.cursor, this.focused, inner, (text) => paint.fg("ink", text, "button"));
        return listRow(paint, edited, true, width);
      }
      if (pendingSet.has(chat.path)) {
        return listRow(paint, paint.fg("muted", "Deleted", on), chosen, width);
      }
      const words = chosen ? "ink" : "soft";
      const maxTag = Math.min(18, Math.max(8, Math.floor(inner / 3)));
      const rawTag = chat.tag ? fit(chat.tag, maxTag) : "";
      const tag = rawTag && inner - visibleWidth(rawTag) - chat.hour.length - (isMarked ? 6 : 4) >= 12 ? rawTag : "";
      const meta = [tag, chat.hour].filter(Boolean).join("  ");
      const mark = chat.current ? "✓" : isMarked ? " " : "";
      const tail = [meta && paint.fg("muted", meta, on), mark && paint.fg(chat.current ? "good" : "muted", mark, on)].filter(Boolean).join("  ");
      const labelRoom = Math.max(4, inner - (tail ? visibleWidth(tail) + 2 : 0));
      return listRow(paint, ends(paint.fg(words, fit(chat.label, labelRoom), on), tail, inner), chosen, width);
    });

    if (this.rows.length === 0 && !this.isLoading()) {
      const empty = this.query ? "No match" : this.scope === "here" ? "No past chats in this folder" : "No past chats";
      list.push(`  ${paint.fg("muted", empty, "sheet")}`);
    }
    while (list.length < this.visible) list.push("");
    return sheet(look, [...head, ...list], width, room);
  }

  private keepInView(): void {
    const maxFirst = Math.max(0, this.rows.length - this.visible);
    this.first = Math.max(0, Math.min(this.first, maxFirst));
    if (this.selectedRow < 0) return;
    // When moving up onto the first chat under a day heading, bring the heading into view too.
    const topTarget = this.selectedRow > 0 && this.rows[this.selectedRow - 1]?.kind === "day" ? this.selectedRow - 1 : this.selectedRow;
    if (topTarget < this.first) this.first = topTarget;
    if (this.selectedRow >= this.first + this.visible) this.first = this.selectedRow - this.visible + 1;
  }

  private move(step: number): void {
    const selectable = this.rows.flatMap((row, index) => (row.kind === "chat" ? [index] : []));
    if (!selectable.length) return;
    const pos = Math.max(0, selectable.indexOf(this.selectedRow));
    const next = selectable[(pos + step + selectable.length) % selectable.length]!;
    this.select(next);
  }

  private page(step: number): void {
    const selectable = this.rows.flatMap((row, index) => (row.kind === "chat" ? [index] : []));
    if (!selectable.length) return;
    const target = Math.max(0, Math.min(this.rows.length - 1, this.selectedRow + step * this.visible));
    const nearest = step > 0 ? selectable.find((i) => i >= target) ?? selectable.at(-1)! : selectable.findLast((i) => i <= target) ?? selectable[0]!;
    this.select(nearest);
  }

  private select(rowIndex: number): void {
    const row = this.rows[rowIndex];
    if (row?.kind !== "chat") return;
    this.selectedRow = rowIndex;
    this.selectedPath = row.chat.path;
    this.selectionTouched = true;
  }

  handleInput(data: string): void {
    if (this.renaming) {
      this.handleRenameInput(data);
      return;
    }
    const { keys, tui, done, pendingDeletes, pendingSet, here, realOf } = this.deps;
    const is = (id: string) => keys.matches(data, id as never);
    if (is("tui.select.cancel") || data === "\x1b\x1b") return done({ kind: "cancel", mutated: this.mutated });
    if (is("tui.select.confirm")) {
      const chat = this.selectedChat();
      if (!chat || pendingSet.has(chat.path)) return;
      return done({ kind: "pick", chat, mutated: this.mutated });
    }
    if (matchesKey(data, "tab")) {
      this.scope = this.scope === "here" ? "all" : "here";
      this.selectionTouched = false;
      this.first = 0;
      this.status = undefined;
      if (this.scope === "all") this.startAllLoad();
      this.rebuild();
      tui.requestRender();
      return;
    }
    if (matchesKey(data, "ctrl+r")) {
      const chat = this.selectedChat();
      if (!chat || pendingSet.has(chat.path)) return;
      if (!chat.open && isHeld(chat.path)) {
        this.status = { kind: "open" };
        tui.requestRender();
        return;
      }
      this.renaming = { path: chat.path, text: chat.label, cursor: graphemes(chat.label).length };
      this.status = undefined;
      tui.requestRender();
      return;
    }
    if (matchesKey(data, "ctrl+d")) {
      const chat = this.selectedChat();
      if (!chat || pendingSet.has(chat.path)) return;
      if (chat.open || (here && realOf(chat.path) === realOf(here)) || isHeld(chat.path)) {
        this.status = { kind: "open" };
      } else {
        pendingDeletes.push(chat.path);
        pendingSet.add(chat.path);
        this.mutated = true;
        this.status = { kind: "deleted" };
      }
      tui.requestRender();
      return;
    }
    if (matchesKey(data, "ctrl+z")) {
      if (!pendingDeletes.length) return;
      const restored = pendingDeletes.pop()!;
      pendingSet.delete(restored);
      this.selectedPath = restored;
      this.selectionTouched = true;
      this.status = pendingDeletes.length > 0 ? { kind: "deleted" } : undefined;
      this.rebuild();
      tui.requestRender();
      return;
    }

    this.status = undefined;
    if (is("tui.select.up")) this.move(-1);
    else if (is("tui.select.down")) this.move(1);
    else if (is("tui.select.pageUp")) this.page(-1);
    else if (is("tui.select.pageDown")) this.page(1);
    else {
      const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)?.[1];
      const typed = (pasted === undefined ? undefined : oneLine(pasted)) ?? decodePrintableKey(data) ?? (data.charCodeAt(0) >= 32 && !data.startsWith("\x7f") ? data : undefined);
      if (matchesKey(data, "backspace") || matchesKey(data, "shift+backspace")) this.query = graphemes(this.query).slice(0, -1).join("");
      else if (matchesKey(data, "ctrl+u")) this.query = "";
      else if (matchesKey(data, "ctrl+w") || matchesKey(data, "alt+backspace")) this.query = deleteWordBefore(this.query, graphemes(this.query).length).text;
      else if (typed) this.query += typed;
      else return;
      this.selectionTouched = false;
      this.first = 0;
      this.rebuild();
    }
    tui.requestRender();
  }

  private handleRenameInput(data: string): void {
    const renaming = this.renaming!;
    const { keys, tui, renameChat } = this.deps;
    const is = (id: string) => keys.matches(data, id as never);
    if (is("tui.select.cancel") || data === "\x1b\x1b") {
      this.renaming = undefined;
      tui.requestRender();
      return;
    }
    if (is("tui.select.confirm")) {
      const next = oneLine(renaming.text);
      const target = renaming.path;
      this.renaming = undefined;
      if (next) {
        try {
          const stored = renameChat(target, next);
          this.renamedNames.set(target, stored);
          this.entryCache.delete(`here\0${target}`);
          this.entryCache.delete(`all\0${target}`);
          this.mutated = true;
          this.selectedPath = target;
          this.selectionTouched = true;
          this.rebuild();
        } catch {
          this.status = { kind: "error", text: "I couldn't rename that chat." };
        }
      }
      tui.requestRender();
      return;
    }
    const letters = graphemes(renaming.text);
    const pasted = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)?.[1];
    const typed = (pasted === undefined ? undefined : oneLine(pasted)) ?? decodePrintableKey(data) ?? (data.charCodeAt(0) >= 32 && !data.startsWith("\x7f") ? data : undefined);
    if (matchesKey(data, "left")) renaming.cursor = Math.max(0, renaming.cursor - 1);
    else if (matchesKey(data, "right")) renaming.cursor = Math.min(letters.length, renaming.cursor + 1);
    else if (matchesKey(data, "home") || matchesKey(data, "ctrl+a")) renaming.cursor = 0;
    else if (matchesKey(data, "end") || matchesKey(data, "ctrl+e")) renaming.cursor = letters.length;
    else if (matchesKey(data, "backspace") || matchesKey(data, "shift+backspace")) {
      if (renaming.cursor > 0) {
        letters.splice(renaming.cursor - 1, 1);
        renaming.text = letters.join("");
        renaming.cursor--;
      }
    } else if (matchesKey(data, "delete")) {
      if (renaming.cursor < letters.length) {
        letters.splice(renaming.cursor, 1);
        renaming.text = letters.join("");
      }
    } else if (matchesKey(data, "ctrl+u")) {
      renaming.text = letters.slice(renaming.cursor).join("");
      renaming.cursor = 0;
    } else if (matchesKey(data, "ctrl+w") || matchesKey(data, "alt+backspace")) {
      const next = deleteWordBefore(renaming.text, renaming.cursor);
      renaming.text = next.text;
      renaming.cursor = next.cursor;
    } else if (typed) {
      const added = graphemes(typed);
      letters.splice(renaming.cursor, 0, ...added);
      renaming.text = letters.join("");
      renaming.cursor += added.length;
    } else return;
    tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent) {
    if (this.renaming) return undefined;
    if (event.type === "wheel" && event.wheelDelta) {
      this.move(Math.sign(event.wheelDelta));
      return { handled: true as const, render: true };
    }
    const index = this.first + event.y - this.listTop;
    const row = this.rows[index];
    if (event.type !== "click" || event.button !== "left" || event.y < this.listTop || event.x >= sheetWidth(this.deps.look) || row?.kind !== "chat" || this.deps.pendingSet.has(row.chat.path)) return undefined;
    this.deps.done({ kind: "pick", chat: row.chat, mutated: this.mutated });
    return { handled: true as const };
  }
}

type ForkChoice = { entryId: string; label: string; hour: string; also: string };

/** Collects the person's own user messages on the active branch, newest first, for `/fork`. */
export function forkChoices(branch: readonly SessionEntry[], told: (text: string) => string): ForkChoice[] {
  const choices: ForkChoice[] = [];
  for (const entry of branch) {
    if (entry.type !== "message" || entry.message.role !== "user") continue;
    const raw = userMessageText(entry.message.content);
    if (!raw.trim()) continue;
    const label = visible(oneLine(told(asSaid(raw))));
    const time = typeof entry.message.timestamp === "number" ? new Date(entry.message.timestamp) : new Date(entry.timestamp);
    choices.push({ entryId: entry.id, label, hour: formatHour(time), also: label.toLowerCase() });
  }
  return choices.reverse();
}

/** Opens the `/fork` sheet (`Go on from an earlier message`), forks before the chosen message, and restores it to the box. */
export async function openFork(
  ctx: ExtensionCommandContext,
  look: Look,
  openBeside: ((request: WireOpenRequest) => Promise<boolean>) | undefined,
  restoreSkillText: () => void,
): Promise<void> {
  const choices = forkChoices(ctx.sessionManager.getBranch(), (text) => look.told(text, ""));
  if (!choices.length) return look.hint("There is no message to go on from.");

  const picked = await pick(ctx.ui, look, {
    title: "Go on from an earlier message",
    choices: choices.map(({ entryId, label, hour, also }) => ({ value: entryId, label, hint: hour, also })),
  });
  if (!picked) return;
  const file = ctx.sessionManager.getSessionFile();
  const next = await confirmStop(ctx, look, Boolean(openBeside && file));
  if (!next) return;
  if (next === "beside" && openBeside && file) {
    if (!(await openBeside({ kind: "fork", cwd: ctx.cwd, file, entryId: picked, ...(look.mode === "plan" ? { plan: true } : {}) }))) {
      look.hint("I couldn't open that chat.");
    }
    return;
  }
  const result = await ctx.fork(picked, { position: "before" });
  if (result.cancelled) return;
  restoreSkillText();
  look.say("This is a new chat. The old one stays as it was.");
}
