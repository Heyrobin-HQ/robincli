/** Prompts from earlier chats, so Up and Ctrl+R find them in a new one too. */
import { appendFileSync, readFileSync } from "node:fs";
import { writeWhole } from "../files.ts";

const KEEP = 500;

function readEntry(line: string): string | undefined {
  try {
    const entry: unknown = JSON.parse(line);
    return typeof entry === "string" ? entry : undefined;
  } catch {
    // Half a line, from a computer that went off while writing.
    return undefined;
  }
}

export class Prompts {
  /** Oldest first, each once. */
  readonly entries: string[] = [];
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
    let lines: string[] = [];
    try {
      lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    } catch {
      // None yet.
    }
    for (const line of lines.slice(-KEEP)) this.push(readEntry(line));
    if (lines.length > 2 * KEEP) this.write(() => writeWhole(file, this.entries.map((entry) => `${JSON.stringify(entry)}\n`).join("")));
  }

  add(text: string): void {
    const entry = text.trim();
    if (!entry || entry === this.entries.at(-1)) return;
    this.push(entry);
    this.write(() => appendFileSync(this.file, `${JSON.stringify(entry)}\n`));
  }

  private push(entry: string | undefined): void {
    if (entry === undefined) return;
    const before = this.entries.indexOf(entry);
    if (before >= 0) this.entries.splice(before, 1);
    this.entries.push(entry);
  }

  /** A locked file must never keep a message from being sent. */
  private write(run: () => void): void {
    try {
      run();
    } catch {
      // They still hold until this window closes.
    }
  }
}
