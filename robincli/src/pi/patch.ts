/** The apply_patch tool, offered to GPT models only. */
import { isUtf8 } from "node:buffer";
import { resolve } from "node:path";
import { type ExtensionAPI, generateDiffString, generateUnifiedPatch } from "@earendil-works/pi-coding-agent";
import { real } from "../tools/commands.ts";
import { GRAMMAR, parsePatch, patchPaths, type Planned, planWrites } from "../tools/patch.ts";
import type { Seen } from "../tools/seen.ts";
import { IN_ORDER, IN_SIGHT } from "./files.ts";
import type { Files } from "./undo.ts";

const mark = ({ old, after, name }: Planned) => (name ? "R" : old === null ? "A" : after === null ? "D" : "M");
/** What a diff can show. A picture or an archive has no lines. */
const lines = (data: Buffer | null) => (data && isUtf8(data) ? data.toString("utf8") : "");

export const patch = (seen: Seen, files: Files) => (pi: ExtensionAPI) => {
  pi.registerTool({
    name: "apply_patch",
    label: "Patch",
    description: "Edit files with a patch. This is a freeform tool: send the patch text itself, not JSON.",
    promptSnippet: "Add, change, move and delete files with one patch",
    promptGuidelines: [IN_SIGHT("apply_patch")],
    parameters: {
      type: "object",
      properties: { input: { type: "string", description: "The whole patch, from *** Begin Patch to *** End Patch" } },
      required: ["input"],
      additionalProperties: false,
    } as never,
    constrainedSampling: { type: "grammar", variants: { openai_lark: GRAMMAR } },
    defaultActive: false,
    ...IN_ORDER,
    async execute(id, params, _signal, _update, ctx) {
      const { input } = params as { input: string };
      const changes = parsePatch(input);
      let writes: Planned[] = [];
      await files.change(ctx, patchPaths(input).map((path) => resolve(ctx.cwd, path)), async () => {
        for (const change of changes) {
          const place = resolve(ctx.cwd, change.path);
          // A move replaces what is at the other place, except where only the case of the name changes.
          const to = change.op === "update" && change.to && real(resolve(ctx.cwd, change.to)) !== real(place) ? change.to : undefined;
          const reasons = [[change.path, seen.refuses(place, change.op === "add")], [to, to && seen.refuses(resolve(ctx.cwd, to), true)]];
          for (const [path, reason] of reasons) if (reason) throw new Error(`${path}: ${reason}`);
        }
        return (writes = await planWrites(changes, ctx.cwd));
      }, id);
      for (const { path, old, from } of writes) seen.wrote(path, old === null && !from, from);
      if (files.onEdit) for (const { path, old, after } of writes) files.onEdit(ctx, id, path, old, after);
      // For the screen. `mark` says what happened to the file, and nothing where a move is told at its new place.
      const moved = new Set(writes.flatMap((file) => file.from ?? []));
      const diffs = writes.map((file) => {
        const { shown, after, name, from, path } = file;
        const old = from ? writes.find((other) => other.path === from)!.old : file.old;
        return { path: name ?? shown, mark: from ? "R" : moved.has(path) && after === null ? "" : mark(file), diff: generateDiffString(lines(old), lines(after)).diff, patch: generateUnifiedPatch(shown, lines(file.old), lines(after)) };
      });
      return { content: [{ type: "text", text: writes.map((file) => `${mark(file)} ${file.name ?? file.shown}`).join("\n") || "No change." }], details: { diffs } };
    },
  });
};
