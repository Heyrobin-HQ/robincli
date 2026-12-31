/**
 * What of a private answer came readable. The words, the thinking and a refusal have to arrive sealed; the other members
 * of an answer travel open, and a model server may put words into one (`reasoning_details`, `thinking_blocks`, token ids).
 * So a member with words in it counts as open unless it is one that names a thing. Only names are given back; what stands
 * in a member goes nowhere.
 */
import { NEAR_SEALED_OVERHEAD } from "./near-e2ee.ts";
import { PHALA_SEALED_OVERHEAD } from "./phala-seal.ts";
import type { PrivateProviderName, VerificationCheck } from "./wire.ts";

const INSIDE: ReadonlySet<string> = new Set(["", "choices", "choices.message", "choices.delta", "metadata"]);
const textsIn = (place: "message" | "delta") => ["content", "reasoning", "reasoning_content", "refusal"].map((name) => `choices.${place}.${name}`);
const TEXTS = textsIn("message");
const NAMES = ["id", "object", "model", "service_tier", "choices.finish_reason", "choices.message.role"];
const sealedText = (overhead: number) => new RegExp(`^(?:[0-9a-f]{2}){${overhead},}$`);
/** A name is one short piece without spaces: no member may carry a sentence because of what it is called. */
const NAME = /^[!-~]{1,200}$/;
const COUNT = /^\d+(?:\.\d+)?$/;

type Rule = { sealed: ReadonlySet<string>; names: ReadonlySet<string>; text: RegExp };
const RULES: Record<PrivateProviderName, Rule> = {
  // Its gateway lets a fixed list of members through and seals the chances of each word as one text.
  // It alone sends an answer in pieces, each with its words in `delta`.
  phala: { sealed: new Set([...TEXTS, ...textsIn("delta"), "choices.logprobs"]), names: new Set([...NAMES, "choices.delta.role", "e2ee_mac"]), text: sealedText(PHALA_SEALED_OVERHEAD) },
  // Its model servers answer themselves (vLLM, SGLang): which build it is, and the model's own end mark.
  near: {
    sealed: new Set(TEXTS), names: new Set([...NAMES, "system_fingerprint", "metadata.weight_version", "choices.stop_reason", "choices.matched_stop"]),
    text: sealedText(NEAR_SEALED_OVERHEAD),
  },
};

/** Words, or a row of numbers, which may be the words' own (token ids). A single number is a count, in `usage` as text too. */
function speaks(value: unknown, counts: boolean): boolean {
  if (Array.isArray(value)) return value.some((each) => typeof each === "number" || speaks(each, counts));
  if (value && typeof value === "object") return Object.values(value).some((each) => speaks(each, counts));
  return typeof value === "string" && value !== "" && !(counts && COUNT.test(value));
}

/** The line of an answer that was thrown away for it. */
export const CAME_OPEN: VerificationCheck = { id: "sealed", label: "Every part of the answer came sealed", status: "fail" };

export function openMembers(answer: unknown, provider: PrivateProviderName): string[] {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) return ["the whole answer"];
  const { sealed, names, text } = RULES[provider];
  const open = new Set<string>();
  const look = (value: unknown, path: string): void => {
    if (INSIDE.has(path) && value && typeof value === "object") {
      for (const one of Array.isArray(value) ? value : [value]) {
        for (const [name, each] of Object.entries((one ?? {}) as object)) look(each, path ? `${path}.${name}` : name);
      }
      return;
    }
    const quiet = typeof value === "string" && ((sealed.has(path) && text.test(value)) || (names.has(path) && NAME.test(value)));
    if (!quiet && speaks(value, path === "usage")) open.add(/^[\w.]{1,80}$/.test(path) ? path : "a member without a plain name");
  };
  look(answer, "");
  return [...open];
}
