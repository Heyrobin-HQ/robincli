/**
 * Everything the CLI touches outside itself: the three streams, the environment, the folder, the network, the clock
 * and the browser. Commands take an Io, so tests run them against a fake server with in-memory streams.
 */
import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { styleText } from "node:util";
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
  sleep: (ms: number) => Promise<void>;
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
    fetch: globalThis.fetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    openUrl: (url) => openInBrowser(url, process.platform),
    copy: (text) => copyWithSystem(text, process.platform, process.env),
  };
}

/** No shell is involved, so nothing in the address is interpreted. */
export function browserCommand(url: string, platform: NodeJS.Platform): [string, string[]] {
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  if (platform === "darwin") return ["open", [url]];
  return ["xdg-open", [url]];
}

function openInBrowser(url: string, platform: NodeJS.Platform): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return Promise.reject(new Error("Only web addresses open in the browser."));
  const [command, args] = browserCommand(url, platform);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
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
