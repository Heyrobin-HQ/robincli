/**
 * The providers' TEE evidence, checked on this machine before anything is sealed and again on every answer: a port of
 * the browser's checks (web/src/lib/private-chat/attest.ts) with the same libraries. Evidence and Intel's collateral
 * arrive through HeyRobin's server, but every check is cryptographic (Intel's quote signatures, Ed25519, SHA-256), so the
 * server cannot pass off evidence it made up. The quote verifier and the report transcript can be swapped for tests.
 */
import { getCollateralAndVerify } from "@phala/dcap-qvl";
import { receiptTranscript, reportTranscript, verifyReceipt } from "@phala/aci-verifier";
import type { AttestationReport, ReceiptEnvelope, WorkloadKeyset } from "@phala/aci-verifier";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256, sha384 } from "@noble/hashes/sha2.js";
import { randomBytes } from "node:crypto";
import { releaseOf, releasesOf, type Measured, type PhalaRelease } from "./phala-releases.ts";
import { PHALA_E2EE_ALGORITHM } from "./phala-seal.ts";
import { fromHex, toHex, VerificationError, type PrivateProviderName, type VerificationCheck } from "./wire.ts";

/** Intel TCB statuses accepted for a TDX enclave (both providers). */
const ACCEPTED_TCB = new Set(["UpToDate"]);
const IDENTITY_LINES = ["id-1", "id-2", "id-3", "id-4", "policy-os", "policy-release"];
const DSTACK_RUNTIME_EVENT_TYPE = 0x08000001;
export const MAX_NEAR_ATTESTATIONS = 32;

/**
 * Production dstack OS image hashes and their measured RTMR3 runtime-event digests, the same list the browser keeps
 * (dstack 0.5.8 to 0.5.9 standard and NVIDIA, Phala's gateway on dstack-0.5.12, dstack-0.5.15 since
 * gateway-stable-2026-12-01 and dstack-0.6.7 since gateway-stable-2026-12-19, NEAR's model enclaves on dstack-nvidia-0.5.15
 * and dstack-nvidia-0.5.12). Each digest is sha384(event type LE ":" "os-image-hash" ":" hash).
 */
export const PRODUCTION_DSTACK_OS_IMAGES: ReadonlyMap<string, string> = new Map([
  // dstack-0.6.7 (Dstack-TEE/dstack v0.6.7): Phala's gateway since gateway-stable-2026-12-19, rolled out 2026-12-21
  ["e6cd2f2dad00b90830f6e4b647d98056e580590adbf70b3449830c6e69de7ca5", "48a59e8f14f14fd48863d0225805bbf7956f078c7ebab069aa35bca620080aa67445f93a6bd635933e470e13507f65e1"],
  ["4597735f1a38ad8ec9f781356b88737fc052062deb7c9aaa4be89bf1b35643ca", "60320d6d5c7854d15d3321dc8f7754e534fce34bf69d593ea1c3c61b607c177cccad65c76c8def614ca684885191dc59"],
  ["8db40cb23008d6213668b5816702d100b37b859a8a5bfd18d938ae3a1b3715bd", "9381eb17a317a6ebabc892bd4601743106b3f7415f2a82fe73c24b1b12d9fb982a26e7c49632fe2fae01ffbae6bf5ea2"],
  ["3bb7d262416f47db06855d7b7cf7d380538747206014b3c0adcddfef9b7c4ef2", "23306759df272d2fb089f0d4d9241cfabc29f543010b7d98218580ac57a317f29e5cdfbcf5cbb3b4699d2ab68f88b0a9"],
  // dstack-nvidia-0.5.12 (meta-dstack v0.5.12): NEAR replicas still on it next to 0.5.15
  ["91fd5d69ccee3e5ea4f2aeb8c9b632c4358c4ecfc29ba1aa6fb1e402af209829", "47eb743b8bd069e71b6ab3cc6a7afbcd79fdd60bb6d4d630d0b6cd3746126ea4c074f0df8a517747bd1e23d4433ec9a6"],
  ["bd369a8c2f9edb2b52dad48ac8e0b32dde5f1337c423a506b48d07403a7d8033", "c936f709860155a455c519b505fe29bde21d1b778534a8f0b41b706b0f789eae2ea899e224fedb2331c18324aab4db93"],
  ["806a352e16175d90568de97dff563f31f680239e6b90e9b5b2e9141d0955b0d9", "87cd7e9dd097fa5ccdadf01c77ae4d86eb69debae40c7c9ecd2b0e0ff8ddb37ceeafd3607a0f49c7cfb81eeeaffa17c1"],
  ["6427f4f5ded88b72d326bd973e581c1689c5080c6444a0cf90fec7d9e4c8b92a", "dc15768ace33ac7ecd2f86dc032917ed0674d8218a8e138db68e16a4985b2fc4c4576a4b2c8697b83d2a88c990b6f855"],
  ["5d286131b20689d0d59bae1b34cd91cb78149016a9ef50afff51fb1a04cad5e4", "040e24a4f644add401d92cedf588eef268bce2089298feac2e54a0f63af63fef47028c2915af65b61ab6161294251614"],
]);

