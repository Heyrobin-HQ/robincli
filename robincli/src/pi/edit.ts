/**
 * Pi's edit and write tools as they are, except that what they write goes through files.change (undo.ts). files.ts offers
 * them. `check` hears the path that is really used, whatever way it was written, and throws when the file has to be read first.
 */
import { constants, readFileSync, statSync } from "node:fs";
import { access, readFile } from "node:fs/promises";
import { createEditToolDefinition, createWriteToolDefinition, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { digest } from "../tools/journal.ts";
import { inManner, utf8 } from "../tools/patch.ts";
import type { Files } from "./undo.ts";

type Check = (path: string) => void;

export const editor = (files: Files, ctx: ExtensionContext, check: Check, id?: string) => {
  let read: string | undefined;
  let before: Buffer | undefined;
  return createEditToolDefinition(ctx.cwd, {
    operations: {
      access: async (path) => {
        check(path);
        await access(path, constants.R_OK | constants.W_OK);
      },
      readFile: async (path) => {
        const data = await readFile(path);
        utf8(data, path);
        read = digest(data);
        if (files.onEdit) before = data;
        return data;
      },
      // The file must still hold what the edit was worked out from.
      writeFile: async (path, text) => {
        const after = Buffer.from(text);
        await files.change(ctx, [path], () => [{ path, after, ...(read ? { before: read } : {}) }], id);
        if (before) files.onEdit?.(ctx, id, path, before, after);
      },
    },
  });
};

export const writer = (files: Files, ctx: ExtensionContext, check: Check, id?: string) =>
  createWriteToolDefinition(ctx.cwd, {
    operations: {
      mkdir: async () => {},
      writeFile: async (path, text) => {
        const old = statSync(path, { throwIfNoEntry: false })?.isFile() ? readFileSync(path) : undefined;
        check(path);
        if (old) utf8(old, path);
        // Another window can write while this one waits for its turn. Then the file holds something else, and that stays.
        const after = Buffer.from(old ? inManner(text, old) : text);
        await files.change(ctx, [path], () => [{ path, after, before: old ? digest(old) : null }], id);
        files.onEdit?.(ctx, id, path, old ?? null, after);
      },
    },
  });
