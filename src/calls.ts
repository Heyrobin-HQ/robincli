/**
 * A connector call as people read it: mcp__robinhood__place_equity_order is "Robinhood · place equity order", its
 * arguments are rows ("symbol: AAPL") on the approval and a short gist on the tool line, and a tool whose words say it
 * may move money asks every time.
 */
import { clean } from "./io.ts";

const KNOWN_LABELS: Record<string, string> = { github: "GitHub", paybox: "PayBox", deepwiki: "DeepWiki", context7: "Context7", hubspot: "HubSpot" };
/**
 * Words in a local MCP tool's name that say it may move money or change an order (a wallet's send or swap, a broker's
 * place or cancel). No server policy covers a local server, so these ask every time, with no "always" and no
 * --allow-tool: a few false alarms (a chat app's send) cost a question, a missed one could cost money.
 */
const MONEY_WORDS = /(?:^|[_-])(?:place|cancel|buy|sell|swap|transfer|send|pay|payment|withdraw|deposit|trade|bridge|stake|unstake|mint|burn|sign|approve|order|x402)(?:[_-]|$)/i;

/** An app's name as people write it: robinhood → Robinhood, github → GitHub. */
export function appLabel(name: string): string {
  const known = KNOWN_LABELS[name.toLowerCase()];
  return known ?? `${name.slice(0, 1).toUpperCase()}${name.slice(1)}`;
}

/** A connector call's function name (mcp__<app>__<tool>) as words: { app: "Robinhood", tool: "place equity order" }. */
export function connectorCall(name: string): { app: string; tool: string; raw: string } | null {
  const match = /^mcp__(.+?)__(.+)$/.exec(name);
  if (!match) return null;
  return { app: appLabel(match[1]!), tool: match[2]!.replace(/_/g, " ").trim(), raw: match[2]! };
}

/** Whether a local tool's name says it may move money or change an order. */
export function movesMoney(tool: string): boolean {
  return MONEY_WORDS.test(tool);
}

/** A call's arguments as "label: value" rows, for an approval: the order's symbol, side, amount and so on. */
export function argumentRows(raw: string, max = 10): { label: string; value: string }[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw.trim() ? [{ label: "input", value: clean(raw).replace(/\s+/g, " ").slice(0, 300) }] : [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  return Object.entries(parsed as Record<string, unknown>).flatMap(([key, value]) => {
    if (value === null || value === undefined || value === "") return [];
    const shown = typeof value === "object" ? JSON.stringify(value) : String(value);
    return [{ label: clean(key).replace(/_/g, " ").slice(0, 40), value: clean(shown).replace(/\s+/g, " ").slice(0, 200) }];
  }).slice(0, max);
}

/** A call's simple arguments in a row, for its tool line: AAPL · buy · 1 · market. */
export function argumentGist(raw: unknown, max = 80): string {
  const args = typeof raw === "string" ? (() => {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  })() : raw;
  if (!args || typeof args !== "object") return "";
  const values = Object.values(args as Record<string, unknown>).filter((value) => typeof value === "string" || typeof value === "number" || typeof value === "boolean").slice(0, 4).map((value) => clean(String(value)).replace(/\s+/g, " "));
  const text = values.join(" · ");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
