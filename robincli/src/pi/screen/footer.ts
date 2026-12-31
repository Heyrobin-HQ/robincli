/** The row under the composer. Left: how it answers. Right: where you are, how to stop, or what is left once that matters. */
import type { ReadonlyFooterDataProvider } from "@earendil-works/pi-coding-agent";
import { type Component, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Mode } from "../../tools/safety.ts";
import type { Ink } from "../../look/themes.ts";
import { KEEPS_NOTHING, shortName } from "../../models/profiles.ts";
import { LOW, OPENCODE_NOTE } from "../../words.ts";
import type { Look } from "./look.ts";
import type { ContextMeter } from "./meter.ts";
import type { Paint } from "./paint.ts";
import { INDENT, type KeyHint, keyLine } from "./sheet.ts";
import { ends, fit, fitPath, plain, wrapEven } from "./text.ts";

const SHOW_FULL_AT = 60;
export const WARN_FULL_AT = 85;
/** Keep the number and the warning in step, even one token below the threshold. */
export const wholePercent = (context: ContextMeter) => Math.min(100, Math.floor(context.percent));
/** Footer fullness forms, longest first. Empty below 60% or when unknown after compaction. */
export function fullnessTexts(paint: Paint, context: ContextMeter | undefined): string[] {
  if (!context) return [];
  const pct = wholePercent(context);
  if (context.percent < SHOW_FULL_AT) return [];
  if (context.percent >= WARN_FULL_AT) return [paint.fg("careful", `${pct}% full  /compact`, "page"), paint.fg("careful", `${pct}% full`, "page")];
  return [paint.fg("muted", `${pct}% full`, "page")];
}

const MODES: Record<Mode, { label: string; ink: Ink }> = { code: { label: "Code", ink: "ink" }, auto: { label: "Auto", ink: "careful" }, plan: { label: "Plan", ink: "plan" } };
/** Less than half used is nothing to talk about. */
const WORTH_A_WORD = 0.5;
/** Free columns between the two sides, and between the mode and the model. */
const GAP = 2;
/** The folder's name is cut to this before it goes. */
const LEAST_FOLDER = 12;
/** How Pi's parts end the reason why nothing happens for a while. Where that is short of room, the row says it by itself. */
const WAY_OUT = /\s*Esc to stop\.$/;

/** What stands at the right. `texts`: the longest first. `must`: what is never left out, as short as it gets. */
type Right = { texts: string[]; must?: string; /** First-use hint that may stand on its own. */ hint?: string; /** The same without the way to stop, for a model that keeps nothing. The longest first. */ yields?: string[]; /** What is left, in each length it can stand in. */ pays?: string[] };

const wide = (text: string): number => visibleWidth(plain(text));
/** The columns `text` takes behind something else. */
const behind = (text: string): number => (text ? GAP + wide(text) : 0);

export class Footer implements Component {
  private readonly look: Look;

  constructor(look: Look, data: Pick<ReadonlyFooterDataProvider, "getGitBranch">) {
    this.look = look;
    look.branch = () => data.getGitBranch();
    look.foot = (width) => this.draw(width);
  }

  invalidate(): void {}

  render(width: number): string[] {
    return this.look.leaving ? [] : this.draw(width);
  }

  private draw(width: number): string[] {
    const { look } = this;
    const { paint, footing, waitsFor } = look;
    if (footing === "none") return [];
    const inner = Math.max(1, width - INDENT * 2);
    const pad = " ".repeat(INDENT);
    const sheetLine = look.sheetFooter?.(inner);
    if (sheetLine !== undefined) return ["", ...[sheetLine].flat().map((line) => pad + line)];
    const right = this.right(inner);
    const note = footing === "whole" ? look.note : undefined;
    const message = note?.text === OPENCODE_NOTE && wide(note.text) > inner ? "OpenCode's plugins don't run here." : note?.text;
    const said = note && message ? paint.fg(note.ink, message, "page") : this.advice();
    const above: string[] = [];
    if (right.hint && !said && footing === "whole" && wide(right.hint) <= inner) above.push(ends("", right.hint, inner));
    let row: string | undefined;
    if (said) {
      const beside = [...right.texts, right.must ?? ""].find((text) => wide(said) + behind(text) <= inner);
      if (beside === undefined) above.push(...wrapEven(said, inner));
      else row = ends(said, beside, inner);
    }
    row ??= this.row(right, inner);
    if (footing === "whole" && waitsFor && !right.texts.some((text) => wide(this.left()) + behind(text) <= inner)) above.push(...wrapTextWithAnsi(paint.fg("muted", row.endsWith(this.stop()) ? waitsFor.replace(WAY_OUT, "") : waitsFor, "page"), inner));
    return ["", ...above.map((line) => pad + line), pad + row];
  }

