/**
 * The apps (MCP connectors) the account has on HeyRobin and the ones it could add, for `heyrobin apps` and /apps: the
 * same list as the web's Apps sheet (GET /api/chat/connectors and /api/app/connector-presets). Connecting one happens in
 * the browser, on the site's own pages: the CLI opens the provider's sign-in for an OAuth app, or the Apps sheet for the
 * rest, and never sees a token. On and off are the web's own switch (PATCH /api/chat/connectors).
 *
 * An app that trades or pays (the "payments" apps, Robinhood among them) is marked as such: every call that moves money
 * asks first, every time, and never runs when nobody is there to answer (the server's connector-policy.ts).
 */
import { getJson, refusal, send, type Ctx } from "./http.ts";
import { clean } from "./io.ts";
type Style = "dim" | "yellow" | "red" | "green" | "cyan";

export type App = { id: string; name: string; label: string; enabled: boolean; builtin: boolean; category: string | null };
export type AppPreset = { id: string; name: string; description: string; category: string; auth: string };
export type Apps = { connected: App[]; presets: AppPreset[]; unavailable: { name: string; reason: string }[] };
export type AppLine = { text: string; style?: Style };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const PRESET = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** The category of the apps that move money. */
export const MONEY = "payments";

const text = (value: unknown, max: number) => (typeof value === "string" ? clean(value).replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The account's apps and the ones it could add; the second list is empty when the server can't give it. */
export async function readApps(ctx: Ctx): Promise<Apps> {
  const listed = await getJson<{ connectors?: unknown[] }>(ctx, "session", "/api/chat/connectors", { timeoutMs: 15_000 });
  const offered = await getJson<{ presets?: unknown[]; unavailable?: unknown[] }>(ctx, "session", "/api/app/connector-presets", { timeoutMs: 15_000 }).catch(() => ({ presets: [], unavailable: [] }));
  const presets = (Array.isArray(offered.presets) ? offered.presets : []).flatMap((raw): AppPreset[] => {
    const row = raw as Record<string, unknown> | null;
    if (!row || typeof row.id !== "string" || !PRESET.test(row.id)) return [];
    return [{ id: row.id, name: text(row.name, 40) || row.id, description: text(row.description, 160), category: text(row.category, 24), auth: text(row.auth, 12) }];
  }).slice(0, 100);
  const byId = new Map(presets.map((preset) => [preset.id, preset]));
  const connected = (Array.isArray(listed.connectors) ? listed.connectors : []).flatMap((raw): App[] => {
    const row = raw as Record<string, unknown> | null;
    if (!row || typeof row.id !== "string" || !ID.test(row.id) || typeof row.name !== "string") return [];
    const name = text(row.name, 32);
    const preset = byId.get(name);
    return [{ id: row.id, name, label: preset?.name ?? name, enabled: row.enabled === true, builtin: row.builtin === true, category: preset?.category ?? null }];
  }).slice(0, 100);
  const unavailable = (Array.isArray(offered.unavailable) ? offered.unavailable : []).flatMap((raw) => {
    const row = raw as Record<string, unknown> | null;
    const name = text(row?.name, 40);
    return name ? [{ name, reason: text(row?.reason, 160) || "Not set up on this HeyRobin." }] : [];
  }).slice(0, 50);
  return { connected, presets, unavailable };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The account's own app with this name or label (not a built-in one, which can't be switched). */
export function findConnected(apps: Apps, name: string): App | undefined {
  return apps.connected.find((app) => !app.builtin && (same(app.name, name) || same(app.label, name)));
}

/**
 * Where to send the browser to connect an app: the provider's sign-in (an OAuth app) or the web's Apps sheet, where a
 * token is pasted; or why not.
 */
export function connectTarget(server: string, apps: Apps, name: string): { url: string; label: string } | { refused: string } {
  const preset = apps.presets.find((item) => same(item.id, name) || same(item.name, name));
  if (!preset) {
    const off = apps.unavailable.find((item) => same(item.name, name));
    if (off) return { refused: `${off.name} isn't on this HeyRobin: ${off.reason}` };
    return { refused: `No app is called ${clean(name)}. heyrobin apps lists the ones you can connect.` };
  }
  const have = findConnected(apps, preset.id);
  if (have) return { refused: `${preset.name} is already connected${have.enabled ? "" : " and off: heyrobin apps on " + preset.id + " turns it on"}.` };
  const url = preset.auth === "oauth" ? `${server}/api/chat/connectors/oauth/start?preset=${encodeURIComponent(preset.id)}` : `${server}/app?connectors=open`;
  return { url, label: preset.name };
}

/** Turns one of the account's apps on or off, as the web's switch does. */
export async function setAppEnabled(ctx: Ctx, app: App, enabled: boolean): Promise<void> {
  const response = await send(ctx, "session", "/api/chat/connectors", { method: "PATCH", body: { id: app.id, enabled }, timeoutMs: 15_000 });
  if (!response.ok) throw await refusal(response);
}

/** The list as lines: the account's apps with their switch, the built-in ones, then what could be added. */
export function appLines(apps: Apps, host: string): AppLine[] {
  const lines: AppLine[] = [{ text: `Apps on ${host}` }];
  const own = apps.connected.filter((app) => !app.builtin);
  if (!own.length) lines.push({ text: "  none connected yet", style: "dim" });
  const width = Math.max(8, ...own.map((app) => app.label.length));
  for (const app of own) {
    const money = app.category === MONEY ? "moves money · every order or payment asks first" : app.category ?? "";
    lines.push({ text: `  ${app.enabled ? "●" : "○"} ${app.label.padEnd(width)}  ${app.enabled ? "on " : "off"}${money ? `  ${money}` : ""}`, style: app.enabled ? undefined : "dim" });
  }
  const builtin = apps.connected.filter((app) => app.builtin).map((app) => app.label);
  if (builtin.length) lines.push({ text: `  built in: ${builtin.join(", ")}`, style: "dim" });
  const names = new Set(own.map((app) => app.name));
  const addable = apps.presets.filter((preset) => !names.has(preset.id) && !builtin.includes(preset.name) && !apps.connected.some((app) => app.builtin && app.name === preset.id));
  if (addable.length) {
    lines.push({ text: "" }, { text: "Can be connected" });
    const pad = Math.max(8, ...addable.map((preset) => preset.id.length));
    for (const preset of addable) lines.push({ text: `  ${preset.id.padEnd(pad)}  ${preset.description || preset.name}`, style: preset.category === MONEY ? "yellow" : "dim" });
  }
  if (apps.unavailable.length) lines.push({ text: "" }, { text: `Not on this HeyRobin: ${apps.unavailable.map((item) => item.name).join(", ")}`, style: "dim" });
  return lines;
}
