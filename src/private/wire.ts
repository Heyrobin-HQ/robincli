/** Shapes and encodings for sealed Private turns, as the browser and the relay use them (web/src/lib/private-chat/wire.ts). */

export type ChatTurn = { role: "system" | "user" | "assistant"; content: string };

export const PRIVATE_PROVIDERS = ["phala", "near"] as const;
export type PrivateProviderName = (typeof PRIVATE_PROVIDERS)[number];

/** The relay refuses bodies over this, so the CLI refuses earlier with a clear message. */
export const MAX_PRIVATE_REQUEST_BYTES = 4_500_000;
export const MAX_PRIVATE_TURNS = 64;

export function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");
}

export function fromHex(value: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[0-9a-f]{2})*$/.test(value)) throw new Error("Invalid hex encoding");
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** One line of the evidence behind a Private answer. */
export type VerificationCheck = { id: string; label: string; status: "pass" | "fail" | "skip"; detail?: string };

/** What the relay says it checked before billing an answer. The CLI checks again on its own. */
export type RelayVerdict = { verified: boolean; charged: string; checks: VerificationCheck[] };

/** A check failed: nothing was sent, or the answer is not shown. */
export class VerificationError extends Error {
  readonly checks: VerificationCheck[];
  constructor(message: string, checks: VerificationCheck[]) {
    super(message);
    this.checks = checks;
  }
}

/** The relay or the evidence route refused. */
export class PrivateRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly checks: VerificationCheck[];
  constructor(message: string, code: string, status: number, checks: VerificationCheck[] = []) {
    super(message);
    this.code = code;
    this.status = status;
    this.checks = checks;
  }
}