  /** In a narrow window hints go first, then the branch and the folder, the name of the model and the mode. */
  private row(right: Right, inner: number): string {
    const { texts, must = "", pays = [] } = right;
    const { look } = this;
    const { paint } = look;
    const fits = (left: string, right: string) => wide(left) + behind(right) <= inner;
    const whole = this.left();
    const plainLeft = this.left(false);
    const text = texts.find((right) => fits(whole, right));
    const kept = text === undefined ? this.kept(right, inner) : undefined;
    // On narrow windows where effort crowds out a credit or plan notice, effort yields before that notice disappears.
    const quiet = text === undefined && !kept && plainLeft !== whole ? pays.find((pay) => fits(plainLeft, pay)) : undefined;
    const left = quiet !== undefined ? plainLeft : whole;
    const beside = text ?? kept?.[1] ?? quiet ?? must;
    // Where what is left begins: it stands behind the folder.
    const at = pays.map((pay) => beside.indexOf(pay)).find((index) => index >= 0);
    look.usageAt = at !== undefined && look.isLow && look.activity.kind === "idle" ? look.dock().col + INDENT + inner - wide(beside.slice(at)) : undefined;
    if (kept) return ends(...kept, inner);
    if (text !== undefined || quiet !== undefined || fits(whole, must)) return ends(left, beside, inner);
    if (fits(plainLeft, must)) return ends(plainLeft, must, inner);
    const mode = this.mode();
    if (fits(mode, must)) return ends(mode, must, inner);
    // Where it may only look, that says more than the mode.
    const [sign] = look.onlyLooks().slice(-1);
    const stop = this.stop();
    if (sign && must.endsWith(stop) && fits(sign, stop)) return ends(paint.fg("soft", sign[0]!.toUpperCase() + sign.slice(1), "page"), stop, inner);
    return fit(must, inner);
  }

  /** Even when there is no room for a whole model name, keep its privacy label. */
  private kept({ must = "", yields = [] }: Right, inner: number): [string, string] | undefined {
    const { look } = this;
    const name = shortName(look.modelName);
    if (name === look.modelName || look.entering) return undefined;
    const muted = (text: string) => look.paint.fg("muted", text, "page");
    const before = `${this.mode()}${" ".repeat(GAP)}`;
    const sign = look.onlyLooks().slice(-1).map((text) => look.paint.fg("soft", text, "page")).join("");
    const forms: [string, string][] = [
      ...[must, ...yields].flatMap((right): [string, string][] => [[this.left(), right], [this.left(false), right]]),
      ...[must, ...yields, sign, ""].flatMap((right): [string, string][] => [[before + muted(KEEPS_NOTHING), right], [muted(KEEPS_NOTHING), right]]),
    ];
    return forms.find(([left, right]) => wide(left) + behind(right) <= inner);
  }

  /** Until the first message it stands where a word in passing does. The box stays where it is, and nothing else is as useful then. */
  private advice(): string | undefined {
    const { look } = this;
    if (!look.advice || look.footing !== "whole" || !look.isHome() || look.choosing || look.question) return undefined;
    return look.paint.fg("ink", look.advice, "page");
  }

  private mode(): string {
    const { paint, mode, shell } = this.look;
    const { label, ink } = MODES[mode];
    return shell ? paint.fg("typed", "Shell", "page") : paint.fg(ink, label, "page");
  }

  private left(withEffort = true): string {
    const { paint, modelName, effort, entering } = this.look;
    if (entering) return "";
    const more = withEffort && effort ? `${" ".repeat(GAP)}${paint.fg("muted", effort, "page")}` : "";
    return `${this.mode()}${" ".repeat(GAP)}${paint.fg("muted", modelName, "page")}${more}`;
  }

