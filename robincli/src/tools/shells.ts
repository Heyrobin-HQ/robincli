/**
 * Ends what a command started, all of it. On Windows a program behind a second shell has lost its parent, so taskkill /T,
 * which Pi, pi-background and pi-tasks use, leaves it running (Pi issue 11854, open; measured 2026-12-22). Bash still
 * knows its group. So every Bash notes itself in a folder, and its group is ended by Bash. Codex has job objects for this,
 * which need native code.
 */
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Goes before each command. Only words the shell knows itself, because starting a program takes 30 ms on Windows. `.left`
 * means that it ended by itself and programs of it go on, such as a server started with &. A shell has no job for what it
 * started in ( … &) or has let go of with disown, so there a lone & in the command is what tells. It stands behind the first
 * line, which is this one.
 */
export const NOTE_SHELL = [
  String.raw`robin_left() { jobs %% >/dev/null 2>&1 || case "${"$"}{BASH_EXECUTION_STRING#*$'\n'}" in *[!\&\<\>\|]\&|*[!\&\<\>\|]\&[!\&\>]*) ;; *) false;; esac; }`,
  `: > "$ROBIN_SHELLS/$$"; trap 'if robin_left; then : > "$ROBIN_SHELLS/$$.left"; else : > "$ROBIN_SHELLS/$$.done"; fi' EXIT`,
].join("; ");

/** killed: shells that were ended from outside. running: those too, and shells that still run. all: also what goes on after its shell. */
export type Which = "killed" | "running" | "all";

const AT_MOST = { encoding: "utf8", windowsHide: true, timeout: 5000 } as const;

export class Shells {
  private readonly folder: string;
  private readonly bash: () => string;

  /** `onExit`: what is ended when the program dies without a word, as in a crash. */
  constructor(bash: () => string, onExit: Which = "all") {
    this.bash = bash;
    // One of its own for each run: a folder shared by all would belong to whoever made it first.
    this.folder = mkdtempSync(join(tmpdir(), "robincode-shells-")).replaceAll("\\", "/");
    process.env.ROBIN_SHELLS = this.folder;
    process.once("exit", () => this.close(onExit));
  }

  /** Without holding the program up: starting Bash takes seconds on a busy computer, and nothing is heard or drawn meanwhile. */
  end(which: Which): Promise<void> {
    const ask = this.ask(which);
    if (!ask) return Promise.resolve();
    return new Promise((resolve) => {
      execFile(this.bash(), ask, AT_MOST, (_error, stdout) => (this.forget(stdout), resolve()));
    });
  }

  /** As a chat or the program leaves, when there is no later to wait for. `goesOn`: another chat follows in this program, whose shells note themselves here too. */
  close(which: Which, goesOn = false): void {
    const ask = this.ask(which);
    if (ask) this.forget(spawnSync(this.bash(), ask, AT_MOST).stdout);
    if (!goesOn) rmSync(this.folder, { recursive: true, force: true });
  }

  /** What Bash is asked, to end these and say which they were. Nothing when there are none. */
  private ask(which: Which): string[] | undefined {
    const names = new Set(this.noted());
    const groups = [...names].filter((name) => /^\d+$/.test(name));
    this.forget(groups.filter((group) => names.has(`${group}.done`)).join(" "));
    const open = groups.filter((group) => !names.has(`${group}.done`) && (which === "all" || !names.has(`${group}.left`)));
    if (!open.length) return undefined;
    // A shell that still runs is left alone when only killed ones are meant.
    const test = which === "killed" ? 'kill -0 "$group" 2>/dev/null && continue; ' : "";
    return ["-c", `for group in ${open.join(" ")}; do ${test}kill -9 -- "-$group" 2>/dev/null; echo "$group"; done`];
  }

  /** Somebody may have emptied the temporary folder. The next command needs it again. */
  private noted(): string[] {
    try {
      return readdirSync(this.folder);
    } catch {
      mkdirSync(this.folder, { recursive: true });
      return [];
    }
  }

  private forget(groups: string | undefined): void {
    for (const group of (groups ?? "").split(/\s+/).filter(Boolean)) {
      for (const kind of ["", ".left", ".done"]) rmSync(join(this.folder, group + kind), { force: true });
    }
  }
}
