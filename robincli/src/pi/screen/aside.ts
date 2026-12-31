/** A side question stays above the box. Closing the sheet ends only its own stream. */
import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, stripTerminalSequences } from "@earendil-works/pi-tui";
import { copy } from "../clipboard.ts";
import type { Look } from "./look.ts";
import { cover } from "./picker.ts";
import { EDGES, INDENT, keyLine, sheet, sheetWidth } from "./sheet.ts";
import { oneLine, wrap, wrapEven } from "./text.ts";

export async function openAside(
  ui: ExtensionUIContext, look: Look, question: string, stop: AbortController,
  run: (append: (delta: string) => void) => Promise<void>,
): Promise<void> {
  const { signal } = stop;
  const previous = look.sheetFooter;
  const clean = (value: string) => look.told(look.hide(stripTerminalSequences(value)), "");
  const asked = oneLine(clean(question));
  let text = "";
  let problem = "";
  let notice = "";
  let top = Infinity;
  let last = 0;
  let page = 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await cover<void>(ui, look, (tui, keys, done) => {
      const close = () => done();
      if (signal.aborted) queueMicrotask(close);
      else signal.addEventListener("abort", close, { once: true });
      const refresh = () => { if (!signal.aborted) tui.requestRender(); };
      look.sheetFooter = (width) => {
        const esc = ["esc", "close"] as const;
        const take = ["c", "copy"] as const;
        if (notice) return look.paint.fg("ink", notice, "page");
        return keyLine(look.paint, width, ...(last && text ? [[["↑ ↓", "scroll"] as const, take, esc]] : []), ...(text ? [[take, esc]] : []), [esc]);
      };
      const say = (message: string) => {
        if (signal.aborted) return;
        notice = message;
        clearTimeout(timer);
        timer = setTimeout(() => { notice = ""; refresh(); }, 1600);
        refresh();
      };
      const move = (by: number) => {
        top = Math.max(0, Math.min(top, last) + by);
        if (top >= last) top = Infinity;
        refresh();
      };
      if (!signal.aborted) void run((delta) => { text += delta; refresh(); }).then(() => {
        if (!text.trim()) problem = "I didn't get an answer.";
      }, (error) => {
        problem = clean(error instanceof Error ? error.message : "") || "I couldn't get an answer.";
      }).finally(refresh);
      return {
        render(room) {
          const { paint } = look;
          const width = Math.min(room, sheetWidth(look));
          const inner = Math.max(1, width - INDENT * 2);
          const title = wrapEven(asked, inner).map((line) => paint.fg("ink", line, "sheet"));
          const reply = text ? clean(text).split("\n").flatMap((line) => wrap(line, inner)).map((line) => paint.fg("soft", line, "sheet")) : [];
          if (problem) reply.push(...wrapEven(problem, inner).map((line) => paint.fg("careful", line, "sheet")));
          if (!reply.length) reply.push(paint.fg("muted", "…", "sheet"));
          const rows = [...title, "", ...reply];
          const available = Math.max(3, look.dock().row - look.topRows - EDGES - 2);
          last = Math.max(0, rows.length - available);
          page = Math.max(1, available - 1);
          const at = Math.min(top, last);
          const shown = rows.slice(at, at + available).map((row) => "  " + row);
          return sheet(look, ["", ...shown, ""], width, room);
        },
        handleInput(data) {
          if (keys.matches(data, "tui.select.cancel") || matchesKey(data, "ctrl+c") || data === "\x1b\x1b") return stop.abort();
          if ((data === "c" || data === "C") && text) {
            void copy(clean(text)).then(() => say("Copied."), () => say("I couldn't copy that."));
          } else if (keys.matches(data, "tui.select.up")) move(-1);
          else if (keys.matches(data, "tui.select.down")) move(1);
          else if (keys.matches(data, "tui.select.pageUp")) move(-page);
          else if (keys.matches(data, "tui.select.pageDown")) move(page);
          else if (matchesKey(data, "home")) move(-last);
          else if (matchesKey(data, "end")) move(last);
        },
        handleMouse(event) {
          if (event.type !== "wheel" || !event.wheelDelta) return undefined;
          move(Math.sign(event.wheelDelta) * 3);
          return { handled: true, render: true };
        },
        invalidate() {},
        dispose() { signal.removeEventListener("abort", close); },
      };
    });
  } finally {
    stop.abort();
    clearTimeout(timer);
    look.sheetFooter = previous;
    look.refresh();
  }
}
