/**
 * Where the last chat is when there is none in this folder. `robin -c` goes on with the newest chat of the folder it is
 * typed in, and a new terminal stands in another one than yesterday's. Pi is not loaded yet, so its folders are read here.
 */
import { closeSync, lstatSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { isLink, look, real, within } from "./tools/paths.ts";

/** The folder the person's shell stands in, also when the chat goes on in another one. */
export const startedIn = process.cwd();
/** The first line of a chat says where it belongs, and one of the next what the person said. Both are short, but a path can be long. */
const BEGINNING = 64 * 1024;
/** The first line of a session file holds its header (id and cwd). */
const HEADER = 8 * 1024;
/** Nobody is reminded of an older chat. It is in the list of /resume. */
const RECENT = 7 * 24 * 60 * 60_000;

type Entry = { type?: unknown; id?: unknown; cwd?: unknown; name?: unknown; message?: { role?: unknown; content?: string | { type: string; text?: string }[] } };
function readLines(chat: string, offset: number, length: number): Entry[] {
  const file = openSync(chat, "r");
  try {
    const buffer = Buffer.alloc(length);
    const bytes = readSync(file, buffer, 0, length, offset);
    return buffer.toString("utf8", 0, bytes).split("\n").flatMap((line) => {
      try {
        const entry = JSON.parse(line) as Entry | null;
        return entry && typeof entry.type === "string" ? [entry] : [];
      } catch {
        // The first or last line can be cut off when reading a slice.
        return [];
      }
    });
  } finally {
    closeSync(file);
  }
}

const beginningOf = (chat: string): Entry[] => readLines(chat, 0, BEGINNING);
function endingOf(chat: string): Entry[] {
  const size = statSync(chat).size;
  return readLines(chat, Math.max(0, size - BEGINNING), Math.min(size, BEGINNING));
}

function firstEntry(chat: string): Entry | undefined {
  try {
    const file = openSync(chat, "r");
    try {
      const buffer = Buffer.alloc(HEADER);
      const bytes = readSync(file, buffer, 0, HEADER, 0);
      const text = buffer.toString("utf8", 0, bytes);
      const end = text.indexOf("\n");
      return JSON.parse((end < 0 ? text : text.slice(0, end)).trim()) as Entry;
    } finally {
      closeSync(file);
    }
  } catch {
    return undefined;
  }
}

export function sessionHeader(chat: string): { id: string; cwd: string } | undefined {
  const first = firstEntry(chat);
  if (first?.type !== "session" || typeof first.id !== "string" || !/^[a-z0-9_-]+$/i.test(first.id)) return undefined;
  if (typeof first.cwd !== "string" || !first.cwd) return undefined;
  return { id: first.id, cwd: first.cwd };
}

function folderOf(chat: string): string | undefined {
  const first = firstEntry(chat);
  return typeof first?.cwd === "string" ? first.cwd : undefined;
}

/** The chats that Pi keeps in one of its folders, the newest first. */
const chatsIn = (dir: string): { path: string; at: number }[] =>
  (isLink(dir) ? [] : readdirSync(dir))
    .filter((file) => file.endsWith(".jsonl"))
    .flatMap((file) => {
      const path = join(dir, file);
      try {
        const info = lstatSync(path);
        return info.isFile() && info.nlink === 1 ? [{ path, at: info.mtimeMs }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at);

/** The newest chat of this folder. Pi keeps those of shop-api and shop/api under one name, and takes the newest of both. */
export const lastHere = (home: string, here = startedIn): string | undefined => newestHere(home, here)?.path;
function newestHere(home: string, here: string): { path: string; at: number } | undefined {
  try {
    const root = join(home, "agent/sessions");
    if (isLink(root)) return undefined;
    return chatsIn(join(root, `--${resolve(here).replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`)).find(({ path }) => isOf(path, here));
  } catch {
    // No chat yet.
    return undefined;
  }
}

/** The name the person gave the newest chat of this folder, or what they said first in it, if that is one of the last days. */
export function lastSaid(home: string, here: string): string | undefined {
  const chat = newestHere(home, here);
  if (!chat || Date.now() - chat.at > RECENT) return undefined;
  return sessionTitle(chat.path);
}

export function sessionTitle(path: string): string | undefined {
  try {
    const named = (entries: Entry[]) => entries.findLast((entry) => entry.type === "session_info");
    const info = named(endingOf(path)) ?? named(beginningOf(path));
    if (info && typeof info.name === "string" && info.name.trim()) return info.name.trim();
    const said = beginningOf(path).find(({ message }) => message?.role === "user")?.message?.content;
    return typeof said === "string" ? said : said?.map(({ text = "" }) => text).join("");
  } catch {
    // It was taken away in this moment.
    return undefined;
  }
}
const isOf = (chat: string, folder: string) => {
  const of = folderOf(chat);
  return of !== undefined && real(of) === real(folder);
};

/** Every session file in RobinCLI's own sessions folder, newest first. */
export function allSessionFiles(home: string): { path: string; at: number }[] {
  const sessions = join(home, "agent/sessions");
  try {
    if (isLink(sessions)) return [];
    const root = real(sessions);
    return readdirSync(sessions, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
      .flatMap((entry) => {
        const dir = join(sessions, entry.name);
        try {
          return within(root, real(dir)) ? chatsIn(dir) : [];
        } catch {
          // One unreadable or removed folder does not hide the other chats.
          return [];
        }
      })
      .sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

export type SessionHit = { path: string; id: string; cwd: string };
export type SessionLookup = { kind: "found"; hit: SessionHit } | { kind: "ambiguous"; matches: SessionHit[] } | { kind: "none" };

/** Finds a chat by its full id or the first letters of its id. Prefers this folder when unique there. */
export function findSession(home: string, query: string, here = startedIn): SessionLookup {
  const needle = query.trim().toLowerCase();
  if (!needle) return { kind: "none" };
  const hereReal = real(here);
  const files = allSessionFiles(home);
  const matches: SessionHit[] = [];
  for (const { path } of files) {
    const header = sessionHeader(path);
    if (!header) continue;
    const lower = header.id.toLowerCase();
    if (lower === needle || lower.startsWith(needle)) matches.push({ path, id: header.id, cwd: header.cwd });
  }
  if (!matches.length) return { kind: "none" };
  const exact = matches.filter(({ id }) => id.toLowerCase() === needle);
  if (exact.length === 1) return { kind: "found", hit: exact[0]! };
  if (exact.length > 1) {
    const localExact = exact.filter(({ cwd }) => cwd && real(cwd) === hereReal);
    return localExact.length === 1 ? { kind: "found", hit: localExact[0]! } : { kind: "ambiguous", matches: exact };
  }
  if (matches.length === 1) return { kind: "found", hit: matches[0]! };
  const local = matches.filter(({ cwd }) => cwd && real(cwd) === hereReal);
  if (local.length === 1) return { kind: "found", hit: local[0]! };
  return { kind: "ambiguous", matches };
}

/** Shortest prefix of at least 8 letters that tells this chat apart from every other chat on this computer. */
export function shortSessionId(home: string, id: string): string {
  const lower = id.toLowerCase();
  const others: string[] = [];
  for (const { path } of allSessionFiles(home)) {
    const fromName = /_([^_]+)\.jsonl$/.exec(basename(path))?.[1];
    const other = (fromName ?? sessionHeader(path)?.id ?? "").toLowerCase();
    if (other && other !== lower) others.push(other);
  }
  let len = Math.min(8, id.length);
  while (len < id.length && others.some((other) => other.startsWith(lower.slice(0, len)))) len++;
  return id.slice(0, len);
}

/** The folder of the newest chat that can still be opened, or undefined when this one has a chat of its own. */
export function lastElsewhere(home: string, here = startedIn): string | undefined {
  if (lastHere(home, here)) return undefined;
  const current = real(here);
  for (const { path } of allSessionFiles(home)) {
    const folder = folderOf(path);
    if (folder && real(folder) !== current && look(folder)?.isDirectory()) return folder;
  }
  return undefined;
}
