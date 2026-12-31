/** Files a person puts into the box. A picture is a copy of the selected bytes, never a path to open later. */
import { isUtf8 } from "node:buffer";
import { closeSync, fstatSync, lstatSync, openSync, readSync, type Stats } from "node:fs";
import { relative } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import { HOLDS_KEYS } from "../tools/claude.ts";
import { deviceOf, DOOR, farOf, real, within } from "../tools/paths.ts";
import { written } from "../tools/places.ts";

export type MayRead = (path: string, cwd: string) => boolean;
const IMAGE = /\.(?:png|jpe?g|webp|gif)$/i;
const PRIVATE = /(?:^|[\\/])(?:\.git|\.robincode(?![\\/]worktrees[\\/])|\.ssh|\.aws|\.gnupg|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ed25519|ecdsa)(?:\..*)?|(?:secrets?|credentials?|auth|private[-_]?key|api[-_]?keys?)(?:\.(?!(?:[cm]?[jt]sx?|py|go|rs|rb|java|cs|php|cpp|swift)(?:[\\/]|$))[^\\/]*)?|[^\\/]*\.(?:pem|key|pfx|p12|jks|kdbx))(?:[\\/]|$)/i;
const DEVICE = /(?:^|[\\/])(?:con|prn|aux|nul|com\d|lpt\d)(?:[.: ]|$)/i;
export const MAX_PICTURE = 5 * 1024 * 1024;
export const MAX_TOTAL = 12 * 1024 * 1024;
export const MAX_FILE = 2_000_000;
const MAX_EXCERPT = 64 * 1024;
const MARK = /\[picture ([1-9]\d*)\]/g;
const RANGE = /(?:^|\s)@(?:"([^"\r\n]{1,1024})"|([^\s"#]{1,1024}))#(\d{1,8})-(\d{1,8})(?=$|[\s,.;:!?)\]}])/g;
/** A file list may still be answering for the path before the #. */
export const ENDS_IN_RANGE = new RegExp(RANGE.source + "$");
export const CANT_SEE = "This model can't see pictures. /model has others.";
export const NO_LINES = "I couldn't attach those lines. Check the file and range.";
export const NO_PICTURE = "I couldn't attach that picture.";
export type Picture = ImageContent & { id: number };
type Found = { path: string; file: Stats };

/** Reviewing changes and attaching lines use the same exclusions, including keys, devices and remote paths. */
export function publicFile(path: string): boolean {
  if (PRIVATE.test(path) || path.split(/[\\/]/).some((part) => HOLDS_KEYS.test(part)) || DOOR.test(path) || deviceOf(path) || farOf(path)) return false;
  return process.platform !== "win32" || !(DEVICE.test(path) || path.slice(2).includes(":") || /[. ](?:[\\/]|$)/.test(path));
}

