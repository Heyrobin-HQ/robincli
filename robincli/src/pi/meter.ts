/**
 * Keeps long picture chats under the wire limit in one cache-friendly cut, and gates websearch to accounts that can pay
 * for it.
 */
import { type ContextEvent, type ExtensionAPI, SettingsManager } from "@earendil-works/pi-coding-agent";
import type { AccountLink } from "../account/link.ts";
import { isOnFree } from "../models/free.ts";
import type { Profile } from "../models/profiles.ts";
import { type Models, PROVIDER } from "./models.ts";

/** Pi reserves space for its summary. The footer uses the same limit as the automatic compaction decision. */
export const reserveFor = (context: number, compactAt: number) => Math.max(16_384, context - compactAt);

/** Pi reads settings before the first screen. A plan refresh can change the reserve while this chat is open.
 * Both automatic checks and a manual compaction consult this getter. Other providers keep their own settings. */
export function followLimit(models: Pick<Models, "find">, compactAt: () => number): () => void {
  const settings = SettingsManager.prototype;
  const original = settings.getCompactionReserveTokens;
  settings.getCompactionReserveTokens = function (model) {
    const profile = model?.provider === PROVIDER && models.find(model.id);
    if (!profile) return original.call(this, model);
    const window = "contextWindow" in model && typeof model.contextWindow === "number" ? model.contextWindow : profile.context;
    return reserveFor(window, compactAt());
  };
  return () => { settings.getCompactionReserveTokens = original; };
}

/** Inline picture bytes above which the oldest pictures are cut down to `PICTURE_TARGET` in one step. */
export const PICTURE_TRIGGER = 25 * 1024 * 1024;
export const PICTURE_TARGET = 15 * 1024 * 1024;
export const PICTURE_LEFT_OUT = "[picture left out]";

type ImageBlock = { type: "image"; data: string; mimeType?: string };
type Block = { type: string; [key: string]: unknown };
type WithContent = { role?: string; content?: unknown };

const isImage = (part: unknown): part is ImageBlock => typeof part === "object" && part !== null && (part as Block).type === "image" && typeof (part as Block).data === "string";

/**
 * Replays the pictures in order and drops the oldest down to `target` whenever kept bytes pass `trigger`. Because the
 * cut only moves after another `trigger - target` of pictures arrive, the prefix before it stays unchanged between cuts
 * and after reopening the chat. Returns undefined when nothing was cut.
 */
export function trimPictures<M extends WithContent>(messages: readonly M[], trigger = PICTURE_TRIGGER, target = PICTURE_TARGET): M[] | undefined {
  const sizes: number[] = [];
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) if (isImage(part)) sizes.push(part.data.length);
  }
  if (!sizes.length) return undefined;
  let cut = 0;
  let kept = 0;
  for (let index = 0; index < sizes.length; index++) {
    kept += sizes[index]!;
    if (kept <= trigger) continue;
    while (kept > target && (cut < index || kept > trigger)) kept -= sizes[cut++]!;
  }
  if (cut === 0) return undefined;

  let seen = 0;
  return messages.map((message) => {
    if (!Array.isArray(message.content) || seen >= cut) return message;
    let changed = false;
    const content = message.content.map((part) => {
      if (!isImage(part)) return part;
      if (seen++ >= cut) return part;
      changed = true;
      return { type: "text", text: PICTURE_LEFT_OUT };
    });
    return changed ? { ...message, content } : message;
  });
}

/** Whether this account can pay for HeyRobin's paid extras (websearch and background compaction). */
export function canPaySearch(link: Pick<AccountLink, "payer" | "known">, model?: Pick<Profile, "id" | "open" | "pinned" | "price" | "output">): boolean {
  const { credit, start, allowance } = link.known;
  if (link.payer === "plan") {
    const plan = start?.plan ?? allowance?.plan;
    return plan !== "free" || (credit !== null && credit.own > 0 && !isOnFree(credit, model));
  }
  return credit === null || (credit.own > 0 && !isOnFree(credit, model));
}

export function meter(pi: ExtensionAPI): void {
  pi.on("context", ({ messages }) => {
    const trimmed = trimPictures(messages as readonly WithContent[]);
    return trimmed ? { messages: trimmed as ContextEvent["messages"] } : undefined;
  });
}
