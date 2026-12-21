/**
 * Saved conversations, one owner-only file each under ~/.heyrobin/sessions, encrypted at rest (AES-256-GCM) with a key
 * kept in the system credential store, so a copied folder or a backup holds no readable conversation. The server keeps
 * no transcript, so this is the only copy. Private sessions and --no-history sessions are never written. Files saved
 * before encryption are still read, and are encrypted the next time they are saved.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentMessage } from "./agent-turn.ts";
import { heyrobinHome, writePrivateFile } from "./config.ts";
import type { SecretStore } from "./credentials.ts";
import type { Io } from "./io.ts";

/** The credential store entry that holds the history key: 32 random bytes, hex. */
export const HISTORY_KEY_ACCOUNT = "history-key";
const KEY = /^[0-9a-f]{64}$/;

type Envelope = { v: 2; id: string; alg: "aes-256-gcm"; iv: string; tag: string; data: string };
type Keys = { store: SecretStore; cached?: Buffer | null };

async function historyKey(keys: Keys, create: boolean): Promise<Buffer | null> {
  if (keys.cached !== undefined && (keys.cached || !create)) return keys.cached;
  const saved = await keys.store.get(HISTORY_KEY_ACCOUNT).catch(() => null);
  if (saved && KEY.test(saved)) return (keys.cached = Buffer.from(saved, "hex"));
  if (!create) return (keys.cached = null);
  const fresh = randomBytes(32);
  await keys.store.set(HISTORY_KEY_ACCOUNT, fresh.toString("hex"));
  return (keys.cached = fresh);
}

const aad = (id: string) => Buffer.from(`heyrobin-session:${id}`);

function seal(key: Buffer, id: string, text: string): Envelope {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(id));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return { v: 2, id, alg: "aes-256-gcm", iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), data: data.toString("base64") };
}

function open(key: Buffer, envelope: Envelope): string {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.iv, "hex"));
  decipher.setAAD(aad(envelope.id));
  decipher.setAuthTag(Buffer.from(envelope.tag, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]).toString("utf8");
}

export type RouteKind = "agent" | "api";

export interface SavedSession {
  v: 1;
  id: string;
  createdAt: string;
  updatedAt: string;
  cwd: string;
  server: string;
  route: RouteKind;
  model: string;
  title: string;
  messages: AgentMessage[];
}

const ID = /^\d{8}-\d{6}-[0-9a-f]{6}$/;

export function newSessionId(now: number): string {
  const date = new Date(now).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return `${date}-${randomBytes(3).toString("hex")}`;
}

export function sessionsDir(io: Pick<Io, "env">): string {
  return join(heyrobinHome(io), "sessions");
}

export function titleOf(messages: AgentMessage[]): string {
  const first = messages.find((message) => message.role === "user");
  const raw = first && typeof first.content === "string" ? first.content : "";
  // The rules file and the plan-mode note go ahead of the words; the title is the words.
  const words = raw.replace(/^The project's instructions[\s\S]*?<\/project-instructions>\s*/, "").replace(/^Plan mode: do not change any files[\s\S]*?implement it\.\s*/, "");
  const text = words.split("\n\n<file ")[0]!.split("\n\n<stdin>")[0]!.split("\n\n<command-output")[0]!;
  return text.replace(/\s+/g, " ").trim().slice(0, 80) || "(empty)";
}

export async function saveSession(io: Pick<Io, "env">, store: SecretStore, session: SavedSession): Promise<void> {
  if (!ID.test(session.id)) throw new Error("Bad session id.");
  const key = await historyKey({ store }, true);
  if (!key) throw new Error("No history key.");
  await writePrivateFile(join(sessionsDir(io), `${session.id}.json`), JSON.stringify(seal(key, session.id, JSON.stringify(session))));
}

function readSaved(raw: unknown): SavedSession | null {
  const session = raw as Partial<SavedSession> | null;
  if (!session || session.v !== 1 || typeof session.id !== "string" || !ID.test(session.id) || !Array.isArray(session.messages)) return null;
  if (session.route !== "agent" && session.route !== "api") return null;
  return session as SavedSession;
}

export async function listSessions(io: Pick<Io, "env">, store: SecretStore): Promise<SavedSession[]> {
  const dir = sessionsDir(io);
  const names = await readdir(dir).catch(() => [] as string[]);
  const keys: Keys = { store };
  const sessions: SavedSession[] = [];
  for (const name of names) {
    const id = name.slice(0, -5);
    if (!name.endsWith(".json") || !ID.test(id)) continue;
    try {
      const raw = JSON.parse(await readFile(join(dir, name), "utf8")) as Partial<Envelope> & { v?: unknown };
      let session: SavedSession | null;
      if (raw.v === 2) {
        // A file under another name, or opened with another key, fails the tag and is skipped.
        const key = await historyKey(keys, false);
        if (!key || raw.id !== id || raw.alg !== "aes-256-gcm" || typeof raw.iv !== "string" || typeof raw.tag !== "string" || typeof raw.data !== "string") continue;
        session = readSaved(JSON.parse(open(key, raw as Envelope)));
      } else {
        session = readSaved(raw);
      }
      if (session && session.id === id) sessions.push(session);
    } catch {
      // A damaged file is skipped, not fatal.
    }
  }
  return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** A session by its id or the start of it; null when none or more than one match. */
export async function findSession(io: Pick<Io, "env">, store: SecretStore, prefix: string): Promise<SavedSession | null> {
  const matches = (await listSessions(io, store)).filter((session) => session.id.startsWith(prefix));
  return matches.length === 1 ? matches[0]! : null;
}

export async function lastSessionIn(io: Pick<Io, "env">, store: SecretStore, cwd: string, server: string): Promise<SavedSession | null> {
  return (await listSessions(io, store)).find((session) => session.cwd === cwd && session.server === server) ?? null;
}
