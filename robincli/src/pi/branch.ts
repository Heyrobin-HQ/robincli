/**
 * The branch in the row under the composer. Pi finds the repository's file for it and watches that. Where only Git can tell
 * the name, because the branches lie in tables, Pi would start Git with whatever the folder's settings name. So Git is asked
 * the way every other question goes (tools/repo.ts).
 */
import { readFileSync } from "node:fs";
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { AGAIN, askGit } from "../tools/repo.ts";
import { visible } from "../tools/safety.ts";

/** So many times a Git that did not answer is asked again. On a full computer it can take longer than a question waits. */
const TRIES = 6;

/** What Pi's FooterDataProvider has, by the names it gives them. */
export type Provider = {
  cwd: string;
  gitPaths?: { headPath: string } | null;
  resolveGitBranchSync(): string | null;
  resolveGitBranchAsync(): Promise<string | null>;
  refreshGitBranchAsync(): Promise<void>;
};

/** `pause`: milliseconds until a Git that did not answer is asked again. */
export function askOurWay(provider: Provider, pause = AGAIN): void {
  let tries = 0;
  /** Undefined when only Git can tell, null outside a repository. */
  const read = (): string | null | undefined => {
    try {
      const head = provider.gitPaths && readFileSync(provider.gitPaths.headPath, "utf8").trim();
      if (!head) return null;
      const [, name = "detached"] = /^ref: refs\/heads\/(.+)$/.exec(head) ?? [];
      // A folder from somebody else can have anything written there, and the terminal would obey it.
      return name === ".invalid" ? undefined : visible(name);
    } catch {
      return null;
    }
  };
  provider.resolveGitBranchSync = () => {
    const name = read();
    // The row is drawn now, and once more when Git has answered.
    if (name === undefined) void provider.refreshGitBranchAsync();
    return name ?? null;
  };
  provider.resolveGitBranchAsync = async () => {
    const name = read();
    if (name !== undefined) return name;
    const branch = (await askGit(provider.cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]))?.trim();
    const told = branch ? visible(branch) : (await askGit(provider.cwd, ["rev-parse", "--quiet", "--verify", "HEAD"])) && "detached";
    // Pi asks again only when the branch changes.
    if (told) tries = 0;
    else if (tries++ < TRIES) setTimeout(() => void provider.refreshGitBranchAsync(), pause).unref();
    return told || null;
  };
}

/** Before Pi draws for the first time. */
export function watchBranch(): void {
  const prototype = InteractiveMode.prototype as unknown as { init(): Promise<void>; footerDataProvider: Provider };
  const { init } = prototype;
  prototype.init = function (this: { footerDataProvider: Provider }) {
    askOurWay(this.footerDataProvider);
    return init.call(this);
  };
}