type Bytes = ArrayLike<number>;
type TdReport = { tdAttributes: Bytes; reportData: Bytes; mrTd: Bytes; mrConfigId: Bytes; rtMr0: Bytes; rtMr1: Bytes; rtMr2: Bytes; rtMr3: Bytes };
export type VerifiedQuote = { status: string; report: { asTd10(): TdReport | null | undefined; asTd15(): { base: TdReport } | null | undefined } };
export type QuoteVerifier = (quote: Uint8Array, pccs: string) => Promise<VerifiedQuote>;

/** Where evidence comes from: HeyRobin's evidence route and its relay of Intel's collateral. */
export interface EvidenceSource {
  pccs: string;
  get(provider: PrivateProviderName, query: Record<string, string>): Promise<Uint8Array>;
  /** Replaced in tests; the real Intel quote check by default. */
  verifyQuote?: QuoteVerifier;
  /** Replaced in tests; the real ACI report transcript by default. */
  reportTranscript?: typeof reportTranscript;
}

const realQuote: QuoteVerifier = (quote, pccs) => getCollateralAndVerify(quote, pccs) as unknown as Promise<VerifiedQuote>;
const quoteOf = (source: EvidenceSource) => source.verifyQuote ?? realQuote;

export function randomNonce(): string {
  return randomBytes(32).toString("hex");
}

async function evidenceJson(source: EvidenceSource, provider: PrivateProviderName, query: Record<string, string>): Promise<unknown> {
  return JSON.parse(new TextDecoder().decode(await source.get(provider, query)));
}

const line = (id: string, label: string, ok: boolean, detail?: string): VerificationCheck => ({ id, label, status: ok ? "pass" : "fail", ...(detail ? { detail } : {}) });
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
const tdOf = (verified: VerifiedQuote): TdReport | null => verified.report.asTd10() ?? verified.report.asTd15()?.base ?? null;

// Phala --------------------------------------------------------------------------------------------------------

export type PhalaIdentity = { keyset: WorkloadKeyset; digest: string; release: PhalaRelease; checks: VerificationCheck[] };
/** `releases`: the gateway's published releases. A machine that runs none of them is refused. */
export type PhalaVerifyOptions = { releases: readonly PhalaRelease[]; requireE2ee?: boolean };

