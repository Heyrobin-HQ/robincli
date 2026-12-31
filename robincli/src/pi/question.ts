/**
 * Model-callable `question` tool and Plan-mode prompt/handoff helpers.
 * Keeps choices bounded (2 to 4 plus our own "You decide"), sanitizes every string against terminal escapes,
 * and signals a finished Plan turn via `about: "plan"` without guessing from prose.
 */
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visible } from "../tools/claude.ts";
import type { Mode } from "../tools/safety.ts";
import { askChoice, type ChoiceReply } from "./ask.ts";
import { fit, plain } from "./screen/text.ts";

/** Hard bounds from FORM.md section 2. */
export const MIN_CHOICES = 2;
export const MAX_CHOICES = 4;
export const MAX_LABEL = 30;
export const MAX_DETAIL = 120;
export const MAX_QUESTION = 240;
export const MAX_QUESTIONS = 5;
export const DECIDE_ID = "decide";
export const DECIDE_LABEL = "You decide";

/** Placed in `sections.mode` so steady.ts turns mode switches into `<system-update>` without breaking the prompt cache. */
export const PLAN_ON =
  "Plan mode is on. Read and explore only; make no edits and run no commands that change anything. " +
  'Use question when an open choice changes what gets built. End with the plan and call question with about: "plan".';
export const PLAN_OFF = "Plan mode is off now, so changes may be made.";

export type PreparedChoice = { label: string; detail?: string };
export type PreparedQuestion = { question: string; choices: PreparedChoice[]; isMany: boolean };
export type NormalizedInput =
  | { kind: "plan" }
  | { kind: "ask"; questions: PreparedQuestion[] }
  | { kind: "error"; message: string };

/** Clips text to at most `max` visible columns without ANSI resets left behind by truncateToWidth. */
const clip = (text: string, max: number): string => plain(fit(text, max));
/** Strips ANSI/OSC terminal escapes, collapses line breaks/tabs, and writes out remaining control/bidi bytes. */
export function cleanText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return visible(stripTerminalSequences(raw).replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim()).trim();
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Accepts the canonical schema as well as common single-question or OpenCode-shaped variants before validation. */
export function prepareQuestionArgs(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {};
  const about = typeof raw.about === "string" ? raw.about : undefined;
  const list = Array.isArray(raw.questions)
    ? raw.questions
    : typeof raw.question === "string" || Array.isArray(raw.choices) || Array.isArray(raw.options)
      ? [raw]
      : undefined;
  if (!list) return about ? { about } : {};
  const questions = list.map((entry) => {
    if (!isRecord(entry)) return {};
    const rawChoices = Array.isArray(entry.choices) ? entry.choices : Array.isArray(entry.options) ? entry.options : [];
    const choices = rawChoices.map((choice) => {
      if (typeof choice === "string") return { label: choice };
      if (!isRecord(choice)) return { label: "" };
      const detail = typeof choice.detail === "string" ? choice.detail : typeof choice.description === "string" ? choice.description : undefined;
      return { label: typeof choice.label === "string" ? choice.label : "", ...(detail !== undefined ? { detail } : {}) };
    });
    const isMany = typeof entry.isMany === "boolean" ? entry.isMany : typeof entry.multiple === "boolean" ? entry.multiple : undefined;
    return {
      question: typeof entry.question === "string" ? entry.question : "",
      choices,
      ...(isMany !== undefined ? { isMany } : {}),
    };
  });
  return { ...(about ? { about } : {}), questions };
}

/** Validates, sanitizes and clamps a model call to 2..4 choices (stripping any model-supplied "You decide"). */
export function normalizeQuestions(raw: unknown): NormalizedInput {
  const args = prepareQuestionArgs(raw);
  const rawList = Array.isArray(args.questions) ? args.questions : [];
  if (args.about === "plan" && rawList.length === 0) return { kind: "plan" };
  if (rawList.length === 0) return { kind: "error", message: 'Provide questions with 2 to 4 choices each, or about: "plan".' };

  const questions: PreparedQuestion[] = [];
  for (const entry of rawList.slice(0, MAX_QUESTIONS)) {
    if (!isRecord(entry)) return { kind: "error", message: "Each question needs text and 2 to 4 choices." };
    const question = clip(cleanText(entry.question), MAX_QUESTION);
    if (!question) return { kind: "error", message: "Each question needs non-empty question text." };
    const rawChoices = Array.isArray(entry.choices) ? entry.choices : [];
    const seen = new Set<string>();
    const choices: PreparedChoice[] = [];
    for (const item of rawChoices) {
      if (!isRecord(item)) continue;
      const label = clip(cleanText(item.label), MAX_LABEL);
      if (!label) continue;
      const key = label.toLowerCase();
      if (key === DECIDE_LABEL.toLowerCase() || seen.has(key)) continue;
      seen.add(key);
      const detail = clip(cleanText(item.detail), MAX_DETAIL);
      choices.push(detail ? { label, detail } : { label });
      if (choices.length === MAX_CHOICES) break;
    }
    if (choices.length < MIN_CHOICES) return { kind: "error", message: `Each question needs ${MIN_CHOICES} to ${MAX_CHOICES} choices.` };
    questions.push({ question, choices, isMany: entry.isMany === true });
  }
  return { kind: "ask", questions };
}

