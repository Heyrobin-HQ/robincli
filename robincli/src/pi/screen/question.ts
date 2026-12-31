/** An open question on the screen: its words, its buttons, and which button a click is on. */
import { matchesKey, type TuiMouseEvent, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Look, OpenQuestion } from "./look.ts";
import { type Air, HUG, INDENT, listRow } from "./sheet.ts";
import { ends, fit, wrap, wrapEven } from "./text.ts";

/** Rows of the window that a long call leaves to the composer, the foot and a bit of the chat. */
const AROUND = 16;
/** A page of a call has at least this many rows, or this many where there is little room. */
const LEAST_PAGE = { much: 4, little: 3 };
/** Free columns between two buttons. */
const GAP = 2;

type Button = { row: number; rows: number; from: number; to: number };
/** `page` and `pages` count from this drawing. The question learns them once it stands on the screen (look.ts). */
export type DrawnQuestion = { question: OpenQuestion; rows: string[]; width: number; buttons: Button[]; page: number; pages: number; cut: string };

/** `answers`: the next Enter belongs to it, because no message has been begun. `isCut`: also its words may come in pages. */
type Room = { columns: number; rows: number; air: Air; answers: boolean; isCut?: boolean };

/** Which button leaves everything as it is. */
export const noOf = (choices: OpenQuestion["choices"]): number => Math.max(0, choices.findIndex(({ id }) => id === "no"));
/** What the buttons say. Before the last page there is no yes, only the way to the next one. */
export const labelsOf = ({ choices, page, pages }: Pick<OpenQuestion, "choices" | "page" | "pages">): string[] => (page < pages - 1 ? [choices[noOf(choices)]!.label, "Show the rest"] : choices.map(({ label }) => label));

/** Which of those a word alone stands for. An ok agrees to something, and says nothing about whether somebody knows a folder. A yes is for this once. */
export function saidButton(question: Pick<OpenQuestion, "title" | "choices" | "page" | "pages">, text: string): number | undefined {
  const word = text.trim().toLowerCase();
  const id = word === "yes" || word === "y" || (word === "ok" && !question.title.startsWith("Do you know")) ? "yes" : word === "no" || word === "n" ? "no" : word === "always" && question.choices.some((choice) => choice.id === word) ? "always" : undefined;
  if (!id) return undefined;
  if (question.page < question.pages - 1) return id === "no" ? 0 : 1;
  const index = question.choices.findIndex((choice) => choice.id === id);
  return index < 0 ? undefined : index;
}

/** Lights the next button, or the one before. False when the key is none for that. Back from the first button stays on the first in every question that isn't a list. */
export function turnQuestion(question: OpenQuestion, data: string): boolean {
  const step = ["tab", "right", "down"].some((key) => matchesKey(data, key as "tab")) ? 1 : ["left", "up"].some((key) => matchesKey(data, key as "left")) ? -1 : 0;
  if (step === 0) return false;
  const { length } = labelsOf(question);
  if (step < 0 && question.selected === 0 && question.layout !== "list") return true;
  question.selected = (question.selected + step + length) % length;
  return true;
}

