/** Lets at most `size` jobs run at once. The rest wait, first come first served. */
export function gate(size: number) {
  let used = 0;
  const line: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (used >= size) await new Promise<void>((go) => line.push(go));
    else used++;
    try {
      return await run();
    } finally {
      // The slot goes straight to the next in line, so nobody can slip in between.
      const next = line.shift();
      if (next) next();
      else used--;
    }
  };
}

/** So many files are read or written at once. More would only wait inside Node. */
const WIDE = 16;
/** Runs it for each, several at once. When one fails no other is begun, and it fails too once those under way have ended. */
export async function sideBySide<T, R>(items: readonly T[], run: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const slot = gate(WIDE);
  let failed: { error: unknown } | undefined;
  const all: R[] = [];
  await Promise.all(
    items.map((item, i) =>
      slot(async () => {
        if (failed) return;
        try {
          all[i] = await run(item, i);
        } catch (error) {
          failed ??= { error };
        }
      }),
    ),
  );
  if (failed) throw failed.error;
  return all;
}
