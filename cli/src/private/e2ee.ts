/**
 * Sealing a conversation to an attested enclave key, and opening the sealed answer, as the browser does
 * (web/src/lib/private-chat/phala-e2ee.ts and near-e2ee.ts):
 *
 * - Phala ACI E2EE v2: X25519, HKDF-SHA256, AES-256-GCM. Each field gets a fresh ephemeral key and an AAD that binds
 *   the model, its JSON path, a request nonce and a timestamp, so the relay can neither read nor move it.
 * - NEAR encryption v2: the model's Ed25519 key as X25519, HKDF-SHA256 ("ed25519_encryption"), XChaCha20-Poly1305,
 *   wire format [ephemeral 32][nonce 24][ciphertext+tag].
 *
 * The client keys made here never leave this process.
 */
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { jcsBytes } from "@phala/aci-verifier";
import type { webcrypto } from "node:crypto";
import { fromHex, toHex, type ChatTurn } from "./wire.ts";

const subtle = globalThis.crypto.subtle;
const random = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));
const strict = new TextDecoder("utf-8", { fatal: true });

// Phala --------------------------------------------------------------------------------------------------------

export const PHALA_E2EE_ALGORITHM = "x25519-aes-256-gcm-hkdf-sha256";
const PHALA_INFO = new TextEncoder().encode("aci.e2ee.v2.x25519");
/** 32-byte ephemeral key + 12-byte nonce + 16-byte tag. */
export const PHALA_SEALED_OVERHEAD = 60;

export type PhalaKeyset = { not_after: number; e2ee_public_keys: { key_id?: string; algo: string; public_key: string }[] };
export type PhalaContext = { model: string; nonce: string; timestamp: number };

/** The AAD a Phala field is sealed under: its purpose, the model, its JSON path, the nonce and time, and the answer's id. */
export function phalaFieldAad(context: PhalaContext, field: string, responseId?: string): Uint8Array<ArrayBuffer> {
  return new Uint8Array(jcsBytes({
    purpose: responseId === undefined ? "aci.e2ee.request.v2" : "aci.e2ee.response.v2",
    algo: PHALA_E2EE_ALGORITHM,
    model: context.model,
    field,
    nonce: context.nonce,
    ts: context.timestamp,
    ...(responseId === undefined ? {} : { id: responseId }),
  }));
}

async function aesKey(secret: Uint8Array, publicBytes: Uint8Array): Promise<webcrypto.CryptoKey> {
  const shared = new Uint8Array(x25519.getSharedSecret(secret, publicBytes));
  // An all-zero shared secret means a low-order public key: refuse it rather than derive a known key.
  if (shared.every((byte) => byte === 0)) throw new Error("Invalid X25519 public key");
  const material = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: PHALA_INFO }, material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function encryptPhalaField(publicKeyHex: string, plaintext: string, aad: Uint8Array<ArrayBuffer>): Promise<string> {
  const ephemeral = x25519.utils.randomSecretKey();
  const nonce = random(12);
  const key = await aesKey(ephemeral, fromHex(publicKeyHex));
  const sealed = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, key, new TextEncoder().encode(plaintext)));
  const out = new Uint8Array(32 + 12 + sealed.length);
  out.set(x25519.getPublicKey(ephemeral));
  out.set(nonce, 32);
  out.set(sealed, 44);
  return toHex(out);
}

export async function decryptPhalaField(privateKey: Uint8Array, sealedHex: string, aad: Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = fromHex(sealedHex);
  if (bytes.length < PHALA_SEALED_OVERHEAD) throw new Error("Encrypted field is truncated");
  const key = await aesKey(privateKey, bytes.slice(0, 32));
  return strict.decode(await subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(32, 44), additionalData: aad }, key, bytes.slice(44)));
}

/** The attested gateway key for E2EE v2, refusing an expired keyset. */
export function phalaE2eeKey(keyset: PhalaKeyset, now = Date.now()): string {
  if (keyset.not_after * 1000 <= now) throw new Error("The attested keyset has expired");
  const key = keyset.e2ee_public_keys.find((entry) => entry.algo === PHALA_E2EE_ALGORITHM);
  if (!key || !/^[0-9a-f]{64}$/.test(key.public_key)) throw new Error("The attestation carries no X25519 E2EE key");
  return key.public_key;
}

export type SealedPhalaRequest = { body: string; plaintextBody: string; headers: Record<string, string>; context: PhalaContext; privateKey: Uint8Array };

export async function sealPhalaChat(keyset: PhalaKeyset, input: { model: string; turns: ChatTurn[]; maxTokens: number }): Promise<SealedPhalaRequest> {
  const gatewayKey = phalaE2eeKey(keyset);
  const context: PhalaContext = { model: input.model, nonce: toHex(random(32)), timestamp: Math.floor(Date.now() / 1000) };
  const client = x25519.utils.randomSecretKey();
  const plaintext = {
    model: input.model,
    messages: input.turns.map((turn) => ({ role: turn.role, content: turn.content })),
    max_tokens: input.maxTokens,
    stream: false,
    provider: { aci_verified: true, zdr: true },
  };
  const messages = await Promise.all(input.turns.map(async (turn, index) => ({
    role: turn.role,
    content: await encryptPhalaField(gatewayKey, turn.content, phalaFieldAad(context, `messages.${index}.content`)),
  })));
  return {
    body: JSON.stringify({ ...plaintext, messages }),
    plaintextBody: JSON.stringify(plaintext),
    context,
    privateKey: client,
    headers: {
      "x-e2ee-version": "2",
      "x-client-pub-key": toHex(x25519.getPublicKey(client)),
      "x-model-pub-key": gatewayKey,
      "x-e2ee-nonce": context.nonce,
      "x-e2ee-timestamp": String(context.timestamp),
    },
  };
}

