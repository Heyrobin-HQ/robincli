/** Line diffs for the terminal: what an edit changes, shown before it is made and in /diff. */

export type DiffLine = { kind: "same" | "add" | "del"; text: string };

const linesOf = (text: string | null) => (text === null || text === "" ? [] : text.replace(/\n$/, "").split("\n"));
/** Past this many cells the diff is shown as the whole old text out and the whole new text in. */
const MAX_CELLS = 4_000_000;

export function diffLines(before: string | null, after: string | null): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const head = a.slice(0, start).map((text): DiffLine => ({ kind: "same", text }));
  const tail = a.slice(endA).map((text): DiffLine => ({ kind: "same", text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length * midB.length > MAX_CELLS) {
    return [...head, ...midA.map((text): DiffLine => ({ kind: "del", text })), ...midB.map((text): DiffLine => ({ kind: "add", text })), ...tail];
  }
  // Longest common subsequence over the changed middle.
  const width = midB.length + 1;
  const table = new Uint32Array((midA.length + 1) * width);
  for (let i = midA.length - 1; i >= 0; i -= 1) {
    for (let j = midB.length - 1; j >= 0; j -= 1) {
      table[i * width + j] = midA[i] === midB[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < midA.length && j < midB.length) {
    if (midA[i] === midB[j]) {
      middle.push({ kind: "same", text: midA[i]! });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      middle.push({ kind: "del", text: midA[i]! });
      i += 1;
    } else {
      middle.push({ kind: "add", text: midB[j]! });
      j += 1;
    }
  }
  while (i < midA.length) middle.push({ kind: "del", text: midA[i++]! });
  while (j < midB.length) middle.push({ kind: "add", text: midB[j++]! });
  return [...head, ...middle, ...tail];
}

export function diffStat(before: string | null, after: string | null): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diffLines(before, after)) {
    if (line.kind === "add") added += 1;
    else if (line.kind === "del") removed += 1;
  }
  return { added, removed };
}

/** The changed lines with `context` lines around them, as "+ ", "- " and "  " rows, at most `maxRows`. */
export function diffRows(before: string | null, after: string | null, context = 3, maxRows = 400): { rows: { kind: DiffLine["kind"] | "gap"; text: string }[]; cut: number } {
  const lines = diffLines(before, after);
  const keep = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    for (let at = Math.max(0, index - context); at <= Math.min(lines.length - 1, index + context); at += 1) keep[at] = true;
  });
  const rows: { kind: DiffLine["kind"] | "gap"; text: string }[] = [];
  let skipped = false;
  lines.forEach((line, index) => {
    if (!keep[index]) {
      skipped = true;
      return;
    }
    if (skipped && rows.length) rows.push({ kind: "gap", text: "…" });
    skipped = false;
    rows.push(line);
  });
  return rows.length > maxRows ? { rows: rows.slice(0, maxRows), cut: rows.length - maxRows } : { rows, cut: 0 };
}

/** "+12 −3" (the minus is U+2212), or "" when nothing changed. */
export function statLabel(before: string | null, after: string | null): string {
  const stat = diffStat(before, after);
  return [stat.added ? `+${stat.added}` : "", stat.removed ? `−${stat.removed}` : ""].filter(Boolean).join(" ");
}
