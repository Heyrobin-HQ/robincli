/** The row above two or more live chats. Slot numbers follow the names
 * that fit on screen. Others are still reachable from Open in /resume. */
import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import type { Look } from "./look.ts";
import { INDENT } from "./sheet.ts";
import { fit, oneLine, plain } from "./text.ts";

export type ChatState = "here" | "waiting" | "working" | "ready" | "idle";
export type OpenChat = {
  name: string;
  state: ChatState;
  path?: string;
  cwd: string;
  id: string;
  show: () => void;
  rename: (text: string) => void;
};

const GAP = 3;
const MARK = 2;
const LIMIT = 24;

/** Prefer a complete first word. A single long file name still has to fit. */
export function shortName(name: string, width = LIMIT): string {
  const max = Math.max(0, width);
  if (max === 0) return "";
  const text = oneLine(plain(name).replace(/[\p{Cc}\p{Cf}]/gu, "")) || "New chat";
  if (visibleWidth(text) <= max) return text;
  const clipped = plain(fit(text, max));
  const whole = text.slice(0, Math.max(0, clipped.length - 1));
  const cut = (text[whole.length] === " " || !whole.includes(" ")) ? clipped : whole.slice(0, whole.lastIndexOf(" ")).trimEnd() + "…";
  return visibleWidth(cut) <= max ? cut : clipped;
}

export function chatRow(all: readonly OpenChat[], width: number) {
  const names = all.map((chat) => ({ chat, label: shortName(chat.name), width: 0 }));
  for (const item of names) item.width = visibleWidth(item.label);
  let more = "";
  const available = () => width - INDENT - (INDENT - MARK) - (more ? GAP + more.length : 0);
  const used = () => names.reduce((n, item) => n + MARK + item.width + GAP, -GAP);
  while (names.length > 1 && used() > available()) {
    const index = names.findIndex(({ chat }) => chat.state !== "here" && chat.state !== "waiting");
    if (index >= 0) {
      names.splice(index, 1);
    } else {
      // The remaining names all matter. Share the row before hiding a question.
      const widest = names.reduce((a, b) => a.width >= b.width ? a : b);
      if (widest.width > 2) {
        --widest.width;
        continue;
      }
      names.splice(names.findIndex(({ chat }) => chat.state !== "here"), 1);
    }
    more = `${all.length - names.length} more`;
  }
  if (names.length === 1) names[0]!.width = Math.min(LIMIT, Math.max(1, available() - MARK));
  return { names, more };
}

export function openChats(look: Look, list: () => OpenChat[]): Component {
  let hits: { start: number; end: number; go: () => void }[] = [];
  return {
    invalidate() {},
    handleMouse(event) {
      if (event.y || event.button !== "left" || (event.type !== "press" && event.type !== "click")) return;
      const hit = hits.find(({ start, end }) => event.x >= start && event.x < end);
      if (!hit) return;
      if (event.type === "click") hit.go();
      return { handled: true };
    },
    render(width) {
      hits = [];
      const chats = list();
      if (look.leaving || chats.length < 2) return [];
      const { names, more } = chatRow(chats, width);
      const { paint } = look;
      let line = " ".repeat(INDENT - MARK);
      for (const { chat, width: room } of names) {
        if (hits.length) line += " ".repeat(GAP);
        const start = visibleWidth(line);
        const { state } = chat;
        line += (state === "working" ? paint.fg("typed", "▸", "page")
          : state === "waiting" ? paint.fg("careful", "?", "page")
          : state === "ready" ? paint.fg("muted", "✓", "page") : " ") + " ";
        line += paint.fg(state === "here" ? "ink" : state === "waiting" ? "careful" : "muted", shortName(chat.name, room), "page");
        hits.push({ start, end: visibleWidth(line), go: chat.show });
      }
      if (more) {
        line += " ".repeat(GAP);
        const start = visibleWidth(line);
        line += paint.fg("muted", more, "page");
        hits.push({ start, end: visibleWidth(line), go: () => look.openResume?.() });
      }
      return [fit(line, width), ""];
    },
  };
}
