/** The command removes only the standalone copy it came from. The installer and this command share the removal scripts. */
import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Io } from "../../cli/src/io.ts";
import { CliError } from "../../cli/src/output.ts";
import { powershellOf } from "../../cli/src/programs.ts";
import { canAsk, terminalPrompter } from "../../cli/src/prompts.ts";
import { CALLED } from "./called.ts";
import { isAlive } from "./updater.ts";
import { VERSION } from "./version.ts";

declare const __ROBINCODE_REMOVE_WINDOWS__: string;
declare const __ROBINCODE_REMOVE_UNIX__: string;

const BUSY = "Close the other RobinCLI windows and try again.";
const UNKNOWN = "I couldn't verify this copy of RobinCLI. I left it in place.";
const FAILED = "I couldn't remove RobinCLI. Close its windows and try again.";
const kept = "Chats and settings stay in ~/.robincode.\nI won't sign you out.";
const below = (parent: string, path: string): boolean => {
  const part = relative(parent, path);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
};

function check(io: Io): string {
  const root = io.env.ROBINCODE_INSTALL;
  if (!root) throw new CliError("This copy can't remove itself. If npm installed it, run npm uninstall -g heyrobin.");
  const windows = io.platform === "win32";
  if (!isAbsolute(root) || (windows && !/^[A-Za-z]:[\\/]/.test(root))) throw new CliError(UNKNOWN);
  const dir = resolve(root);
  const versions = join(dir, "versions");
  const here = join(versions, VERSION);
  const current = join(dir, "current");
  const home = homedir();
  if (dirname(dir) === dir || below(dir, home) || below(join(home, ".robincode"), dir) ||
    relative(join(here, windows ? "node.exe" : "node"), process.execPath) !== "" ||
    !process.argv[1] || relative(join(here, "cli.js"), process.argv[1]) !== "") throw new CliError(UNKNOWN);

  const busy = (id: string) => {
    const pid = Number(id);
    if (pid > 0 && pid !== process.pid && isAlive(pid)) throw new CliError(BUSY);
  };
  try {
    // A path supplied by the launcher alone cannot give a checkout permission to remove another copy.
    if (relative(realpathSync.native(dir), dir) || relative(realpathSync.native(here), here) ||
      !lstatSync(current).isFile() || readFileSync(current, "utf8").trim() !== VERSION ||
      !lstatSync(process.execPath).isFile() || !lstatSync(process.argv[1]).isFile()) throw new CliError(UNKNOWN);
    for (const entry of readdirSync(versions, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/.test(entry.name)) throw new CliError(UNKNOWN);
      for (const name of readdirSync(join(versions, entry.name))) {
        const id = /^run\.(\d+)$/.exec(name)?.[1];
        if (id) busy(id);
      }
    }
    for (const name of readdirSync(dir)) {
      const id = /^(?:\.download-|part-.+-[0-9a-f]{16}-|(?:current|previous|next)\.(?:tmp)?)(\d+)$/.exec(name)?.[1];
      if (id) busy(id);
    }
    return dir;
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(UNKNOWN);
  }
}

/** The starter waits for us. On Windows a third process must wait for both of us before it can remove the two files. */
function handOver(io: Io, dir: string): void {
  const script = `${__ROBINCODE_REMOVE_WINDOWS__.trimEnd()} ${process.pid} ${process.ppid}`;
  const system = io.env.SystemRoot ?? "C:\\Windows";
  const local = io.env.ROBINCODE_ENV_KEY;
  const env = {
    SystemRoot: system, windir: system, Path: join(system, "System32"), USERPROFILE: homedir(),
    LOCALAPPDATA: io.env.LOCALAPPDATA, APPDATA: io.env.APPDATA, TEMP: tmpdir(), TMP: tmpdir(),
    ROBINCODE_INSTALL_DIR: dir,
    ...(/^HKCU:\\Software\\RobinCodeTest\\[\w-]+$/i.test(local ?? "") ? { ROBINCODE_ENV_KEY: local } : {}),
  };
  // Node closes its Windows job when it exits. Let PowerShell start the remover outside
  // that job, and wait for the remover itself to confirm it has both process handles.
  const folder = mkdtempSync(join(tmpdir(), "robincode-remove-"));
  const reply = join(folder, "reply");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const start = `
    $ErrorActionPreference = 'Stop'
    $job = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -WindowStyle Hidden -PassThru -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'
    while (-not ($job.WaitForExit(50))) {
      if ((Test-Path -LiteralPath $env:ROBINCODE_REPLY) -and (Get-Item -LiteralPath $env:ROBINCODE_REPLY).Length) { break }
    }
  `;
  try {
    const result = spawnSync(powershellOf(env), ["-NoProfile", "-NonInteractive", "-Command", start],
      { cwd: tmpdir(), env: { ...env, ROBINCODE_REPLY: reply }, windowsHide: true, stdio: "ignore", timeout: 20_000 });
    const answer = result.status === 0 && readFileSync(reply, "utf8");
    if (answer !== "ready") throw new CliError(answer === "busy" ? BUSY : FAILED);
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(FAILED);
  } finally {
    try { unlinkSync(reply); } catch {}
    try { rmdirSync(folder); } catch {}
  }
}

export async function uninstall(io: Io, force: boolean): Promise<void> {
  const dir = check(io);
  io.stderr.write(`I'll remove RobinCLI and its commands.\n${kept}\n`);
  if (!force) {
    if (!canAsk(io)) throw new CliError(`Run ${CALLED} uninstall in a terminal, or use --force.`, 5);
    const prompt = terminalPrompter(io);
    try {
      const answer = await prompt.question("Remove RobinCLI? [y/N] ");
      if (!/^y(?:es)?$/i.test(answer?.trim() ?? "")) {
        io.stderr.write("I left RobinCLI in place.\n");
        return;
      }
    } finally {
      prompt.close();
    }
    check(io);
  }
  if (io.platform === "win32") {
    handOver(io, dir);
    io.stderr.write("Removing RobinCLI.\n");
    return;
  }
  const { ZDOTDIR, XDG_CONFIG_HOME } = io.env;
  const result = spawnSync("/bin/sh", ["-c", __ROBINCODE_REMOVE_UNIX__], {
    cwd: tmpdir(), stdio: "ignore",
    env: { HOME: homedir(), PATH: "/usr/bin:/bin", ROBINCODE_INSTALL_DIR: dir, ZDOTDIR, XDG_CONFIG_HOME },
  });
  if (result.status !== 0) throw new CliError(FAILED);
  io.stderr.write("RobinCLI is removed.\n");
}