export type Answered =
  | { kind: "decide" }
  | { kind: "choices"; labels: string[] }
  | { kind: "text"; text: string };

/** Turns collected answers into model-facing text and one muted chat line. */
export function formatAnswers(questions: readonly PreparedQuestion[], answers: readonly Answered[]): { modelText: string; summary: string } {
  const describeForModel = (answer: Answered): string => {
    if (answer.kind === "decide") return `${DECIDE_LABEL} (pick the best option and proceed)`;
    if (answer.kind === "text") return answer.text;
    return answer.labels.join(", ");
  };
  const describeForChat = (answer: Answered): string => {
    if (answer.kind === "decide") return DECIDE_LABEL;
    if (answer.kind === "text") return cleanText(answer.text);
    return answer.labels.join(", ");
  };

  if (questions.length === 1) {
    const answer = answers[0]!;
    const modelText = answer.kind === "text" ? `User answered: ${answer.text}` : `User chose: ${describeForModel(answer)}`;
    const summary = answer.kind === "decide" ? "You let me decide" : answer.kind === "text" ? `You answered: ${describeForChat(answer)}` : `You chose ${describeForChat(answer)}`;
    return { modelText, summary };
  }
  const modelText = questions.map((q, index) => `${index + 1}. ${q.question} -> ${describeForModel(answers[index]!)}`).join("\n");
  const summary = `You chose ${answers.map(describeForChat).join(" · ")}`;
  return { modelText, summary };
}

function replyToAnswered(question: PreparedQuestion, reply: ChoiceReply): Answered {
  if (reply.kind === "text") return { kind: "text", text: reply.text };
  if (reply.ids.includes(DECIDE_ID)) return { kind: "decide" };
  const labels = reply.ids.map((id) => question.choices[Number(id)]?.label).filter((label): label is string => Boolean(label));
  return labels.length ? { kind: "choices", labels } : { kind: "decide" };
}

export type QuestionToolOptions = {
  mode: () => Mode;
  onPlan: () => void;
};

const PARAMETERS = {
  type: "object",
  properties: {
    questions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          question: { type: "string" },
          choices: {
            type: "array",
            items: { type: "object", properties: { label: { type: "string" }, detail: { type: "string" } } },
          },
          isMany: { type: "boolean" },
        },
      },
    },
    about: { type: "string" },
  },
} as const;

export const questionTool = ({ mode, onPlan }: QuestionToolOptions) => (pi: ExtensionAPI): void => {
  pi.registerTool({
    name: "question",
    label: "Question",
    description: "Only ask what changes the work if files don't tell. Never ask permission. Give 2 to 4 choices, best first. End Plan with about='plan'.",
    parameters: PARAMETERS as never,
    annotations: { readOnlyHint: true },
    defaultActive: false,
    prepareArguments: (args) => prepareQuestionArgs(args) as never,
    async execute(id, params, signal, _update, ctx: ExtensionContext) {
      const parsed = normalizeQuestions(params);
      if (parsed.kind === "error") throw new Error(parsed.message);
      if (parsed.kind === "plan") {
        if (mode() !== "plan") {
          return { content: [{ type: "text", text: "Plan mode is not on." }], details: { kind: "plan", ignored: true } };
        }
        onPlan();
        return { content: [{ type: "text", text: "Plan presented to the user." }], details: { kind: "plan" }, terminate: true };
      }
      if (!ctx.hasUI) throw new Error("No user is available to answer questions.");

      const answers: Answered[] = [];
      const total = parsed.questions.length;
      for (const [index, entry] of parsed.questions.entries()) {
        if (signal?.aborted) throw new Error("Operation aborted");
        const reply = await askChoice(ctx, {
          title: entry.question,
          ...(total > 1 ? { badge: `${index + 1} of ${total}` } : {}),
          callId: id,
          ...(signal ? { signal } : {}),
          choices: [...entry.choices.map((choice, at) => ({ id: String(at), label: choice.label, ...(choice.detail ? { detail: choice.detail } : {}) })), { id: DECIDE_ID, label: DECIDE_LABEL }],
          blocks: true,
          kind: "question",
          layout: "list",
          isMany: entry.isMany,
          digits: true,
          freeText: true,
          placeholder: "Or tell me in your own words",
        });
        if (!reply || signal?.aborted) throw new Error("Operation aborted");
        answers.push(replyToAnswered(entry, reply));
      }
      const { modelText, summary } = formatAnswers(parsed.questions, answers);
      return { content: [{ type: "text", text: modelText }], details: { kind: "ask", summary } };
    },
  });
};
