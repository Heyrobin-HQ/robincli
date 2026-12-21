/**
 * One sealed Private turn on this machine, as the browser runs it (web/src/lib/private-chat/private-turn.ts): check the
 * provider's enclave, seal the conversation to its attested key, send only ciphertext through HeyRobin's relay, check the
 * evidence for the exact answer bytes, and only then open the answer. A failed check throws before the answer is
 * shown; the relay does not charge an answer it could not verify either. Needs the signed-in session: the relay
 * takes no API key.
 */
import { send, type Ctx } from "../http.ts";
import { verifyNearAnswer, verifyNearModel, verifyPhalaAnswer, verifyPhalaGateway, type EvidenceSource, type NearIdentity, type PhalaIdentity } from "./attest.ts";
import { openNearCompletion, openPhalaCompletion, sealNearChat, sealPhalaChat } from "./e2ee.ts";
import { MAX_PRIVATE_REQUEST_BYTES, PrivateRequestError, VerificationError, type ChatTurn, type PrivateProviderName, type RelayVerdict, type VerificationCheck } from "./wire.ts";

export type SealedPhase = "attest" | "think" | "verify";

export type SealedAnswer = {
  content: string;
  reasoning: string;
  provider: PrivateProviderName;
  /** Attestation checks, then the answer's own evidence checks. */
  checks: VerificationCheck[];
  charged: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
  finishReason: string | null;
};

export interface SealedInput {
  provider: PrivateProviderName;
  /** The provider's model id (the catalog's upstreamId). */
  model: string;
  turns: ChatTurn[];
  maxTokens: number;
  payWithCredit?: boolean;
  signal?: AbortSignal;
  onPhase?: (phase: SealedPhase) => void;
}

/** HeyRobin's evidence route and its relay of Intel's collateral, with the session when there is one. */
export function evidenceSource(ctx: Ctx): EvidenceSource {
  return {
    pccs: `${ctx.server}/api/chat/private/pccs`,
    async get(provider, query) {
      const response = await send(ctx, ctx.session ? "session" : "none", `/api/chat/private/${provider}/evidence?${new URLSearchParams(query)}`, { timeoutMs: 60_000 });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
        const code = typeof body?.error === "string" ? body.error : typeof (body?.error as { code?: unknown } | undefined)?.code === "string" ? String((body!.error as { code: string }).code) : "evidence_http";
        throw new PrivateRequestError(`The evidence is unavailable (${response.status}, ${code}).`, code, response.status);
      }
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}

// Identities are checked once and kept for five minutes in this process, as the browser keeps them for a page.
const IDENTITY_TTL_MS = 5 * 60_000;
const phalaCache = new Map<string, { at: number; identity: PhalaIdentity }>();
const nearCache = new Map<string, { at: number; identity: NearIdentity }>();

const freshPhala = (entry: { at: number; identity: PhalaIdentity }, now = Date.now()) => now - entry.at < IDENTITY_TTL_MS && entry.identity.keyset.not_after * 1000 > now + 60_000;

function rememberPhala(identity: PhalaIdentity): void {
  phalaCache.delete(identity.digest);
  phalaCache.set(identity.digest, { at: Date.now(), identity });
  for (const [digest, entry] of phalaCache) if (!freshPhala(entry)) phalaCache.delete(digest);
  while (phalaCache.size > 16) phalaCache.delete(phalaCache.keys().next().value as string);
}

const knownPhala = () => [...phalaCache.values()].filter((entry) => freshPhala(entry)).map((entry) => entry.identity);

/** Forgets every checked identity (tests, and `heyrobin verify`, which always checks afresh). */
export function forgetIdentities(): void {
  phalaCache.clear();
  nearCache.clear();
}

async function phalaIdentity(source: EvidenceSource): Promise<PhalaIdentity> {
  const known = knownPhala();
  if (known.length) return known[known.length - 1]!;
  const identity = await verifyPhalaGateway(source);
  rememberPhala(identity);
  return identity;
}

async function nearIdentity(source: EvidenceSource, model: string): Promise<NearIdentity> {
  const hit = nearCache.get(model);
  if (hit && Date.now() - hit.at < IDENTITY_TTL_MS) return hit.identity;
  const identity = await verifyNearModel(source, model);
  nearCache.set(model, { at: Date.now(), identity });
  return identity;
}

const usageOf = (frame: unknown): SealedAnswer["usage"] => {
  const usage = (frame as { usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } } | null)?.usage;
  return typeof usage?.prompt_tokens === "number" && typeof usage.completion_tokens === "number" ? { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens } : null;
};

