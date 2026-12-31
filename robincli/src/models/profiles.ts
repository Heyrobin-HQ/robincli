/** How each model is called: the way its maker intends, not one way for all of them. */
import type { Row } from "./catalog.ts";
import { LEADS, type Level } from "./defaults.ts";

export type Profile = {
  id: string;
  name: string;
  /** The name with the date it was released, where it is shown without (withoutDates). */
  full?: string;
  /** The day of that date, where another model has the same name. A list shows it beside the name. */
  day?: string;
  /** Its place among the models the picker shows first, or null for the rest. */
  order: number | null;
  /** Claude speaks Messages, GPT Responses, everyone else Chat Completions. */
  wire: "messages" | "responses" | "chat";
  /** GPT was trained on its own patch format, the others on replacing text. */
  edit: "patch" | "replace";
  effort: { levels: Level[]; default: Level | null };
  output: number;
  context: number;
  cache: "1h" | "5m" | "auto";
  /** Overdrive and Private routes: one fixed host, which takes no cache markers and no cache key. */
  pinned: boolean;
  /** Not from a maker that keeps its models closed, so an answer may be long and free credit may pay for it. */
  open: boolean;
  images: boolean;
  price: Row["price"];
};

const CONTEXT = 400_000;
/** Where a model starts when nobody says it: in the middle, or at the next level it has. */
const USUAL: Level[] = ["medium", "high", "low", "minimal", "none"];
const leads = Object.keys(LEADS);

/**
 * Most tokens one answer may take. HeyRobin holds the price of all of them while a request runs, which is $0.67 on Opus. An
 * answer that stops here is continued (pi/repair.ts).
 */
const OUTPUT = 32_000;
/**
 * Open models at high effort write more: of the hard attempts in public runs 5.7% hold an answer above 32,000 tokens, and
 * they pass as often as the rest. Above 128,000 none did.
 */
const OPEN_OUTPUT = 128_000;
/** Dollars one of their answers may hold at the most, which is what one on Opus holds. */
const OPEN_HOLD = 0.672;
/**
 * Incognito and Private routes: whoever runs the model keeps nothing of what it is sent, and HeyRobin sends it nowhere else.
 */
export const keepsNothing = (id: string | undefined): boolean => id !== undefined && /:incognito$|^(near|phala):/.test(id);
/**
 * What such a model says of itself, as on heyrobin.si (web/src/lib/privacy-modes.ts KEEP_NOTHING). "Private" promises there
 * that not even HeyRobin can read a message. The requests of this program pass the gateway in the clear, so they don't bear that word.
 */
export const KEEPS_NOTHING = "Keeps nothing";
/** Models whose refusals were taken out. They answer what others decline, so a list says it. */
export const isUncensored = (id: string, name = ""): boolean => /uncensored|abliterated/i.test(`${id} ${name}`);
/** The name without those words, for a sentence or for a list that has them elsewhere. */
export const shortName = (name: string): string => name.replace(` · ${KEEPS_NOTHING}`, "");
const CLOSED = /^(anthropic\/|google\/gemini|x-ai\/|openai\/(?!gpt-oss))/;

function outputOf({ output, price }: Row, isOpen: boolean): number {
  if (!isOpen) return Math.min(OUTPUT, output);
  const affordable = price.output > 0 ? Math.floor((OPEN_HOLD / price.output) * 1000) * 1000 : OPEN_OUTPUT;
  return Math.min(Math.max(OUTPUT, Math.min(OPEN_OUTPUT, affordable)), output);
}

/** The effort levels a model takes, by its id. */
export type LevelsOf = (id: string) => Level[];

function profileOf(row: Row & { full?: string; day?: string }, levelsOf: LevelsOf): Profile {
  const maker = row.id.replace(/^~/, "").split("/")[0];
  const lead = LEADS[row.id];
  const pinned = /:overdrive$|^(near|phala):/.test(row.id);
  const wire = maker === "anthropic" ? "messages" : maker === "openai" && /gpt-(5|6)|gpt-\w+-latest/.test(row.id) ? "responses" : "chat";
  const isOpen = !CLOSED.test(row.id.replace(/^~/, ""));
  const levels = row.reasoning ? levelsOf(row.id) : [];
  // Where its maker starts it is the maker's business. One that starts at its highest would use a plan up in an hour, so it
  // starts at high, or at the next level the model has below that.
  const eager = row.effort === "max" || row.effort === "xhigh";
  const makers = eager ? levels.findLast((level) => !["none", "xhigh", "max"].includes(level)) : row.effort;
  return {
    id: row.id,
    name: row.name,
    ...(row.full ? { full: row.full } : {}),
    ...(row.day ? { day: row.day } : {}),
    order: lead ? leads.indexOf(row.id) : null,
    wire,
    edit: wire === "responses" ? "patch" : "replace",
    effort: { levels, default: [lead?.effort, makers, ...USUAL].find((level) => level && levels.includes(level)) ?? null },
    output: outputOf(row, isOpen),
    context: Math.min(lead?.context ?? CONTEXT, row.context),
    cache: wire === "messages" ? "1h" : maker === "qwen" && !pinned ? "5m" : "auto",
    pinned,
    open: isOpen,
    images: row.images,
    price: row.price,
  };
}

