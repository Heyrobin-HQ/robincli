/** Everything above the composer while there is no chat: the theme's picture, the name and the bird. The same view asks which theme to keep. */
import { type Component, type TuiMouseEvent, visibleWidth } from "@earendil-works/pi-tui";
import type { Cell } from "../../look/cell.ts";
import { art, mix, type Picture } from "../../look/art/index.ts";
import { THEMES, type ThemeId } from "../../look/themes.ts";
import { readCells } from "./cells.ts";
import type { Look } from "./look.ts";
import { clickQuestion } from "./question.ts";
import { EDGES, INDENT } from "./sheet.ts";
import { fit } from "./text.ts";

const NAME = "RobinCLI";
/** What the two names are names of. */
const THEME = "Theme  ";
/** The last chat stands beside the name, if there is room for this much of it, and never as a whole sentence across a wide window. */
const LAST = { before: "Last chat: ", after: "  /resume", least: 12, most: 44 };
const GAP = 3;

// The first screen and Pi's home share the same Look. The bird, cursor or
// a key can redraw either before the picture itself needs its next frame.
const frames = new WeakMap<Look, { key: string; picture: Picture; lines: string[] }>();

export class Home implements Component {
  private readonly look: Look;
  private lastSpan: { from: number; to: number } | undefined;

  constructor(look: Look) {
    this.look = look;
  }

  invalidate(): void {}

  render(columns: number): string[] {
    const { look } = this;
    const top = look.topRows;
    const { row, col } = look.dock();
    const rows = row - top;
    if (rows < 1) return [];
    const { picture, lines } = this.backdrop(columns, rows);
    const bird = look.bird.resting();
    // The question lies on the picture. The composer has made room for it.
    const { width = 0, rows: sheet = [] } = look.asked ?? {};
    look.askedAt = { x: col, y: row - sheet.length };
    return Array.from({ length: rows }, (_, y) => {
      const his = bird.body[y + top - bird.row];
      const asked = sheet[y - rows + sheet.length];
      const isLast = y === rows - 1;
      if (!his && !asked && !isLast) return lines[y] ?? "";
      const row: Cell[] = [...(picture?.rows[y] ?? Array.from({ length: columns }, () => ({ ch: " " })))];
      // What stands in front keeps the picture as its ground.
      const lay = (cells: readonly Cell[], from: number, isClosed: boolean) => {
        for (const [index, cell] of cells.entries()) if (isClosed || cell.ch !== " " || cell.bg !== undefined) row[from + index] = { ...cell, bg: cell.bg ?? row[from + index]?.bg };
      };
      if (his) lay(his, bird.col, false);
      if (isLast) lay(this.words(bird.col - col - INDENT, col + INDENT), col + INDENT, true);
      if (!asked) return look.paint.cells(row.slice(0, columns), true);
      return look.paint.cells(row.slice(0, col), true) + asked + look.paint.cells(row.slice(col + width, columns), true);
    });
  }

  /** The name and the last chat, or the two themes with the one on screen lit. `room`: the cells before the bird. */
  private words(room: number, origin: number): Cell[] {
    const { paint, choosing, themeId, last, isCovered } = this.look;
    const cells = (text: string, style: Omit<Cell, "ch">) => readCells(text, 0, visibleWidth(text)).map((cell): Cell => ({ ...cell, ...style }));
    this.lastSpan = undefined;
    if (choosing) {
      const pills = THEMES.map(({ id, label }) => [...cells(` ${label} `, id === themeId ? { fg: paint.hex("page"), bg: paint.hex("ink"), bold: true } : { fg: paint.hex("soft") }), { ch: " " }]);
      return [...cells(THEME, { fg: paint.hex("muted") }), ...pills.flat()];
    }
    const name = cells(NAME, { fg: paint.hex("ink"), bold: true });
    const { before, after, least, most } = LAST;
    const left = Math.min(most, room - NAME.length - GAP * 2 - before.length - after.length);
    // Beside a list it would look out from behind it.
    if (!last || isCovered || left < Math.min(least, visibleWidth(last))) return name;
    const shown = fit(last, left);
    const from = origin + NAME.length + GAP;
    this.lastSpan = { from, to: from + visibleWidth(before + shown + after) };
    return [...name, ...cells(" ".repeat(GAP) + before + shown, { fg: paint.hex("muted") }), ...cells(after, { fg: paint.hex("soft") })];
  }

  /** Keep each frame until the next is due, then the last one until the window changes. */
  private backdrop(columns: number, rows: number): { picture: Picture | undefined; lines: string[] } {
    const { look } = this;
    const { paint, themeId, blend } = look;
    const now = Date.now();
    if (paint.colorless || paint.coarse || paint.isGuess) return { picture: undefined, lines: [] };
    const ground = paint.hex("page");
    const t = look.light.still ? Number.POSITIVE_INFINITY : now - (look.appeared ??= now);
    // One row more than we have: the last one is plain ground, and that is the row with the bird's legs.
    const draw = (theme: ThemeId) => art({ theme, mode: paint.mode, cols: columns, rows: rows + 1, t, ground });
    if (blend) {
      const picture = mix(draw(blend.from), draw(blend.to), blend.share);
      return { picture, lines: picture.rows.map((row) => paint.cells(row, true)) };
    }
    const key = `${themeId}/${paint.mode}/${columns}/${rows}/${ground}`;
    const kept = frames.get(look);
    if (kept?.key === key) {
      if (kept.picture.next === null) return kept;
      if (t < kept.picture.next) {
        look.wake(kept.picture.next - t);
        return kept;
      }
    }
    const picture = draw(themeId);
    const lines = picture.rows.map((row) => paint.cells(row, true));
    frames.set(look, { key, picture, lines });
    if (picture.next !== null) look.wake(picture.next - t);
    return { picture, lines };
  }

  /** The bird first, then the buttons of a question, then a theme's name, which shows it. */
  handleMouse(event: TuiMouseEvent) {
    const { look } = this;
    const top = look.topRows;
    const { row, col } = look.dock();
    const rows = row - top;
    const { asked } = look;
    const taken = look.bird.pointer(event) ?? (asked?.drawn && clickQuestion(asked.drawn, event, event.x - col, event.y - rows + asked.drawn.rows.length + EDGES));
    if (taken) return taken;
    if (event.type !== "click" || event.y !== rows - 1) return undefined;
    if (!look.choosing) {
      if (event.button === "left" && !look.isCovered && this.lastSpan && event.x >= this.lastSpan.from && event.x < this.lastSpan.to) {
        look.openResume?.();
        return { handled: true as const, render: true };
      }
      return undefined;
    }
    let from = col + INDENT + THEME.length;
    for (const { id, label } of THEMES) {
      if (event.x >= from && event.x < from + label.length + 2) {
        look.setTheme(id);
        return { handled: true as const, render: true };
      }
      from += label.length + 3;
    }
    return undefined;
  }
}
