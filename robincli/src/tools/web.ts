/** Reads a web page as text, and searches the web through HeyRobin, so nobody sets up a search key. */
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { Address } from "./hosts.ts";

/** This computer, the networks at home and at work, and what a cloud gives its machines under one of these addresses. */
const NEAR = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const) NEAR.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["64:ff9b:1::", 48], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const) NEAR.addSubnet(net, bits, "ipv6");
/** Ways to write an IPv4 address inside an IPv6 one, all of which end up at it. */
const inside = (address: string): string => {
  const [, high = "", low = ""] = /^(?:::ffff:|64:ff9b::|::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address) ?? [];
  if (!high) return address;
  const [a, b] = [Number.parseInt(high, 16), Number.parseInt(low, 16)];
  return [a >> 8, a & 255, b >> 8, b & 255].join(".");
};
const isNearAddress = (address: string): boolean => {
  const plain = inside(address.replace(/%.*$/, ""));
  return NEAR.check(plain, isIP(plain) === 6 ? "ipv6" : "ipv4");
};
export type Resolve = (host: string) => Promise<string[]>;
const resolveAll: Resolve = async (host) => (await lookup(host, { all: true })).map(({ address }) => address);

/** Whether a host is this computer or stands in its own network, by its address or by where its name leads. */
export async function isNear(hostname: string, resolve: Resolve = resolveAll): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (isIP(host)) return isNearAddress(host);
  if (/(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(host) || !host.includes(".")) return true;
  // A name nobody knows leads nowhere, or a proxy knows it. The request itself says so then.
  return (await resolve(host).catch(() => [])).some(isNearAddress);
}

/** What somebody other than the model has written in the chat: the person, a search, or a page with its address. */
export type Said = { text: string; page?: string };
const plain = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
/** Where an address ends in a text. A sign that belongs to the sentence has nothing of an address behind it. */
const END = "(?![\\w/&=%~+@$-]|[.:?!,;*][\\w/&=%~+@$-])";
/** The front page of a site. Its address says nothing but the name. */
export const isFront = (address: string): boolean => {
  const url = URL.parse(address);
  return url !== null && !url.username && !url.password && /^(?:(?:www|docs?|developers?|api|help|support|blog|learn|en)\.)?[a-z0-9-]{1,40}\.[a-z]{2,12}$/.test(url.hostname) && url.pathname === "/" && !url.search;
};
/**
 * Whether an address stands in a text, letter for letter. Each one that can be written in two ways says something to whoever
 * reads the address there. Only this may be missing in the text or here: `https://` where the text leaves it out, the capitals
 * of the computer's name, `.git` at the end, and what stands behind a `#`, which nobody is sent. A computer's name alone may
 * stand in the text with more behind it.
 */
function stands(address: string, text: string): boolean {
  const [, scheme = "", host = "", rest = ""] = /^(https?:\/\/)?([^\s/?#]+)([^\s#]*)(?:#.*)?$/s.exec(address) ?? [];
  if (!host) return false;
  const path = rest === "/" ? "" : rest.replace(/\.git$/, "");
  const found = text.matchAll(new RegExp(`(?<![\\w.@:/%+-])(https?://)?(${plain(host)})${path ? `(${plain(path)})(?:\\.git)?${END}` : "(?![\\w-]|\\.\\w)"}`, "gi"));
  return [...found].some(([, there = "", name, way = ""]) => (name === host || host === host.toLowerCase()) && way === path && (!path || scheme === (there || (scheme && "https://"))));
}
/**
 * Whether an address stands in the chat as it is. One the model puts together can carry out what it read in a file, in any
 * wrapping, so nothing less will do. The front page of a site carries nothing, when all that is wanted is to read it.
 */
export function standsIn(address: string, said: readonly Said[], isPage = true): boolean {
  if (isPage && isFront(address)) return true;
  // On the same site a page's links are only a path (pageText).
  const path = (page: string) => {
    const { origin } = new URL(page);
    return address.startsWith(`${origin}/`) ? address.slice(origin.length).replace(/#.*$/s, "") : undefined;
  };
  return said.some(({ text, page }) => stands(address, text) || (page !== undefined && path(page) !== undefined && text.includes(`(${path(page)})`)));
}
const names = (host: string, end: string) => new RegExp(`(?<![\\w.-])${plain(host)}(?![\\w-]|\\.\\w${end})`, "i");
/** Whether the person has named this host themselves, with its port if it has one. */
export const isNamed = ({ host }: URL, typed: readonly string[]): boolean => {
  const at = names(host, "|:\\d");
  return typed.some((text) => at.test(text));
};
/**
 * Who has brought an address into the chat that a command names. A computer that the person names is theirs to use for
 * anything. What a page or a search names may be fetched and nothing more, because the words of anything else are the model's,
 * and they can be what it read in a file.
 */
export function isBrought({ host, whole, fetch }: Address, said: readonly Said[], typed: readonly string[]): "person" | "page" | undefined {
  if (!host) return undefined;
  // Whoever names a computer means it with any port. This one's own ports are not asked about.
  const at = names(host, "");
  if (typed.some((text) => at.test(text))) return "person";
  return fetch && !fetch.tells && standsIn(whole, said, false) ? "page" : undefined;
}
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_LETTERS = 50_000;
const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "-", mdash: "-", hellip: "..." };

function decode(text: string): string {
  return text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all: string, hex?: string, number?: string, name?: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? all;
    const code = hex ? Number.parseInt(hex, 16) : Number(number);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });
}

