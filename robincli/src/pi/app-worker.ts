/** Pi runs in an ordinary --mode rpc child. Only its parent speaks to the editor. */
import { isUtf8 } from "node:buffer";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { type ExtensionAPI, sessionEntryToContextMessages } from "@earendil-works/pi-coding-agent";
import type { PersonalRules } from "../tools/rules.ts";
import { loadScriptFiles } from "./script-files.ts";
import type { Secrets } from "../tools/secrets.ts";
import { askInEditor, type ChoiceReply } from "./ask.ts";
import type { Files } from "./undo.ts";
import type { AppServer } from "./app-servers.ts";
import { stdioServer } from "./servers.ts";

export const QUESTION = "RobinCLI\n";

export async function editorSession(keys: Secrets, rules: PersonalRules, granted: Set<string>, quiet?: string): Promise<(pi: ExtensionAPI) => void> {
  if (!process.connected || !process.send) throw new Error("The editor has closed.");
  const reply = once(process, "message");
  process.send("servers");
  const [servers] = await reply as [AppServer[]];
  let context = "";
  let history: (() => unknown[]) | undefined;
  process.on("message", (message) => {
    const { id, type, text, pictures } = message as { id: string; type: string; text: string; pictures: string[] };
    if (type === "history") {
      try {
        if (!history) throw new Error("The chat is closed.");
        process.send?.({ type, id, messages: history() });
      } catch {
        process.send?.({ type, id, error: true });
      }
      return;
    }
    if (type !== "context") return;
    context = "";
    try {
      const { images } = loadScriptFiles(pictures, process.cwd(), rules, granted, (s) => keys.hide(s));
      if (images.length !== pictures.length) throw new Error("Expected a picture.");
      context = keys.hide(text);
      process.send?.({ type, id, images });
    } catch {
      process.send?.({ type, id, error: true });
    }
  });
  if (quiet && servers.length) mkdirSync(quiet, { recursive: true });
  return (pi) => {
    // get_messages is the model's shortened context. The editor displays
    // the selected branch, including messages from before the summary.
    pi.on("session_start", (_, { sessionManager }) => {
      history = () => sessionManager.getBranch().flatMap((entry) =>
        entry.type === "message" || (entry.type === "custom_message" && entry.display) ? sessionEntryToContextMessages(entry) : []);
    });
    pi.on("session_shutdown", () => { history = undefined; });
    pi.on("before_agent_start", () => {
      if (!context) return;
      const content = context;
      context = "";
      return { message: { customType: "robin-editor", content, display: false } };
    });
    for (const { name, config } of servers) {
      const entry = config.command ? stdioServer(config, quiet) : config;
      pi.registerMcpServer(name, entry as never);
    }
  };
}

export function connectEditor(files: Files, keys: Secrets, mayRead: (file: string) => boolean): void {
  const show = (text: string) => keys.told(keys.hide(text), "");

  // A tool start comes before the guard. Only pass a file across once the tool
  // really changed it. For large files the ordinary patch is a better fit.
  files.onEdit = (ctx, toolCallId, path, old, after) => {
    if (!toolCallId || (old?.length ?? 0) + (after?.length ?? 0) > 2 * 1024 * 1024) return;
    if ((old && !isUtf8(old)) || (after && !isUtf8(after)) || !mayRead(path)) return;
    const oldText = old ? show(old.toString()) : null;
    const newText = after ? show(after.toString()) : "";
    // Use Pi's ordered pipe. An ordinary stdout write here would go to stderr.
    ctx.ui.setStatus("robin_change", JSON.stringify({ toolCallId, path: show(path), oldText, newText }));
  };

  // Pi's select would lose the call id and the difference between a yes and
  // an answer to a question. Carry both through that same cancellable dialog.
  askInEditor(async (ctx, question, signal) => {
    const { title, detail, choices, callId, kind, isMany, freeText } = question;
    const body = {
      title: show(title),
      detail: detail && show(detail.text),
      callId,
      permission: Boolean(callId && kind !== "question" && choices.some((choice) => choice.id === "no")),
      isMany,
      freeText,
      choices: choices.map(({ id, label, detail }) => ({ id, label: show(label), detail: detail && show(detail) })),
    };
    const answer = await ctx.ui.select(QUESTION + JSON.stringify(body), choices.map(({ id }) => id), { signal });
    if (!answer || signal?.aborted) return undefined;
    const reply: ChoiceReply = JSON.parse(answer);
    if (reply.kind === "text" && freeText && reply.text.trim()) {
      question.onReply?.(reply);
      return "__text__";
    }
    if (reply.kind !== "pick" || !reply.ids.length || (!isMany && reply.ids.length !== 1)) return undefined;
    if (!reply.ids.every((id) => choices.some((choice) => choice.id === id))) return undefined;
    question.onReply?.(reply);
    return reply.ids[0];
  });
}
