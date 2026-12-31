/** RobinCLI's commands: signing in and out, updating, and starting a chat. */
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { ApiError } from "../../cli/src/http.ts";
import type { Io } from "../../cli/src/io.ts";
import { CliError, EXIT, exitForCode } from "../../cli/src/output.ts";
import { AccountLink, APP } from "./account/link.ts";
import { HELP, parse, wantsJsonScript } from "./args.ts";
import { CALLED } from "./called.ts";
import { keepCompiled } from "./compiled.ts";
import { fullDisk, log, stopped } from "./diagnostics.ts";
import { findSession, lastElsewhere, lastHere, sessionHeader } from "./last.ts";
import { planOf } from "./models/defaults.ts";
import { goingOn } from "./pi/chats.ts";
import { fromHome, look as lookPath, real } from "./tools/paths.ts";
import type { Door } from "./pi/door.ts";
import type { OpenedPullRequest } from "./pi/pr.ts";
import { keepUpToDate, started, update } from "./updater.ts";
import { VERSION } from "./version.ts";
import { DISK_FULL } from "./words.ts";

/** What ends a program from outside. The terminal gets its own screen back first. */
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
/** For whoever only typed the program's name, and never a login. */
const AGAIN = `Run ${CALLED} again.`;

/** Runs one command and gives its exit code, or undefined after a chat, which sets its own. */
export async function main(argv: string[], io: Io): Promise<number | undefined> {
  const startEnv = { ...io.env };
  const isBeside = argv[0] === "--beside" && process.connected && typeof process.send === "function";
  let door: Door | undefined;
  let link: AccountLink | undefined;
  const home = join(homedir(), ".robincode");
  let inChat = false;
  let jsonScript = wantsJsonScript(isBeside ? argv.slice(1) : argv);
  let leave: (() => Promise<void>) | undefined;
  const line = (text: string) => void io.stderr.write(`${text}\n`);
  const say = (text: string) => (door ? door.look.say(text) : line(text));
  /** The last word. It stands below whatever the terminal showed before. */
  const end = async (message: string, exitCode: number) => {
    door?.close();
    const { Secrets } = await import("./tools/secrets.ts");
    const text = new Secrets(undefined, () => link?.secrets ?? []).hide(message);
    if (jsonScript) io.stdout.write(`${JSON.stringify({ type: "error", message: text, exitCode })}\n`);
    if (text) line(text);
  };
  try {
    const beside = isBeside ? await (await import("./pi/beside-shim.ts")).beginBesideChild() : undefined;
    const parsed = parse(isBeside ? argv.slice(1) : argv);
    jsonScript = parsed.command === "chat" && Boolean(parsed.json);
    if (parsed.command === "version") {
      io.stdout.write(`${VERSION}\n`);
      return EXIT.ok;
    }
    if (parsed.command === "help") {
      const width = io.stdout.isTTY ? io.stdout.columns : undefined;
      const page = parsed.topic || (width && width < 78) ? (await import("./help.ts")).about(parsed.topic, width) : HELP;
      io.stdout.write(`${page}\n`);
      return EXIT.ok;
    }
    if (parsed.command === "update") {
      say(await update(io));
      return EXIT.ok;
    }
    if (parsed.command === "uninstall") {
      await (await import("./uninstall.ts")).uninstall(io, parsed.force);
      return EXIT.ok;
    }
    if (parsed.command === "selfcheck") {
      await import("./pi/start.ts");
      io.stdout.write(`${VERSION}\n`);
      return EXIT.ok;
    }
    if (parsed.command === "account") {
      if (parsed.argv[0] === "doctor") return await (await import("./pi/doctor.ts")).doctor(io, home, parsed.argv.includes("--json"));
      if (parsed.argv[0] === "config") return await (await import("./config.ts")).config(parsed.argv.slice(1), io);
      return await (await import("../../cli/src/main.ts")).main(parsed.argv, io, APP);
    }
    if (parsed.command === "mcp") {
      const { runMcp } = await import("./pi/mcp-cli.ts");
      return await runMcp(parsed.argv, io, home);
    }
    link = await AccountLink.open(io, home, say);
    if (parsed.command === "acp") {
      await (await import("./pi/acp.ts")).serve(link, home);
      return EXIT.ok;
    }
    if (parsed.command === "logout") return await signOut(link, say);
    if (parsed.command === "login") {
      if (link.onOwnKey) throw new CliError("HEYROBIN_API_KEY is set, so RobinCLI uses that key. Remove it to sign in.", EXIT.usage);
      await signIn(link, say, io);
      say(`Type ${CALLED} in your project's folder to start.`);
      return EXIT.ok;
    }
    inChat = true;
    const filesFrom = process.cwd();
    const headless = parsed.print || parsed.explicitMode || !io.stdin.isTTY || !io.stdout.isTTY;
    log(home, "start");
    process.once("exit", (code) => log(home, code ? "failed" : "closed"));
    /** What only our own window can do. Without one, lines do it. */
    const room = async () => {
      if (headless) return undefined;
      const { hasDoor, openDoor } = await import("./pi/door.ts");
      return hasDoor(io, home) ? (door ??= openDoor(io, home)) : undefined;
    };
    if (!link.ready) {
      if (beside) nobodyThere();
      // A script can still use the session of this computer, but nobody is there to press in the browser.
      if (headless) await link.signIn({ openBrowser: false, onUrl: () => nobodyThere() });
      else {
        const at = await room();
        // Leaving at the sign-in is no fault of this version.
        started(io.env.ROBINCODE_INSTALL);
        if (at) await signInAt(at, link);
        else await signIn(link, say, io, AGAIN);
      }
    }
    let pr: OpenedPullRequest | undefined;
    if (parsed.pr) {
      const { openPullRequest } = await import("./pi/pr.ts");
      const opened = await openPullRequest(home, parsed.pr, !!parsed.trust, room);
      leave = opened.leave;
      pr = opened.pr;
      // A pull request comes from a stranger: its checkout stays untrusted until the person says yes.
      parsed.trust = undefined;
    } else if (parsed.worktree) {
      const { openWorktree } = await import("./pi/worktree.ts");
      const opened = await openWorktree(home, parsed.worktree, !!parsed.trust, room);
      leave = opened.leave;
      if (opened.known) parsed.trust = true;
    }
    const { model, print, json = false, explicitMode = false, effort, mode, files, noSession = false, resume = false, trust = false } = parsed;
    const trustedHere = process.cwd();
    const requested = requestedSession(parsed.args);
    let args = parsed.args;
    if (requested !== undefined) {
      args = await resolveRequestedSession(home, args, requested, !!headless, room, filesFrom);
    } else {
      const last = !parsed.worktree && isGoingOn(args) ? lastElsewhere(home) : undefined;
      if (last !== undefined) {
        const where = `There is no chat in this folder yet. Your last one is in ${fromHome(last)}.`;
        const at = await room();
        if (!at) line(where);
        else if (await opens(at, where)) process.chdir(last);
      }
      args = isGoingOn(args) ? goesOn(args, lastHere(home, process.cwd())) : args;
    }
    await link.firstWord();
    const { start } = await import("./pi/start.ts");
    return await start({
      home,
      link,
      print,
      ...(json ? { json } : {}),
      ...(explicitMode ? { explicitMode } : {}),
      ...(effort ? { effort } : {}),
      ...(mode ? { mode } : {}),
      ...(files ? { files, filesFrom } : {}),
      resume,
      trust: trust && process.cwd() === trustedHere,
      args,
      ...(leave ? { leave } : {}),
      ...(pr ? { pr } : {}),
      ...(door ? { door } : {}),
      startEnv,
      ...(noSession ? { noSession } : {}),
      ...(beside ? { beside } : {}),
      onReady: () => (log(home, "ready"), !beside && (keepCompiled(), keepUpToDate(io))),
      ...(model ? { model } : {}),
    });
  } catch (error) {
    // Who ends with a sentence of our own has started.
    if (error instanceof CliError || error instanceof ApiError) started(io.env.ROBINCODE_INSTALL);
    if (error instanceof CliError) {
      await end(error.message, error.exit);
      return error.exit;
    }
    if (error instanceof ApiError) {
      const raw = exitForCode(error.code, error.status);
      const code = inChat && raw === EXIT.money ? EXIT.auth : raw;
      await end(error.message, code);
      return code;
    }
    if (fullDisk(error)) {
      if (inChat) log(home, "disk_full");
      await end(DISK_FULL, EXIT.failed);
      return EXIT.failed;
    }
    if (inChat) stopped(home);
    await end(`I had to stop. Run ${CALLED} doctor to check your setup.`, EXIT.failed);
    return EXIT.failed;
  } finally {
    await leave?.();
  }
}