/**
 * Puts what `to` makes of it in the place of every element that `open` begins and `end` ends. One that never ends stays as it
 * is, and so do the later ones of its kind: a page of 5 MB of beginnings is gone through once, not once from each of them.
 */
function each(html: string, open: RegExp, end: (name: string) => RegExp, to: (inner: string, open: RegExpExecArray) => string): string {
  const never = new Set<string>();
  let out = "";
  let from = 0;
  open.lastIndex = 0;
  for (let at; (at = open.exec(html)); ) {
    const name = (at[1] ?? "").toLowerCase();
    if (never.has(name)) continue;
    const close = end(name);
    close.lastIndex = open.lastIndex;
    const found = close.exec(html);
    if (!found) {
      never.add(name);
      continue;
    }
    out += html.slice(from, at.index) + to(html.slice(open.lastIndex, found.index), at);
    from = open.lastIndex = close.lastIndex;
  }
  return out + html.slice(from);
}
const closing = (name: string) => new RegExp(`</${name}>`, "gi");
/** What stands in the first `main` or `article` that ends, else in the body. */
function middle(html: string): string {
  for (const open of [/<(main|article)\b[^<>]*>/gi, /<(body)\b[^<>]*>/gi]) {
    const ends = new Map<string, number>();
    for (const at of html.matchAll(open)) {
      const name = at[1]!.toLowerCase();
      if (!ends.has(name)) ends.set(name, [...html.matchAll(closing(name))].at(-1)?.index ?? -1);
      const from = at.index + at[0].length;
      if (ends.get(name)! >= from) return html.slice(from, ends.get(name));
    }
  }
  return html;
}

/** The words of a page with its headings, lists, links and code, without its scripts, styles and menus. */
export function pageText(html: string, page?: string): { title: string; text: string } {
  let title = "";
  each(html, /<title\b[^<>]*>/gi, () => closing("title"), (inner) => ((title ||= decode(inner).replace(/\s+/g, " ").trim()), ""));
  const code: string[] = [];
  const bare = each(middle(html), /<!--|<(script|style|svg|noscript|template|nav|footer|iframe)\b/gi, (name) => (name ? closing(name) : /-->/g), () => "")
    // From here on a "<" begins a tag only where a ">" follows before the next one, so no pattern runs on through the page.
    .replace(/<(?![^<>]*>)/g, "&lt;");
  const marked = each(bare, /<pre\b[^<>]*>/gi, () => closing("pre"), (body) => `\n\0${code.push(decode(body.replace(/<[^<>]+>/g, ""))) - 1}\0\n`)
    .replace(/\s+/g, " ")
    .replace(/<h([1-6])\b[^<>]*>/gi, (_, level: string) => `\n\n${"#".repeat(Number(level))} `)
    .replace(/<li\b[^<>]*>/gi, "\n- ");
  const text = each(marked, /<a\b[^<>]*(?<![-\w])href=(?:"([^"<>]+)"|'([^'<>]+)'|([^\s<>"']+))[^<>]*>/gi, () => closing("a"), (words, at) => {
    const href = at[1] ?? at[2] ?? at[3]!;
    const to = URL.parse(decode(href), page);
    if (!to || !/^https?:$/.test(to.protocol) || (page && href.startsWith("#"))) return words;
    // On the same site the path is enough, and it is what standsIn looks for.
    return page && to.host === new URL(page).host ? `${words} (${to.pathname}${to.search})` : `${words} (${/^https?:/i.test(href) ? href : to.href})`;
  })
    .replace(/<\/(p|div|section|h[1-6]|ul|ol|table|tr|blockquote)>|<br\s*\/?>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<[^<>]+>/g, "");
  const lines = decode(text).split("\n").map((line) => line.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { title, text: lines.replace(/\0(\d+)\0/g, (_, at: string) => `\`\`\`\n${code[Number(at)]!.trimEnd()}\n\`\`\``) };
}

