/**
 * What /undo or /redo did, as lines of the chat that stay: what came back in the quiet voice of a step, what did not with
 * more care. `isLast`: whether /redo can still bring it back.
 */
import type { Component } from "@earendil-works/pi-tui";
import type { Undone } from "../undo.ts";
import type { Look } from "./look.ts";
import { INDENT } from "./sheet.ts";
import { wrap, wrapEven } from "./text.ts";

export const undoneRows = (look: Look, { lines, from }: Undone, isLast: () => boolean): Component => ({
  invalidate() {},
  render: (width) => {
    const them = from?.isMany ? "them" : "it";
    const way = !from || !isLast() ? "" : from.deleted === "some" ? " /redo undoes both." : from.deleted ? ` /redo deletes ${them} again.` : ` /redo brings ${them} back.`;
    return lines.flatMap((line, index) => wrap(look.paint.fg(index ? "careful" : "soft", index ? line : line + way, "page"), width));
  },
});

/** The line about a used-up plan, as a failed answer says its own (transcript.ts). */
export const planLineRows = (look: Look, text: string): Component => ({
  invalidate() {},
  render: (width) => wrapEven(look.paint.fg("careful", text, "page"), width - INDENT * 2).map((line) => " ".repeat(INDENT) + line),
});