  private keys(key: string, words: string): string {
    const { paint } = this.look;
    return `${paint.fg("ink", key, "page")}${paint.fg("muted", words, "page")}`;
  }

  private stop(): string {
    return this.keys("esc", " to stop");
  }

  /** Hints are indivisible. Leave room for the mode first, then drop the least useful key. */
  private hints(width: number, ...variants: KeyHint[][]): Right {
    const { paint, entering } = this.look;
    const space = width - (entering ? 0 : wide(this.mode()) + GAP);
    const line = keyLine(paint, space, ...variants) || keyLine(paint, width, ...variants);
    const yields = variants.map((keys) => keyLine(paint, width, keys)).filter(Boolean);
    return { texts: [line], must: line, yields };
  }

  private picks(width: number, stop: boolean): Right {
    const { question } = this.look;
    const mark: KeyHint = question?.isMany ? ["space", "mark"] : [question?.layout === "list" ? "↑ ↓" : "← →", "choose"];
    const answer: KeyHint = ["enter", "answer"];
    const end: KeyHint = ["esc", "stop"];
    if (!stop) return this.hints(width, [mark, answer], [answer]);
    // On a multiple choice, how to mark more than one is more important than how to leave.
    return this.hints(width, [mark, answer, end], question?.isMany ? [mark, answer] : [answer, end], [answer]);
  }

