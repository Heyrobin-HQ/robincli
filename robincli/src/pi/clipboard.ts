/** Copy through the local clipboard or the terminal that owns it. */
export async function copy(text: string, out: (sequence: string) => void = (sequence) => process.stdout.write(sequence)): Promise<void> {
  // The terminal's own way, for where the computer has no clipboard. Tests take only this one, and keep off the real one.
  const bySequence = () => out(`\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`);
  if (process.env.ROBINCODE_CLIPBOARD === "osc52") return bySequence();
  const { copyToClipboard } = await import("@earendil-works/pi-coding-agent");
  await copyToClipboard(text);
}
