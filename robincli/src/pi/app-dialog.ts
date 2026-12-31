/** Only requests issued by the guard may become an ACP permission. A client
 * can remember those by itself. A question about the work always needs a person. */
import type { ChoiceReply } from "./ask.ts";
import { fields, type AppWire } from "./app-wire.ts";

type Option = { id: string; label: string; detail?: string };
type Dialog = {
  title: string;
  detail?: string;
  callId?: string;
  permission?: boolean;
  freeText?: boolean;
  isMany?: boolean;
  choices: Option[];
};

const label = (option: Option) => option.detail ? `${option.label} · ${option.detail}` : option.label;
const permissionKind = (id: string) => id === "no" ? "reject_once" : id === "always" || id === "known" ? "allow_always" : "allow_once";

export async function dialog(app: AppWire, sessionId: string, question: Dialog, signal: AbortSignal): Promise<ChoiceReply | undefined> {
  const { title, detail, choices, callId, permission, isMany, freeText } = question;
  if (permission && callId) {
    const toolCall = {
      toolCallId: callId, title, status: "pending",
      ...(detail ? { content: [{ type: "content", content: { type: "text", text: detail } }] } : {}),
    };
    const options = choices.map((choice) => ({ optionId: choice.id, name: label(choice), kind: permissionKind(choice.id) }));
    const result = await app.ask("session/request_permission", { sessionId, toolCall, options }, signal);
    const outcome = fields(result?.outcome);
    const id = outcome?.optionId;
    if (outcome?.outcome !== "selected" || typeof id !== "string" || !choices.some((choice) => choice.id === id)) return undefined;
    return { kind: "pick", ids: [id] };
  }
  if (!app.form) return undefined;
  const oneOf = choices.map((choice) => ({ const: choice.id, title: label(choice) }));
  const answer = isMany
    ? { type: "array", title: "Choose any", items: { anyOf: oneOf }, minItems: freeText ? 0 : 1, maxItems: choices.length }
    : { type: "string", title: "Choose one", oneOf };
  const requestedSchema = {
    type: "object",
    properties: { answer, ...(freeText ? { text: { type: "string", title: "Or tell me in your own words" } } : {}) },
    ...(freeText ? {} : { required: ["answer"] }),
  };
  const message = detail ? `${title}\n${detail}` : title;
  const reply = await app.ask("elicitation/create", { sessionId, mode: "form", message, requestedSchema }, signal);
  if (reply?.action !== "accept") return undefined;
  const content = fields(reply.content);
  if (freeText && typeof content?.text === "string" && content.text.trim()) return { kind: "text", text: content.text.trim() };
  const ids = isMany && Array.isArray(content?.answer) ? content.answer : [content?.answer];
  if (!ids.length || ids.some((id) => !choices.some((choice) => choice.id === id))) return undefined;
  return { kind: "pick", ids: [...new Set(ids)] as string[] };
}
