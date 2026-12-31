/**
 * Which way a turn goes. Signed in: the agent route, with web search, the account's connectors and approvals, billed
 * like the web chat. An API key only: the agent route on the key (web search, the project and local tools, no
 * connectors), billed to the key's credit under its cap; a server that doesn't take keys there yet answers on the
 * public API instead, plain conversation. --private: sealed turns when signed in (sealed to the enclave and checked on
 * this machine), else the public API's Private route on a key, never anything else. Not signed in and no key: stop,
 * never run as a guest.
 */
import { signedInAccount, type Catalog, type SealedModel } from "./account.ts";
import type { PrivateProviderName } from "./private/wire.ts";
import { INCOGNITO } from "./api-turn.ts";
import type { Settings } from "./config.ts";
import { getJson, type Ctx } from "./http.ts";
import { CliError, EXIT, type PrivateLabel } from "./output.ts";

export type Route =
  /**
   * `catalog` is null on a key, which reads no account catalog. `fallback`: the server refused the agent route on the
   * key (an older server), so this conversation goes on the public API.
   */
  | { kind: "agent"; auth: "session" | "key"; catalog: Catalog | null; model: string; connectors: string[]; fallback?: boolean }
  | { kind: "api"; model: string; private: PrivateLabel }
  /** `model` is the catalog id (`<provider>:<upstream>`); `upstream` the id the enclave knows. */
  | { kind: "sealed"; catalog: Catalog; model: string; upstream: string; provider: PrivateProviderName; maxTokens: number };

const SEALED_PROVIDERS = new Set<string>(["phala", "near"]);
const plainId = (value: string) => value.toLowerCase().replace(/:incognito$/, "");

/** The sealed model to use: the one named, else the configured one if it is sealed, else the first listed. */
export function sealedRoute(catalog: Catalog, named: string | null, configured: string | null, onNote?: (text: string) => void): Route {
  const listed = catalog.private.filter((model) => SEALED_PROVIDERS.has(model.provider) && typeof model.upstreamId === "string" && model.upstreamId);
  if (!listed.length) throw new CliError("This server lists no sealed Private models.", EXIT.failed);
  const find = (wanted: string) => listed.find((model) => plainId(model.id) === plainId(wanted) || plainId(model.upstreamId) === plainId(wanted));
  if (named === "auto") throw new CliError("Auto has no Private variant. Pick a model with -m (robin models --private).", EXIT.usage);
  let model: SealedModel | undefined;
  if (named) {
    model = find(named);
    if (!model) throw new CliError(`${named} has no sealed Private variant. robin models --private lists them.`, EXIT.usage);
  } else {
    model = configured ? find(configured) : undefined;
    if (!model) {
      model = listed[0]!;
      onNote?.(`Private model: ${model.id}. Choose one with -m, or robin config set privateModel <id>.`);
    }
  }
  const relayLimit = catalog.maxOutputTokens ?? 8192;
  const maxTokens = Math.max(1, Math.min(relayLimit, typeof model.maxOutput === "number" && model.maxOutput > 0 ? model.maxOutput : relayLimit));
  return { kind: "sealed", catalog, model: model.id, upstream: model.upstreamId, provider: model.provider as PrivateProviderName, maxTokens };
}

const CONNECTOR_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The connectors that are on in the account, by id (GET /api/chat/connectors); none if the list can't be read. */
export async function enabledConnectors(ctx: Ctx): Promise<string[]> {
  try {
    const raw = await getJson<{ connectors?: { id?: unknown; enabled?: unknown }[] }>(ctx, "session", "/api/chat/connectors", { timeoutMs: 15_000 });
    return (raw.connectors ?? []).flatMap((row) => (row.enabled === true && typeof row.id === "string" && CONNECTOR_ID.test(row.id) ? [row.id] : [])).slice(0, 50);
  } catch {
    return [];
  }
}

/** The Private variants the API lists (ids ending in :incognito). */
export async function privateModels(ctx: Ctx): Promise<{ id: string; name: string }[]> {
  const raw = await getJson<{ data?: { id?: unknown; display_name?: unknown }[] }>(ctx, "none", "/v1/models?limit=1000");
  return (raw.data ?? []).flatMap((row) => (typeof row.id === "string" && row.id.endsWith(INCOGNITO) ? [{ id: row.id, name: typeof row.display_name === "string" ? row.display_name : row.id }] : []));
}

export interface RouteChoice {
  wantPrivate: boolean;
  /** Told which Private model was picked when none was named. */
  onNote?: (text: string) => void;
  /** -m on the command line, which wins over the configured model. */
  explicitModel?: string;
}

export async function chooseRoute(ctx: Ctx, settings: Settings, choice: RouteChoice): Promise<Route> {
  if (choice.wantPrivate) {
    if (ctx.session) {
      const catalog = await signedInAccount(ctx);
      if (!catalog) throw new CliError(`Your HeyRobin session has ended. Run ${ctx.app.command} login.`, EXIT.auth);
      return sealedRoute(catalog, choice.explicitModel ?? null, settings.privateModel ?? null, choice.onNote);
    }
    if (!ctx.key) throw new CliError("Private mode needs you signed in for sealed turns (robin login), or an API key for the Private route (robin keys create --save, or HEYROBIN_API_KEY).", EXIT.auth);
    let model = choice.explicitModel ?? settings.privateModel ?? null;
    if (!model) {
      const listed = await privateModels(ctx);
      if (!listed.length) throw new CliError("This server lists no Private models.", EXIT.failed);
      model = listed[0]!.id;
      choice.onNote?.(`Private model: ${model}. Choose one with -m, or robin config set privateModel <id>.`);
    }
    if (model === "auto") throw new CliError("Auto has no Private variant. Pick a model with -m (robin models --private).", EXIT.usage);
    const id = model.endsWith(INCOGNITO) ? model : `${model}${INCOGNITO}`;
    return { kind: "api", model: id, private: { level: "route", verification: "provider_reported", model: id } };
  }
  if (ctx.session) {
    const catalog = await signedInAccount(ctx);
    if (!catalog) throw new CliError(`Your HeyRobin session has ended. Run ${ctx.app.command} login.`, EXIT.auth);
    return { kind: "agent", auth: "session", catalog, model: settings.model, connectors: await enabledConnectors(ctx) };
  }
  if (ctx.key) return { kind: "agent", auth: "key", catalog: null, model: settings.model, connectors: [] };
  throw new CliError(`You are not signed in. Run ${ctx.app.command} login, or set HEYROBIN_API_KEY.`, EXIT.auth);
}

export function routeLabel(route: Route): string {
  if (route.kind === "agent") return route.auth === "key" ? (route.fallback ? "API key" : "API key · agent") : "signed in";
  if (route.kind === "sealed") return `Private · sealed · ${route.provider}`;
  return route.private ? "Private route · provider-reported" : "API key";
}
