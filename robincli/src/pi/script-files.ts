/**
 * Loads and validates `-f` / `--file` attachments for script runs.
 * Reuses RobinCLI's private-file, permission-rule, symlink and atomic-read protections.
 */
import { isUtf8 } from "node:buffer";
import { lstatSync } from "node:fs";
import { relative } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import { CliError, EXIT } from "../../../cli/src/output.ts";
import { fromHome, real, within } from "../tools/paths.ts";
import { written } from "../tools/places.ts";
import type { PersonalRules } from "../tools/rules.ts";
import { judge } from "../tools/safety.ts";
import { MAX_FILE, MAX_PICTURE, MAX_TOTAL, pictureMime, publicFile, regularBytes } from "./attachments.ts";

const MAX_FILES = 32;
const MAX_TOTAL_TEXT = 4_000_000;
const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif)$/i;
const REFUSED_EXIT = 5;

export type ScriptAttachments = {
  /** Scrubbed `<file ...>` blocks for text attachments, joined by blank lines. */
  text: string;
  /** Validated image attachments ready for Pi's prompt pipeline. */
  images: ImageContent[];
};

function safeDisplay(path: string, cwd: string): string {
  const raw = (within(cwd, path) ? relative(cwd, path) || path : fromHome(path)).replaceAll("\\", "/");
  return raw.replace(/[\p{Cc}\p{Cf}"<>]/gu, (ch) => (ch === '"' ? "'" : ""));
}

/** Reads every `-f` file safely before Pi starts, refusing private, ruled-out, symlinked, or unsupported files. */
export function loadScriptFiles(
  names: readonly string[],
  cwd: string,
  rules: PersonalRules,
  granted: ReadonlySet<string>,
  hide: (text: string) => string,
): ScriptAttachments {
  if (!names.length) return { text: "", images: [] };
  if (names.length > MAX_FILES) throw new CliError(`Too many files attached (${MAX_FILES} at most).`, EXIT.usage);

  const blocks: string[] = [];
  const images: ImageContent[] = [];
  let imageBytes = 0;
  let textBytes = 0;

  for (const raw of names) {
    const name = raw.trim();
    if (!name || name.length > 2048 || /[\p{Cc}"<>|*?]/u.test(name) || /^(?:[\\/]{2}|file:\/\/[^/])/i.test(name)) {
      throw new CliError(`Invalid file path: ${raw}.`, EXIT.usage);
    }
    let path: string;
    try {
      path = written(name, cwd);
    } catch {
      throw new CliError(`Invalid file path: ${raw}.`, EXIT.usage);
    }
    const display = safeDisplay(path, cwd);
    if (!publicFile(path)) throw new CliError(`I can't attach ${display}.`, EXIT.usage);
    const actual = real(path);
    if (!publicFile(actual)) throw new CliError(`I can't attach ${display}.`, EXIT.usage);

    const verdict = judge(rules, "read", { path }, cwd, "code", granted);
    if (verdict) {
      const code = verdict.kind === "ask" ? REFUSED_EXIT : EXIT.usage;
      throw new CliError(`I can't attach ${display}: blocked by your rules.`, code);
    }

    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) throw new CliError(`File not found: ${display}.`, EXIT.usage);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
      throw new CliError(`I can't attach ${display}.`, EXIT.usage);
    }

    const looksImage = IMAGE_EXT.test(path);
    const readLimit = looksImage ? Math.min(MAX_PICTURE, MAX_TOTAL - imageBytes) : Math.max(MAX_FILE, Math.min(MAX_PICTURE, MAX_TOTAL - imageBytes));
    let data: Buffer;
    try {
      data = regularBytes({ path, file: stat }, readLimit);
    } catch {
      throw new CliError(`I couldn't attach ${display}.`, EXIT.usage);
    }

    const mimeType = pictureMime(data);
    if (mimeType) {
      if (!data.length || data.length > MAX_PICTURE || imageBytes + data.length > MAX_TOTAL) {
        throw new CliError(`I couldn't attach ${display}: image is too large.`, EXIT.usage);
      }
      imageBytes += data.length;
      images.push({ type: "image", mimeType, data: data.toString("base64") });
      continue;
    }

    if (looksImage) {
      throw new CliError(`I couldn't attach ${display}: not a supported image.`, EXIT.usage);
    }

    if (data.length > MAX_FILE || textBytes + data.length > MAX_TOTAL_TEXT) {
      throw new CliError(`I couldn't attach ${display}: file is too large.`, EXIT.usage);
    }
    if (!isUtf8(data) || data.includes(0)) {
      throw new CliError(`I can't attach ${display}: binary file is not a supported image.`, EXIT.usage);
    }

    textBytes += data.length;
    const content = hide(data.toString("utf8").replace(/^\uFEFF/, ""));
    blocks.push(content ? `<file name="${display}">\n${content}\n</file>` : `<file name="${display}"></file>`);
  }

  return { text: blocks.join("\n\n"), images };
}
