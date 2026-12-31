/**
 * Everything the CLI touches outside itself: the three streams, the environment, the folder, the network, the clock
 * and the browser. Commands take an Io, so tests run them against a fake server with in-memory streams.
 */
import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as later } from "node:timers/promises";
import { styleText } from "node:util";
import { ofWindows } from "./programs.ts";
import { quittable } from "./requests.ts";
import { copyWithSystem } from "./tui/clipboard.ts";

export interface Out {
  write(chunk: string): unknown;
  isTTY?: boolean;
  columns?: number;
}

export interface Io {
  stdout: Out;
  stderr: Out;
  stdin: Readable & { isTTY?: boolean };
  env: Record<string, string | undefined>;
  cwd: string;
  platform: NodeJS.Platform;
  fetch: typeof fetch;
  /** Rejects as soon as `signal` says so, because a program doesn't end while it waits. */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  now: () => number;
  /** Opens an http(s) address in the system browser. */
  openUrl: (url: string) => Promise<void>;
  /** Puts text on the system clipboard, where there is a way to. */
  copy?: (text: string) => void;
}

export function systemIo(): Io {
  return {
    stdout: process.stdout,
    stderr: process.stderr,
    stdin: process.stdin,
    env: process.env,
    cwd: process.cwd(),
    platform: process.platform,
    fetch: quittable(globalThis.fetch),
    sleep: (ms, signal) => later(ms, undefined, signal ? { signal } : {}),
    now: () => Date.now(),
    // BROWSER=none is how people and scripts tell a program not to open one. The address is on screen anyway.
    openUrl: (url) => (process.env.BROWSER === "none" ? Promise.resolve() : openInBrowser(url, process.platform)),
    copy: (text) => copyWithSystem(text, process.platform, process.env),
  };
}

/**
 * No shell is involved, so nothing in the address is interpreted. BROWSER can name a program by its whole path: the
 * terminals of VS Code name one that opens the page on the person's own computer, also from a remote one.
 */
export function browserCommand(url: string, platform: NodeJS.Platform, own = process.env.BROWSER): [string, string[]] {
  if (own && isAbsolute(own)) return [own, [url]];
  if (platform === "win32") return [ofWindows("rundll32.exe"), ["url.dll,FileProtocolHandler", url]];
  if (platform === "darwin") return ["open", [url]];
  return ["xdg-open", [url]];
}

/** How long xdg-open gets to say that there is no browser. It may also stay for as long as the browser is open. */
const OPENS_WITHIN = 3_000;

export function openInBrowser(url: string, platform: NodeJS.Platform, own = process.env.BROWSER, within = OPENS_WITHIN): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return Promise.reject(new Error("Only web addresses open in the browser."));
  return openAsUsual(url, platform, own, within);
}

/**
 * Opens an address, or a file by its whole path, with the program this computer has for it. The caller has made sure that
 * nothing starts by it. Windows would hand `windowsHide` on, and a browser that isn't running yet would begin unseen.
 */
export function openAsUsual(target: string, platform: NodeJS.Platform, own = process.env.BROWSER, within = OPENS_WITHIN): Promise<void> {
  const [command, args] = browserCommand(target, platform, own);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      // Windows shows by itself that nothing opens, and the number its program ends with means nothing.
      if (platform === "win32") return resolve();
      setTimeout(resolve, within).unref();
      child.once("exit", (code) => (code === 0 ? resolve() : reject(new Error("No browser opened."))));
    });
  });
}

/** Colour only on a terminal, never with NO_COLOR or a dumb terminal. */
export function colorOn(out: Out, env: Io["env"]): boolean {
  return Boolean(out.isTTY) && env.NO_COLOR === undefined && env.TERM !== "dumb";
}

type Style = Parameters<typeof styleText>[0];

export function paint(on: boolean, style: Style, text: string): string {
  return on ? styleText(style, text, { validateStream: false }) : text;
}

/** Strips control characters from text that came from the server or a file before it reaches the terminal. */
export function clean(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}
