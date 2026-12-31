/** TTY pipe shim and IPC client for a further chat process (--beside). Installed before Pi loads. */
import { StringDecoder } from "node:string_decoder";
import type { ProgramStatus } from "@earendil-works/pi-tui";
import type { ThemeId } from "../look/themes.ts";
import { type BesideDesk, type ChatHooks, type ChatSummary, type ChildMessage, parseWindowMessage, type ShutdownOutput, type WireColors, type WireOpenRequest } from "./beside-protocol.ts";
import type { OpenChat } from "./screen/open-chats.ts";

/** Global terminal-mode and query sequences owned by the window process, never emitted by a child. */
const STRIP_MODES =
  /\x1b\[\?(?:1049|2004|1000|1002|1003|1004|1006|2031|7)[hl]|\x1b\[(?:>7u|\?u|<u|>4;[02]m|c|16t|22;0t|23;0t)|\x1b\](?:0;[^\x07\x1b]*|9;4;[^\x07\x1b]*|9;[^\x07\x1b]*|99;[^\x07\x1b]*|7501;[^\x07\x1b]*|10;\?|11;\?|4;\d+;\?)(?:\x07|\x1b\\)/g;

export type BesideChild = BesideDesk & {
  readonly id: string; readonly theme?: ThemeId; readonly startedIn?: string; readonly focused: boolean;
  readonly colors: WireColors; readonly scheme: "dark" | "light";
  readonly resume?: { file: string; inCopy?: boolean }; readonly fork?: { file: string; entryId: string };
  attach(hooks: ChatHooks): void; markReady(): void;
};

export async function beginBesideChild(): Promise<BesideChild> {
  const stdin = process.stdin as NodeJS.ReadStream & { isTTY: boolean; isRaw: boolean; setRawMode(mode: boolean): NodeJS.ReadStream };
  const stdout = process.stdout as NodeJS.WriteStream & { isTTY: boolean; columns: number; rows: number };
  for (const s of [stdin, stdout]) Object.defineProperty(s, "isTTY", { value: true, configurable: true, enumerable: true });
  stdin.isRaw = false; stdin.setRawMode = (mode: boolean) => ((stdin.isRaw = Boolean(mode)), stdin);
  stdout.columns = 80; stdout.rows = 24;

  const send = (msg: ChildMessage) => { if (process.connected && typeof process.send === "function") try { process.send(msg); } catch { /* Closing. */ } };
  const sendDone = (msg: ChildMessage) => new Promise<void>((resolve) => {
    if (!process.connected || typeof process.send !== "function") return resolve();
    try { process.send(msg, undefined, undefined, () => resolve()); } catch { resolve(); }
  });
  let shuttingDown = false, visible = false, kitty = false, focused = true, readySent = false, answeredKitty = false, lastState = "", nextReq = 0;
  let hooks: ChatHooks | undefined, colors: WireColors = {}, scheme: "dark" | "light" = "dark", chats: ChatSummary[] = [];
  const openPending = new Map<string, (ok: boolean) => void>(), editorPending = new Map<string, (exit: number | NodeJS.Signals | null) => void>();

  const triggerShutdown = (reason: "close" | "exit" | "lost") => {
    if (shuttingDown) return;
    shuttingDown = true; visible = false;
    openPending.forEach((r) => r(false)); openPending.clear();
    editorPending.forEach((r) => r(null)); editorPending.clear();
    const code = reason === "lost" ? 129 : 0;
    if (!hooks) return process.exit(code);
    setTimeout(() => { hooks?.onForceKill?.(); process.exit(code); }, 2_000).unref();
    const told: Promise<void>[] = [];
    const tell = (out: ShutdownOutput) => {
      const clean = out.transcript?.replace(STRIP_MODES, "");
      if (clean) told.push(sendDone({ type: "transcript", text: clean }));
      if (out.quitLine) told.push(sendDone({ type: "quit-line", line: out.quitLine }));
    };
    void hooks.onShutdown(reason, tell).then(
      async () => {
        await Promise.all(told);
        setTimeout(() => process.exit(code), told.length ? 25 : 0);
      },
      () => { hooks?.onForceKill?.(); process.exit(code); },
    );
  };

  const onGone = () => triggerShutdown("lost");
  for (const sig of ["SIGTERM", "SIGHUP"] as const) process.once(sig, onGone);
  process.once("disconnect", onGone); stdin.once("end", onGone); stdin.once("close", onGone); stdin.on("error", onGone); stdout.on("error", onGone);

  type InitMsg = Extract<ReturnType<typeof parseWindowMessage>, { type: "init" }>;
  const init = await new Promise<InitMsg>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Beside window did not answer.")), 15_000);
    const onFirst = (raw: unknown) => {
      const msg = parseWindowMessage(raw);
      if (msg?.type === "init") { clearTimeout(timer); process.off("message", onFirst); resolve(msg); }
    };
    process.on("message", onFirst); send({ type: "hello" });
  });

  ({ cols: stdout.columns, rows: stdout.rows, kitty, colors, scheme, focused, list: chats } = init);
  process.env.PI_PROGRAM_STATUS = init.programStatus ? "1" : "0";

  const rawWrite = stdout.write.bind(stdout);
  const decoder = new StringDecoder("utf8");
  const injectStdin = (seq: string) => process.nextTick(() => { if (!shuttingDown) stdin.emit("data", seq); });
  stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const cb = typeof rest.at(-1) === "function" ? (rest.at(-1) as () => void) : undefined;
    const text = typeof chunk === "string"
      ? chunk
      : decoder.write(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    if (!answeredKitty && !readySent && text.includes("\x1b[>7u\x1b[?u")) { answeredKitty = true; injectStdin(`${kitty ? "\x1b[?7u" : ""}\x1b[?1;2c`); }
    if (!readySent && (text.includes("\x1b]10;?\x07") || text.includes("\x1b]11;?\x07"))) injectStdin("\x1b[?1;2c");
    if (!visible || shuttingDown) return cb && process.nextTick(cb), true;
    const clean = text.replace(STRIP_MODES, "");
    if (!clean) return cb && process.nextTick(cb), true;
    return typeof chunk === "string"
      ? Reflect.apply(rawWrite, stdout, [clean, ...rest])
      : cb ? rawWrite(clean, "utf8", cb) : rawWrite(clean, "utf8");
  }) as typeof stdout.write;

  const setSize = (cols: number, rows: number) => { if (stdout.columns !== cols || stdout.rows !== rows) { stdout.columns = cols; stdout.rows = rows; stdout.emit("resize"); } };
  process.on("message", (raw: unknown) => {
    const msg = parseWindowMessage(raw);
    if (!msg) return;
    switch (msg.type) {
      case "list": chats = msg.chats; if (visible) hooks?.onList(); break;
      case "visible": focused = msg.focused; if (msg.on) setSize(msg.cols, msg.rows); visible = msg.on; hooks?.onVisible(msg.on, focused); break;
      case "resize": setSize(msg.cols, msg.rows); break;
      case "focus": focused = msg.on; hooks?.onFocus(msg.on); break;
      case "colors": colors = msg.colors; scheme = msg.scheme; hooks?.onColors(colors, scheme); break;
      case "trust": hooks?.onTrust(msg.cwd); break;
      case "rename": hooks?.onRename(msg.name); break;
      case "say": hooks?.onSay(msg.text, msg.ink); break;
      case "opened": openPending.get(msg.requestId)?.(msg.ok); openPending.delete(msg.requestId); break;
      case "editor-done": editorPending.get(msg.id)?.(msg.exit as number | NodeJS.Signals | null); editorPending.delete(msg.id); break;
      case "shutdown": triggerShutdown(msg.reason); break;
      case "init": break;
    }
  });

  const report = () => {
    if (!hooks || shuttingDown) return;
    const next = hooks.state(), key = `${next.name}\0${next.state}\0${next.cwd}\0${next.path ?? ""}\0${next.theme ?? ""}`;
    if (key !== lastState) { lastState = key; send({ type: "state", ...next }); }
  };

  return {
    id: init.id, ...(init.theme ? { theme: init.theme } : {}), ...(init.startedIn ? { startedIn: init.startedIn } : {}), ...(init.resume ? { resume: init.resume } : {}), ...(init.fork ? { fork: init.fork } : {}),
    get focused() { return focused; }, get several() { return chats.length > 1; }, get colors() { return colors; }, get scheme() { return scheme; }, isChild: true,
    attach(nextHooks) { hooks = nextHooks; if (shuttingDown) triggerShutdown("lost"); },
    markReady() { if (!readySent && !shuttingDown) { readySent = true; report(); send({ type: "ready" }); } },
    list: (): OpenChat[] => chats.length < 2 ? [] : chats.map((item) => ({
      id: item.id, name: item.name, state: item.id === init.id ? "here" : item.state, cwd: item.cwd, ...(item.path ? { path: item.path } : {}),
      show: () => send({ type: "go", id: item.id }), rename: (name: string) => send({ type: "rename", id: item.id, name }),
    })),
    open: (request: WireOpenRequest) => new Promise<boolean>((r) => { const requestId = `o${++nextReq}`; openPending.set(requestId, r); send({ type: "open", requestId, request }); }),
    closeNow: () => send({ type: "close" }), leaveNow: () => send({ type: "leave" }), trust: (cwd: string) => send({ type: "trust", cwd }), report,
    title: (title: string) => send({ type: "title", title }), status: (status: ProgramStatus | undefined) => send({ type: "status", ...(status ? { status } : {}) }),
    progress: (active: boolean) => send({ type: "progress", active }), notice: (words: string) => send({ type: "notice", words }),
    editExternal: (file: string) => new Promise((r) => { const id = `e${++nextReq}`; editorPending.set(id, r); send({ type: "editor", id, file }); }),
    suspend: () => send({ type: "suspend" }),
  };
}