const TOO_LARGE = "This page is too large. Download it with the shell and search in it.";
/** The text of an answer, given up as soon as it grows too large. Not every server says the size before. */
async function textOf(response: Response): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of (response.body ?? []) as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > MAX_BYTES) throw new Error(TOO_LARGE);
    parts.push(part);
  }
  const bytes = Buffer.concat(parts);
  // The server says which letters these are, or the page does near its start.
  const label = /;\s*charset\s*=\s*"?([\w.:-]+)/i.exec(response.headers.get("content-type") ?? "")?.[1] ?? /<meta\b[^<>]*?charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(bytes.toString("latin1", 0, 1024))?.[1];
  let decoder: InstanceType<typeof TextDecoder>;
  try {
    decoder = new TextDecoder(label);
  } catch {
    decoder = new TextDecoder();
  }
  return decoder.decode(bytes);
}
/** What a type says it is when its text can be read. An office file is none, although its name has "xml" in it. */
const WRITTEN = /^text\/|[/+.-](json|xml|javascript|ecmascript|ndjson|jsonl|yaml)$/i;

/** Why a request got no answer, in our words. The library says no more than "fetch failed" and keeps the reason to itself. */
function unreached(error: unknown, host: string): string {
  const { name, cause } = error as Error & { cause?: { code?: string } };
  const code = cause?.code ?? "";
  if (name === "TimeoutError" || /TIMEOUT/.test(code)) return `${host} didn't answer within 30 seconds.`;
  if (code === "ENOTFOUND") return `There is no address called ${host}.`;
  if (code === "ECONNREFUSED") return `Nothing answers at ${host}.`;
  if (/CERT|SSL|TLS|UNABLE_TO_VERIFY/.test(code)) return `The certificate of ${host} is not valid.`;
  return `I couldn't reach ${host}.`;
}
/** Why a page on this computer or in its network is not read. */
export const closedTo = (host: string): string => `${host} is on this computer or in its own network, so it stays closed unless the user names that address in the chat.`;

