/**
 * Instruction files that change while a chat goes on. The opening of a chat keeps the words it began with, because a
 * model's maker reuses a request only up to its first change. What a file says now goes at the end, once for each change.
 * A file that did not change adds nothing.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { relative, sep } from "node:path";
import { type Doc, visible } from "./claude.ts";
import { within } from "./paths.ts";

/** A file as the model was told of it. `mark` is of all that stands in it, so that a change shows wherever it is. */
export type Told = Doc & { mark: string };
/** What a chat began with, and whether the person had said then that they know who made the folder. */
export type Opening = { known: boolean; docs: Told[] };
/** A change the model was told of later. Without `doc` the file says nothing any more. */
export type Change = { path: string; doc?: Told };

/** `hide` takes the keys out, before anything is kept or sent. */
export function told(docs: Doc[], hide: (text: string) => string): Told[] {
  return docs.map(({ path, content, whole }) => ({ path, content: hide(content), mark: createHash("sha256").update(whole ?? content).digest("hex").slice(0, 16), ...(whole === undefined ? {} : { whole: "" }) }));
}

/** What the model knows: the opening, and the changes it has heard of since. */
export function known(opening: Told[], changes: Change[]): Map<string, Told> {
  const all = new Map(opening.map((doc) => [doc.path, doc]));
  for (const { path, doc } of changes) {
    if (doc) all.set(path, doc);
    else all.delete(path);
  }
  return all;
}

export function changes(before: Map<string, Told>, now: Told[]): Change[] {
  const changed = now.filter((doc) => before.get(doc.path)?.mark !== doc.mark).map((doc) => ({ path: doc.path, doc }));
  const still = new Set(now.map(({ path }) => path));
  return [...changed, ...[...before.keys()].filter((path) => !still.has(path)).map((path) => ({ path }))];
}

const called = (path: string, project: string, home: string) => visible((within(project, path) ? relative(project, path) : within(home, path) ? `~${sep}${relative(home, path)}` : path).replaceAll("\\", "/"));

/** What holds in one part of the project only. It stands behind the first file that the model opens there. */
export const nearby = (docs: Doc[], project: string, home: string): string => `<system-update>\n${docs.map(({ path, content }) => `${called(path, project, home)} says, for this part of the project:\n${content.trimEnd()}`).join("\n\n")}\n</system-update>`;

/** The words for the model. The tag tells it that these are not the person's. */
export function news(before: Map<string, Told>, list: Change[], project: string, home: string): string {
  const name = (path: string) => called(path, project, home);
  const said = list.map(({ path, doc }) => {
    if (!doc) return existsSync(path) ? `${name(path)} no longer adds anything.` : `${name(path)} was removed.`;
    // A rule for some files is only announced, so what changed in it is in the file.
    if (doc.whole !== undefined) return `${name(path)} ${before.has(path) ? "changed" : "was added"}. ${doc.content.replace("Read this file", before.has(path) ? "Read it again" : "Read it")}`;
    return `${name(path)} ${before.has(path) ? "changed; it now says" : "was added; it says"}:\n${doc.content.trimEnd()}`;
  });
  return `<system-update>\n${said.join("\n\n")}\n</system-update>`;
}
