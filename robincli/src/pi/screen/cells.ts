/** Finished rows as cells and back, for a bird that stands in front of what others drew. */
import { compositeTuiLine, visibleWidth } from "@earendil-works/pi-tui";
import type { Cell, Color } from "../../look/cell.ts";

const PIECE = /\x1b\[([\d;]*)m|\x1b\[[\d;?]*[A-Za-z]|\x1b[\]_][^\x07\x1b]*(?:\x07|\x1b\\)|([^\x1b]+)/g;
const letters = new Intl.Segmenter();
const hex = (...channels: number[]) => `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;

/** The second half of a wide letter. It prints nothing and belongs to the cell before it. */
const REST = "";

/** What stands in the columns from `from` to before `to`, and in which colours. Always that many cells. */
export function readCells(line: string, from: number, to: number): Cell[] {
  const cells: Cell[] = [];
  let column = 0;
  let fg: Color | undefined;
  let bg: Color | undefined;
  const style = (codes: number[]) => {
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i]!;
      if (code === 38 || code === 48) {
        const color = codes[i + 1] === 2 ? hex(codes[i + 2] ?? 0, codes[i + 3] ?? 0, codes[i + 4] ?? 0) : codes[i + 2];
        i += codes[i + 1] === 2 ? 4 : 2;
        if (code === 38) fg = color;
        else bg = color;
      }
      if (code === 0 || code === 39) fg = undefined;
      if (code === 0 || code === 49) bg = undefined;
    }
  };
  const put = (ch: string) => {
    if (column >= from && column < to) cells.push({ ch, ...(fg === undefined ? {} : { fg }), ...(bg === undefined ? {} : { bg }) });
    column++;
  };
  for (const [, codes, text] of line.matchAll(PIECE)) {
    if (column >= to) break;
    if (codes !== undefined) style(codes ? codes.split(";").map(Number) : [0]);
    for (const { segment } of text ? letters.segment(text) : []) {
      const width = visibleWidth(segment);
      if (width === 0) continue;
      // A wide letter that starts before the first column can't be shown in half.
      put(column < from && column + width > from ? REST : segment);
      for (let i = 1; i < width; i++) put(column === from ? " " : REST);
    }
  }
  while (cells.length < to - from) cells.push({ ch: " " });
  return cells;
}

/** Puts a drawn piece of `width` cells over a finished row. */
export const over = (line: string, piece: string, column: number, width: number, columns: number): string => compositeTuiLine(line, piece, column, width, columns);
