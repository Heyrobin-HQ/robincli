/**
 * The cryptography of Phala's E2EE v2.1 (X25519, HKDF-SHA256, AES-256-GCM, HMAC-SHA256), as their paper pins it:
 * github.com/Dstack-TEE/private-ai-gateway spec/e2ee-v2.md §10, checked against its test vectors in phala-seal.test.ts.
 *
 * Every request draws a secret of its own and seals it to the attested key, with a digest of the whole body. The secret
 * goes into the key of every field in both directions, and every object that comes back carries a MAC under it. So who
 * stands between the browser and the machine, HeyRobin's relay included, can put neither a key nor a word of theirs in.
 *
 * X25519 runs on @noble/curves rather than WebCrypto, which only gained X25519 in Chrome 133 (and older browsers
 * and webviews fail with "Unrecognized name"); HKDF, AES-GCM and HMAC stay on WebCrypto, which every browser has.
 */
import { x25519 } from "@noble/curves/ed25519.js";
import { jcsBytes } from "@phala/aci-verifier";
import { fromHex, toHex, type ChatTurnContent } from "./wire.ts";

export const PHALA_E2EE_ALGORITHM = "x25519-aes-256-gcm-hkdf-sha256-v2.1";
export const PHALA_E2EE_VERSION = "2.1";
/** 32-byte ephemeral key + 12-byte nonce + 16-byte tag. */
export const PHALA_SEALED_OVERHEAD = 60;

/** What binds the fields of one request and of its answer to each other. `secret` never leaves this browser unsealed. */
export type PhalaContext = { model: string; nonce: string; timestamp: number; secret: Uint8Array<ArrayBuffer> };

type Bytes = Uint8Array<ArrayBuffer>;
/** The two inputs of a key beside the shared secret (§10.4). */
type KeyUse = { salt: Bytes; info: Bytes };
/** What one sealing draws, for one text. Drawn before the text is there only for what a person is writing (first-seal-key.ts). */
export type Drawn = { ephemeral: Uint8Array; nonce: Bytes };

const encoder = new TextEncoder();
const NO_SALT: Bytes = new Uint8Array();
const REQUEST_KEY: KeyUse = { salt: NO_SALT, info: encoder.encode("aci.e2ee.v2.1.x25519.request-key") };
const MAC_INFO = encoder.encode("aci.e2ee.v2.1.response-mac");
const fieldUse = (secret: Bytes): KeyUse => ({ salt: secret, info: encoder.encode("aci.e2ee.v2.1.x25519") });
const canonical = (value: object): Bytes => new Uint8Array(jcsBytes(value));
export const draw = (): Drawn => ({ ephemeral: x25519.utils.randomSecretKey(), nonce: crypto.getRandomValues(new Uint8Array(12)) });

async function aesKey(secret: Uint8Array, publicBytes: Uint8Array, { salt, info }: KeyUse, name: "AES-GCM" | "AES-CTR" = "AES-GCM") {
  const shared = new Uint8Array(x25519.getSharedSecret(secret, publicBytes));
  // An all-zero shared secret means a low-order public key: refuse it rather than derive a known key.
  if (shared.every((byte) => byte === 0)) throw new Error("Invalid X25519 public key");
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info }, material, { name, length: 256 }, false, ["encrypt", "decrypt"]);
}

/** `ephemeral public key || nonce || ciphertext || tag`, in hex. */
async function seal(publicKey: string, plaintext: Bytes, aad: Bytes, use: KeyUse, { ephemeral, nonce }: Drawn): Promise<string> {
  const key = await aesKey(ephemeral, fromHex(publicKey), use);
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, key, plaintext));
  const out = new Uint8Array(32 + 12 + sealed.length);
  out.set(x25519.getPublicKey(ephemeral));
  out.set(nonce, 32);
  out.set(sealed, 44);
  return toHex(out);
}

const fieldAad = (context: PhalaContext, field: string, answer?: string): Bytes => canonical({
  purpose: answer === undefined ? "aci.e2ee.request.v2.1" : "aci.e2ee.response.v2.1",
  algo: PHALA_E2EE_ALGORITHM, model: context.model, field, nonce: context.nonce, ts: context.timestamp,
  ...(answer === undefined ? {} : { id: answer }),
});

/** The machine restores one JSON value (§10.5), including all the parts of a message with pictures. */
export const sealContent = (publicKey: string, context: PhalaContext, field: string, content: ChatTurnContent, drawn = draw()): Promise<string> =>
  seal(publicKey, encoder.encode(JSON.stringify(content)), fieldAad(context, field), fieldUse(context.secret), drawn);

/**
 * What `sealContent` lays over a text sealed with this secret and this draw, from the text's first byte. AES-GCM hides it as
 * AES-CTR does, counting from 2; the block that seals the end is counted 1 and is never among these.
 */
export async function contentStream(publicKey: string, secret: Bytes, { ephemeral, nonce }: Drawn, length: number): Promise<Bytes> {
  const counter = new Uint8Array(16);
  counter.set(nonce);
  counter[15] = 2;
  const key = await aesKey(ephemeral, fromHex(publicKey), fieldUse(secret), "AES-CTR");
  return new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CTR", counter, length: 32 }, key, new Uint8Array(length)));
}

/** The request's secret and the digest of its body as it is posted (§10.3): the X-E2EE-Request-Key header. */
export async function sealRequestKey(publicKey: string, context: PhalaContext, clientPublicKey: string, body: object, drawn = draw()): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", canonical(body)));
  const plaintext = new Uint8Array(64);
  plaintext.set(context.secret);
  plaintext.set(digest, 32);
  const aad = canonical({
    purpose: "aci.e2ee.request-key.v2.1", algo: PHALA_E2EE_ALGORITHM, model: context.model,
    client_pub_key: clientPublicKey, nonce: context.nonce, ts: context.timestamp,
  });
  return seal(publicKey, plaintext, aad, REQUEST_KEY, drawn);
}

/** Opens one field of the answer `answer`, sealed to this browser's key for that place. */
export async function openField(privateKey: Uint8Array, context: PhalaContext, field: string, answer: string, sealedHex: string): Promise<string> {
  const bytes = fromHex(sealedHex);
  if (bytes.length < PHALA_SEALED_OVERHEAD) throw new Error("Encrypted field is truncated");
  const key = await aesKey(privateKey, bytes.slice(0, 32), fieldUse(context.secret));
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(32, 44), additionalData: fieldAad(context, field, answer) }, key, bytes.slice(44));
  return new TextDecoder("utf-8", { fatal: true }).decode(clear);
}

const macKeys = new WeakMap<PhalaContext, Promise<CryptoKey>>();
/** One key proves every object of an answer, and one that comes word by word has thousands. */
function macKey(context: PhalaContext): Promise<CryptoKey> {
  const made = macKeys.get(context) ?? crypto.subtle.importKey("raw", context.secret, "HKDF", false, ["deriveKey"]).then((material) =>
    crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: NO_SALT, info: MAC_INFO }, material, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["verify"]));
  macKeys.set(context, made);
  return made;
}

/** The object without its `e2ee_mac`, once that proves that the machine wrote all of it (§10.6). Throws otherwise. */
export async function proven(context: PhalaContext, object: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { e2ee_mac: mac, ...rest } = object;
  if (typeof mac !== "string" || !/^[0-9a-f]{64}$/.test(mac)) throw new Error("The answer carries no proof of who wrote it");
  if (!(await crypto.subtle.verify("HMAC", await macKey(context), fromHex(mac), canonical(rest)))) throw new Error("The answer was changed on its way");
  return rest;
}
