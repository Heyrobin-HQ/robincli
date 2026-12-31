/**
 * Tracks the exact text /undo put back into the composer box. While untouched, a second Esc Esc undoes the prior message
 * instead of clearing the box, and /redo removes the untouched text again. Any edit by the person ends this state.
 */
export class RestoredDraft {
  private text: string | undefined;

  keep(text: string): void {
    this.text = text || undefined;
  }

  isUntouched(current: string): boolean {
    return this.text !== undefined && current === this.text;
  }

  touch(current: string): void {
    if (this.text !== undefined && current !== this.text) this.text = undefined;
  }

  clear(): void {
    this.text = undefined;
  }
}
