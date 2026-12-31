/** API keys made for one program on this computer, with the signed-in session: created, checked for shape, revoked. */
import { refusal, send, type Ctx } from "./http.ts";
import { CliError, EXIT } from "./output.ts";

export const KEY_SHAPE = /^sk-robin-[A-Za-z0-9_-]{20,200}$/;

export type KeyRow = { id: string; name: string; masked: string; creditLimit: string | null; spent: string; status: string; expiresAt: string | null; lastUsedAt: string | null; createdAt: string };

/** `limit` in dollars and `days` until it expires; null for none. The server shows a key this once. */
export async function createKey(ctx: Ctx, name: string, limit: string | null, days: number | null): Promise<{ key: string; row: KeyRow }> {
  const body = { name, creditLimitUsd: limit, expiresInDays: days };
  const response = await send(ctx, "session", "/api/app/keys", { body, timeoutMs: 30_000 });
  if (!response.ok) throw await refusal(response);
  const created = (await response.json()) as { key: string; row: KeyRow };
  if (!KEY_SHAPE.test(created.key) || !created.row?.id) throw new CliError("The server's answer did not hold a key.", EXIT.failed);
  return created;
}

/** Disables then deletes the key; true when it no longer works. */
export async function revokeKey(ctx: Ctx, id: string): Promise<boolean> {
  const disabled = await send(ctx, "session", "/api/app/keys", { method: "PATCH", body: { id, action: "disable" }, timeoutMs: 30_000 });
  await disabled.body?.cancel().catch(() => undefined);
  if (!disabled.ok) return false;
  const deleted = await send(ctx, "session", `/api/app/keys?id=${encodeURIComponent(id)}`, { method: "DELETE", timeoutMs: 30_000 });
  await deleted.body?.cancel().catch(() => undefined);
  return true;
}
