/** What a click on a file's name opens: only what a browser or a viewer shows, and nothing that starts by it. */
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { openAsUsual } from "../../../../cli/src/io.ts";
import { farOf, look as stat, real } from "../../tools/paths.ts";
import { written } from "../../tools/places.ts";
import { readCells } from "./cells.ts";
import type { Look } from "./look.ts";
import { plain } from "./text.ts";

const WEB = /^(https?|mailto):/i;
const SHOWN = /\.(html?|svg|png|jpe?g|gif|webp|avif|bmp|ico|pdf)$/i;
/** What stands around a name in a sentence, a table or code. */
const APART = /[\s"'`<>|│«»“”„]/;

/** Where the file behind a name really is, when a click may open it. Nobody goes to another computer to find out. */
export function shownFile(name: string, cwd: string): string | undefined {
  if (!SHOWN.test(name)) return undefined;
  try {
    const path = written(name, cwd);
    const at = farOf(path) === undefined ? real(path) : "";
    return SHOWN.test(at) && stat(at)?.isFile() ? at : undefined;
  } catch {
    return undefined;
  }
}

/** The word a row shows at this column, without the marks of a sentence and the number of a line behind it. */
export function wordAt(row: string, x: number): string {
  const letters = readCells(row, 0, visibleWidth(row)).map(({ ch }) => ch);
  const isIn = (at: number) => letters[at] !== undefined && !APART.test(letters[at]);
  if (!isIn(x)) return "";
  let [from, to] = [x, x + 1];
  while (isIn(from - 1)) from--;
  while (isIn(to)) to++;
  return letters.slice(from, to).join("").replace(/^[([{]+/, "").replace(/[)\]}.,;:!?]+$/, "").replace(/(:\d+)+$/, "");
}

/** Whether a row has this name at this column, or a folder in front of it. */
export function isOn(row: string, name: string, x: number): boolean {
  const text = plain(row);
  const at = text.indexOf(name);
  const from = text.slice(0, at).search(/\S*$/);
  return at >= 0 && x >= visibleWidth(text.slice(0, from)) && x < visibleWidth(text.slice(0, at + name.length));
}

/**
 * A link in an answer leads to a page or to such a file here, or it is none. The model writes them, sometimes after what it
 * read, and Pi would open a program as well, and ask another computer whether it has the file as soon as the link is drawn.
 */
export const linkTo = (href: string, cwd: string): string | undefined => {
  if (WEB.test(href)) return href;
  const file = shownFile(href.replace(/((:\d+)+|#L\d+(-L?\d+)?)$/, ""), cwd);
  return file && pathToFileURL(file).href;
};

/** BROWSER=none is how people and scripts tell a program to open nothing. */
const isShut = (env: NodeJS.ProcessEnv = process.env) => env.BROWSER === "none";

/** Over SSH the browser sits on another computer, unless BROWSER names a program by its full path. */
export const opensBrowserHere = (env: NodeJS.ProcessEnv = process.env): boolean => !isShut(env) && (!env.SSH_CONNECTION || /^[\\/]|^[A-Za-z]:[\\/]/.test(env.BROWSER ?? ""));

/** Opens an http(s) sign-in address in the browser, obeying BROWSER=none and SSH just like RobinCLI's own sign-in. */
export function openBrowserUrl(url: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!/^https?:\/\//i.test(url) || !opensBrowserHere(env)) return Promise.resolve();
  return openAsUsual(url, process.platform, env.BROWSER);
}

/** Opens the file of this name when it is one for a click, and says whether it is. */
export function openFile(look: Look, name: string, cwd: string): boolean {
  const file = isShut() ? undefined : shownFile(name, cwd);
  if (!file) return false;
  look.hint(`Opening ${basename(file)}`);
  openAsUsual(file, process.platform).catch(() => look.hint(`I couldn't open ${basename(file)}.`));
  return true;
}

export function openLink(look: Look, url: string): void {
  if (!WEB.test(url)) look.opens(url);
  else if (!isShut()) openAsUsual(url, process.platform).catch(() => look.hint("I couldn't open that link."));
}

type Links = { getMarkdownThemeWithSettings(): { resolveLink(href: string): string | undefined }; sessionManager: { getCwd(): string } };

/** Before Pi draws for the first time. */
export function watchLinks(): void {
  const prototype = InteractiveMode.prototype as unknown as Links;
  const { getMarkdownThemeWithSettings: themed } = prototype;
  prototype.getMarkdownThemeWithSettings = function (this: Links) {
    return { ...themed.call(this), resolveLink: (href) => linkTo(href, this.sessionManager.getCwd()) };
  };
}
