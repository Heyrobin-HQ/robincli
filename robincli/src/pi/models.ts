/**
 * Hands HeyRobin's models to Pi, each called the way its maker intends, and gives each the tools it works best with.
 * Also remembers the person's own pick of a model and an effort.
 */
import { streamSimple } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI, ExtensionContext, ProviderConfig } from "@earendil-works/pi-coding-agent";
import type { PlanStart } from "../account/pass.ts";
import type { Payer } from "../account/payer.ts";
import type { Choices } from "../models/choice.ts";
import type { Level } from "../models/defaults.ts";
import { type Profile, startingWith } from "../models/profiles.ts";
import { VERSION } from "../version.ts";
import { factOf } from "./facts.ts";
import type { ShellTool } from "./shell.ts";

export const PROVIDER = "heyrobin";
const LEVELS: Level[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
/** Pi's word for no thinking. */
export const toPiLevel = (level: Level | null) => (level === null || level === "none" ? "off" : level);
const fromPiLevel = (level: string): Level => (level === "off" ? "none" : (level as Level));

/** HeyRobin's API behaves like OpenRouter behind all three formats. The session id keeps a chat on one host, so its cache holds. */
const SESSION = { sendSessionAffinityHeaders: true, sessionAffinityFormat: "openrouter" };
/**
 * Models that take a new effort as a line at the end of the chat. For the others it is part of the opening, so changing
 * it makes them read the whole chat anew. OpenRouter's list; it answers 400 to the line for a model that is not on it.
 * GPT-6.3 Astra is missing on purpose: "has not been confirmed yet" in OpenRouter's guide to GPT-6, 26 December 2026.
 */
const EFFORT_AT_THE_END = /^anthropic\/claude-(opus-5\.[56]|sonnet-5\.[56]|haiku-5\.5)$|^openai\/gpt-6(\.1-sol|\.1-terra|\.2-astra|\.2-sol|-astra|-sol|-luna)$/;
/**
 * Beside that line Pi keeps one fixed word at the top, "low" for Claude and "medium" for GPT. A host that drops the line
 * would answer with that, so the top names the effort the model starts with, whatever the person picked. Pi takes the
 * word for GPT from here, and has no such place for Claude (askClaude).
 */
const gptsTop = ({ effort }: Profile) => Object.fromEntries(effort.levels.filter((level) => level !== "none").map((level) => [level, { reasoning: { effort: effort.default, summary: "auto" } }]));
type Fact = { compat?: { forceAdaptiveThinking?: boolean; requiresReasoningContentOnAssistantMessages?: boolean } } | undefined;
const WIRES = {
  // Claude decides itself how long to think since 4.6. The ones before take a number of tokens.
  messages: (profile: Profile, fact: Fact) => ({ api: "anthropic-messages", path: "", compat: { ...SESSION, forceAdaptiveThinking: fact ? fact.compat?.forceAdaptiveThinking === true : true, supportsMidConvoEffort: EFFORT_AT_THE_END.test(profile.id) } }),
  responses: (profile: Profile) => ({
    api: "openai-responses",
    path: "/v1",
    compat: { ...SESSION, supportsOpenAIGrammarTools: true, supportsLongCacheRetention: false, supportsMidConvoEffort: EFFORT_AT_THE_END.test(profile.id) },
    ...(EFFORT_AT_THE_END.test(profile.id) && profile.effort.default ? { samplingParamsByThinkingLevel: gptsTop(profile) } : {}),
  }),
  chat: (profile: Profile, fact: Fact) => ({
    api: "openai-completions",
    path: "/v1",
    compat: {
      ...SESSION,
      thinkingFormat: "openrouter",
      supportsStore: false,
      supportsLongCacheRetention: false,
      promptCacheKeyMode: profile.pinned ? "disabled" : "enabled",
      ...(profile.cache === "5m" ? { cacheControlFormat: "anthropic" } : {}),
      // DeepSeek refuses a chat in which one of its answers comes back without its thoughts, even when there were none.
      ...(fact?.compat?.requiresReasoningContentOnAssistantMessages ? { requiresReasoningContentOnAssistantMessages: true } : {}),
    },
  }),
};
const FREE = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
/** Seconds a maker keeps a request after its last use, where it says so. Pi can ask once more just before that. */
const keptFor = ({ cache, wire }: Profile) => (cache === "1h" ? 3600 : cache === "5m" ? 300 : wire === "responses" ? 1800 : undefined);
/** Dollars that asking once more has to be worth on average. */
const WORTH = 0.005;

function toPi(profile: Profile, server: string, by: Payer) {
  const fact = factOf(profile.id);
  const { path, ...wire } = WIRES[profile.wire](profile, fact as Fact);
  const seconds = keptFor(profile);
  return {
    id: profile.id,
    name: profile.name,
    ...wire,
    baseUrl: server + path,
    reasoning: profile.effort.levels.length > 0,
    thinkingLevelMap: Object.fromEntries(LEVELS.map((level) => [toPiLevel(level), profile.effort.levels.includes(level) ? level : null])),
    input: profile.images ? ["text", "image"] : ["text"],
    // Pi turns prices into dollars. While a plan pays there must be none to show.
    cost: by === "credit" ? profile.price : FREE,
    contextWindow: profile.context,
    maxTokens: profile.output,
    // How large a picture it takes.
    ...(fact?.inputLimits ? { inputLimits: fact.inputLimits } : {}),
    ...(seconds ? { promptCache: { short: seconds, long: seconds } } : {}),
  };
}

/** GPT edits with its own patch format. Claude finds its way with the shell. Open models gain from typed search tools. */
function toolsFor(profile: Profile, shell: ShellTool): string[] {
  if (profile.edit === "patch") return ["read", shell, "apply_patch"];
  return ["read", shell, "edit", "write", ...(profile.wire === "chat" ? ["grep", "find"] : [])];
}
/** Tools this file switches on and off. Whatever else is active, such as the person's MCP servers, is left alone. */
const OURS = new Set(["read", "bash", "powershell", "edit", "write", "apply_patch", "grep", "find", "ls", "websearch", "webfetch", "helper", "question"]);

export type ModelOptions = {
  server: string;
  /** What marks a request as the program's own (AccountLink.stamp). */
  stamp: string;
  payer: () => Payer;
  /** What the plan starts with, once the server has said it. */
  start: () => PlanStart | null | undefined;
  profiles: Profile[];
  /** The live list, once it is there. Null when nothing newer could be had. */
  fresh: Promise<Profile[] | null>;
  choices: Choices;
  shell: ShellTool;
  /** Tools every model gets on top of its own. */
  extra: string[] | ((profile: Profile) => string[]);
};

export class Models {
  profiles: Profile[];
  /** The list as it came, before the server's word on the plan's model. */
  private all: Profile[];
  private readonly options: ModelOptions;
  private pi: ExtensionAPI | undefined;
  /** The model whose events count as the person's own pick. */
  private current: string | undefined;
  private switching = false;
  /** Two switches at once would undo each other, and the later one would look like a pick of the person's. */
  private turn: Promise<unknown> = Promise.resolve();
  /** What Pi was last told: who pays, and what the plan starts with. */
  private told: string | undefined;
  /** The live list is in place, or nothing newer could be had. */
  came: Promise<void> = Promise.resolve();

  constructor(options: ModelOptions) {
    this.options = options;
    this.all = this.profiles = options.profiles;
  }

  find(id: string | undefined): Profile | undefined {
    return this.profiles.find((profile) => profile.id === id);
  }

  get recent(): readonly string[] {
    return this.options.choices.recent;
  }

  /** Changes the model for a while, without taking it for the person's pick. */
  switchTo(ctx: ExtensionContext, id: string, level?: ReturnType<ExtensionAPI["getThinkingLevel"]>): Promise<boolean> {
    const pi = this.pi;
    return this.inTurn(async () => pi && this.pi === pi ? this.change(ctx, id, level) : false);
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const done = this.turn.then(work);
    this.turn = done.catch(() => undefined);
    return done;
  }

  /** `level` is the effort there, if not the usual one. */
  private async change(ctx: ExtensionContext, id: string, level?: ReturnType<ExtensionAPI["getThinkingLevel"]>): Promise<boolean> {
    const model = ctx.modelRegistry.find(PROVIDER, id);
    if (!model || !this.pi) return false;
    this.switching = true;
    try {
      const pi = this.pi;
      const done = await pi.setModel(model);
      if (pi !== this.pi) return false;
      if (done && level && level !== pi.getThinkingLevel()) pi.setThinkingLevel(level);
      // Pi tells of a changed effort without waiting for whoever listens.
      await new Promise((resolve) => setImmediate(resolve));
      return done;
    } finally {
      this.switching = false;
    }
  }

  /**
   * Brings the chat in line with the account: who pays, which decides whether prices count, and what the plan starts with.
   * A chat under way keeps its model and its effort. A new one begins with `model`, or with the one it has.
   */
  follow(ctx: ExtensionContext, { isNew = false, model }: { isNew?: boolean; model?: string | undefined } = {}): Promise<void> {
    const pi = this.pi;
    return this.inTurn(async () => {
      if (!pi || this.pi !== pi) return;
      const isStale = this.told !== this.news();
      if (isStale) this.register();
      const profile = this.find(model) ?? this.find(ctx.model?.id);
      if (!profile || !this.pi) return;
      if (!isStale && profile.id === ctx.model?.id) {
        // Credit can change between two requests on the same model.
        this.offer(profile.id);
        return;
      }
      await this.change(ctx, profile.id, isNew ? toPiLevel(this.options.choices.effort(profile)) : this.pi.getThinkingLevel());
    });
  }

  private news(): string {
    const { payer, start } = this.options;
    return JSON.stringify([payer(), start()?.model, start()?.effort]);
  }

  readonly extension = (pi: ExtensionAPI): void => {
    this.pi = pi;
    const { choices, fresh } = this.options;
    this.register();
    // A script can be done before the live list is there, and then there is nothing left to tell it to.
    let isOver = false;
    pi.on("session_shutdown", () => {
      isOver = true;
      if (this.pi === pi) this.pi = undefined;
    });
    this.came = fresh.then((profiles) => {
      if (!profiles || isOver) return;
      this.all = profiles;
      this.register();
    });

    pi.on("session_start", (_event, ctx) => {
      this.current = ctx.model?.id;
      this.offer(ctx.model?.id);
    });
    pi.on("agent_end", ({ messages }) => {
      const reply = messages.findLast((message) => message.role === "assistant");
      if (reply?.role === "assistant" && reply.stopReason !== "error" && reply.stopReason !== "aborted" && this.find(reply.model)) choices.used(reply.model);
    });
    pi.on("model_select", (event) => {
      const { id } = event.model;
      this.current = id;
      this.offer(id);
      // A chat that is opened again brings its own model and effort along.
      if (event.source === "restore") return;
      if (!this.switching) choices.pickModel(id);
      const profile = this.find(id);
      const level = profile && toPiLevel(choices.effort(profile));
      if (level && level !== pi.getThinkingLevel()) pi.setThinkingLevel(level);
    });
    // Pi weighs this in dollars, and a model a plan pays for shows none, so it is weighed here with the real prices.
    pi.on("cache_warming_decision", ({ continuationProbability }, ctx) => {
      const price = this.find(ctx.model?.id)?.price;
      const tokens = ctx.getContextUsage()?.tokens;
      if (!price || !tokens) return undefined;
      const { cacheRead: again, cacheWrite, input } = price;
      const saved = (continuationProbability * ((cacheWrite || input) - again) - again) * (tokens / 1e6);
      return { action: saved >= WORTH ? "warm" : "stop" };
    });
    pi.on("thinking_level_select", (event, ctx) => {
      // With a new model Pi first sets the effort and then says which model it is. That is no pick.
      const profile = ctx.model?.id === this.current ? this.find(this.current) : undefined;
      if (profile && !this.switching) choices.pickEffort(profile, fromPiLevel(event.level));
    });
  };

  /** Every request to a Claude model comes through here, also the one that shortens a chat, which no event of Pi's shows. */
  private readonly askClaude: ProviderConfig["streamSimple"] = (model, context, options) =>
    streamSimple(model, context, {
      ...options,
      onPayload: (payload, used) => {
        const request = payload as { messages: { output_config?: object }[]; output_config?: object };
        const usual = this.find(used.id)?.effort.default;
        if (usual && request.messages.some((message) => message.output_config)) request.output_config = { effort: usual };
        return options?.onPayload?.(payload, used);
      },
    });

  private register(): void {
    const { server, stamp, payer, start } = this.options;
    const by = payer();
    this.told = this.news();
    this.profiles = startingWith(this.all, start());
    this.pi?.registerProvider(PROVIDER, {
      name: "HeyRobin",
      baseUrl: `${server}/v1`,
      // Pi wants one. The real key or pass takes its place where every request passes (AccountLink.through), so Pi never holds it.
      apiKey: stamp,
      headers: { "user-agent": `robincode/${VERSION}` },
      models: this.profiles.map((profile) => toPi(profile, server, by)) as never,
      api: "anthropic-messages",
      streamSimple: this.askClaude,
    });
  }

  private offer(id: string | undefined): void {
    const profile = this.find(id);
    if (!profile || !this.pi) return;
    const active = this.pi.getActiveTools();
    const others = active.filter((tool) => !OURS.has(tool));
    const extra = typeof this.options.extra === "function" ? this.options.extra(profile) : this.options.extra;
    const next = [...toolsFor(profile, this.options.shell), ...extra, ...others];
    if (active.length !== next.length || next.some((tool, index) => active[index] !== tool)) this.pi.setActiveTools(next);
  }
}