function nobodyThere(): never {
  throw new CliError(`You are not signed in. Run ${CALLED} login, or set HEYROBIN_API_KEY.`, EXIT.auth);
}

/** `robin -c`. Behind "--" stands a message. */
const isGoingOn = (args: string[]): boolean => args.includes("--continue") && !args.slice(0, args.indexOf("--continue")).includes("--");

/** The chat to go on with by its file. Pi alone would take the newest under its name for this folder, also one of another folder. */
const goesOn = (args: string[], chat: string | undefined): string[] => args.toSpliced(args.indexOf("--continue"), 1, ...(chat ? goingOn(chat) : []));

/** Value passed behind `--session` / `-s`, before any `--`. */
function requestedSession(args: string[]): { index: number; value: string } | undefined {
  const stop = args.indexOf("--");
  const head = stop < 0 ? args : args.slice(0, stop);
  const index = head.indexOf("--session");
  return index >= 0 && head[index + 1] !== undefined ? { index, value: head[index + 1]! } : undefined;
}

/** Resolves `robin -s <id>` before Pi starts: prefix lookup, other-window lock check, and cross-folder/missing-folder handling. */
async function resolveRequestedSession(home: string, args: string[], { index, value }: { index: number; value: string }, print: boolean, room: () => Promise<Door | undefined>, from: string): Promise<string[]> {
  const replace = (withArgs: string[]) => args.toSpliced(index, 2, ...withArgs);
  let path: string;
  let cwd: string;
  if (value.includes("/") || value.includes("\\") || value.endsWith(".jsonl")) {
    const at = real(resolve(from, value));
    if (!lookPath(at)?.isFile()) throw new CliError("Give the first letters of a chat id.", EXIT.usage);
    const header = sessionHeader(at);
    if (!header) throw new CliError("Give the first letters of a chat id.", EXIT.usage);
    path = at;
    cwd = header.cwd;
  } else {
    if (!/^[a-z0-9_-]+$/i.test(value)) throw new CliError("Give the first letters of a chat id.", EXIT.usage);
    const found = findSession(home, value, process.cwd());
    if (found.kind === "none") throw new CliError(`I can't find a chat starting with ${value}.`, EXIT.usage);
    if (found.kind === "ambiguous") throw new CliError(`More than one chat starts with ${value}. Give a few more letters.`, EXIT.usage);
    ({ path, cwd } = found.hit);
  }
  const isOther = Boolean(cwd && real(cwd) !== real(process.cwd()));
  if (!isOther) return replace(goingOn(path));
  const where = fromHome(cwd).replace(/[\p{Cc}\p{Cf}]/gu, (letter) => `\\u{${letter.codePointAt(0)!.toString(16)}}`);
  const at = print ? undefined : await room();
  if (!at) throw new CliError(`That chat belongs to ${where}. Go there, then ask again.`, EXIT.usage);
  const exists = Boolean(lookPath(cwd)?.isDirectory());
  if (!exists) {
    const choice = await unlessLeft(at.stop, "", at.ask({ title: `${where} is no longer there. Shall I go on here, in a copy?`, choices: [{ id: "no", label: "Don't" }, { id: "copy", label: "Here, in a copy" }] }));
    if (choice !== "copy") throw new CliError("", EXIT.ok);
    return replace(["--fork", path]);
  }
  const choice = await unlessLeft(at.stop, "", at.ask({ title: `This chat belongs to ${where}. Where shall I go on?`, choices: [{ id: "there", label: `In ${where}` }, { id: "copy", label: "Here, in a copy" }] }));
  if (choice === "copy") return replace(["--fork", path]);
  if (choice !== "there") throw new CliError("", EXIT.ok);
  process.chdir(cwd);
  return replace(goingOn(path));
}

