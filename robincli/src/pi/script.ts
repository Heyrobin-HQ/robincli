/**
 * A run without our screen, as a script makes it: with -p, with something piped in or out, or with --mode. What Pi would
 * wait for, glue together or pass over without a word is put right before it starts.
 */
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { CliError, EXIT } from "../../../cli/src/output.ts";
import { sessionHeader } from "../last.ts";
import { fromHome, look, real } from "../tools/paths.ts";

/** How long a pipe gets to say something when the question already stands on the command line. */
const FIRST_WORD_MS = 3000;

/** What is piped in. With `limit`, a pipe that has said nothing by then is left: not everybody who opens one closes it. */
async function pipedIn(limit: boolean): Promise<string> {
  const chunks: Buffer[] = [];
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = limit ? setTimeout(resolve, FIRST_WORD_MS) : undefined;
  process.stdin.on("data", (chunk: Buffer) => (clearTimeout(timer), chunks.push(chunk))).once("end", resolve).once("error", () => resolve());
  await promise;
  clearTimeout(timer);
  // Left open, it would keep the program alive after the answer.
  process.stdin.destroy();
  return Buffer.concat(chunks).toString("utf8").trim();
}

const guardLeading = (text: string) => (text.startsWith("@") || text.startsWith("/") ? ` ${text}` : text);

/** Pi's arguments for a script. What was piped in stands before the question, with an empty line between. */
export async function asScript(args: string[], options: { hasAttachments?: boolean } = {}): Promise<string[]> {
  const end = args.indexOf("--");
  const flags = end < 0 ? [...args] : args.slice(0, end);
  let message = end < 0 ? "" : (args[end + 1] ?? "");
  const hasAttachments = Boolean(options.hasAttachments);
  if (!process.stdin.isTTY) {
    const piped = await pipedIn(message.trim() !== "" || hasAttachments);
    // Pi takes a word that begins with @ for a file to put in (args.ts), and / for a command.
    if (piped) message = [guardLeading(piped), message].filter((part) => part.trim()).join("\n\n");
    // Read here, so Pi has nothing left to wait for.
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  }
  if (!message.trim() && !hasAttachments) throw new CliError('Say what to do: robin -p "question".', EXIT.usage);
  if (!flags.includes("--print") && !flags.includes("--mode")) flags.push("--print");
  await inThisFolder(flags);
  return [...flags, "--", message.trim() ? guardLeading(message) : " "];
}

/** Pi asks whether to copy a chat of another folder here. Nobody is there to answer, and it ends as if all was well. */
async function inThisFolder(flags: string[]): Promise<void> {
  const id = flags.includes("--session") ? flags[flags.indexOf("--session") + 1]! : "";
  if (!id) return;
  if (/[\\/]|\.jsonl$/.test(id)) {
    const at = real(id);
    if (!look(at)?.isFile()) throw new CliError("Give the first letters of a chat id.", EXIT.usage);
    const header = sessionHeader(at);
    if (!header) throw new CliError("Give the first letters of a chat id.", EXIT.usage);
    if (real(header.cwd) !== real(process.cwd())) {
      const where = fromHome(header.cwd).replace(/[\p{Cc}\p{Cf}]/gu, (letter) => `\\u{${letter.codePointAt(0)!.toString(16)}}`);
      throw new CliError(`That chat belongs to ${where}. Go there, then ask again.`, EXIT.usage);
    }
    return;
  }
  if ((await SessionManager.list(process.cwd())).some((chat) => chat.id.startsWith(id))) return;
  const other = (await SessionManager.listAll()).find((chat) => chat.id.startsWith(id));
  if (other) throw new CliError(`That chat belongs to ${other.cwd}. Go there, then ask again.`, EXIT.usage);
}
