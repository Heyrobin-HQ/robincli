/** The window that the first screen (door.ts) and a chat (layout.ts) share: one column in its middle, and the last touches over the finished rows. */
import { type Component, HStack, isViewportTUI, Spacer, type TUI, TuiAltScreen } from "@earendil-works/pi-tui";
import type { Look } from "./look.ts";
import { plain } from "./text.ts";

const COLUMN = 120;
const GUTTER = 2;

/** Tells the look where everything is, and gives what puts a part into the column. `below`: rows between the composer and the foot. */
export function frame(tui: TUI, look: Look, below: (width: number) => number = () => 0): (component: Component) => Component {
  const { terminal } = tui;
  const fullscreen = isViewportTUI(tui);
  const width = () => (fullscreen ? Math.max(1, Math.min(COLUMN, terminal.columns - GUTTER * 2)) : terminal.columns);
  const col = () => (fullscreen ? Math.max(GUTTER, Math.floor((terminal.columns - width()) / 2)) : 0);
  look.window = () => ({ rows: terminal.rows, columns: terminal.columns, fullscreen });
  // Below the composer: the foot and, in the full window, one blank row.
  // The first screen keeps a row below it also when nothing stands there, so the picture is never a row taller than its room.
  look.dock = () => ({ row: terminal.rows - (fullscreen ? 1 : 0) - Math.max(look.isHome() ? 1 : 0, look.footRows + below(width()) + look.composerRows), col: col(), width: width() });
  // HStack shares spare columns unevenly, so the left gutter is measured out here instead of grown.
  return (component) =>
    new HStack([
      { component: { render: () => [" ".repeat(col())], invalidate() {} }, shrink: 0 },
      { component, basis: COLUMN, maxSize: COLUMN, shrink: 1, minSize: 1 },
      { component: new Spacer(0), basis: GUTTER, shrink: 0, grow: 1 },
    ]);
}

/**
 * Hooks into the moment where pi-tui lays its overlays on the finished rows. What is drawn here is no overlay, and that
 * matters: while one is visible, Pi ties marked text to the screen, and it slips when the chat scrolls.
 */
export function touchUp(tui: TUI, look: Look, lastChatRow: () => number | undefined): void {
  if (!(tui instanceof TuiAltScreen)) return;
  const layOver = TuiAltScreen.prototype["compositeOverlays"];
  tui["compositeOverlays"] = (rows, width, height) => {
    const last = lastChatRow();
    const top = look.topRows;
    const cut = last === undefined ? rows : rows.map((row, y) => (y === top || y === last ? withoutEdge(row, y === top) : row));
    const laid = layOver.call(tui, cut, width, height);
    const sheet = laid.findIndex((row, y) => row !== cut[y]);
    if (sheet > 0) laid[sheet - 1] = withoutEdge(laid[sheet - 1]!, false);
    look.finished(laid);
    return look.bird.over(laid);
  };
  look.shownRow = (y) => tui["currentLayout"]?.lines[y] ?? "";
}

/** The edge of a message or a code block whose words have scrolled out of sight is only a stray bar. */
function withoutEdge(row: string, isTop: boolean): string {
  const isStray = isTop ? /^\s*▝▀+▘[\s▕]*$/ : /^\s*▗▄+▖[\s▕]*$/;
  return isStray.test(plain(row)) ? row.replace(/[▝▀▘▗▄▖]/g, " ") : row;
}
