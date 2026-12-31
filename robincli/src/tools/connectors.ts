/**
 * MCP servers that `robin mcp add <name>` knows by name, so nobody has to look up an address. The addresses are the
 * website's own (web/src/lib/connector-presets.ts; test/connectors.test.ts compares them, and fails when the website has
 * one that is missing here). On 2026-12-29 each address in GROUPS answered without a sign-in, or took a new program's
 * registration. `open`: no sign-in at all. `key` names the variable for one that wants a key. `cimd`: it takes a client ID metadata document only.
 * WEB_ONLY says why the others can't be used from here.
 */
export type Connector = { about: string; url: string; key?: { name: string; from: string }; cimd?: true; open?: true };

const GROUPS: Readonly<Record<string, Readonly<Record<string, Connector>>>> = {
  "Docs and search": {
    context7: { about: "Current library docs", url: "https://mcp.context7.com/mcp", open: true },
    deepwiki: { about: "Explains any public GitHub repo", url: "https://mcp.deepwiki.com/mcp", open: true },
    "cloudflare-docs": { about: "Cloudflare's developer docs", url: "https://docs.mcp.cloudflare.com/mcp", open: true },
    huggingface: { about: "Models, datasets and papers", url: "https://huggingface.co/mcp", open: true },
    exa: { about: "Web and code search", url: "https://mcp.exa.ai/mcp", open: true },
    tavily: { about: "Web search and pages", url: "https://mcp.tavily.com/mcp/" },
    perplexity: { about: "Web research with sources, billed to your key", url: "https://api.perplexity.ai/mcp", key: { name: "PERPLEXITY_API_KEY", from: "https://www.perplexity.ai/account/api/keys" } },
    firecrawl: { about: "Reads and crawls whole sites", url: "https://mcp.firecrawl.dev/v2/mcp", key: { name: "FIRECRAWL_API_KEY", from: "https://www.firecrawl.dev/app/api-keys" } },
    apify: { about: "Scrapers and their data, runs are billed", url: "https://mcp.apify.com" },
  },
  "Code and errors": {
    github: { about: "Code, issues and pull requests", url: "https://api.githubcopilot.com/mcp/", key: { name: "GITHUB_TOKEN", from: "https://github.com/settings/personal-access-tokens" } },
    gitlab: { about: "Issues and merge requests, GitLab.com only", url: "https://gitlab.com/api/v4/mcp" },
    sentry: { about: "Errors, issues and releases", url: "https://mcp.sentry.dev/mcp" },
    jam: { about: "Bug reports with their logs", url: "https://mcp.jam.dev/mcp" },
    postman: { about: "Collections and specs, US region only", url: "https://mcp.postman.com/minimal" },
  },
  "Databases": {
    supabase: { about: "SQL and logs", url: "https://mcp.supabase.com/mcp" },
    neon: { about: "Branches and SQL", url: "https://mcp.neon.tech/mcp" },
    prisma: { about: "Databases and backups", url: "https://mcp.prisma.io/mcp" },
    planetscale: { about: "Queries, and which are slow", url: "https://mcp.pscale.dev/mcp/planetscale" },
    turso: { about: "Databases and SQL", url: "https://mcp.turso.ai/mcp" },
  },
  "Hosting": {
    vercel: { about: "Deployments and their logs", url: "https://mcp.vercel.com" },
    netlify: { about: "Sites, deploys and variables", url: "https://mcp.netlify.com/mcp" },
    cloudflare: { about: "Your account, through its API", url: "https://mcp.cloudflare.com/mcp" },
    railway: { about: "Services and deploys", url: "https://mcp.railway.com" },
    render: { about: "Services, deploys and logs", url: "https://mcp.render.com/mcp", key: { name: "RENDER_API_KEY", from: "https://dashboard.render.com/u/settings#api-keys" } },
  },
  "Work": {
    linear: { about: "Issues", url: "https://mcp.linear.app/mcp" },
    atlassian: { about: "Jira issues and Confluence pages", url: "https://mcp.atlassian.com/v2/mcp" },
    notion: { about: "Pages", url: "https://mcp.notion.com/mcp" },
    clickup: { about: "Tasks, docs and time entries", url: "https://mcp.clickup.com/mcp" },
    monday: { about: "Boards, items and docs", url: "https://mcp.monday.com/mcp", key: { name: "MONDAY_API_TOKEN", from: "https://developer.monday.com/api-reference/docs/authentication" } },
    todoist: { about: "Tasks and projects", url: "https://ai.todoist.net/mcp" },
    airtable: { about: "Bases, tables and records", url: "https://mcp.airtable.com/mcp" },
    intercom: { about: "Conversations and articles, US workspaces only", url: "https://mcp.intercom.com/mcp", key: { name: "INTERCOM_ACCESS_TOKEN", from: "https://developers.intercom.com/docs/build-an-integration/learn-more/authentication" } },
    zapier: { about: "Actions in thousands of apps", url: "https://mcp.zapier.com/api/v1/connect" },
  },
  "Sites and media": {
    webflow: { about: "Pages and CMS items", url: "https://mcp.webflow.com/mcp" },
    wix: { about: "Sites, stores and content", url: "https://mcp.wix.com/mcp" },
    elevenlabs: { about: "Speech, voices and voice agents", url: "https://api.elevenlabs.io/v1/mcp", cimd: true },
  },
  "Data and payments": {
    posthog: { about: "Analytics, flags and errors", url: "https://mcp.posthog.com/mcp" },
    datadog: { about: "Logs, metrics and traces, US1 site only", url: "https://mcp.datadoghq.com/v1/mcp" },
    grafana: { about: "Dashboards and alerts, Grafana Cloud", url: "https://mcp.grafana.com/mcp" },
    stripe: { about: "Customers, payments and invoices", url: "https://mcp.stripe.com" },
    paypal: { about: "Invoices and orders", url: "https://mcp.paypal.com/mcp" },
  },
};