/** TDX quote policy the ACI transcript leaves to callers: TDX type, debug off, UpToDate TCB, report_data binding. */
export async function verifyPhalaQuotePolicy(report: AttestationReport, source: EvidenceSource): Promise<{ ok: true; status: string; rtMr3: Uint8Array } | { ok: false; detail: string }> {
  const attestation = (report as { attestation?: { tee_type?: unknown; report_data?: unknown; evidence?: { quote?: unknown } } }).attestation;
  if (attestation?.tee_type !== "tdx") return { ok: false, detail: "Attestation is not a TDX report" };
  const quote = attestation.evidence?.quote;
  if (typeof quote !== "string" || !quote) return { ok: false, detail: "Report evidence carries no TDX quote" };
  const reportDataHex = attestation.report_data;
  if (typeof reportDataHex !== "string" || !/^[0-9a-f]{64}$/.test(reportDataHex)) return { ok: false, detail: "Report data is not 32 bytes of lowercase hex" };
  let verified: VerifiedQuote;
  try {
    verified = await quoteOf(source)(fromHex(quote.toLowerCase()), source.pccs);
  } catch (error) {
    return { ok: false, detail: `Quote did not verify: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (!ACCEPTED_TCB.has(verified.status)) return { ok: false, detail: `TDX TCB status ${verified.status} is not accepted` };
  const td = tdOf(verified);
  if (!td) return { ok: false, detail: "Verified quote is not a TDX TD report" };
  if ((td.tdAttributes[0] ?? 0) & 1) return { ok: false, detail: "TDX debug mode is on" };
  const expected = new Uint8Array(64);
  expected.set(fromHex(reportDataHex));
  if (!sameBytes(new Uint8Array(td.reportData), expected)) return { ok: false, detail: "Quote report_data does not bind the report" };
  return { ok: true, status: verified.status, rtMr3: new Uint8Array(td.rtMr3) };
}

/**
 * What the gateway measured of itself, read after its event log has been replayed into the verified quote's RTMR3.
 * The OS image stands against our own allowlist: `@phala/aci-verifier` 0.7.2 knows images up to dstack 0.5.9 and its newer
 * releases dropped the check, so its `policy-os` line is replaced by this one. The release stands against Phala's own.
 */
function phalaMeasuredLines(report: AttestationReport, rtMr3: Uint8Array | null, releases: readonly PhalaRelease[]): { os: VerificationCheck; runs: VerificationCheck; release: PhalaRelease | null } {
  const osLine = (ok: boolean, detail: string) => line("policy-os", "RTMR3 os-image-hash satisfies the production allowlist", ok, detail);
  const runsLine = (ok: boolean, detail: string) => line("policy-release", "RTMR3 compose-hash, app-id and key-provider are those of a published gateway release", ok, detail);
  const failed = (detail: string) => ({ os: osLine(false, detail), runs: runsLine(false, detail), release: null });
  if (!rtMr3) return failed("The quote did not verify, so its RTMR3 cannot be trusted");
  let replayed: ReturnType<typeof replayRtmr3>;
  try {
    replayed = replayRtmr3(parseEventLog((report as { attestation?: { evidence?: { event_log?: unknown } } }).attestation?.evidence?.event_log));
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  }
  if (!sameBytes(replayed.rtmr3, rtMr3)) return failed("Event log does not match RTMR3");
  const { hash, digest } = replayed.osImage;
  const os = PRODUCTION_DSTACK_OS_IMAGES.get(hash) === digest ? osLine(true, `OS-image hash ${hash}`) : osLine(false, `OS-image hash ${hash} is not a reviewed production image`);
  try {
    const release = releaseOf(replayed.measured, releases);
    return { os, runs: runsLine(true, `${release.name}, compose hash ${release.composeHash}`), release };
  } catch (error) {
    return { os, runs: runsLine(false, error instanceof Error ? error.message : String(error)), release: null };
  }
}

function validPhalaCompose(report: AttestationReport): boolean {
  const raw = (report as { attestation?: { evidence?: { app_compose?: unknown } } }).attestation?.evidence?.app_compose;
  if (typeof raw !== "string" || !raw.trim()) return false;
  try {
    const parsed = JSON.parse(raw) as { docker_compose_file?: unknown } | null;
    return Boolean(parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed.docker_compose_file === "string" && parsed.docker_compose_file.trim().length > 0);
  } catch {
    return false;
  }
}

/** The Phala gateway: TDX quote policy, the ACI transcript (id-1..4), the production OS, the published release, the measured compose, E2EE v2.1. */
export async function verifyPhalaReport(report: AttestationReport, nonce: string, source: EvidenceSource, options: PhalaVerifyOptions): Promise<PhalaIdentity> {
  const transcriptOf = source.reportTranscript ?? reportTranscript;
  const [quotePolicy, transcript] = await Promise.all([
    verifyPhalaQuotePolicy(report, source),
    transcriptOf(report, nonce, { acceptedComposeHashes: [], pccsUrl: source.pccs, requireProductionOs: false }),
  ]);
  const { os, runs, release } = phalaMeasuredLines(report, quotePolicy.ok ? quotePolicy.rtMr3 : null, options.releases);
  const checks: VerificationCheck[] = transcript.lines.filter((entry) => entry.id !== "policy-os").map((entry) => ({
    id: entry.id, label: entry.title, status: entry.status === "pass" ? "pass" as const : entry.status === "fail" ? "fail" as const : "skip" as const,
    ...((entry.detail ?? entry.reason) ? { detail: entry.detail ?? entry.reason } : {}),
  }));
  checks.splice(checks.findIndex((check) => check.id === "id-4") + 1, 0, os, runs);
  checks.push(line("tdx-policy", "TDX debug mode off and Intel TCB up to date", quotePolicy.ok, quotePolicy.ok ? `TCB ${quotePolicy.status}` : quotePolicy.detail));
  const composeValid = validPhalaCompose(report);
  checks.push(line("compose-manifest", "Measured workload compose manifest is valid", composeValid));
  const { keyset, workloadKeysetDigest } = transcript.verification;
  const required = IDENTITY_LINES.every((id) => checks.find((entry) => entry.id === id)?.status === "pass");
  const requireE2ee = options.requireE2ee !== false;
  // Read from the keyset the quote binds, not from the report's own list of versions, which anybody on the way could change.
  const e2ee = !requireE2ee || keyset?.e2ee_public_keys?.some((key) => key.algo === PHALA_E2EE_ALGORITHM) === true;
  if (requireE2ee) checks.push(line("e2ee", "The attested keyset holds a key for E2EE v2.1", e2ee));
  if (!quotePolicy.ok || !composeValid || !release || !transcript.verification.ok || !keyset || !workloadKeysetDigest || !required || !e2ee || checks.some((check) => check.status === "fail")) {
    throw new VerificationError("Phala's attestation did not verify, so nothing was sent.", checks);
  }
  return { keyset, digest: workloadKeysetDigest, release, checks };
}

/** The Phala gateway from a fresh nonce of this machine's own. */
export async function verifyPhalaGateway(source: EvidenceSource): Promise<PhalaIdentity> {
  const nonce = randomNonce();
  const [report, list] = await Promise.all([evidenceJson(source, "phala", { kind: "attestation", nonce }), evidenceJson(source, "phala", { kind: "releases" })]);
  return verifyPhalaReport(report as AttestationReport, nonce, source, { releases: releasesOf(list) });
}

/** The receipt for one answer: signed by the attested keyset, bound to the exact request and response. */
export async function verifyPhalaAnswer(
  source: EvidenceSource,
  identity: PhalaIdentity,
  input: { receiptId: string; model: string; plaintextBody: string; wire: Uint8Array },
  options: { knownIdentities?: readonly PhalaIdentity[]; onRefresh?: (fresh: PhalaIdentity) => void } = {},
): Promise<VerificationCheck[]> {
  const receipt = (await evidenceJson(source, "phala", { kind: "receipt", id: input.receiptId })) as ReceiptEnvelope;
  let signed = await verifyReceipt(receipt, identity.keyset, identity.digest);
  if (!signed.ok && options.knownIdentities?.length) {
    for (const candidate of options.knownIdentities) {
      if (candidate.digest === identity.digest) continue;
      const attempt = await verifyReceipt(receipt, candidate.keyset, candidate.digest);
      if (attempt.ok) {
        identity = candidate;
        signed = attempt;
        break;
      }
    }
  }
  if (!signed.ok) {
    // The gateway can answer from another instance or a newer release; check once more against a fresh attestation.
    identity = await verifyPhalaGateway(source);
    options.onRefresh?.(identity);
    signed = await verifyReceipt(receipt, identity.keyset, identity.digest);
  }
  const payload = signed.payload;
  const mismatch = !signed.ok ? "the signature or keyset digest did not verify"
    : payload?.receipt_id !== input.receiptId ? "it names another receipt"
    : payload.model !== input.model ? "it names another model"
    : payload.method !== "POST" || payload.endpoint !== "/v1/chat/completions" ? "it names another endpoint"
    : null;
  if (mismatch || !payload) throw new VerificationError("The receipt for this answer did not verify.", [line("receipt", "Receipt signed by the attested keyset", false, `Not verified: ${mismatch}.`)]);
  const upstream = payload.event_log.find((event) => event.type === "upstream.verified" && event.result === "verified");
  if (upstream?.required !== true || typeof upstream.session_id !== "string") {
    throw new VerificationError("The model did not run in a verified confidential session.", [line("upstream", "Verified confidential session", false)]);
  }
  const session = await evidenceJson(source, "phala", { kind: "session", id: upstream.session_id });
  const transcript = await receiptTranscript(receipt, identity.keyset, identity.digest, input.plaintextBody, input.wire, { session: session as never, requiresVerified: true, serving: "aggregator" });
  const checks = transcript.lines.filter((entry) => entry.id !== "receipt-note").map((entry): VerificationCheck => ({
    id: entry.id, label: entry.title, status: entry.status === "pass" ? "pass" : "fail", ...((entry.detail ?? entry.reason) ? { detail: entry.detail ?? entry.reason } : {}),
  }));
  if (checks.some((check) => check.status !== "pass")) throw new VerificationError("The answer's evidence did not verify.", checks);
  return checks;
}

// NEAR ---------------------------------------------------------------------------------------------------------

export type NearReport = {
  model?: string; model_name?: string; signing_address?: string; signing_algo?: string; intel_quote?: string; request_nonce?: string;
  event_log?: unknown; info?: { tcb_info?: unknown }; tls_cert_fingerprint?: string | null;
  compose_manager_attestation?: { actions?: unknown; actions_hash?: unknown; nonce?: unknown; quote?: unknown };
};
export type DeployedCompose = { commit: string; file: string; fileSha256: string };
export type NearVerifyOptions = {
  model?: string;
  allowedOsImages?: ReadonlyMap<string, string>;
  allowedComposeHashes?: readonly string[];
  allowedMrTds?: readonly string[];
  composeFile?: (deployed: DeployedCompose) => Promise<Uint8Array>;
};

/** The action log's canonical JSON as compose-manager hashes it: sorted keys, no whitespace, nulls and empty arrays left out. */
export function canonicalActions(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalActions).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== null && item !== undefined && !(Array.isArray(item) && item.length === 0))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalActions(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const HEX_64 = /^[0-9a-f]{64}$/;
/** A plain relative path to a YAML compose file in NEAR's compose repository. */
export const NEAR_COMPOSE_PATH = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+){0,4}\.ya?ml$/;
/** At most this many newest running compose files are fetched to find the one that serves the model. */
const MAX_COMPOSE_FILES = 16;

type ComposeAction = { action?: unknown; commit?: unknown; file?: unknown; file_sha256?: unknown; services?: unknown };

/** The compose files still running after replaying the log, newest first; an entry that can't be checked is refused. */
function runningComposeFiles(actions: readonly ComposeAction[]): DeployedCompose[] {
  const state = new Map<string, { services: Set<string> | "all"; deployed: DeployedCompose; order: number }>();
  actions.forEach((entry, order) => {
    if (entry?.action !== "compose_up" && entry?.action !== "compose_down") return;
    if (typeof entry.file !== "string" || !NEAR_COMPOSE_PATH.test(entry.file)) throw new Error("Compose-manager log names a compose file that is not a plain path");
    const services = Array.isArray(entry.services) ? entry.services.filter((name): name is string => typeof name === "string") : [];
    const known = state.get(entry.file);
    if (entry.action === "compose_up") {
      const commit = String(entry.commit ?? "").toLowerCase();
      const fileSha256 = String(entry.file_sha256 ?? "").toLowerCase();
      if (!/^[0-9a-f]{40}$/.test(commit) || !HEX_64.test(fileSha256)) throw new Error("Compose-manager log has a compose_up without a full commit and file hash");
      const running = services.length === 0 || known?.services === "all" ? "all" : new Set([...(known?.services ?? []), ...services]);
      state.set(entry.file, { services: running, deployed: { commit, file: entry.file, fileSha256 }, order });
    } else if (known) {
      if (services.length === 0) state.delete(entry.file);
      else if (known.services !== "all") {
        for (const name of services) known.services.delete(name);
        if (known.services.size === 0) state.delete(entry.file);
      }
    }
  });
  return [...state.values()].sort((a, b) => b.order - a.order).map((entry) => entry.deployed);
}

/** NEAR's compose-manager evidence for a model report whose TD already verified: same CVM, its own quote, our nonce. */
async function verifyComposeManager(attestation: NearReport["compose_manager_attestation"], td: TdReport, nonce: string, source: EvidenceSource): Promise<DeployedCompose[]> {
  if (!attestation || !Array.isArray(attestation.actions) || typeof attestation.quote !== "string") {
    throw new Error("Measured app_compose names no model and the report carries no compose-manager attestation");
  }
  if (!HEX_64.test(nonce)) throw new Error("Nonce must be 32 bytes of lowercase hex");
  if (String(attestation.nonce ?? "").toLowerCase() !== nonce) throw new Error("Compose-manager attestation is not for this nonce");
  if (typeof attestation.actions_hash !== "string" || !HEX_64.test(attestation.actions_hash.toLowerCase())) throw new Error("Compose-manager attestation is missing its action log hash");
  // Our own hash of the log is what the quote must bind; the report's `actions_hash` field is cross-checked first.
  const actionsHash = sha256(new TextEncoder().encode(canonicalActions(attestation.actions)));
  if (attestation.actions_hash.toLowerCase() !== toHex(actionsHash)) throw new Error("Compose-manager action log does not match its hash");
  const verified = await quoteOf(source)(fromHex(attestation.quote.toLowerCase()), source.pccs);
  if (!ACCEPTED_TCB.has(verified.status)) throw new Error(`Compose-manager TCB status ${verified.status}`);
  const manager = tdOf(verified);
  if (!manager) throw new Error("Compose-manager quote is not a TDX quote");
  if ((manager.tdAttributes[0] ?? 0) & 1) throw new Error("Compose-manager TDX debug mode is on");
  for (const field of ["mrTd", "mrConfigId", "rtMr0", "rtMr1", "rtMr2", "rtMr3"] as const) {
    const ours = new Uint8Array(manager[field]);
    if (ours.length !== 48 || !sameBytes(ours, new Uint8Array(td[field]))) throw new Error(`Compose-manager quote is from another machine (${field} differs)`);
  }
  const expected = new Uint8Array(64);
  expected.set(actionsHash);
  expected.set(fromHex(nonce), 32);
  if (!sameBytes(new Uint8Array(manager.reportData), expected)) throw new Error("Compose-manager quote does not bind its action log and this nonce");
  const running = runningComposeFiles(attestation.actions as ComposeAction[]);
  if (running.length === 0) throw new Error("Compose-manager log has no running compose file");
  return running;
}

type DstackEvent = { imr?: number; event_type?: number; event?: string; event_payload?: string; digest?: string };

function parseEventLog(eventLog: unknown): DstackEvent[] {
  const parsed: unknown = typeof eventLog === "string" ? JSON.parse(eventLog) : eventLog;
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error("Event log is empty or malformed");
  return parsed as DstackEvent[];
}

function replayRtmr3(events: readonly DstackEvent[]): { rtmr3: Uint8Array; osImage: { hash: string; digest: string }; composeHash: string; measured: Measured } {
  const measured = new Map<string, string[]>();
  let rtmr3: Uint8Array = new Uint8Array(48);
  let beforeSystemReady = true;
  let osImage: { hash: string; digest: string } | undefined;
  let composeHash: string | undefined;
  for (const event of events) {
    if (event.imr !== 3) continue;
    const type = new Uint8Array(4);
    const eventType = event.event_type ?? 0;
    new DataView(type.buffer).setUint32(0, eventType, true);
    const name = event.event ?? "";
    const payloadHex = (event.event_payload ?? "").toLowerCase();
    const digest = sha384(new Uint8Array([...type, 58, ...new TextEncoder().encode(name), 58, ...fromHex(payloadHex)]));
    const digestHex = toHex(digest);
    if (event.digest && event.digest.toLowerCase() !== digestHex) throw new Error(`Event ${name} digest mismatch`);
    rtmr3 = sha384(new Uint8Array([...rtmr3, ...digest]));
    if (beforeSystemReady && eventType === DSTACK_RUNTIME_EVENT_TYPE) {
      measured.set(name, [...(measured.get(name) ?? []), payloadHex]);
      if (name === "system-ready") beforeSystemReady = false;
      else if (name === "os-image-hash") {
        if (osImage !== undefined) throw new Error("Event log carries multiple os-image-hash events");
        osImage = { hash: payloadHex, digest: digestHex };
      } else if (name === "compose-hash") {
        if (composeHash !== undefined) throw new Error("Event log carries multiple compose-hash events");
        composeHash = payloadHex;
      }
    }
  }
  if (!rtmr3.some((byte) => byte !== 0)) throw new Error("RTMR3 is unextended");
  if (!osImage) throw new Error("Event log carries no pre-system-ready os-image-hash event");
  if (!composeHash) throw new Error("Event log carries no pre-system-ready compose-hash event");
  return { rtmr3, osImage, composeHash, measured };
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function modelTokenCandidates(model: string): string[] {
  const candidates = [model.trim()];
  const slash = model.lastIndexOf("/");
  if (slash >= 0 && slash < model.length - 1) candidates.push(model.slice(slash + 1).trim());
  return candidates.filter(Boolean);
}

/** Whether the measured `app_compose` binds the requested model (full id or its last segment, whole token, any case). */
export function composeBindsModel(appCompose: string, model: string): boolean {
  for (const candidate of modelTokenCandidates(model)) {
    const pattern = new RegExp(`(?<![A-Za-z0-9._-])${escapeRegex(candidate)}(?![A-Za-z0-9._-])`, "i");
    if (pattern.test(appCompose)) return true;
  }
  return false;
}

/**
 * The names LoRA adapters are served under, from each vLLM `--lora-modules` or SGLang `--lora-paths` argument: JSON
 * entries (`{"name": "<id>", "path": …}`, also escaped inside a JSON-array command) and `<id>=<path>` entries. An
 * argument runs until the next `--flag`, or the next YAML key or list item, whichever comes first.
 */
function loraModuleNames(text: string): string[] {
  const names: string[] = [];
  for (const flag of text.matchAll(/--lora-(?:modules|paths)(?![A-Za-z0-9-])/gi)) {
    const rest = text.slice((flag.index ?? 0) + flag[0].length, (flag.index ?? 0) + flag[0].length + 4096);
    const ends = [/\s["'\\]*--[A-Za-z]/.exec(rest), /\n\s*(?:-\s|[A-Za-z_][\w.-]*:(?:\s|$))/.exec(rest)].flatMap((found) => (found ? [found.index] : []));
    const span = ends.length ? rest.slice(0, Math.min(...ends)) : rest;
    for (const json of span.matchAll(/\\?"name\\?"\s*:\s*\\?"([^"\\]+)\\?"/g)) names.push(json[1]!);
    for (const pair of span.matchAll(/(?<![A-Za-z0-9._/:-])([A-Za-z0-9._/-]+)=(?=[^\s'"=])/g)) names.push(pair[1]!);
  }
  return names;
}

/**
 * Whether a deployed compose file actually runs the model: `#` comments are stripped, then the file must name it with
 * a `--served-model-name` or `--model` argument (JSON array, spaced or `=` form), or serve it as a LoRA adapter through
 * `--lora-modules` (vLLM) or `--lora-paths` (SGLang) under exactly that name. A comment-only mention does not count.
 */
export function composeFileRunsModel(composeText: string, model: string): boolean {
  const withoutComments = composeText.replace(/^\s*#.*$/gm, "").replace(/(\s)#.*$/gm, "$1");
  const candidates = modelTokenCandidates(model);
  for (const candidate of candidates) {
    const pattern = new RegExp(String.raw`--(?:served-model-name|model)(?:\s*=\s*|\s+|["']\s*,\s*["']\s*)["']?${escapeRegex(candidate)}(?![A-Za-z0-9._-])`, "i");
    if (pattern.test(withoutComments)) return true;
  }
  const lora = loraModuleNames(withoutComments).map((name) => name.trim().toLowerCase());
  return candidates.some((candidate) => lora.includes(candidate.toLowerCase()));
}

/** One NEAR model report: quote, debug bit, MRTD, report data (signer then nonce), compose, RTMR3, OS image, model. */
export async function verifyNearReport(report: NearReport, nonce: string, source: EvidenceSource, options: NearVerifyOptions = {}): Promise<string> {
  if (!HEX_64.test(nonce)) throw new Error("Nonce must be 32 bytes of lowercase hex");
  if (report.signing_algo !== "ed25519" || !report.signing_address || !report.intel_quote) throw new Error("Report is not an Ed25519 model report");
  const reportModel = report.model ?? report.model_name;
  if (options.model && typeof reportModel === "string" && reportModel.toLowerCase() !== options.model.toLowerCase()) throw new Error(`Report names model ${reportModel}, expected ${options.model}`);
  const identity = fromHex(report.signing_address.toLowerCase().replace(/^0x/, ""));
  if (identity.length !== 32) throw new Error("Signing identity is not an Ed25519 key");
  const verified = await quoteOf(source)(fromHex(report.intel_quote.toLowerCase()), source.pccs);
  if (!ACCEPTED_TCB.has(verified.status)) throw new Error(`TCB status ${verified.status}`);
  const td = tdOf(verified);
  if (!td) throw new Error("Quote is not a TDX quote");
  if ((td.tdAttributes[0] ?? 0) & 1) throw new Error("TDX debug mode is on");
  const mrTd = new Uint8Array(td.mrTd);
  if (!mrTd.some((byte) => byte !== 0)) throw new Error("MRTD is zero");
  if (options.allowedMrTds?.length && !options.allowedMrTds.some((allowed) => allowed.toLowerCase() === toHex(mrTd))) throw new Error(`MRTD ${toHex(mrTd)} is not in the allowed set`);
  if (report.tls_cert_fingerprint) throw new Error("A TLS-bound report was not requested");
  const expected = new Uint8Array(64);
  expected.set(identity);
  expected.set(fromHex(nonce), 32);
  if (!sameBytes(new Uint8Array(td.reportData), expected)) throw new Error("Report data does not bind the signer and nonce");
  if ((report.request_nonce ?? "").toLowerCase() !== nonce) throw new Error("Echoed nonce does not match");
  const tcb = (typeof report.info?.tcb_info === "string" ? JSON.parse(report.info.tcb_info) : report.info?.tcb_info) as { app_compose?: string } | undefined;
  if (typeof tcb?.app_compose !== "string" || !tcb.app_compose.trim()) throw new Error("Report has no measured app_compose");
  const composeDigest = sha256(new TextEncoder().encode(tcb.app_compose));
  const composeHash = toHex(composeDigest);
  if (options.allowedComposeHashes?.length && !options.allowedComposeHashes.some((allowed) => allowed.toLowerCase() === composeHash)) throw new Error(`Compose hash ${composeHash} is not in the allowed set`);
  const config = new Uint8Array(48);
  config[0] = 1;
  config.set(composeDigest, 1);
  if (!sameBytes(new Uint8Array(td.mrConfigId), config)) throw new Error("MRCONFIGID does not match app_compose");
  const replayed = replayRtmr3(parseEventLog(report.event_log));
  if (!sameBytes(replayed.rtmr3, new Uint8Array(td.rtMr3))) throw new Error("Event log does not match RTMR3");
  if (replayed.composeHash !== composeHash) throw new Error("Measured compose-hash does not match app_compose");
  if ((options.allowedOsImages ?? PRODUCTION_DSTACK_OS_IMAGES).get(replayed.osImage.hash) !== replayed.osImage.digest) {
    throw new Error(`OS-image hash ${replayed.osImage.hash} is not a reviewed production image`);
  }
  if (options.model && !composeBindsModel(tcb.app_compose, options.model)) {
    // NEAR's newer enclaves measure a model-agnostic app_compose and deploy the model through compose-manager.
    if (!report.compose_manager_attestation) throw new Error(`Measured app_compose does not bind model ${options.model}`);
    const running = await verifyComposeManager(report.compose_manager_attestation, td, nonce, source);
    if (!options.composeFile) throw new Error("The deployed compose file could not be fetched to check its model");
    const newest = running.slice(0, MAX_COMPOSE_FILES);
    let bound = false;
    for (const deployed of newest) {
      const bytes = await options.composeFile(deployed);
      // A running file that isn't what the log attests fails the report, whichever file serves the model.
      if (toHex(sha256(bytes)) !== deployed.fileSha256) throw new Error(`Deployed ${deployed.file} does not match its attested hash`);
      if (composeFileRunsModel(new TextDecoder().decode(bytes), options.model)) {
        bound = true;
        break;
      }
    }
    if (!bound) {
      if (running.length > newest.length) throw new Error(`No running compose file among the ${newest.length} newest runs model ${options.model} (${running.length} running)`);
      throw new Error(`No running compose file runs model ${options.model}`);
    }
  }
  return toHex(identity);
}

export type NearIdentity = { modelKey: string; signers: Set<string>; checks: VerificationCheck[] };

/** Every NEAR attestation candidate for the model, from a fresh nonce; a verified key to seal to. */
export async function verifyNearModel(source: EvidenceSource, model: string): Promise<NearIdentity> {
  const nonce = randomNonce();
  const json = await evidenceJson(source, "near", { kind: "attestation", nonce, model });
  const candidates = ((json as { model_attestations?: NearReport[] }).model_attestations ?? []).slice(0, MAX_NEAR_ATTESTATIONS);
  if (candidates.length === 0) throw new VerificationError("NEAR returned no model attestation, so nothing was sent.", [line("reports", "Model attestation present", false)]);
  const fetched = new Map<string, Promise<Uint8Array>>();
  const composeFile = ({ commit, file }: DeployedCompose) => {
    const key = `${commit}/${file}`;
    let bytes = fetched.get(key);
    if (!bytes) {
      bytes = source.get("near", { kind: "compose", commit, file });
      fetched.set(key, bytes);
    }
    return bytes;
  };
  const signers = new Set<string>();
  const failures: string[] = [];
  for (const candidate of candidates) {
    try {
      signers.add(await verifyNearReport(candidate, nonce, source, { model, composeFile }));
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  const ok = signers.size > 0 && failures.length === 0;
  const checks: VerificationCheck[] = [
    line("quote", "Intel TDX quote verifies to Intel's root, TCB up to date", ok, failures[0]),
    line("binding", "Report binds the model key and this machine's nonce", ok),
    line("compose", "Measured configuration and RTMR3 event log match", ok),
    { id: "gpu", label: "NVIDIA GPU attestation", status: "skip", detail: "Not checked here yet" },
  ];
  if (!ok) throw new VerificationError("NEAR's model attestation did not verify, so nothing was sent.", checks);
  return { modelKey: [...signers][0]!, signers, checks };
}

/** NEAR's signature over `<model>:<sha256 request>:<sha256 response>` by an attested model key. */
export async function verifyNearAnswer(
  source: EvidenceSource,
  identity: NearIdentity,
  input: { chatId: string; model: string; requestBytes: Uint8Array; responseBytes: Uint8Array },
  options: { onRefresh?: (fresh: NearIdentity) => void } = {},
): Promise<VerificationCheck[]> {
  const signed = (await evidenceJson(source, "near", { kind: "signature", id: input.chatId, model: input.model })) as Record<string, unknown>;
  const expected = `${input.model}:${toHex(sha256(input.requestBytes))}:${toHex(sha256(input.responseBytes))}`;
  const signer = String(signed.signing_address ?? "").toLowerCase().replace(/^0x/, "");
  const bound = signed.text === expected && signed.signature_kind === "provider_tee" && signed.signing_algo === "ed25519";
  let valid = false;
  try {
    valid = bound && ed25519.verify(fromHex(String(signed.signature).toLowerCase().replace(/^0x/, "")), new TextEncoder().encode(expected), fromHex(signer));
  } catch {
    valid = false;
  }
  let attested = identity.signers.has(signer);
  if (bound && valid && !attested) {
    // Another attested replica or a rotated model key may have answered: attest once more before failing.
    try {
      const refreshed = await verifyNearModel(source, input.model);
      options.onRefresh?.(refreshed);
      attested = refreshed.signers.has(signer);
    } catch {
      attested = false;
    }
  }
  const checks = [
    line("binding", "Signature covers this exact request and response", bound),
    line("signature", "Ed25519 signature by the model enclave", valid),
    line("attested", "Signer is the attested model key", attested),
  ];
  if (checks.some((check) => check.status !== "pass")) throw new VerificationError("The answer's signature did not verify.", checks);
  return checks;
}
