/**
 * Patterns with stars, compared step by step. A regular expression made of somebody's pattern can take seconds over one
 * short line, and `Bash(*a*a*a*a*a*a*a*ab)` in a project's settings does. Here the work is the two lengths multiplied.
 */
/** `star`: what a single star stands for. "**" stands for anything, "?" for one sign, and "**" with a "/" of a path for no folder or for some. */
export function fits(pattern: string, text: string, star: "anything" | "one folder"): boolean {
  const parts = pattern.match(/\*\*\/?|\*|\?|[^*?]/gsu) ?? [];
  const signs = [...text];
  /** The places in the text up to which the pattern has fitted so far. */
  let at: boolean[] = Array.from({ length: signs.length + 1 }, (_, i) => i === 0);
  for (const part of parts) {
    const next = new Array<boolean>(signs.length + 1).fill(false);
    const isStar = part.startsWith("*");
    let isUnder = false;
    let isAny = false;
    for (let i = 0; i <= signs.length; i++) {
      if (isStar) {
        // A star that is held to one folder starts anew behind every "/".
        if (star === "one folder" && part === "*" && signs[i - 1] === "/") isUnder = false;
        isUnder ||= at[i]!;
        // Folders end behind a "/", so `**/.env` is a file of that name and not prod.env.
        next[i] = star === "one folder" && part === "**/" ? at[i]! || (isUnder && signs[i - 1] === "/") : isUnder;
      } else next[i] = i > 0 && at[i - 1]! && (part === "?" || part === signs[i - 1]);
      isAny ||= next[i]!;
    }
    if (!isAny) return false;
    at = next;
  }
  return at[signs.length]!;
}