/** What somebody does on our own first screen, unless they leave it. `said`: the last word then. */
async function unlessLeft<T>(stop: AbortSignal, said: string, work: Promise<T>): Promise<T> {
  const { promise: left, reject } = Promise.withResolvers<never>();
  const leave = () => reject(new CliError(said, EXIT.interrupted));
  stop.addEventListener("abort", leave, { once: true });
  for (const signal of SIGNALS) process.once(signal, leave);
  try {
    return await Promise.race([work, left]);
  } finally {
    for (const signal of SIGNALS) process.off(signal, leave);
  }
}

/** On our own first screen, where the chat goes on afterwards. */
async function signInAt({ hooks, stop, welcome }: Door, link: AccountLink): Promise<void> {
  const { label, allowance } = await unlessLeft(stop, "Sign-in cancelled.", link.signIn({ signal: stop, again: AGAIN, ...hooks }));
  await welcome(label, planOf(allowance?.plan).name);
}

/** Whether the last chat is opened where it is. Else a new one begins here. */
async function opens({ ask, stop }: Door, where: string): Promise<boolean> {
  const choices = [{ id: "open", label: "Open it" }, { id: "stay", label: "Start here" }] as const;
  return (await unlessLeft(stop, "", ask({ title: `${where} Shall I open it?`, choices }))) === "open";
}

/** As lines, and for robin login. */
async function signIn(link: AccountLink, say: (text: string) => void, io: Io, again?: string): Promise<void> {
  const { signInAsLines } = await import("./pi/signin.ts");
  const stop = new AbortController();
  const onSigint = () => stop.abort();
  const { close, ...hooks } = signInAsLines(io, onSigint);
  process.once("SIGINT", onSigint);
  try {
    const { label, allowance } = await link.signIn({
      openBrowser: true,
      signal: stop.signal,
      ...(again ? { again } : {}),
      ...hooks,
    });
    say(`Signed in${label ? ` as ${label}` : ""}. ${planOf(allowance?.plan).name}.`);
  } finally {
    process.off("SIGINT", onSigint);
    close();
  }
}

async function signOut(link: AccountLink, say: (text: string) => void): Promise<number> {
  const { was, revoked } = await link.signOut();
  if (!was) say("You were not signed in.");
  else if (revoked) say("Signed out.");
  else say(`Signed out here. I couldn't revoke RobinCLI's key, so delete it in Settings, Developers, on ${new URL(link.server).host}.`);
  if (link.onOwnKey) say("HEYROBIN_API_KEY is still set, so RobinCLI goes on using that key.");
  return was && !revoked ? EXIT.failed : EXIT.ok;
}
