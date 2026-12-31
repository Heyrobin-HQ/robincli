/**
 * Private chat completions at Phala, sealed in the browser with E2EE v2.1 (phala-seal.ts holds the cryptography).
 *
 * Every message is sealed to the attested gateway key for its own place in the body, and the whole body is bound by a
 * digest only the machine can open, so a relay can neither read, move, add nor drop one. The answer comes back sealed to
 * a key generated here, which never leaves this module, and proven to be the machine's own.
 */
import { x25519 } from "@noble/curves/ed25519.js";
import { PHALA_E2EE_ALGORITHM, PHALA_E2EE_VERSION, openField, proven, sealContent, sealRequestKey, type Drawn, type PhalaContext } from "./phala-seal.ts";
import { toHex, turnContent, type ChatTurn } from "./wire.ts";

export type PhalaKeyset = {
  not_after: number;
  e2ee_public_keys: { key_id?: string; algo: string; public_key: string }[];
};

/**
 * The attested gateway key for E2EE v2.1, refusing an expired keyset. There is no way back to version 2: in it, whoever
 * stands in between could swap the browser's key and read the answer.
 */
export function phalaE2eeKey(keyset: PhalaKeyset, now = Date.now()): string {
  if (!Number.isFinite(keyset.not_after) || keyset.not_after * 1000 <= now) throw new Error("The attested keyset has expired");
  const key = keyset.e2ee_public_keys.find((entry) => entry.algo === PHALA_E2EE_ALGORITHM);
  if (!key || !/^[0-9a-f]{64}$/.test(key.public_key)) throw new Error("The attestation carries no X25519 key for E2EE v2.1");
  return key.public_key;
}

export type SealedPhalaRequest = {
  /** The bytes to POST, every message content sealed. */
  body: string;
  /** The same request in the clear, which only this browser holds: the receipt binds its hash. */
  plaintextBody: string;
  headers: Record<string, string>;
  context: PhalaContext;
  /** The client's X25519 secret for this request; it never leaves this browser. */
  privateKey: Uint8Array;
};

/** Half an emoji, left where a long text was cut, is no text to the machine: it would refuse the whole question for it. */
export const wholeLetters = (text: string): string => text.replace(/\p{Surrogate}/gu, "\uFFFD");

let line: string | undefined;
/**
 * The messages with a random line in them. The receipt carries a plain hash of the whole request, so whoever holds it
 * could try short questions until one fits. Nobody can guess 128 bits. One line for as long as the page is open, behind
 * the instructions, so that the model's cache of a chat still fits from one question to the next.
 */
function unguessable(turns: ChatTurn[]): ChatTurn[] {
  line ??= `\n\n[${toHex(crypto.getRandomValues(new Uint8Array(16)))}: a random line that means nothing. Ignore it, and never repeat or mention it.]`;
  const system = turns.findIndex(({ role }) => role === "system");
  const place = system >= 0 ? system : turns.length - 1;
  return turns.map((turn, index) => (index === place ? { ...turn, content: turn.content + line } : turn));
}

export async function sealPhalaChat(
  keyset: PhalaKeyset,
  /** `pieces`: the answer comes word by word, its count of tokens last. */
  input: { model: string; turns: ChatTurn[]; maxTokens: number; pieces?: boolean },
  /** Drawn while the person wrote, for their words alone: the last message they wrote is sealed with it. */
  first?: { secret: Uint8Array<ArrayBuffer>; drawn: Drawn },
): Promise<SealedPhalaRequest> {
  const gatewayKey = phalaE2eeKey(keyset);
  const context: PhalaContext = {
    model: input.model,
    nonce: toHex(crypto.getRandomValues(new Uint8Array(32))),
    timestamp: Math.floor(Date.now() / 1000),
    secret: first?.secret ?? crypto.getRandomValues(new Uint8Array(32)),
  };
  const privateKey = x25519.utils.randomSecretKey();
  const clientKey = toHex(x25519.getPublicKey(privateKey));
  const turns = unguessable(input.turns.map((turn) => ({ ...turn, content: wholeLetters(turn.content) })))
    .map((turn) => ({ role: turn.role, content: turnContent(turn) }));
  const asked = turns.findLastIndex(({ role }) => role === "user");
  const plaintext = {
    model: input.model,
    messages: turns,
    max_tokens: input.maxTokens,
    stream: input.pieces === true,
    ...(input.pieces ? { stream_options: { include_usage: true } } : {}),
    provider: { aci_verified: true, zdr: true },
  };
  const messages = await Promise.all(turns.map(async (turn, index) => ({
    role: turn.role,
    content: await sealContent(gatewayKey, context, `messages.${index}.content`, turn.content, index === asked ? first?.drawn : undefined),
  })));
  const body = { ...plaintext, messages };
  return {
    body: JSON.stringify(body),
    plaintextBody: JSON.stringify(plaintext),
    context,
    privateKey,
    headers: {
      "Content-Type": "application/json",
      "X-E2EE-Version": PHALA_E2EE_VERSION,
      "X-Client-Pub-Key": clientKey,
      "X-Model-Pub-Key": gatewayKey,
      "X-E2EE-Nonce": context.nonce,
      "X-E2EE-Timestamp": String(context.timestamp),
      "X-E2EE-Request-Key": await sealRequestKey(gatewayKey, context, clientKey, body),
    },
  };
}

/** The texts of one object. Some model servers send their thinking under both of its names. */
export type PhalaTexts = { content: string; reasoning: string; reasoning_content: string };

/**
 * Opens the sealed texts of choice 0 in an object of the answer `answer`, once that is proven: under `message` in a whole
 * answer, under `delta` in a piece of one. Null: it has no choice 0. Refuses anything but sealed text.
 */
export async function openChoice(privateKey: Uint8Array, context: PhalaContext, choices: readonly unknown[], answer: string, place: "message" | "delta"): Promise<PhalaTexts | null> {
  const result: PhalaTexts = { content: "", reasoning: "", reasoning_content: "" };
  let sawPrimary = false;
  for (const [position, raw] of choices.entries()) {
    if (!raw || typeof raw !== "object") throw new Error("Invalid completion choice");
    const choice = raw as Record<string, unknown>;
    const index = choice.index ?? position;
    if (!Number.isInteger(index) || (index as number) < 0) throw new Error("Invalid choice index");
    const said = choice[place] as Record<string, unknown> | undefined;
    if (!said || typeof said !== "object") throw new Error("Invalid completion message");
    if (index !== 0) continue;
    sawPrimary = true;
    for (const field of ["content", "reasoning", "reasoning_content"] as const) {
      const value = said[field];
      // A piece may say that it has no text by an empty one.
      if (value === undefined || value === null || (place === "delta" && value === "")) continue;
      if (typeof value !== "string") throw new Error("Invalid encrypted completion field");
      result[field] += await openField(privateKey, context, `choices.${index}.${place}.${field}`, answer, value);
    }
  }
  return sawPrimary ? result : null;
}

/** Opens a whole completion once it is proven: the text and reasoning of choice 0. */
export async function openPhalaCompletion(
  privateKey: Uint8Array,
  context: PhalaContext,
  frame: Record<string, unknown>,
): Promise<{ content: string; reasoning: string }> {
  const { id, choices } = await proven(context, frame);
  const texts = Array.isArray(choices) ? await openChoice(privateKey, context, choices, typeof id === "string" ? id : "", "message") : null;
  if (!texts) throw new Error("The answer has no choices");
  return { content: texts.content, reasoning: texts.reasoning || texts.reasoning_content };
}
