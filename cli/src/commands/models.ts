/**
 * The models. Signed in: what the chat offers (the agent route takes these ids). Otherwise, and with --private: the
 * public API's list, where Private variants end in :incognito.
 */
import { readCatalog } from "../account.ts";
import type { Args } from "../args.ts";
import { getJson, type Ctx } from "../http.ts";
import { clean } from "../io.ts";
import { EXIT } from "../output.ts";

type Row = { id: string; name: string; input: number | null; output: number | null; context: number | null; tools: boolean | null; vision: boolean | null };
type ApiModel = { id?: unknown; display_name?: unknown; context_length?: unknown; pricing?: { prompt?: unknown; completion?: unknown }; supported_parameters?: unknown };

const perMillion = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n * 1e6 : null;
};

function fromApi(row: ApiModel): Row | null {
  if (typeof row.id !== "string") return null;
  const params = Array.isArray(row.supported_parameters) ? row.supported_parameters : [];
  return {
    id: row.id,
    name: typeof row.display_name === "string" ? row.display_name : row.id,
    input: perMillion(row.pricing?.prompt),
    output: perMillion(row.pricing?.completion),
    context: typeof row.context_length === "number" ? row.context_length : null,
    tools: params.length ? params.includes("tools") : null,
    vision: null,
  };
}

const price = (value: number | null) => (value === null ? "-" : `$${value < 1 ? value.toFixed(3) : value.toFixed(2)}`);

export async function modelsCommand(ctx: Ctx, args: Args): Promise<number> {
  let rows: Row[];
  let source: string;
  if (!args.private && ctx.session) {
    const catalog = await readCatalog(ctx, true);
    rows = catalog.open.map((model) => ({ id: model.id, name: model.name, input: model.input, output: model.output, context: model.context, tools: model.tools, vision: model.vision }));
    rows.unshift({ id: "auto", name: "Auto: picks a model for each turn", input: null, output: null, context: null, tools: true, vision: true });
    source = "chat";
  } else if (args.private && ctx.session) {
    const catalog = await readCatalog(ctx, true);
    rows = catalog.private.filter((model) => model.provider === "phala" || model.provider === "near")
      .map((model) => ({ id: model.id, name: model.name, input: model.input, output: model.output, context: model.context, tools: false, vision: false }));
    source = "sealed";
  } else {
    const raw = await getJson<{ data?: ApiModel[] }>(ctx, "none", "/v1/models?limit=1000");
    rows = (raw.data ?? []).map(fromApi).filter((row): row is Row => row !== null);
    rows = rows.filter((row) => (args.private ? row.id.endsWith(":incognito") : !row.id.endsWith(":incognito")));
    source = args.private ? "private-route" : "api";
  }
  if (args.output === "json") {
    ctx.io.stdout.write(`${JSON.stringify({ v: 1, source, models: rows }, null, 2)}\n`);
    return EXIT.ok;
  }
  if (source === "sealed") ctx.io.stderr.write("Sealed Private models: each answer is checked on this machine. Use one with --private -m <id>.\n");
  else if (args.private) ctx.io.stderr.write("Private route models: provider-reported. Use one with --private -m <id>.\n");
  const width = Math.min(48, Math.max(10, ...rows.map((row) => row.id.length)));
  for (const row of rows) {
    const flags = [row.tools ? "tools" : "", row.vision ? "vision" : ""].filter(Boolean).join(" ");
    const context = row.context ? `${Math.round(row.context / 1000)}k` : "";
    ctx.io.stdout.write(`${clean(row.id).padEnd(width)}  ${price(row.input).padStart(8)} in  ${price(row.output).padStart(8)} out  ${context.padStart(5)}  ${flags}\n`);
  }
  if (!rows.length) ctx.io.stderr.write("No models listed.\n");
  else ctx.io.stderr.write("Prices are dollars per million tokens.\n");
  return EXIT.ok;
}