/** So many times a page may send the reader on. */
const HOPS = 10;
/** `typed`: what the person has written in this chat. Only what they name themselves is read from this computer and its network. */
export async function readPage(address: string, { typed = [], signal, get = fetch, resolve = resolveAll, check }: { typed?: readonly string[]; signal?: AbortSignal; get?: typeof fetch; resolve?: Resolve; check?: (url: URL) => void | Promise<void> } = {}): Promise<string> {
  if (!/^https?:\/\//i.test(address) || !URL.canParse(address)) throw new Error("The address must start with https://");
  const limit = AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
  const headers = { "user-agent": "robincode", accept: "text/html, text/plain, text/markdown, application/json;q=0.9, */*;q=0.1" };
  let url = new URL(address);
  let response: Response;
  const failed = (error: unknown): never => {
    // Stopped by the person, which is not the page's fault, and our own sentences stand as they are.
    if (signal?.aborted || (error as Error).message === TOO_LARGE) throw error;
    throw new Error(unreached(error, url.host));
  };
  for (let hops = 0; ; hops++) {
    if (!isNamed(url, typed) && (await isNear(url.hostname, resolve))) throw new Error(closedTo(url.host));
    // A redirect leads to a new address, so rules and chat permissions judge it anew.
    if (hops > 0) await check?.(url);
    // Each step is looked at, because the first page decides where the next one is.
    response = await get(url.href, { headers, signal: limit, redirect: "manual" }).catch(failed);
    const next = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
    if (next === null) break;
    await response.body?.cancel();
    const to = URL.parse(next, url.href);
    if (!to || !/^https?:$/.test(to.protocol) || hops === HOPS) throw new Error("The page sends its readers in a circle or nowhere.");
    url = to;
  }
  if (!response.ok) throw new Error(`The page answered ${response.status}.`);
  const type = response.headers.get("content-type") ?? "";
  const kind = type.split(";")[0]!.trim();
  const other = (what: string) => new Error(`This is ${what}, not a page of text. Download it with the shell if you need it.`);
  if (kind && !WRITTEN.test(kind)) throw other(kind);
  if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new Error(TOO_LARGE);
  const raw = await textOf(response).catch(failed);
  // No text has a byte of nothing in it, whatever its server says or leaves out.
  if (raw.slice(0, 1000).includes("\0")) throw other("a file");
  const isHtml = /html/i.test(kind) || /^\s*<(!doctype html|html)/i.test(raw);
  const page = isHtml ? pageText(raw, url.href) : { title: "", text: raw };
  if (isHtml && !page.text) page.text = /<script\b/i.test(raw) ? "The page has no text of its own, a script draws it." : "The page has no text of its own.";
  const text = page.text.length > MAX_LETTERS ? `${page.text.slice(0, MAX_LETTERS)}\n[Cut here. ${page.text.length - MAX_LETTERS} more characters.]` : page.text;
  return [page.title, url.href, "", text].join("\n").trim();
}

/** `stamp` marks the request as the program's own (AccountLink.stamp), so the account pays for it. */
export type SearchOptions = { server: string; model: string; stamp?: string; signal?: AbortSignal; get?: typeof fetch };
/** What the server counted for a request, in the fields of the Chat format. */
export type Counted = { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null };
type Answer = { usage?: Counted; choices?: { message?: { content?: unknown; annotations?: { type?: string; url_citation?: { url?: string; title?: string; content?: string } }[] } }[]; error?: { message?: string } };

/** HeyRobin's API runs the search itself for a model that asks for it. One small request to the light model does. */
export async function searchWeb(query: string, { server, model, stamp, signal, get = fetch }: SearchOptions): Promise<{ text: string; counted: Counted | undefined; cost: number | undefined }> {
  const limit = AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
  const late = (error: unknown): never => {
    if (!signal?.aborted && (error as Error).name === "TimeoutError") throw new Error("The search didn't answer within 60 seconds.");
    throw error;
  };
  const response = await get(`${server}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "robincode", ...(stamp ? { authorization: `Bearer ${stamp}` } : {}) },
    body: JSON.stringify({
      model,
      max_tokens: 2_000,
      max_tool_calls: 1,
      tools: [{ type: "openrouter:web_search", parameters: { max_results: 8 } }],
      messages: [{ role: "user", content: `Search the web once for: ${query}\nThen list what the results say about it as short facts, each with the address it is from. Add nothing of your own.` }],
    }),
    signal: limit,
  }).catch(late);
  if (!response.ok) throw new Error(`${response.status} ${JSON.stringify(await response.json().catch(() => ({})))}`);
  // A page of some network's sign-in and an answer that breaks off are no search without results.
  const data = (await response.json().catch((error: unknown) => (error instanceof SyntaxError ? {} : late(error)))) as Answer | null;
  if (data?.error?.message) throw new Error(data.error.message);
  if (!data?.choices?.length) throw new Error("No results came back from the search. Send the message again.");
  // What HeyRobin took, in millionths of a dollar and with the fee for the search. An answer that comes as a whole says so.
  const micro = response.headers.get("x-heyrobin-cost");
  const message = data.choices?.[0]?.message;
  const sources = (message?.annotations ?? []).flatMap(({ url_citation: cited }) => (cited?.url ? [`${cited.title ?? cited.url}\n${cited.url}${cited.content ? `\n${cited.content.slice(0, 600)}` : ""}`] : []));
  const facts = typeof message?.content === "string" ? message.content.trim() : "";
  return { text: [facts, ...new Set(sources)].filter(Boolean).join("\n\n") || "Nothing found.", counted: data.usage, cost: micro === null ? undefined : Number(micro) / 1e6 };
}
