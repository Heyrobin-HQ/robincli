/**
 * NEAR AI Cloud model E2EE (encryption version 2, ed25519), per docs.near.ai/cloud/guides/e2ee-chat-completions:
 * the model's attested Ed25519 key is converted to X25519, each field is sealed with a fresh ephemeral X25519 key,
 * HKDF-SHA256 ("ed25519_encryption") and XChaCha20-Poly1305, wire format [ephemeral 32][nonce 24][ciphertext+tag].
 * The answer is sealed the same way to the client's Ed25519 key generated here.
 */
import { ed25519, x25519 } from "@noble/curves/ed25519.js";
import { xchacha20, xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { fromHex, hasSealedImage, PRIVATE_MODEL_NO_VISION, toHex, type ChatTurn } from "./wire.ts";

const INFO = new TextEncoder().encode("ed25519_encryption");
/** 32-byte ephemeral key + 24-byte nonce + 16-byte tag. */
export const NEAR_SEALED_OVERHEAD = 72;
const decoder = new TextDecoder("utf-8", { fatal: true });

function symmetricKey(secret: Uint8Array, publicKey: Uint8Array): Uint8Array {
  const shared = x25519.getSharedSecret(secret, publicKey);
  if (shared.every((byte) => byte === 0)) throw new Error("Invalid X25519 public key");
  return hkdf(sha256, shared, undefined, INFO, 32);
}

/** What one sealing draws, for one text. Drawn before the text is there only for what a person is writing (first-seal-key.ts). */
export type NearDrawn = { ephemeral: Uint8Array; nonce: Uint8Array };
export const drawForNear = (): NearDrawn => ({ ephemeral: x25519.utils.randomSecretKey(), nonce: crypto.getRandomValues(new Uint8Array(24)) });

function modelKey(modelEd25519Hex: string, { ephemeral }: NearDrawn): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(modelEd25519Hex)) throw new Error("The attested model key is not an Ed25519 key");
  return symmetricKey(ephemeral, ed25519.utils.toMontgomery(fromHex(modelEd25519Hex)));
}

/** What `sealForNearModel` lays over a text sealed with this draw, from its first byte. The block that seals the end is block 0. */
export const nearStream = (modelEd25519Hex: string, drawn: NearDrawn, length: number): Uint8Array =>
  xchacha20(modelKey(modelEd25519Hex, drawn), drawn.nonce, new Uint8Array(length), undefined, 1);

export function sealForNearModel(plaintext: string, modelEd25519Hex: string, drawn = drawForNear()): string {
  const { ephemeral, nonce } = drawn;
  const sealed = xchacha20poly1305(modelKey(modelEd25519Hex, drawn), nonce).encrypt(new TextEncoder().encode(plaintext));
  const out = new Uint8Array(32 + 24 + sealed.length);
  out.set(x25519.getPublicKey(ephemeral));
  out.set(nonce, 32);
  out.set(sealed, 56);
  return toHex(out);
}

export function openFromNearModel(sealedHex: string, clientX25519Secret: Uint8Array): string {
  const bytes = fromHex(sealedHex);
  if (bytes.length < NEAR_SEALED_OVERHEAD) throw new Error("Encrypted field is truncated");
  const key = symmetricKey(clientX25519Secret, bytes.slice(0, 32));
  return decoder.decode(xchacha20poly1305(key, bytes.slice(32, 56)).decrypt(bytes.slice(56)));
}

export type SealedNearRequest = { body: string; headers: Record<string, string>; clientX25519Secret: Uint8Array };

/** `first`: drawn while the person wrote, for their words alone. The last message they wrote is sealed with it. */
export function sealNearChat(modelKeyHex: string, input: { model: string; turns: ChatTurn[]; maxTokens: number }, first?: NearDrawn): SealedNearRequest {
  if (hasSealedImage(input.turns)) throw new Error(PRIVATE_MODEL_NO_VISION);
  if (!/^[0-9a-f]{64}$/.test(modelKeyHex)) throw new Error("The attested model key is not an Ed25519 key");
  const clientSecret = ed25519.utils.randomSecretKey();
  const asked = input.turns.findLastIndex(({ role }) => role === "user");
  const body = {
    model: input.model,
    messages: input.turns.map((turn, index) => ({ role: turn.role, content: sealForNearModel(turn.content, modelKeyHex, index === asked ? first : undefined) })),
    max_tokens: input.maxTokens,
    stream: false,
  };
  return {
    body: JSON.stringify(body),
    clientX25519Secret: ed25519.utils.toMontgomerySecret(clientSecret),
    headers: {
      "Content-Type": "application/json",
      "X-Signing-Algo": "ed25519",
      "X-Client-Pub-Key": toHex(ed25519.getPublicKey(clientSecret)),
      "X-Model-Pub-Key": modelKeyHex,
      "X-Encryption-Version": "2",
    },
  };
}

export function openNearCompletion(frame: { choices?: unknown }, clientX25519Secret: Uint8Array): { content: string; reasoning: string } {
  if (!Array.isArray(frame.choices) || frame.choices.length === 0) throw new Error("The answer has no choices");
  const rawChoice = frame.choices[0];
  if (!rawChoice || typeof rawChoice !== "object") throw new Error("Invalid completion choice");
  const message = (rawChoice as { message?: Record<string, unknown> }).message;
  if (!message || typeof message !== "object") throw new Error("Invalid completion message");
  const open = (value: unknown) => {
    if (value === undefined || value === null || value === "") return "";
    if (typeof value !== "string") throw new Error("Invalid encrypted completion field");
    return openFromNearModel(value, clientX25519Secret);
  };
  return {
    content: open(message.content),
    reasoning: open(message.reasoning_content) || open(message.reasoning),
  };
}