function local(name: string, cwd: string, inside: boolean): Found | undefined {
  if (!name || name.length > 2048 || /[\p{Cc}"<>|*?]/u.test(name) || /^(?:[\\/]{2}|file:\/\/[^/])/i.test(name)) return;
  const path = written(name, cwd);
  if (!publicFile(path)) return;
  const actual = real(path);
  if (!publicFile(actual)) return;
  if (inside && !within(real(cwd), actual)) return;
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file || file.isSymbolicLink() || !(file.isFile() || file.isDirectory())) return;
  return { path, file };
}

/** Refuse a growing file, a swapped link, a device or a second name for another file. */
export function regularBytes({ path, file }: Found, limit: number): Buffer {
  if (!file.isFile() || file.nlink !== 1 || file.size > limit || farOf(path)) throw new Error();
  const fd = openSync(path, "r");
  try {
    const now = fstatSync(fd);
    if (now.dev !== file.dev || now.ino !== file.ino || now.size !== file.size || now.mtimeMs !== file.mtimeMs || now.nlink !== 1) throw new Error();
    const data = Buffer.allocUnsafe(file.size);
    let at = 0;
    while (at < data.length) {
      const got = readSync(fd, data, at, data.length - at, at);
      if (!got) throw new Error();
      at += got;
    }
    const end = fstatSync(fd);
    if (end.size !== file.size || end.mtimeMs !== file.mtimeMs || end.nlink !== 1) throw new Error();
    return data;
  } finally {
    closeSync(fd);
  }
}

function bytes(source: Found, limit: number): Buffer {
  if (!source.file.size) throw new Error();
  return regularBytes(source, limit);
}

export function pictureMime(data: Buffer): string | undefined {
  if (data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png";
  if (data.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg";
  if (/^GIF8[79]a/.test(data.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return undefined;
}

function mention({ path, file }: Found, cwd: string): string {
  const name = (within(cwd, path) ? relative(cwd, path) || "." : path).replaceAll("\\", "/") + (file.isDirectory() ? "/" : "");
  return /\s/.test(name) ? `@"${name}"` : `@${name}`;
}

/** A single path, copied file names on separate lines, or a group of quoted names from a file manager. */
function paths(text: string): string[] {
  const value = text.trim();
  if (!value || value.length > 32_768) return [];
  if (/^(?:(?:"[^"\r\n]+"|'[^'\r\n]+')\s*)+$/.test(value)) return [...value.matchAll(/"([^"\r\n]+)"|'([^'\r\n]+)'/g)].map(([, a, b]) => a ?? b!);
  return value.split(/\r?\n/).map((line) => process.platform === "win32" ? line : line.replace(/\\([ ()"'&])/g, "$1"));
}

export function excerpt(text: string, cwd: string, mayRead: MayRead, hide: (text: string) => string): string {
  if (!text.includes("@") || !text.includes("#")) return "";
  let out = "";
  let count = 0;
  for (const [raw, quoted, plain, from, to] of text.matchAll(RANGE)) {
    const path = quoted ?? plain!;
    const start = Number(from);
    const end = Number(to);
    if (++count > 12 || start < 1 || end < start) throw new Error(NO_LINES);
    const source = local(path, cwd, true);
    if (!source || !mayRead(source.path, cwd)) throw new Error(NO_LINES);
    const data = bytes(source, MAX_FILE);
    if (!isUtf8(data) || data.includes(0)) throw new Error(NO_LINES);
    const value = data.toString("utf8");
    // A secret can span several lines. Mask the whole file before selecting the lines, never a fragment alone.
    const hidden = hide(value);
    if (hidden !== value && hidden.split("\n").length !== value.split("\n").length) throw new Error(NO_LINES);
    const lines = hidden.replace(/\r?\n$/, "").split(/\r?\n/, end);
    if (lines.length < end) throw new Error(NO_LINES);
    out += `${out ? "\n\n" : ""}${raw.trim()}\n${lines.slice(start - 1).join("\n")}`;
    if (out.length > MAX_EXCERPT) throw new Error(NO_LINES);
  }
  return out;
}

/** Only a marker backed by a picture in this draft is special. Typing the same words cannot open a file. */
export class Pictures {
  private items: Picture[] = [];
  private number = 0;

  get any(): boolean {
    return this.items.length !== 0;
  }

  restore(items: Picture[]): void {
    this.items = items.filter((picture) => {
      if (!picture || picture.type !== "image" || !Number.isSafeInteger(picture.id) || picture.id < 1 || picture.id > 1_000_000) return false;
      if (typeof picture.data !== "string" || picture.data.length > 4 * Math.ceil(MAX_PICTURE / 3) || typeof picture.mimeType !== "string") return false;
      return pictureMime(Buffer.from(picture.data.slice(0, 24), "base64")) === picture.mimeType;
    });
    this.number = Math.max(this.number, ...this.items.map(({ id }) => id));
  }

  in(text: string): Picture[] {
    if (!this.any) return [];
    const ids = new Set([...text.matchAll(MARK)].map(([, id]) => Number(id)));
    return this.items.filter(({ id }) => ids.has(id)).sort((a, b) => text.indexOf(`[picture ${a.id}]`) - text.indexOf(`[picture ${b.id}]`));
  }

  keep(text: string): void {
    if (this.any) this.items = this.in(text);
  }

  /** Choosing a picture with @ takes the same snapshot as dropping its path. */
  pick(name: string, before: string, cwd: string, mayRead: MayRead): string | undefined {
    if (!IMAGE.test(name)) return;
    const mark = this.drop(name, before, cwd, mayRead);
    if (!mark?.startsWith("[picture ")) throw new Error(NO_PICTURE);
    return mark;
  }

  /** Empty result means ordinary text. If one of several paths isn't a file, leave the paste alone. */
  drop(text: string, before: string, cwd: string, mayRead: MayRead): string | undefined {
    const names = paths(text);
    if (!names.length || names.length > 32) return;
    let files: Found[];
    try {
      const found = names.map((name) => local(name, cwd, false));
      if (!found.every((file): file is Found => !!file)) return;
      files = found;
    } catch {
      return;
    }
    const more: Picture[] = [];
    let id = this.number;
    let remaining = MAX_TOTAL - this.items.reduce((sum, item) => sum + Buffer.byteLength(item.data, "base64"), 0);
    const result = files.map((file) => {
      if (file.file.isDirectory() || !IMAGE.test(file.path)) return mention(file, cwd);
      if (this.items.length + more.length >= 32 || !mayRead(file.path, cwd)) throw new Error(NO_PICTURE);
      const data = bytes(file, Math.min(remaining, MAX_PICTURE));
      const mimeType = pictureMime(data);
      if (!mimeType) throw new Error(NO_PICTURE);
      remaining -= data.length;
      do { id++; } while (before.includes(`[picture ${id}]`));
      more.push({ type: "image", mimeType, data: data.toString("base64"), id });
      return `[picture ${id}]`;
    });
    this.items.push(...more);
    this.number = id;
    return result.join(" ");
  }

  /** Merge just these spans in Pi's grapheme and word iterators, including on lines containing large text pastes. */
  segment<T extends { segment: string; index: number }>(line: string, original: Iterable<T>): Iterable<T> {
    if (!this.any || !line.includes("[picture ")) return original;
    const marks = [...line.matchAll(MARK)].filter(([, id]) => this.items.some((item) => item.id === Number(id)));
    if (!marks.length) return original;
    const merged: T[] = [];
    let i = 0;
    for (const part of original) {
      while (marks[i] && part.index >= marks[i]!.index + marks[i]![0].length) i++;
      const mark = marks[i];
      if (!mark || part.index < mark.index) merged.push(part);
      else if (mark.index === part.index) merged.push({ ...part, segment: mark[0] });
    }
    return merged;
  }
}
