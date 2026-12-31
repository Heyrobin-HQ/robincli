/**
 * The text being typed in the input box: a cursor, multi-line text (Ctrl-J, Alt-Enter, a line ending in \, or a
 * paste), the usual Emacs keys, and history. Laid out into rows for a given width with the cursor's place.
 */
import { width } from "./ansi.ts";

export class Editor {
  text = "";
  cursor = 0;
  private history: string[] = [];
  private browsing = -1;
  private draft = "";

  set(text: string): void {
    this.text = text;
    this.cursor = text.length;
  }

  insert(chunk: string): void {
    const clean = chunk.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
    this.text = this.text.slice(0, this.cursor) + clean + this.text.slice(this.cursor);
    this.cursor += clean.length;
  }

  backspace(): void {
    if (this.cursor === 0) return;
    const before = [...this.text.slice(0, this.cursor)];
    const removed = before.pop()!;
    this.text = before.join("") + this.text.slice(this.cursor);
    this.cursor -= removed.length;
  }

  del(): void {
    if (this.cursor >= this.text.length) return;
    const next = [...this.text.slice(this.cursor)][0]!;
    this.text = this.text.slice(0, this.cursor) + this.text.slice(this.cursor + next.length);
  }

  left(): void {
    if (this.cursor === 0) return;
    const before = [...this.text.slice(0, this.cursor)];
    this.cursor -= before[before.length - 1]!.length;
  }

  right(): void {
    if (this.cursor >= this.text.length) return;
    this.cursor += [...this.text.slice(this.cursor)][0]!.length;
  }

  home(): void {
    this.cursor = this.text.lastIndexOf("\n", this.cursor - 1) + 1;
  }

  end(): void {
    const next = this.text.indexOf("\n", this.cursor);
    this.cursor = next < 0 ? this.text.length : next;
  }

  wordLeft(): void {
    const before = this.text.slice(0, this.cursor);
    const match = /\S+\s*$/.exec(before);
    this.cursor = match ? match.index : 0;
  }

  wordRight(): void {
    const match = /^\s*\S+/.exec(this.text.slice(this.cursor));
    this.cursor = match ? this.cursor + match[0].length : this.text.length;
  }

  /** Ctrl-U: deletes from the start of the line to the cursor. */
  killLeft(): void {
    const start = this.text.lastIndexOf("\n", this.cursor - 1) + 1;
    this.text = this.text.slice(0, start) + this.text.slice(this.cursor);
    this.cursor = start;
  }

  /** Ctrl-K: deletes from the cursor to the end of the line. */
  killRight(): void {
    const next = this.text.indexOf("\n", this.cursor);
    this.text = this.text.slice(0, this.cursor) + (next < 0 ? "" : this.text.slice(next));
  }

  /** Ctrl-W: deletes the word before the cursor. */
  killWord(): void {
    const end = this.cursor;
    this.wordLeft();
    this.text = this.text.slice(0, this.cursor) + this.text.slice(end);
  }

  /** Up within the text; false when the cursor is already on the first line. */
  up(): boolean {
    const start = this.text.lastIndexOf("\n", this.cursor - 1) + 1;
    if (start === 0) return false;
    const column = this.cursor - start;
    const prevStart = this.text.lastIndexOf("\n", start - 2) + 1;
    this.cursor = Math.min(prevStart + column, start - 1);
    return true;
  }

  /** Down within the text; false when the cursor is already on the last line. */
  down(): boolean {
    const next = this.text.indexOf("\n", this.cursor);
    if (next < 0) return false;
    const column = this.cursor - (this.text.lastIndexOf("\n", this.cursor - 1) + 1);
    const after = this.text.indexOf("\n", next + 1);
    this.cursor = Math.min(next + 1 + column, after < 0 ? this.text.length : after);
    return true;
  }

  /** Takes the text for sending, keeps it in history and empties the box. */
  take(): string {
    const text = this.text;
    if (text.trim() && this.history[this.history.length - 1] !== text) this.history.push(text);
    if (this.history.length > 200) this.history.shift();
    this.browsing = -1;
    this.set("");
    return text;
  }

  older(): void {
    if (!this.history.length) return;
    if (this.browsing < 0) {
      this.draft = this.text;
      this.browsing = this.history.length;
    }
    if (this.browsing === 0) return;
    this.browsing -= 1;
    this.set(this.history[this.browsing]!);
  }

  newer(): void {
    if (this.browsing < 0) return;
    this.browsing += 1;
    if (this.browsing >= this.history.length) {
      this.browsing = -1;
      this.set(this.draft);
      return;
    }
    this.set(this.history[this.browsing]!);
  }

  /** The text cut into rows of at most `cols` columns, and the row and column the cursor is on. */
  layout(cols: number): { rows: string[]; row: number; col: number } {
    const rows: string[] = [];
    let row = 0;
    let col = 0;
    let index = 0;
    const lines = this.text.split("\n");
    lines.forEach((line, lineIndex) => {
      let current = "";
      let used = 0;
      for (const char of line) {
        const w = width(char);
        if (used + w > cols) {
          rows.push(current);
          current = "";
          used = 0;
        }
        if (index === this.cursor) {
          row = rows.length;
          col = used;
        }
        current += char;
        used += w;
        index += char.length;
      }
      if (index === this.cursor) {
        if (used >= cols) {
          rows.push(current);
          current = "";
          used = 0;
        }
        row = rows.length;
        col = used;
      }
      rows.push(current);
      if (lineIndex < lines.length - 1) index += 1;
    });
    return { rows, row, col };
  }
}
