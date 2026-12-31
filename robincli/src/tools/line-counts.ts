/** Added and removed lines in the person's change. Omit counts when an exact comparison would hold up the question. */
import { isUtf8 } from "node:buffer";
import { diffLines } from "diff";

export type LineCounts = { added: number; removed: number };
export const COUNT_BYTES = 2 * 1024 * 1024;

function lines(data: Buffer | null): string | undefined {
  if (!data?.length) return "";
  if (data.length > COUNT_BYTES || data.includes(0) || !isUtf8(data)) return;
  const text = data.toString("utf8").replace(/\r\n?/g, "\n");
  return text.endsWith("\n") ? text : text + "\n";
}

const lengthOf = (text: string) => {
  let size = 0;
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) size++;
  return size;
};

export function countLines(before: Buffer | null, after: Buffer | null): LineCounts | undefined {
  const a = lines(before);
  const b = lines(after);
  if (a === undefined || b === undefined || a === b) return;
  const old = lengthOf(a);
  const next = lengthOf(b);
  if (!old || !next) return { added: next, removed: old };
  if (old + next > 80_000) return;
  // A small file is always counted: a busy computer can lose that time before it has begun.
  const changes = diffLines(a, b, { ...(old + next > 1_000 && { timeout: 35 }), maxEditLength: 2_000 });
  if (!changes) return;
  const result = { added: 0, removed: 0 };
  for (const change of changes) {
    if (change.added) result.added += change.count;
    if (change.removed) result.removed += change.count;
  }
  return result;
}

/** Formats a file name with its line counts, e.g. `price.js +1 −1`. */
export function formatCount(name: string, counts?: LineCounts): string {
  if (!counts || (!counts.added && !counts.removed)) return name;
  const parts = [counts.added ? `+${counts.added}` : "", counts.removed ? `−${counts.removed}` : ""].filter(Boolean).join(" ");
  return `${name} ${parts}`;
}
