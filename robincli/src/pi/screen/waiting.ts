/** Pi's built-in dequeue takes every message. Only the one brought back into the box should stop waiting. */
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import type { Picture } from "../attachments.ts";

export type WaitingMode = "steer" | "followUp";
export type WaitingItem = {
  readonly id: number;
  readonly text: string;
  prompt: string;
  readonly mode: WaitingMode;
  readonly pictures: Picture[];
  readonly pasted?: boolean;
};

type Waiting = { text: string; mode: WaitingMode };
type Pending = { role: string; content: string | { type: string; text?: string }[] };
type Window = {
  ui: TUI;
  compactionQueuedMessages: Waiting[];
  session: {
    getSteeringMessages(): readonly string[];
    getFollowUpMessages(): readonly string[];
    agent: {
      steeringQueue: { messages: Pending[] };
      followUpQueue: { messages: Pending[] };
    };
    _emitQueueUpdate(): void;
  };
  updatePendingMessagesDisplay(): void;
};

const windows = new WeakMap<TUI, Window>();

export function newestWaiting(queue: readonly WaitingItem[]): number {
  let best = -1;
  for (let i = 0; i < queue.length; i++) if (best < 0 || queue[i]!.id > queue[best]!.id) best = i;
  return best;
}

function nthFromEnd<T>(items: readonly T[], match: (item: T) => boolean, skip: number): number {
  let seen = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    if (!match(items[i]!)) continue;
    if (seen === skip) return i;
    seen++;
  }
  return -1;
}

/** Keep the link on the window, since the active chat can change. */
export function watchWaiting(): void {
  const mode = InteractiveMode.prototype as unknown as Window;
  const draw = mode.updatePendingMessagesDisplay;
  mode.updatePendingMessagesDisplay = function () {
    windows.set(this.ui, this);
    draw.call(this);
  };
}

/** On interrupt Pi restores its queue labels, not the prompts. Keep expanded file excerpts out of the draft. */
export function restoreLabels(tui: TUI, items: readonly WaitingItem[]): void {
  const view = windows.get(tui);
  if (!items.length || !view) return;
  const rename = (labels: string[], mode: WaitingMode) => {
    const used = new Set<number>();
    for (const item of items) {
      if (item.mode !== mode || item.text === item.prompt) continue;
      const at = labels.findIndex((label, i) => !used.has(i) && label.trim() === item.prompt);
      if (at >= 0) {
        labels[at] = item.text;
        used.add(at);
      }
    }
  };
  rename(view.session.getSteeringMessages() as string[], "steer");
  rename(view.session.getFollowUpMessages() as string[], "followUp");
  const usedCompaction = new Set<number>();
  for (const item of items) {
    if (item.text === item.prompt) continue;
    const at = view.compactionQueuedMessages.findIndex((entry, i) => !usedCompaction.has(i) && entry.mode === item.mode && entry.text.trim() === item.prompt);
    if (at >= 0) {
      view.compactionQueuedMessages[at]!.text = item.text;
      usedCompaction.add(at);
    }
  }
}

export function takeWaiting(tui: TUI, { prompt, mode, fromEnd = 0 }: { prompt: string; mode: WaitingMode; fromEnd?: number }): boolean {
  const view = windows.get(tui);
  if (!view) return false;
  const { compactionQueuedMessages: later, session } = view;
  const matchLater = (entry: Waiting) => entry.mode === mode && entry.text.trim() === prompt;
  const at = nthFromEnd(later, matchLater, fromEnd);
  if (at >= 0) {
    later.splice(at, 1);
    view.updatePendingMessagesDisplay();
    return true;
  }
  const remain = fromEnd - later.filter(matchLater).length;
  if (remain < 0) return false;
  // The text stays on screen until message_start. The agent may already have picked it up.
  const shown = (mode === "followUp" ? session.getFollowUpMessages() : session.getSteeringMessages()) as string[];
  const messages = (mode === "followUp" ? session.agent.followUpQueue : session.agent.steeringQueue).messages;
  const label = nthFromEnd(shown, (line) => line.trim() === prompt, remain);
  const item = nthFromEnd(
    messages,
    ({ role, content }) => {
      if (role !== "user") return false;
      const line = typeof content === "string" ? content : content.find((part) => part.type === "text")?.text;
      return line?.trim() === prompt;
    },
    remain,
  );
  if (label < 0 || item < 0) return false;
  shown.splice(label, 1);
  messages.splice(item, 1);
  session._emitQueueUpdate();
  return true;
}
