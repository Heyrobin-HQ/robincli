/**
 * Words that can be the end of a path into somebody's home folder. Code puts a path together from pieces, and the piece with
 * the folder's name still stands there: `homedir() + "/.ssh/id_rsa"`, `Path.home() / ".aws"`, `Join-Path $HOME .ssh`.
 */
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";

/** Programs that get a path and show nothing of what is in it. */
export const SILENT = /^(ssh|ssh-add|ssh-keygen|ssh-copy-id|mkdir|chmod|chown|touch|test|\[|cd|pushd|set-location|sl|test-path|echo|printf|dirname|basename|realpath|readlink|cygpath|icacls|rm|rmdir|unlink)$/;

/** Letters that are written as numbers, and two texts that are put together on the spot. */
export const joined = (text: string) =>
  text
    .replace(/\\x([0-9a-f]{2})|\\u\{?([0-9a-f]{4})\}?|\\([01]?[0-7]{2})(?!\d)/gi, (_, a?: string, b?: string, c?: string) => String.fromCharCode(Number.parseInt(a ?? b ?? c!, c ? 8 : 16)))
    .replace(/(["'`])\s*\+\s*["'`]/g, "");
/** Behind a quote, or behind something that is filled in later: `${home}/`, `%s/`, `$HOME/`, `$(x)/`. */
const BEHIND = "(?<=[\"'`][\\\\/]*|[~})][\\\\/]+|%s[\\\\/]+|\\$\\w+[\\\\/]+|%\\w+%[\\\\/]+)";
const PLACE = new RegExp(`${BEHIND}(?:\\.[*?]*\\w|_netrc|library[\\\\/]|appdata[\\\\/])[^"'\`\\n]*|(?<=["'\`\\\\/])id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?(?=["'\`])|${BEHIND}[^"'\`\\n]*\\.(?:kdbx?|ppk|keychain)(?=["'\`])`, "gi");

/**
 * Paths that stand whole in quotes, in code or in a word of a program that has a language of its own, also as `file:///a` and
 * `\\?\C:\a`. `~/*` is how a project shortens its imports, and `//a` is another computer on Windows and `/a` elsewhere.
 */
export const pathsInQuotes = (text: string): string[] => [...text.matchAll(/(["'`])(?:file:(?:\/\/(?:localhost)?)?|[\\/]{1,4}(?:\?\?|[?.])[\\/]{1,2}(?=[a-z]:))?(~[\\/][^"'`\n]+|\/{1,2}[^"'`\n/][^"'`\n]*|[a-zA-Z]:[\\/][^"'`\n]+)\1/gi)].map(([all, , path]) => (/^.file:/i.test(all) ? path!.replace(/%([2-7][0-9a-f])/gi, (_, sign: string) => String.fromCharCode(Number.parseInt(sign, 16))).replace(/^\/(?=[a-z]:)/i, "") : path!)).filter((path) => !/^~[\\/][*?]+$/.test(path) && !(process.platform === "win32" && path.startsWith("//"))).map((path) => path.replace(/^~/, homedir()));
const self = userInfo().username.toLowerCase();
/** `~name/x` in a shell: below the home of somebody else on this computer, or of this person by their name. */
export const homeOf = (word: string): string[] => {
  const [, name = "", rest = ""] = /^~([a-z_][\w.-]*)(\/.*)$/i.exec(word) ?? [];
  if (name.toLowerCase() === self) return [homedir() + rest];
  return name ? [name === "root" ? `/root${rest}` : join(dirname(homedir()), name, rest)] : [];
};

/** Each such word in code, as a path below the home folder. Which of them is a private one is for private.ts to say. */
export const homeWords = (code: string): string[] =>
  [...joined(code).matchAll(PLACE)].map(([word]) => join(homedir(), word.startsWith("id_") ? ".ssh" : "", word.replace(/[\\/]+/g, "/").replace(/[\s;,)}\]]+$/, "")));
