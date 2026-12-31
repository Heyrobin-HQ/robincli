/** Asks once who made the folder, and again with /trust. What follows from the answer is in tools/trust.ts. */
import { homedir } from "node:os";
import { join, relative } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { holdsTheirs } from "../tools/brought.ts";
import { visible } from "../tools/claude.ts";
import { real, within } from "../tools/paths.ts";
import { lendKeys, lendPath } from "../tools/secret-names.ts";
import { begin, decide, folderOf, forget, keepMade, rehear, standing, trusted } from "../tools/trust.ts";
import { ask } from "./ask.ts";

/** The yes is for the whole project, so it is the project that has a name here, also in a folder inside it. */
function question(cwd: string, subject?: { dir: string; label: string }): string {
  const folder = folderOf(cwd);
  if (subject && folder === subject.dir) return `Do you know who made ${subject.label}? If not, I only look at it.`;
  const home = real(homedir());
  const name = visible((within(home, folder) ? join("~", relative(home, folder)) : folder).replaceAll("\\", "/"));
  return `Do you know who made ${name}? If not, I only look at it.`;
}
const HOME = "This folder holds things from everywhere, so I only look here. Start me in a project's folder.";
const NOT_KEPT = "I couldn't keep that, so I ask again next time.";
const ALONE = "I only look at this folder, because nobody has said who made it. With --trust I can change files here, and its own rules and scripts work.";

/** What programs get of the person's environment from now on. */
function lend(cwd: string): void {
  lendKeys(trusted(cwd));
  lendPath(trusted(cwd), standing(cwd) === "home" ? undefined : folderOf(cwd));
}

export class Folder {
  onTrust?: (cwd: string) => void;
  private readonly listeners = new Set<(ctx: ExtensionContext) => void>();
  private readonly subject: { dir: string; label: string } | undefined;
  private ctx: ExtensionContext | undefined;

  /** They said it in the middle of an answer, and the parts that read the folder hear of it when the answer is done. */
  private isNew = false;

  constructor(subject?: { dir: string; label: string }) {
    this.subject = subject;
  }

  /** Called after the person has said something else than before. */
  onChange(listener: (ctx: ExtensionContext) => void): void {
    this.listeners.add(listener);
  }

  /** Before every part that reads the folder. */
  readonly extension = (pi: ExtensionAPI): void => {
    this.listeners.clear();
    pi.on("session_start", (_event, ctx) => {
      this.ctx = ctx;
      forget();
      lend(ctx.cwd);
      if (!ctx.hasUI && !trusted(ctx.cwd)) process.stderr.write(`${ALONE}\n`);
    });
    pi.on("session_shutdown", () => {
      this.ctx = undefined;
    });
    pi.on("tool_call", (_event, ctx) => begin(ctx.cwd));
    pi.on("agent_settled", (_event, ctx) => {
      keepMade(ctx.cwd, holdsTheirs);
      if (this.isNew) this.tell(ctx);
    });
  };

  /** Applies a /trust decision made in another chat process for the same folder. */
  syncTrust(changedCwd: string): void {
    const ctx = this.ctx;
    if (!ctx || folderOf(changedCwd) !== folderOf(ctx.cwd)) return;
    const was = trusted(ctx.cwd);
    rehear(ctx.cwd);
    if (was === trusted(ctx.cwd)) return;
    lend(ctx.cwd);
    this.tell(ctx);
  }

  /** Asks, and true when the answer changes something. An Esc leaves it as it is, and the next start asks again. */
  async ask(ctx: ExtensionContext): Promise<boolean> {
    const before = standing(ctx.cwd);
    if (before === "home") {
      ctx.ui.notify(HOME);
      return false;
    }
    const answer = await ask(ctx, { title: question(ctx.cwd, this.subject), choices: [{ id: "no", label: "Only look" }, { id: "yes", label: "I know it" }], soon: true });
    if (!answer) return false;
    this.keep(ctx, answer === "yes");
    if ((before === "known") === trusted(ctx.cwd)) return false;
    lend(ctx.cwd);
    this.tell(ctx);
    return true;
  }

  /** The same yes, given to a command that waits for it (guard.ts). */
  isKnown(ctx: ExtensionContext): void {
    this.keep(ctx, true);
    lend(ctx.cwd);
    this.isNew = true;
  }

  private keep(ctx: ExtensionContext, isKnown: boolean): void {
    if (!decide(ctx.cwd, isKnown)) ctx.ui.notify(NOT_KEPT, "warning");
    this.onTrust?.(ctx.cwd);
  }

  private tell(ctx: ExtensionContext): void {
    this.isNew = false;
    for (const listener of this.listeners) listener(ctx);
  }
}