  private right(width: number): Right {
    const { look } = this;
    const { paint, activity, choosing, waitsFor, silence, takes, question, cwd } = look;
    const muted = (text: string) => paint.fg("muted", text, "page");
    if (look.entering === "asking") return this.picks(width, false);
    if (look.entering) {
      const leave = look.entering === "signing" ? this.keys("esc", " close") : "";
      return { texts: [...(takes ? [[muted(takes), leave].filter(Boolean).join(muted(" · "))] : []), leave], must: leave };
    }
    if (choosing) return this.hints(width, [["← →", "change"], ["enter", "keep"]], [["enter", "keep"]]);
    if (look.renaming) return this.hints(width, [["enter", "keep"], ["esc", "cancel"]], [["esc", "cancel"]]);
    const busy = activity.kind !== "idle" || look.runsShell();
    if (question && look.answers(question)) return this.picks(width, busy && !question.holds);
    if (question?.holds) {
      const tab = this.keys("tab", " to answer");
      return { texts: [tab], must: tab };
    }

    // What it may do here stands beside everything else, and in a narrow window without the way to change it.
    const signs = look.onlyLooks().map((sign) => paint.fg("soft", sign, "page"));
    const short = signs.slice(-1);
    const joined = (parts: string[]) => parts.filter(Boolean).join(muted(" · "));
    if (busy) {
      const stop = this.stop();
      const must = joined([...short, stop]);
      const laterKey = look.keyFor("app.message.followUp");
      if (look.canFollowUp() && !waitsFor && laterKey) {
        return this.hints(width, [["enter", "send"], [laterKey, "later"], ["esc", "stop"]], [[laterKey, "later"], ["esc", "stop"]], [["esc", "stop"]]);
      }
      const editKey = look.keyFor("app.message.dequeue");
      if (look.queue?.length && !waitsFor && editKey) {
        const edit = this.keys(editKey, " to change it");
        const both = keyLine(paint, width - wide(this.mode()) - GAP, [[editKey, "change"], ["esc", "stop"]]);
        return { texts: both ? [both] : [], must: both || edit, yields: [edit] };
      }
      if (waitsFor) return { texts: [joined([...short, muted(waitsFor)])], must, yields: [joined(short)] };
      const time = silence && activity.kind !== "retry" && activity.kind !== "idle" ? muted(silence) : "";
      const doing = activity.kind === "compacting" ? muted("Shortening the chat, ") : "";
      return { texts: [...(doing ? [joined([...short, doing + joined([time, stop])])] : []), joined([...short, time, stop]), must], must, yields: [joined(short)] };
    }
    if (takes) return { texts: [joined([...short, muted(takes)])], must: muted(takes) };
    const paletteKey = look.keyFor("robin.commands");
    if (look.showPaletteKey && paletteKey && !this.pays().length && !look.advice && look.note?.text !== OPENCODE_NOTE) {
      const hint = this.keys(paletteKey, " shows everything");
      const both = joined([...short, hint]);
      if (wide(this.left()) + behind(both) > width && wide(this.mode()) + behind(both) <= width && shortName(look.modelName) === look.modelName) {
        return { texts: [both], must: both };
      }
      if (wide(this.left()) + behind(both) > width) return { texts: short, must: joined(short), hint };
      return { texts: [both, ...short], must: joined(short) };
    }
    const branch = look.branch();
    const samePlace = (folder: string) => {
      if (!branch) return false;
      const normalized = folder.replaceAll("\\", "/");
      return normalized === branch || normalized.endsWith(`/${branch}`);
    };
    const full = fullnessTexts(paint, look.context);
    // The folder gets shorter before the branch goes. When both share a name, show it once.
    const shareName = samePlace(cwd);
    const folders = [fitPath(cwd, Math.max(LEAST_FOLDER, Math.floor(width * 0.5) - (branch && !shareName ? branch.length + 2 : 0))), fitPath(cwd, LEAST_FOLDER)];
    const branched = branch ? folders.map((folder) => muted(samePlace(folder) ? folder : `${folder}  ${branch}`)) : [];
    // Without the branch the folder has all of its half.
    const bare = [fitPath(cwd, Math.max(LEAST_FOLDER, Math.floor(width * 0.5))), fitPath(cwd, LEAST_FOLDER)];
    const withFull = (tag: string, place: string) => `${tag}  ${place}`;
    // When fullness is shown: the path goes first, then the branch, then fullness itself.
    const places = full.length
      ? [...branched.map((place) => withFull(full[0]!, place)), ...(branch ? [withFull(full[0]!, muted(branch))] : bare.map((folder) => withFull(full[0]!, muted(folder)))), ...full]
      : [...branched, ...bare.map(muted)];
    const warn = look.context && look.context.percent >= WARN_FULL_AT ? full.at(-1) : undefined;
    const required = (others: string[]) => {
      if (!warn) return joined(others);
      const both = joined([warn, ...others]);
      if (!others.length || wide(this.mode()) + behind(both) <= width) return both;
      return joined(others);
    };
    // On a full chat, drop effort before /compact, and retain the warning as the path gives way.
    const reduced = warn && !signs.length && !this.pays().length &&
      wide(this.left()) + behind(full[0]!) > width && wide(this.left(false)) + behind(full[0]!) <= width;
    if (reduced) return { texts: [], must: full[0] };
    const pays = this.pays();
    if (pays.length) {
      // What is left stands beside the folder. Only when there is no room for both does the folder go.
      const least = required([...pays.slice(-1), ...short]);
      // The folder gets shorter before the figure loses the words that say what it is.
      const beside = (group: string[], forms: string[]) => group.flatMap((place) => forms.map((pay) => [place, pay]));
      const groups = full.length ? [places] : [branched, bare.map(muted)];
      const both = groups.flatMap((group) => [...beside(group, pays.slice(0, -1)), ...beside(group, pays.slice(-1))]);
      const texts = signs.length ? [...signs.flatMap((sign) => both.map((parts) => joined([...parts, sign]))), ...signs.flatMap((sign) => pays.map((pay) => joined([pay, sign])))] : [...both.map(joined), ...pays];
      return { texts: [...(warn ? texts.filter((text) => full.some((part) => text.includes(part))) : texts), least], must: look.isLow ? least : required(short), pays };
    }
    // The way out of only looking says more than the folder's name, which is also the window's.
    const texts = signs.length ? [...places.map((place) => joined([place, signs[0]!])), ...(warn ? [] : [signs[0]!]), ...places.map((place) => joined([place, ...short])), required(short)] : places;
    return { texts, must: required(short) };
  }

  /** What is left of the plan or the credit. */
  private pays(): string[] {
    const { paint, budget } = this.look;
    if (!budget || budget.used < WORTH_A_WORD) return [];
    const { used, words, short, then } = budget;
    const ink = used >= 1 ? "bad" : used >= LOW ? "careful" : "muted";
    const said = paint.fg(ink, words, "page");
    return [...(then ? [said + paint.fg("muted", ` · ${then}`, "page")] : []), said, paint.fg(ink, short, "page")];
  }
}
