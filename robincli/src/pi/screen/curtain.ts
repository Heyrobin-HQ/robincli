/**
 * Pi draws its own screen once before its extensions run. Until ours stands, that stays unseen, so nothing flashes at the
 * start. When our first screen (door.ts) stands there already, it stays until then, and Pi's window opens in its place.
 */
import { type TUI, TuiAltScreen } from "@earendil-works/pi-tui";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import type { Door } from "../door.ts";

/** How a frame, a title and the cursor begin. Everything else, such as questions to the terminal, always passes. */
const UNSEEN = ["\x1b[?2026h", "\x1b]0;", "\x1b[?25h"];
/** How Pi opens the full window, and clears it. */
const OPENS = "\x1b[?1049h";
const CLEARS = "\x1b[2J\x1b[H";
/** Only Pi letting go of the terminal writes these: line wrap comes back, the full window closes. */
const LETS_GO = ["\x1b[?7h", "\x1b[?1049l"];
/** Whatever happens at the start, the screen is open after this long. */
const LATEST = 5000;

let raise: (() => void) | undefined;
/** The window that stood before Pi's. */
let before: TuiAltScreen | undefined;

export function closeCurtain(door?: Pick<Door, "tui" | "close" | "typing">): void {
  const out = process.stdout;
  const { write } = out;
  before = door?.tui;
  // Pi's temporary editor would turn early drops into paths and discard their paste markers.
  const original = CustomEditor.prototype.handleInput;
  if (door) CustomEditor.prototype.handleInput = function (data) {
    if (!door.typing.take(data)) original.call(this, data);
  };
  let timer: NodeJS.Timeout | undefined;
  /** Our first screen lets go of the terminal for Pi's window, which is not the end of anything. */
  let isHanding = false;
  const fall = () => (timer = setTimeout(() => raise?.(), LATEST));
  out.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    const pass = (part: string | Uint8Array) => Reflect.apply(write, out, [part, ...rest]);
    if (typeof chunk !== "string") return pass(chunk);
    if (door && !timer) {
      if (!chunk.startsWith(OPENS)) return pass(chunk);
      // Until now our first screen was drawn. It lets go of the terminal and Pi's window takes it, and what stands there stays.
      fall();
      isHanding = true;
      door.close();
      isHanding = false;
      return pass(chunk.replace(OPENS, "").replace(CLEARS, ""));
    }
    // An end while the curtain is still down. Kept back, the terminal would stay as the program had it.
    if (!isHanding && LETS_GO.some((word) => chunk.includes(word))) {
      raise?.();
      return pass(chunk);
    }
    if (!UNSEEN.some((start) => chunk.startsWith(start))) return pass(chunk);
    const done = rest.at(-1);
    if (typeof done === "function") process.nextTick(done as () => void);
    return true;
  }) as typeof write;
  if (!door) fall();
  raise = () => {
    clearTimeout(timer);
    if (door) CustomEditor.prototype.handleInput = original;
    out.write = write;
    raise = undefined;
  };
}

/** Our own screen stands in Pi's window. All of it is drawn once, or, where one of ours stands already, what is different. */
export function openCurtain(tui: TUI): void {
  raise?.();
  tui.requestRender(true);
  if (before && tui instanceof TuiAltScreen) {
    tui["previousScreen"] = before.getScreenLines();
    tui["previousScreenWidth"] = before["previousScreenWidth"];
    tui["previousScreenHeight"] = before["previousScreenHeight"];
  }
  before = undefined;
}
