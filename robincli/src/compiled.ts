/** What scripts/cli.js hands to the built program. A checkout runs without it. */
declare const __robincode: { keep(): void } | undefined;

/** The prompt is there, so by now everything a start needs is compiled. The starting program keeps that for the next time. */
export function keepCompiled(): void {
  if (typeof __robincode !== "undefined") __robincode.keep();
}