const LISTED = "It lets in only apps on its own list";
export const WEB_ONLY: Readonly<Record<string, string>> = {
  figma: LISTED,
  canva: LISTED,
  asana: LISTED,
  hubspot: LISTED,
  paybox: "It asks for each payment in a window that a terminal can't show",
  robinhood: "It trades real money, and the limits for that are on the website",
};

export const CONNECTORS: Readonly<Record<string, Connector>> = Object.assign({}, ...Object.values(GROUPS));

export const connector = (name: string): Connector | undefined => (Object.hasOwn(CONNECTORS, name) ? CONNECTORS[name] : undefined);

/** The name when `mcp add` got a name alone, apart from where to save it. Anything more is the person's own server. */
export function nameAlone(args: readonly string[]): string | undefined {
  const words = args.filter((arg) => arg !== "-l" && arg !== "--local");
  return words.length === 1 && !words[0]!.startsWith("-") ? words[0] : undefined;
}

/** What Pi's `mcp add` needs besides the name. The key itself is never written down, only the variable it is in. */
export const addressArgs = ({ url, key, cimd }: Connector): string[] =>
  ["--url", url, ...(key ? ["--bearer-token-env-var", key.name] : []), ...(cimd ? ["--oauth-client-registration", "cimd"] : [])];

/** The list for a terminal of `width` columns. */
export function connectorLines(called: string, width = Infinity): string[] {
  const longest = Math.max(...Object.keys(CONNECTORS).map((name) => name.length));
  const lines = Object.entries(GROUPS).flatMap(([group, all]) => [group, ...Object.entries(all).map(([name, { about, key }]) => {
    const row = `  ${name.padEnd(longest)}   ${about}${key ? `. Needs ${key.name}` : ""}`;
    return row.length > width ? `  ${name}` : row;
  }), ""]);
  return [...lines, "Only on heyrobin.si", `  ${Object.keys(WEB_ONLY).join(", ")}`, "", `Add one with ${called} mcp add <name>.`, `For any other, ${called} mcp add <name> --url <address>.`];
}
