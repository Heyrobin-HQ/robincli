/** One cell of a picture for the terminal. */

/** "#rrggbb", or a number from the palette of 256. */
export type Color = string | number;
export type Cell = {
  ch: string;
  /** Absent is the terminal's own. */
  fg?: Color;
  bg?: Color;
  bold?: boolean;
};
