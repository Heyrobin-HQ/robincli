/**
 * What the model last saw of each file, so that a change it has not seen is never written over: the person's own typing
 * during a run, or the rest of a file it read only in part.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { real } from "./commands.ts";

/** `upTo`: every line before this one was shown, in the file as it is. Infinity: all of its text was, or the model wrote it. */
export type Look = { digest: string; stamp: string; upTo: number };

const stampOf = (path: string) => {
  const { mtimeMs, size } = statSync(path);
  return `${mtimeMs} ${size}`;
};
/** Of a larger file its time and size have to do. To read a log of a gigabyte would hold the screen, and the model saw ten lines of it. */
const LARGE = 10 * 1024 * 1024;
const digestOf = (path: string) => (statSync(path).size > LARGE ? stampOf(path) : createHash("sha256").update(readFileSync(path)).digest("base64"));

export class Seen {
  private readonly looks: Pick<Map<string, Look>, "get" | "set" | "delete" | "entries">;

  /** A journal of the agent's changes can hand in its own store, so there is one record of what each file was. */
  constructor(looks: Pick<Map<string, Look>, "get" | "set" | "delete" | "entries"> = new Map()) {
    this.looks = looks;
  }

  private look(path: string, upTo: (before: Look | undefined, digest: string) => number): void {
    if (!existsSync(path)) return;
    const digest = digestOf(path);
    this.looks.set(path, { digest, stamp: stampOf(path), upTo: upTo(this.looks.get(path), digest) });
  }

  /** The model has not seen these any more, because undo took back the message, or none at all in a new chat. */
  forget(paths = [...this.looks.entries()].map(([path]) => path)): void {
    // Undo can bring back a thousand, and to ask the disk about each takes longer than to see that the model knows none so called.
    const names = new Set([...this.looks.entries()].map(([path]) => basename(path).toLowerCase()));
    for (const path of paths) if (names.has(basename(path).toLowerCase())) this.looks.delete(real(path));
  }

  /** The chat was shortened: of what the model has read there is only a summary. */
  shortened(): void {
    for (const [path, look] of [...this.looks.entries()]) this.looks.set(path, { ...look, upTo: 1 });
  }

  /** The model was shown this file, or its lines `from` up to and without `next`. Part by part to the end is all of it. */
  read(path: string, from = 1, next = Infinity): void {
    this.look(real(path), (before, digest) => {
      const upTo = before?.digest === digest ? before.upTo : 1;
      return from <= upTo ? Math.max(upTo, next) : upTo;
    });
  }

  /** The model wrote this file, or changed a part of it. A file that it moved here is known as well as it was at `from`. */
  wrote(path: string, all: boolean, from = path): void {
    const was = this.looks.get(real(from))?.upTo;
    this.look(real(path), () => (all || was === Infinity ? Infinity : 1));
  }

  /**
   * Goes around the model's own command: call it before, and what it returns afterwards. What the command changed is the
   * model's own doing but was not read, so an edit may follow, which has to find its text, and a rewrite may not.
   */
  watch(): () => void {
    const same = () => [...this.looks.entries()].filter(([path, { stamp }]) => existsSync(path) && stampOf(path) === stamp).map(([path]) => path);
    const before = same();
    return () => {
      const still = new Set(same());
      for (const path of before) if (!still.has(path)) this.look(path, () => 1);
    };
  }

  /** Why a change to this file has to wait, or undefined when it may go on. */
  refuses(path: string, rewrite: boolean): string | undefined {
    const key = real(path);
    if (!existsSync(key) || !statSync(key).size) return undefined;
    const look = this.looks.get(key);
    if (look && look.stamp !== stampOf(key) && look.digest !== digestOf(key)) return "Nothing was changed: somebody else changed this file since you last saw it. Read it again.";
    return rewrite && look?.upTo !== Infinity ? "Nothing was written: this file has content you have not seen. Read all of it first, or change it with edit." : undefined;
  }
}
