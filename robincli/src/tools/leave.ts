/**
 * Esc ends a command's processes. taskkill takes over a second on Windows, and a program that has lost its parent is
 * missed by it and holds the command's output for as long as it prints. The chat goes on anyway, and the rest is ended
 * behind it.
 */
import type { ChildProcess } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";

type Update = { content: { type: string; text?: string }[] };

/** Milliseconds a command gets to end by itself after Esc. */
const GRACE = 150;
/** How long what is left is waited for, before and after the last sweep. */
const BEHIND = [4000, 1500] as const;

/**
 * When every program this one has started, and still reads from, was born and when it ended. Pi starts the shells and
 * tells nobody which is which: the command is not among their arguments.
 */
const started = new Map<ChildProcess, { born: number; ended?: number }>();
subscribe("child_process", (message) => {
  const { process: child } = message as { process: ChildProcess };
  const life: { born: number; ended?: number } = { born: performance.now() };
  started.set(child, life);
  child.once("exit", () => (life.ended = performance.now()));
  child.once("close", () => started.delete(child));
});

/**
 * Stops reading from shells that were born during a call and ended by its Esc, so that nothing waits for what they left
 * behind. A shell that goes on in the background ended at no such time.
 */
function cutLoose(called: number, stopped: number): void {
  for (const [child, { born, ended }] of started) {
    if (born < called || ended === undefined || ended < stopped) continue;
    child.stdout?.destroy();
    child.stderr?.destroy();
    started.delete(child);
  }
}

/** Whether `running` is over within `ms`. */
const within = (running: Promise<unknown>, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms, false);
    const over = () => (clearTimeout(timer), resolve(true));
    running.then(over, over);
  });

export type Leaving<U> = {
  signal: AbortSignal | undefined;
  onUpdate: ((partial: U) => void) | undefined;
  /** Ends what killed shells have left behind. */
  sweep: () => Promise<void> | void;
  /** Something could not be ended. */
  stays: () => void;
};

/** Runs a shell command. After Esc it fails as an ended command does, soon, whether or not all of it has ended. */
export async function orLeave<T, U extends Update>(run: (onUpdate: (partial: U) => void) => Promise<T>, { signal, onUpdate, sweep, stays }: Leaving<U>): Promise<T> {
  let printed = "";
  let left = false;
  const called = performance.now();
  let stopped = 0;
  const running = run((partial) => {
    if (left) return;
    printed = partial.content.map((part) => part.text ?? "").join("");
    onUpdate?.(partial);
  });
  if (!signal) return running;
  const behind = async () => {
    const isOver = await within(running, BEHIND[0]);
    await sweep();
    if (isOver || (await within(running, BEHIND[1]))) return;
    cutLoose(called, stopped);
    stays();
  };
  let timer: NodeJS.Timeout | undefined;
  let leave = () => {};
  const gone = new Promise<never>((_, reject) => {
    leave = () => {
      stopped = performance.now();
      timer = setTimeout(() => {
        left = true;
        reject(new Error([printed.trimEnd(), "Command aborted"].filter(Boolean).join("\n\n")));
        void behind();
      }, GRACE);
    };
  });
  signal.addEventListener("abort", leave, { once: true });
  if (signal.aborted) leave();
  try {
    return await Promise.race([running, gone]);
  } finally {
    signal.removeEventListener("abort", leave);
    if (!left) clearTimeout(timer);
  }
}

/** The line that names what is still there. */
export const stillRunning = (command: string): string => {
  const first = command.trim().split("\n")[0]!;
  return `Something that ${first.length > 40 ? `${first.slice(0, 39)}…` : first} started can't be ended from here and may still be running.`;
};
