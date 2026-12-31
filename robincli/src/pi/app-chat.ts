import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { MAX_PICTURE, MAX_TOTAL, pictureMime } from "./attachments.ts";
import { dialog } from "./app-dialog.ts";
import { AppEvents, type AppUpdate } from "./app-events.ts";
import { AppProcess } from "./app-process.ts";
import type { AppServer } from "./app-servers.ts";
import { QUESTION } from "./app-worker.ts";
import { fields, invalid, Refusal, type AppWire, type Fields } from "./app-wire.ts";

type Pick = { name: string; value: string };
type Config = { id: string; category: string; name: string; type: "select"; currentValue: string; options: Pick[] };
type Turn = { stop: AbortController; settled: () => void; failed?: boolean; failure?: Refusal; declined?: boolean; reason: string };

const asList = (values: unknown): unknown[] => Array.isArray(values) ? values : [];

export class AppChat {
  readonly cwd: string;
  private readonly app: AppWire;
  private readonly servers: AppServer[];
  private readonly pi: AppProcess;
  private readonly events: AppEvents;
  private readonly lifetime = new AbortController();
  private turn?: Turn;
  private choosing = false;
  private options: Config[] = [];
  id = "";

  constructor(cwd: string, session: string | undefined, app: AppWire, servers: AppServer[], hide: (s: string) => string, remove: () => void) {
    this.cwd = cwd;
    this.app = app;
    this.servers = servers;
    this.events = new AppEvents(cwd, hide);
    this.pi = new AppProcess(cwd, session, app.form, servers, (event) => this.receive(event), () => {
      this.lifetime.abort();
      if (this.turn) {
        this.turn.failed = true;
        this.turn.settled();
      }
      remove();
    });
  }

  private update(update: AppUpdate): void {
    this.app.tell("session/update", { sessionId: this.id, update });
  }

  async open(): Promise<void> {
    const state = await this.pi.request("get_state");
    if (typeof state.sessionId !== "string") throw new Refusal(-32603, "I couldn't open this chat.");
    this.id = state.sessionId;
    await this.refresh(state);
  }

  async describe(replay: boolean, servers?: AppServer[]): Promise<object> {
    if (replay) {
      this.idle();
      if (servers) {
        if (!isDeepStrictEqual(this.servers, servers)) invalid("Close the chat before changing its servers.");
        await this.refresh();
        this.update({ sessionUpdate: "config_option_update", configOptions: this.options });
      }
      const result = await this.pi.request("history");
      for (const update of this.events.replay(asList(result.messages))) this.update(update);
    }
    return { ...(replay ? {} : { sessionId: this.id }), configOptions: this.options };
  }

  private async refresh(state?: Fields): Promise<void> {
    const [current, catalog, efforts] = await Promise.all([
      state ?? this.pi.request("get_state"), this.pi.request("get_available_models"), this.pi.request("get_available_thinking_levels"),
    ]);
    const models = asList(catalog.models).flatMap((item): Pick[] => {
      const model = fields(item);
      if (model?.provider !== "heyrobin" || typeof model.id !== "string") return [];
      return [{ value: model.id, name: typeof model.name === "string" ? model.name : model.id }];
    });
    const levels = asList(efforts.levels).flatMap((value): Pick[] =>
      typeof value === "string" ? [{ value, name: value.charAt(0).toUpperCase() + value.slice(1) }] : []);
    const model = fields(current.model)?.id;
    const result: Config[] = [];
    if (typeof model === "string" && models.length)
      result.push({ id: "model", category: "model", name: "Model", type: "select", currentValue: model, options: models });
    if (typeof current.thinkingLevel === "string" && levels.length > 1)
      result.push({ id: "effort", category: "thought_level", name: "Effort", type: "select", currentValue: current.thinkingLevel, options: levels });
    this.options = result;
  }

  private idle(): void {
    if (this.turn || this.choosing) throw new Refusal(-32603, "Wait for this answer or stop it first.");
  }

  async set(id: unknown, value: unknown): Promise<object> {
    this.idle();
    const option = this.options.find((each) => each.id === id);
    if (!option?.options.some((each) => each.value === value)) invalid("Pick one of the choices for this chat.");
    this.choosing = true;
    try {
      if (id === "model") await this.pi.request("set_model", { provider: "heyrobin", modelId: value });
      else await this.pi.request("set_thinking_level", { level: value });
      await this.refresh();
      this.update({ sessionUpdate: "config_option_update", configOptions: this.options });
      return { configOptions: this.options };
    } finally {
      this.choosing = false;
    }
  }

  private receive(event: Fields): void {
    if (this.turn && event.type === "extension_ui_request" && event.method === "setStatus" && event.statusKey === "robin_failure") {
      if (event.statusText === "revoked") this.turn.failure = new Refusal(-32000, "Sign in to HeyRobin again.");
      if (event.statusText === "noCredit") this.turn.failure = new Refusal(-32603, "There isn't enough credit for this answer.");
      if (event.statusText === "planUsed") this.turn.failure = new Refusal(-32603, "There isn't enough left on your plan for this answer.");
      return;
    }
    if (event.type === "extension_ui_request" && event.method === "setStatus" &&
        event.statusKey === "robin_change" && typeof event.statusText === "string") {
      this.events.live({ type: "robin_change", ...JSON.parse(event.statusText) });
      return;
    }
    if (event.type === "extension_ui_request") {
      void this.question(event);
      return;
    }
    const turn = this.turn;
    if (!turn) return;
    for (const update of this.events.live(event)) this.update(update);
    if (event.type === "message_start" && fields(event.message)?.role === "assistant") {
      turn.failure = undefined;
    } else if (event.type === "message_end") {
      const message = fields(event.message);
      if (message?.role === "assistant") {
        turn.failed = message.stopReason === "error";
        turn.reason = message.stopReason === "length" ? "max_tokens" : message.stopReason === "aborted" ? "cancelled" : "end_turn";
      }
    } else if (event.type === "agent_settled") {
      if (event.aborted) turn.reason = "cancelled";
      turn.settled();
    }
  }