/** The model a plan starts with thinks as hard as the server says. */
export function startingWith(all: Profile[], start: { model: string; effort?: Level } | null | undefined): Profile[] {
  const wanted = start?.effort;
  return all.map((profile) => (wanted && profile.id === start.model && profile.effort.levels.includes(wanted) ? { ...profile, effort: { ...profile.effort, default: wanted } } : profile));
}

/** A month and day of release at the end of a name, as the website knows it (web/src/lib/format.ts releaseOf). */
export const RELEASE_STAMP = / (0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?= |$)/;

/**
 * Names without that date, as the website writes them. Where two versions then read the same, each has the day of its
 * release to show beside it in a list (web/src/lib/format.ts releaseOf), and the full name is still found by a search.
 */
function withoutDates(served: Row[]): (Row & { full?: string; day?: string })[] {
  const rows = served.map((row) => (keepsNothing(row.id) ? { ...row, name: `${row.name.replace(/ · Incognito$/, "")} · ${KEEPS_NOTHING}` } : row));
  const short = rows.map(({ name }) => name.replace(RELEASE_STAMP, ""));
  const count = new Map<string, number>();
  for (const name of short) count.set(name, (count.get(name) ?? 0) + 1);
  return rows.map((row, i) => {
    const stamp = RELEASE_STAMP.exec(row.name);
    if (!stamp) return row;
    const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(Date.UTC(2024, Number(stamp[1]) - 1, Number(stamp[2])));
    return { ...row, name: short[i]!, full: row.name, ...(count.get(short[i]!)! > 1 ? { day } : {}) };
  });
}

/** In a list the models that keep nothing stand together, behind the lead models. */
export function asListed(all: readonly Profile[]): Profile[] {
  const place = ({ id, order }: Profile) => (order !== null ? 0 : keepsNothing(id) ? 1 : 2);
  return all.toSorted((a, b) => place(a) - place(b));
}

/**
 * The rows of a list. One that keeps nothing says so at the other end of its row, and is found by what people call it.
 * `isPaid`: the ones that free credit doesn't pay for, where there is no other.
 */
export function choicesOf(all: readonly Profile[], current?: string, isPaid: (profile: Profile) => boolean = () => false) {
  return all.map((profile) => {
    const { id, name, full, day } = profile;
    const hint = [day, keepsNothing(id) && KEEPS_NOTHING, isUncensored(id, name) && !/uncensored/i.test(name) && "Uncensored", isPaid(profile) && "Paid credit"].filter(Boolean).join("  ");
    const called = `${keepsNothing(id) ? "private incognito no retention " : ""}${isUncensored(id, name) ? "uncensored " : ""}`;
    return { value: id, label: shortName(name), ...(hint ? { hint } : {}), current: id === current, also: `${called}${full ?? name} ${id}`.toLowerCase() };
  });
}

/** The model somebody means: its id, or a word of its name, such as "opus". The lead models are looked at first. */
export function findModel(all: readonly Profile[], wanted: string): Profile | undefined {
  const words = wanted.toLowerCase().replace(/^heyrobin\//, "");
  // A whole name without its maker means that model, not a longer one that begins with it.
  const isCalled = ({ id, name, full }: Profile) => id.slice(id.indexOf("/") + 1) === words || name.toLowerCase() === words || full?.toLowerCase() === words;
  return all.find((profile) => profile.id === words) ?? all.find(isCalled) ?? all.find((profile) => profile.id.toLowerCase().includes(words) || (profile.full ?? profile.name).toLowerCase().includes(words) || profile.name.toLowerCase().includes(words));
}

/** Every model as a profile, the lead models first and in their order. */
export function profiles(rows: Row[], levelsOf: LevelsOf): Profile[] {
  const last = leads.length;
  return withoutDates(rows).map((row) => profileOf(row, levelsOf)).sort((a, b) => (a.order ?? last) - (b.order ?? last) || a.name.localeCompare(b.name));
}
