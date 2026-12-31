/**
 * Putting text on the clipboard from a full-screen program, where the terminal's own selection does not reach
 * because the program reads the mouse. Two ways, used together since neither works everywhere: the terminal's
 * (OSC 52), which also reaches the person's own machine across SSH, and the system's command, for terminals that
 * ignore the first.
 */
import { spawn } from "node:child_process";

/** More than this and the terminal is not asked: some stop reading a sequence long before it ends. */
const MOST = 750_000;

/** The sequence that asks the terminal to put `text` on the clipboard, or nothing when it is too long to send. */
export function osc52(text: string): string {
  const coded = Buffer.from(text, "utf8").toString("base64");
  return coded.length > MOST ? "" : `\u001b]52;c;${coded}\u0007`;
}

export interface Copier {
  command: string;
  args: string[];
  input: Buffer;
}

/**
 * The system's clipboard commands for `text`, the likeliest first, each with what to feed it. None across SSH: there
 * the command would fill the far machine's clipboard, which is not the one the person pastes from.
 */
export function copiers(text: string, platform: NodeJS.Platform, env: Record<string, string | undefined>): Copier[] {
  if (env.SSH_CONNECTION || env.SSH_TTY) return [];
  // clip.exe reads its input in the console's code page unless it starts with a UTF-16 byte order mark.
  const windows: Copier = { command: "clip.exe", args: [], input: Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]) };
  const input = Buffer.from(text, "utf8");
  if (platform === "win32") return [windows];
  if (platform === "darwin") return [{ command: "pbcopy", args: [], input }];
  const list: Copier[] = [];
  if (env.WSL_DISTRO_NAME) list.push(windows);
  if (env.WAYLAND_DISPLAY) list.push({ command: "wl-copy", args: [], input });
  if (env.DISPLAY) list.push({ command: "xclip", args: ["-selection", "clipboard"], input }, { command: "xsel", args: ["--clipboard", "--input"], input });
  return list;
}

/** Hands `text` to the first of the system's clipboard commands that is there. Says nothing either way. */
export function copyWithSystem(text: string, platform: NodeJS.Platform, env: Record<string, string | undefined>): void {
  const list = copiers(text, platform, env);
  const next = (index: number): void => {
    const copier = list[index];
    if (!copier) return;
    try {
      const child = spawn(copier.command, copier.args, { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
      child.once("error", () => next(index + 1));
      child.stdin.once("error", () => undefined);
      child.stdin.end(copier.input);
    } catch {
      next(index + 1);
    }
  };
  next(0);
}