const finishOf = (frame: unknown): string | null => {
  const choices = (frame as { choices?: unknown } | null)?.choices;
  const reason = Array.isArray(choices) ? (choices[0] as { finish_reason?: unknown } | undefined)?.finish_reason : undefined;
  return typeof reason === "string" ? reason : null;
};

async function relay(ctx: Ctx, provider: PrivateProviderName, body: string, headers: Record<string, string>, input: SealedInput) {
  if (Buffer.byteLength(body) > MAX_PRIVATE_REQUEST_BYTES) throw new PrivateRequestError("This conversation is too long to seal. Start a new one with /clear.", "too_large", 413);
  const response = await send(ctx, "session", `/api/chat/private/${provider}/completions`, {
    rawBody: body,
    headers: { ...headers, ...(input.payWithCredit ? { "x-heyrobin-pay-with": "credit" } : {}) },
    timeoutMs: 360_000,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (!response.ok) {
    const failure = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string }; verdict?: RelayVerdict } | null;
    throw new PrivateRequestError(failure?.error?.message ?? `The Private relay answered ${response.status}.`, failure?.error?.code ?? "relay_error", response.status, failure?.verdict?.checks ?? []);
  }
  const verdictHeader = response.headers.get("x-heyrobin-verdict");
  let verdict: RelayVerdict | null = null;
  try {
    verdict = verdictHeader ? (JSON.parse(decodeURIComponent(verdictHeader)) as RelayVerdict) : null;
  } catch {
    verdict = null;
  }
  return { response, wire: new Uint8Array(await response.arrayBuffer()), verdict };
}

export async function runSealedTurn(ctx: Ctx, input: SealedInput, source: EvidenceSource = evidenceSource(ctx)): Promise<SealedAnswer> {
  const phase = (name: SealedPhase) => input.onPhase?.(name);
  if (input.provider === "phala") {
    phase("attest");
    const identity = await phalaIdentity(source);
    phase("think");
    const sealed = await sealPhalaChat(identity.keyset as never, { model: input.model, turns: input.turns, maxTokens: input.maxTokens });
    const { response, wire, verdict } = await relay(ctx, "phala", sealed.body, sealed.headers, input);
    const receiptId = response.headers.get("x-receipt-id");
    if (!receiptId || response.headers.get("x-e2ee-applied") !== "true" || response.headers.get("x-e2ee-version") !== "2") {
      throw new VerificationError("The answer came back without encryption evidence.", []);
    }
    phase("verify");
    const answerChecks = await verifyPhalaAnswer(source, identity, { receiptId, model: input.model, plaintextBody: sealed.plaintextBody, wire }, { knownIdentities: knownPhala(), onRefresh: rememberPhala });
    const frame = JSON.parse(new TextDecoder().decode(wire)) as { id?: unknown; choices?: unknown };
    const opened = await openPhalaCompletion(sealed.privateKey, sealed.context, frame);
    return { ...opened, provider: "phala", checks: [...identity.checks, ...answerChecks], charged: verdict?.charged ?? null, usage: usageOf(frame), finishReason: finishOf(frame) };
  }
  phase("attest");
  const identity = await nearIdentity(source, input.model);
  phase("think");
  const sealed = sealNearChat(identity.modelKey, { model: input.model, turns: input.turns, maxTokens: input.maxTokens });
  const { wire, verdict } = await relay(ctx, "near", sealed.body, sealed.headers, input);
  const frame = JSON.parse(new TextDecoder().decode(wire)) as { id?: unknown; choices?: unknown };
  if (typeof frame.id !== "string") throw new VerificationError("The answer has no completion id to verify.", []);
  phase("verify");
  const answerChecks = await verifyNearAnswer(
    source, identity,
    { chatId: frame.id, model: input.model, requestBytes: new TextEncoder().encode(sealed.body), responseBytes: wire },
    { onRefresh: (fresh) => nearCache.set(input.model, { at: Date.now(), identity: fresh }) },
  );
  const opened = openNearCompletion(frame, sealed.clientX25519Secret);
  return { ...opened, provider: "near", checks: [...identity.checks, ...answerChecks], charged: verdict?.charged ?? null, usage: usageOf(frame), finishReason: finishOf(frame) };
}