/** The rows between the edges of the sheet. Undefined when they are more than `rows`. */
export function drawQuestion(look: Look, question: OpenQuestion, { columns, rows: most, air, answers, isCut = false }: Room): DrawnQuestion | undefined {
  if (question.layout === "list") return drawListQuestion(look, question, { columns, rows: most, air, answers, isCut });
  const { paint } = look;
  const inner = Math.max(4, columns - INDENT * 2);
  const { title, detail, choices } = question;
  const rule = /^((?:Your|Shall I run this\? I can't see whether it does what your) rule )`(.+)`( asks first\..*| forbids\.)$/.exec(title);
  const prompt = rule
    ? paint.fg("ink", rule[1]!, "sheet") + paint.fg("typed", rule[2]!, "sheet") + paint.fg("ink", rule[3]!, "sheet")
    : paint.fg("ink", title, "sheet");
  const asked = wrapEven(prompt, inner);
  const mark = detail?.shell ? `${paint.fg("muted", "$", "sheet")} ` : "";
  const call = (detail?.text ?? "").replaceAll("\t", "  ").split("\n").filter(Boolean).flatMap((line, index) => wrapTextWithAnsi(`${index ? "" : mark}${paint.fg("typed", line, "sheet")}`, inner));
  const [stays, turns] = isCut ? [[], [...asked, ...call]] : [asked, call];

  const hint = answers ? "" : `${paint.fg("ink", "tab", "sheet")}${paint.fg("muted", " to answer", "sheet")}`;
  const lengthOf = (labels: readonly string[]) => labels.reduce((sum, label) => sum + visibleWidth(label) + 4 + GAP, -GAP);
  /** The columns of the hint beside the buttons. Where they don't fit there, it stands below them. */
  const hintLength = hint ? visibleWidth(hint) + 3 : 0;
  const hintBelow = !hint ? [] : air === "none" ? [`  ${hint}`] : ["", `  ${hint}`];
  // In a list the second row of a long label hangs, so it is not taken for a button of its own.
  const hang = (label: string) => wrap(label, inner - 2).map((line, index) => (index ? `  ${line}` : line));
  const heightOf = (labels: readonly string[]) => (lengthOf(labels) + hintLength <= inner ? 1 : (lengthOf(labels) <= inner ? 1 : labels.flatMap(hang).length) + hintBelow.length);
  const whole = heightOf(labelsOf({ choices, page: 0, pages: 1 }));
  const free = most - stays.length - { around: 3, between: 1, none: 0 }[air];
  // A long call leaves some of the chat in sight.
  const usual = air === "none" ? free : Math.max(LEAST_PAGE.much, look.window().rows - AROUND - stays.length);
  let [page, pages, size] = [0, 1, turns.length];
  if (turns.length > Math.min(free - whole, usual)) {
    size = Math.min(free - Math.max(whole, heightOf(labelsOf({ choices, page: 0, pages: 2 }))) - 1, usual);
    if (size < (isCut ? 1 : air === "around" ? LEAST_PAGE.much : LEAST_PAGE.little)) return undefined;
    pages = Math.ceil(turns.length / size);
    page = Math.min(question.page, pages - 1);
  }
  if (free < whole) return undefined;

  const words = [...stays, ...turns.slice(page * size, (page + 1) * size), ...(pages > 1 ? [paint.fg("muted", `${page + 1} of ${pages}`, "sheet")] : [])];
  const labels = labelsOf({ choices, page, pages });
  const isLive = answers && question.armedAt !== undefined && Date.now() >= question.armedAt;
  const isOneRow = lengthOf(labels) <= inner;
  const isBeside = lengthOf(labels) + hintLength <= inner;
  const width = Math.min(columns, INDENT * 2 + Math.max(HUG, isOneRow ? lengthOf(labels) + (isBeside ? hintLength : 0) : Math.max(...labels.flatMap(hang).map(visibleWidth)) + 2, ...words.map(visibleWidth)));
  const above = [...(air === "around" ? [""] : []), ...words.map((line) => `  ${line}`), ...(air === "none" ? [] : [""])];
  // The upper edge of the sheet is one more row.
  const first = above.length + 1;
  const buttons: Button[] = [];
  let below: string[];
  if (isOneRow) {
    let from = INDENT;
    const drawn = labels.map((label, index) => {
      const layer = isLive && index === question.selected ? "primary" : "button";
      buttons.push({ row: first, rows: 1, from, to: from + visibleWidth(label) + 4 });
      from += visibleWidth(label) + 4 + GAP;
      return paint.pill(layer, ` ${paint.fg("ink", label, layer)} `, "sheet");
    });
    below = [`  ${drawn.join(" ".repeat(GAP))}${hint && isBeside ? `   ${hint}` : ""}`];
  } else {
    below = [];
    for (const [index, label] of labels.entries()) {
      const lines = hang(label);
      buttons.push({ row: first + below.length, rows: lines.length, from: 1, to: width - 1 });
      const isChosen = isLive && index === question.selected;
      below.push(...lines.map((line) => listRow(paint, paint.fg(isChosen ? "ink" : "soft", line, isChosen && !paint.colorless ? "button" : "sheet"), isChosen, width)));
    }
  }
  if (!isBeside) below.push(...hintBelow);
  return { question, rows: [...above, ...below, ...(air === "around" ? [""] : [])], width, buttons, page, pages, cut: `${turns.length}/${size}` };
}

/** Vertical choice list used by the model's `question` tool: aligned label and short detail, optional `✓` marks and `1 of 3` counter. */
function drawListQuestion(look: Look, question: OpenQuestion, { columns, rows: most, air, answers, isCut = false }: Room): DrawnQuestion | undefined {
  const { paint } = look;
  const inner = Math.max(4, columns - INDENT * 2);
  const { title, badge, choices } = question;
  const isMany = Boolean(question.isMany);
  const prefixW = isMany ? 2 : 0;
  const hint = answers ? "" : `${paint.fg("ink", "tab", "sheet")}${paint.fg("muted", " to answer", "sheet")}`;
  const hintBelow = !hint ? [] : air === "none" ? [`  ${hint}`] : ["", `  ${hint}`];

  // Title lines with optional muted counter ("1 of 3") flush right on the first line.
  const badgeW = badge ? visibleWidth(badge) : 0;
  let headInline = false;
  let titleRows: string[];
  let titleMinWidth: number;
  if (!badge) {
    titleRows = wrapEven(title, inner);
    titleMinWidth = Math.max(0, ...titleRows.map(visibleWidth));
  } else if (visibleWidth(title) + 2 + badgeW <= inner) {
    headInline = true;
    titleRows = [title];
    titleMinWidth = visibleWidth(title) + 2 + badgeW;
  } else if (inner - badgeW - 2 >= 16) {
    headInline = true;
    const first = wrap(title, inner - badgeW - 2);
    const head = first[0] ?? "";
    const rest = first.slice(1).join(" ").trim();
    const tail = rest ? wrapEven(rest, inner) : [];
    titleRows = [head, ...tail];
    titleMinWidth = Math.max(visibleWidth(head) + 2 + badgeW, ...tail.map(visibleWidth));
  } else {
    titleRows = wrapEven(title, inner);
    titleMinWidth = Math.max(badgeW, ...titleRows.map(visibleWidth));
  }

  const hasDetail = choices.some((choice) => Boolean(choice.detail));
  const maxLabel = hasDetail ? Math.max(0, ...choices.filter((choice) => choice.detail).map((choice) => visibleWidth(choice.label))) : 0;
  const gap = hasDetail && inner - prefixW - maxLabel - 4 >= 20 ? 4 : 2;
  const sideBySide = hasDetail && inner - prefixW - maxLabel - gap >= 14;
  const labelCol = sideBySide ? maxLabel + gap : 0;
  const detailRoom = sideBySide ? inner - prefixW - labelCol : Math.max(8, inner - prefixW - 2);

  type LayoutItem =
    | { kind: "plain"; labelLines: string[]; width: number }
    | { kind: "beside"; label: string; detailLines: string[]; width: number }
    | { kind: "stacked"; labelLines: string[]; detailLines: string[]; width: number };

  const laid: LayoutItem[] = choices.map((choice) => {
    if (!choice.detail) {
      const labelLines = isCut ? [fit(choice.label, Math.max(4, inner - prefixW))] : wrap(choice.label, Math.max(4, inner - prefixW));
      const width = Math.max(0, ...labelLines.map((line, i) => prefixW + (i ? 2 : 0) + visibleWidth(line)));
      return { kind: "plain", labelLines, width };
    }
    if (sideBySide) {
      const detailLines = isCut ? [fit(choice.detail, detailRoom)] : wrap(choice.detail, detailRoom);
      const width = Math.max(0, ...detailLines.map((line) => prefixW + labelCol + visibleWidth(line)));
      return { kind: "beside", label: choice.label, detailLines, width };
    }
    const labelLines = isCut ? [fit(choice.label, Math.max(4, inner - prefixW))] : wrap(choice.label, Math.max(4, inner - prefixW));
    const detailLines = isCut ? [fit(choice.detail, detailRoom)] : wrap(choice.detail, detailRoom);
    const width = Math.max(...labelLines.map((line, i) => prefixW + (i ? 2 : 0) + visibleWidth(line)), ...detailLines.map((line) => prefixW + 2 + visibleWidth(line)));
    return { kind: "stacked", labelLines, detailLines, width };
  });

  const extraBadgeRows = badge && !headInline ? 1 : 0;
  const listHeight = laid.reduce((sum, item) => sum + (item.kind === "plain" ? item.labelLines.length : item.kind === "beside" ? item.detailLines.length : item.labelLines.length + item.detailLines.length), 0);
  const airRows = { around: 3, between: 1, none: 0 }[air];
  const available = most - extraBadgeRows - hintBelow.length - airRows;
  if (titleRows.length + listHeight > available) {
    if (!isCut || available <= choices.length) return undefined;
    // Keep every answer reachable. A wrapped explanation goes before the question itself.
    let spare = Math.max(0, available - choices.length - titleRows.length);
    for (const [i, item] of laid.entries()) {
      if (item.kind !== "stacked") continue;
      if (spare && i === question.selected) spare--;
      else item.detailLines = [];
    }
    const room = available - choices.length;
    if (titleRows.length > room) titleRows = [...titleRows.slice(0, room - 1), fit(titleRows.slice(room - 1).join(" "), inner - (room === 1 && headInline ? badgeW + 2 : 0))];
  }

  const contentWidth = Math.max(HUG, titleMinWidth, ...laid.map((item) => item.width), hint ? visibleWidth(hint) : 0);
  const width = Math.min(columns, INDENT * 2 + contentWidth);
  const sheetInner = width - INDENT * 2;
  const words = titleRows.map((line, i) => (i === 0 && headInline && badge ? ends(paint.fg("ink", line, "sheet"), paint.fg("muted", badge, "sheet"), sheetInner) : paint.fg("ink", line, "sheet")));
  if (badge && !headInline) words.push(paint.fg("muted", badge, "sheet"));

  const isLive = answers && question.armedAt !== undefined && Date.now() >= question.armedAt;
  const above = [...(air === "around" ? [""] : []), ...words.map((line) => `  ${line}`), ...(air === "none" ? [] : [""])];
  const first = above.length + 1;
  const buttons: Button[] = [];
  const below: string[] = [];

  for (const [index, choice] of choices.entries()) {
    const item = laid[index]!;
    const isChosen = isLive && index === question.selected;
    const on = isChosen && !paint.colorless ? "button" : "sheet";
    const ink = isChosen ? "ink" : "soft";
    const isChecked = isMany && choice.id !== "decide" && Boolean(question.checked?.has(choice.id));
    const mark = !isMany ? "" : isChecked ? `${paint.fg("good", "✓", on)} ` : "  ";
    const cont = " ".repeat(prefixW);
    let lines: string[];
    if (item.kind === "plain") {
      lines = item.labelLines.map((line, i) => `${i === 0 ? mark : `${cont}  `}${paint.fg(ink, line, on)}`);
    } else if (item.kind === "beside") {
      const pad = " ".repeat(Math.max(1, labelCol - visibleWidth(item.label)));
      const detailIndent = " ".repeat(prefixW + labelCol);
      lines = item.detailLines.map((line, i) => (i === 0 ? `${mark}${paint.fg(ink, item.label, on)}${pad}${paint.fg("muted", line, on)}` : `${detailIndent}${paint.fg("muted", line, on)}`));
    } else {
      lines = [
        ...item.labelLines.map((line, i) => `${i === 0 ? mark : `${cont}  `}${paint.fg(ink, line, on)}`),
        ...item.detailLines.map((line) => `${cont}  ${paint.fg("muted", line, on)}`),
      ];
    }
    buttons.push({ row: first + below.length, rows: lines.length, from: 1, to: width - 1 });
    below.push(...lines.map((line) => listRow(paint, line, isChosen, width)));
  }
  below.push(...hintBelow);
  return { question, rows: [...above, ...below, ...(air === "around" ? [""] : [])], width, buttons, page: 0, pages: 1, cut: "0/0" };
}

/** Answers with the button under the pointer. `x` and `y` count from the sheet's corner. */
export function clickQuestion({ question, buttons }: DrawnQuestion, { type, button }: TuiMouseEvent, x: number, y: number): { handled: true; render: boolean } | undefined {
  if ((type !== "press" && type !== "click") || button !== "left") return undefined;
  const index = buttons.findIndex(({ row, rows, from, to }) => y >= row && y < row + rows && x >= from && x < to);
  if (index < 0) return undefined;
  // The press is taken as well. Otherwise Pi takes two quick clicks for a word to be marked, and the second is lost.
  const answers = type === "click" && question.armedAt !== undefined && Date.now() >= question.armedAt;
  if (answers) {
    if (question.isMany && question.choices[index]?.id !== "decide") {
      question.selected = index;
      question.toggle(index);
    } else question.choose(index);
  }
  return { handled: true, render: answers };
}
