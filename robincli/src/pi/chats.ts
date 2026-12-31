/**
 * Saved chats. Two windows that write into one file fork it unseen, and the turns of one of them are gone at the next
 * start. So a window notes beside the file that it has it open, and the next one goes on in a copy.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isLink, real, within } from "../tools/paths.ts";

const note = (chat: string) => `${chat}.open`;
const holder = (chat: string): number => {
  try {
    const path = note(chat);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) return 0;
    if (!file.isFile() || file.nlink !== 1 || file.size > 12) return -1;
    const pid = Number(readFileSync(path, "utf8"));
    return Number.isSafeInteger(pid) && pid > 0 ? pid : -1;
  } catch {
    return -1;
  }
};

/** Whether another window that still runs has this chat open. */
export function isHeld(chat: string): boolean {
  const pid = holder(chat);
  if (!pid || pid === process.pid) return false;
  if (pid < 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Somebody else's process is one that runs.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const keyOfChat = (chat: string) => {
  const path = real(chat);
  return process.platform === "win32" ? path.toLowerCase() : path;
};

export function release(chat: string): void {
  try {
    // rmSync can silently leave a file whose Windows path exceeds 260 characters.
    if (holder(chat) === process.pid) unlinkSync(note(chat));
  } catch {
    // A future window also checks whether the holder still runs.
  }
  mine.delete(keyOfChat(chat));
}

const mine = new Map<string, string>();
let wanted: string | undefined;
let watching = false;

/** Claim an existing chat before Pi opens it. Two starts can both pass an earlier isHeld check. */
export function claim(chat: string): boolean {
  if (!watching) {
    watching = true;
    process.once("exit", () => [...mine.values()].forEach(release));
  }
  try {
    const pid = holder(chat);
    if (pid === process.pid) return true;
    if (pid !== 0) {
      if (isHeld(chat) || holder(chat) !== pid) return false;
      unlinkSync(note(chat));
    }
    writeFileSync(note(chat), String(process.pid), { flag: "wx", mode: 0o600 });
    mine.set(keyOfChat(chat), chat);
    return true;
  } catch {
    return false;
  }
}

/** This window has the chat open now, and no other one of its own. An empty chat has no file on disk yet, so it gets no .open file until its first message is written. */
export function hold(chat: string | undefined): void {
  const key = chat ? keyOfChat(chat) : undefined;
  for (const [otherKey, other] of [...mine]) if (otherKey !== key) release(other);
  wanted = chat;
  if (chat && existsSync(chat)) claim(chat);
}

/** Called once a chat file has been written to disk, so an open window starts noting it then. */
export function saved(chat: string | undefined): void {
  if (!chat || !wanted || keyOfChat(chat) !== keyOfChat(wanted) || mine.has(keyOfChat(chat)) || !existsSync(chat)) return;
  claim(chat);
}

let copied = false;
export const COPIED = "This chat is open in another window, so I'm going on in a copy of it.";
/** A copy was made just now. Said once, when its screen stands. */
export const sayCopied = (): boolean => {
  const was = copied;
  copied = false;
  return was;
};
export const copy = <T>(made: T): T => ((copied = true), made);

/** How `robin -c` and `robin -s` hand Pi a chat. */
export const goingOn = (chat: string): string[] => (claim(chat) ? ["--session", chat] : copy(["--fork", chat]));

/** The chats, the past prompts and the sign-in are this person's alone, also where others share the computer. */
export function ownFolder(home: string, platform: NodeJS.Platform = process.platform): void {
  try {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    if (platform !== "win32") chmodSync(home, 0o700);
  } catch {
    // What can't be closed is used as it is, and the next write says what is wrong with it.
  }
}

/** Where RobinCLI keeps saved chats. */
export const sessionsRoot = (home: string): string => join(home, "agent", "sessions");

/** Check again on selection or rename, since the list can have been open a while. */
export function storedChat(home: string, path: string): boolean {
  const root = resolve(sessionsRoot(home));
  const file = resolve(path);
  if (!file.endsWith(".jsonl") || dirname(dirname(file)) !== root || isLink(root) || isLink(dirname(file))) return false;
  try {
    const info = lstatSync(file, { throwIfNoEntry: false });
    return !!info?.isFile() && info.nlink === 1 && within(real(root), real(file));
  } catch {
    return false;
  }
}

/**
 * Deletes one chat file and its .open note, strictly inside our own folder of chats and never through a link or a path
 * read from inside a chat. Refuses the currently open chat and any chat open in another window.
 */
export function deleteChatFile(home: string, chatPath: string, currentPath?: string): "deleted" | "open" | "outside" | "failed" {
  if (!storedChat(home, chatPath)) return "outside";
  const key = keyOfChat(chatPath);
  if ((currentPath && key === keyOfChat(currentPath)) || mine.has(key) || !claim(chatPath)) return "open";
  try {
    unlinkSync(chatPath);
    return "deleted";
  } catch {
    return "failed";
  } finally {
    release(chatPath);
  }
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** Local 24-hour clock without a leading zero on the hour: "9:12", "18:03". */
export const formatHour = (at: Date): string => `${String(at.getHours()).padStart(2)}:${String(at.getMinutes()).padStart(2, "0")}`;

/** Day heading for a chat list: "Today", "Yesterday", "12 December", or "12 December 2025". */
export function dayGroup(at: Date, now = new Date()): string {
  const same = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(at, now)) return "Today";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (same(at, yesterday)) return "Yesterday";
  const day = `${at.getDate()} ${MONTHS[at.getMonth()]}`;
  return at.getFullYear() === now.getFullYear() ? day : `${day} ${at.getFullYear()}`;
}

export type Worktree = { root: string; branch: string };

/** Escape invisible control and format characters so text read from disk can never spoof the terminal. */
const safeText = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, (letter) => (letter === "\n" || letter === "\t" ? letter : `\\u{${letter.codePointAt(0)!.toString(16)}}`));

/** Reads `git worktree list --porcelain` into worktree paths and branch names. */
export function parseWorktrees(porcelain: string): Worktree[] {
  const result: Worktree[] = [];
  const separator = porcelain.includes("\0") ? "\0" : "\n";
  for (const block of porcelain.replaceAll("\r\n", "\n").split(separator.repeat(2))) {
    const lines = block.split(separator).filter(Boolean);
    const worktree = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    if (!worktree || lines.includes("bare")) continue;
    const ref = lines.find((line) => line.startsWith("branch "))?.slice("branch ".length).trim();
    const branch = ref ? ref.replace(/^refs\/heads\//, "") : lines.includes("detached") ? "detached" : "";
    result.push({ root: real(worktree), branch: safeText(branch) });
  }
  return result;
}