  private async question(event: Fields): Promise<void> {
    if (!["select", "confirm", "input", "editor"].includes(String(event.method))) return;
    const turn = this.turn;
    let value: string | undefined;
    try {
      if (turn && event.method === "select" && typeof event.title === "string" && event.title.startsWith(QUESTION)) {
        const question = JSON.parse(event.title.slice(QUESTION.length));
        const signal = AbortSignal.any([turn.stop.signal, this.lifetime.signal]);
        const reply = await dialog(this.app, this.id, question, signal);
        if (!reply && !question.callId) turn.declined = true;
        if (reply && !signal.aborted) value = JSON.stringify(reply);
      }
    } catch {
      // Treat unsupported or malformed replies like closing the question.
    } finally {
      this.pi.send({ type: "extension_ui_response", id: event.id, ...(value ? { value } : { cancelled: true }) });
    }
  }

  async prompt(blocks: unknown, signal: AbortSignal): Promise<object> {
    this.idle();
    const text: string[] = [];
    const context: string[] = [];
    const images: Fields[] = [];
    const pictures: string[] = [];
    const attach = (data: string, mimeType: unknown) => {
      if (!data || Buffer.byteLength(data, "base64") > MAX_PICTURE || typeof mimeType !== "string" ||
          pictureMime(Buffer.from(data, "base64")) !== mimeType) invalid("Send a PNG, JPEG, GIF or WebP picture up to 5 MB.");
      images.push({ type: "image", mimeType, data });
    };
    for (const item of asList(blocks)) {
      const block = fields(item);
      const audience = asList(fields(block?.annotations)?.audience);
      if (audience.length && !audience.includes("assistant")) continue;
      const target = audience.length && !audience.includes("user") ? context : text;
      if (block?.type === "text" && typeof block.text === "string") target.push(block.text);
      else if (block?.type === "image" && typeof block.data === "string" && block.data) {
        attach(block.data, block.mimeType);
      } else if (block?.type === "image" && typeof block.uri === "string" && /^file:\/{3}[^/]/i.test(block.uri)) {
        try { pictures.push(fileURLToPath(block.uri)); } catch { invalid("Check the picture address."); }
      } else if (block?.type === "resource") {
        const resource = fields(block.resource);
        if (typeof resource?.text === "string") context.push(`${String(resource.uri ?? "File")}\n${resource.text}`);
        else if (typeof resource?.blob === "string") attach(resource.blob, resource.mimeType);
        else invalid("Send text or a picture.");
      } else if (block?.type === "resource_link" && typeof block.uri === "string") {
        // Leave any read to a guarded tool, just as for a path in a message.
        target.push(block.uri);
      } else invalid("Send text, a picture or a text file.");
    }
    if (!images.length && !pictures.length && !text.join("").trim()) invalid("Write a message first.");
    const { promise, resolve } = Promise.withResolvers<void>();
    const turn: Turn = { stop: new AbortController(), settled: resolve, reason: "end_turn" };
    this.turn = turn;
    const cancel = () => this.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      // A display-only label never reaches Pi. Assistant-only context goes on
      // its own hidden entry, so it cannot become a command or the user's text.
      const extras = await this.pi.request("context", { text: context.join("\n\n"), pictures });
      if (turn.stop.signal.aborted) return { stopReason: "cancelled" };
      for (const image of asList(extras.images)) if (fields(image)) images.push(image as Fields);
      if (images.reduce((sum, image) => sum + Buffer.byteLength(String(image.data), "base64"), 0) > MAX_TOTAL) invalid("Send up to 12 MB of pictures at once.");
      const result = await this.pi.request("prompt", { message: text.join("\n"), ...(images.length ? { images } : {}) });
      if (result.disposition !== "handled") {
        // A cancel while an input hook was asking came before Pi had a run to abort.
        if (turn.stop.signal.aborted) this.pi.send({ type: "abort" });
        await promise;
      }
      if (turn.stop.signal.aborted) return { stopReason: "cancelled" };
      if (turn.failure) throw turn.failure;
      if (result.disposition === "handled" && turn.declined) return { stopReason: "refusal" };
      if (turn.failed) throw new Refusal(-32603, "I couldn't finish this answer. Try again.");
      return { stopReason: turn.reason };
    } finally {
      signal.removeEventListener("abort", cancel);
      turn.stop.abort();
      this.turn = undefined;
    }
  }

  cancel(): void {
    if (!this.turn || this.turn.stop.signal.aborted) return;
    this.turn.stop.abort();
    this.pi.send({ type: "abort" });
  }

  async close(): Promise<void> {
    this.cancel();
    this.lifetime.abort();
    // Let cancelled dialogs return their answers before the pipe closes.
    await Promise.resolve();
    return this.pi.close();
  }
}