/** Opens a non-streamed completion: the text and reasoning of choice 0. Refuses anything but sealed text. */
export async function openPhalaCompletion(privateKey: Uint8Array, context: PhalaContext, frame: { id?: unknown; choices?: unknown }): Promise<{ content: string; reasoning: string }> {
  if (!Array.isArray(frame.choices)) throw new Error("The answer has no choices");
  const responseId = typeof frame.id === "string" ? frame.id : "";
  const result = { content: "", reasoning: "" };
  for (const [position, raw] of frame.choices.entries()) {
    if (!raw || typeof raw !== "object") throw new Error("Invalid completion choice");
    const choice = raw as Record<string, unknown>;
    const index = choice.index ?? position;
    if (!Number.isInteger(index) || (index as number) < 0) throw new Error("Invalid choice index");
    const member = "delta" in choice ? "delta" : "message";
    const message = choice[member] as Record<string, unknown> | undefined;
    if (!message || typeof message !== "object") throw new Error("Invalid completion message");
    const toolCalls = message.tool_calls;
    if ((toolCalls != null && !(Array.isArray(toolCalls) && toolCalls.length === 0)) || message.function_call != null || message.audio != null) {
      throw new Error("Only sealed text answers are supported");
    }
    if (index !== 0) continue;
    for (const field of ["content", "reasoning", "reasoning_content"] as const) {
      const value = message[field];
      if (value === undefined || value === null || (value === "" && member === "delta")) continue;
      if (typeof value !== "string") throw new Error("Invalid encrypted completion field");
      const clear = await decryptPhalaField(privateKey, value, phalaFieldAad(context, `choices.${index}.${member}.${field}`, responseId));
      result[field === "content" ? "content" : "reasoning"] += clear;
    }
  }
  return result;
}

// NEAR ---------------------------------------------------------------------------------------------------------

const NEAR_INFO = new TextEncoder().encode("ed25519_encryption");
/** 32-byte ephemeral key + 24-byte nonce + 16-byte tag. */
export const NEAR_SEALED_OVERHEAD = 72;

const nearKey = (secret: Uint8Array, publicKey: Uint8Array) => hkdf(sha256, x25519.getSharedSecret(secret, publicKey), undefined, NEAR_INFO, 32);

export function sealForNearModel(plaintext: string, modelEd25519Hex: string): string {
  const modelX25519 = ed25519.utils.toMontgomery(fromHex(modelEd25519Hex));
  const ephemeral = x25519.utils.randomSecretKey();
  const nonce = random(24);
  const sealed = xchacha20poly1305(nearKey(ephemeral, modelX25519), nonce).encrypt(new TextEncoder().encode(plaintext));
  const out = new Uint8Array(32 + 24 + sealed.length);
  out.set(x25519.getPublicKey(ephemeral));
  out.set(nonce, 32);
  out.set(sealed, 56);
  return toHex(out);
}

export function openFromNearModel(sealedHex: string, clientX25519Secret: Uint8Array): string {
  const bytes = fromHex(sealedHex);
  if (bytes.length < NEAR_SEALED_OVERHEAD) throw new Error("Encrypted field is truncated");
  return strict.decode(xchacha20poly1305(nearKey(clientX25519Secret, bytes.slice(0, 32)), bytes.slice(32, 56)).decrypt(bytes.slice(56)));
}

export type SealedNearRequest = { body: string; headers: Record<string, string>; clientX25519Secret: Uint8Array };

export function sealNearChat(modelKeyHex: string, input: { model: string; turns: ChatTurn[]; maxTokens: number }): SealedNearRequest {
  if (!/^[0-9a-f]{64}$/.test(modelKeyHex)) throw new Error("The attested model key is not an Ed25519 key");
  const clientSecret = ed25519.utils.randomSecretKey();
  const body = {
    model: input.model,
    messages: input.turns.map((turn) => ({ role: turn.role, content: sealForNearModel(turn.content, modelKeyHex) })),
    max_tokens: input.maxTokens,
    stream: false,
  };
  return {
    body: JSON.stringify(body),
    clientX25519Secret: ed25519.utils.toMontgomerySecret(clientSecret),
    headers: {
      "x-signing-algo": "ed25519",
      "x-client-pub-key": toHex(ed25519.getPublicKey(clientSecret)),
      "x-model-pub-key": modelKeyHex,
      "x-encryption-version": "2",
    },
  };
}

export function openNearCompletion(frame: { choices?: unknown }, clientX25519Secret: Uint8Array): { content: string; reasoning: string } {
  if (!Array.isArray(frame.choices) || frame.choices.length === 0) throw new Error("The answer has no choices");
  const message = (frame.choices[0] as { message?: Record<string, unknown> }).message;
  if (!message || typeof message !== "object") throw new Error("Invalid completion message");
  if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) throw new Error("Only sealed text answers are supported");
  const open = (value: unknown) => (typeof value === "string" && value !== "" ? openFromNearModel(value, clientX25519Secret) : "");
  return { content: open(message.content), reasoning: open(message.reasoning_content) || open(message.reasoning) };
}
