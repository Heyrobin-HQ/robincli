/** Keep a failed write from taking the next turn with it, including after a restart. */
import { closeSync, fstatSync, ftruncateSync, lstatSync, openSync, readSync, writeSync } from "node:fs";

/** Called only before the first append to a saved chat, or after a write failed. Never rewrite the conversation. */
export function finishLastLine(path: string): void {
  const file = lstatSync(path);
  if (!file.isFile() || file.nlink !== 1) throw new Error("I couldn't save this chat.");
  const fd = openSync(path, "r+");
  try {
    const { size, dev, ino } = fstatSync(fd);
    if (dev !== file.dev || ino !== file.ino || size !== file.size) throw new Error("The chat changed while I was opening it.");
    if (!size) return;
    const chunk = Buffer.allocUnsafe(8192);
    // Pi adds a newline when it loads an incomplete row, even though it skipped that row.
    if (readSync(fd, chunk, 0, 1, size - 1) !== 1) throw new Error("I couldn't read this chat.");
    const terminated = chunk[0] === 10;
    let end = terminated ? size - 1 : size;
    let keep = size;
    while (end > 0) {
      let start = end;
      while (start > 0) {
        const length = Math.min(chunk.length, start);
        start -= length;
        if (readSync(fd, chunk, 0, length, start) !== length) throw new Error("I couldn't read this chat.");
        const newline = chunk.subarray(0, length).lastIndexOf(10);
        if (newline >= 0) {
          start += newline + 1;
          break;
        }
        if (end - start > 32 * 1024 * 1024) break;
      }
      // Never trim the header, complete rows, or a row too long to check safely.
      if (start === 0 || end - start > 32 * 1024 * 1024) break;
      const row = Buffer.allocUnsafe(end - start);
      if (readSync(fd, row, 0, row.length, start) !== row.length) throw new Error("I couldn't read this chat.");
      try {
        JSON.parse(row.toString("utf8"));
        break;
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        keep = start;
        end = start - 1;
      }
    }
    if (keep === size && terminated) return;
    const check = fstatSync(fd);
    if (check.size !== size || check.mtimeMs !== file.mtimeMs || check.nlink !== 1) throw new Error("The chat changed while I was opening it.");
    if (keep < size) ftruncateSync(fd, keep);
    else writeSync(fd, "\n", size);
  } finally {
    closeSync(fd);
  }
}
