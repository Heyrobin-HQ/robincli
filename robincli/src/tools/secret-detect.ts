/**
 * What counts as a key, in one place: the message box, Agentic Work's server and RobinCLI read it from here, so it uses
 * nothing of Node, the server or the browser. It also names and masks secrets, and scrubs them from errors (W115, W181).
 *
 * The provider patterns are adapted from the gitleaks default rules, v8.30.1, MIT, Copyright (c) 2019 Zachary Rice.
 * See /licenses/gitleaks.txt.
 */

export const WORK_SECRET_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const MASKED_SECRET_BULLETS = "••••••••";
export const REDACTED_SECRET_LABEL = "[redacted]";

export type DetectedSecretSource = "env_assignment" | "provider_token";

export type DetectedSecret = {
  readonly name: string;
  readonly value: string;
  readonly provider: string | null;
  readonly source: DetectedSecretSource;
};

export type SecretDetectionResult = {
  readonly secrets: DetectedSecret[];
  readonly maskedText: string;
  readonly hasSecrets: boolean;
  /** Every value that was left out, in the order of `mark`. A name that is set twice keeps its last value above, both here. */
  readonly values: readonly string[];
  /** Where each of them was found, from the first to the last. */
  readonly spans: readonly MaskSpan[];
};

type ProviderPattern = {
  readonly provider: string;
  readonly defaultName: string;
  readonly pattern: RegExp;
  /** Words that hold this must also look drawn by chance: "sk-loading-skeleton-container" is a class, not a key. */
  readonly random?: true;
};

const P = (provider: string, defaultName: string, pattern: RegExp, random?: true): ProviderPattern => ({ provider, defaultName, pattern, random });

/** One that names its maker by how it begins. The first that matches wins, so the longer beginning stands first. */
const PROVIDER_PATTERNS: readonly ProviderPattern[] = [
  P("private key", "PRIVATE_KEY", /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----(?:(?:(?!-----BEGIN)[\s\S]){40,8000}?-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----|(?:\s*[A-Za-z0-9+/=]{40,}){1,200})/g),
  P("anthropic", "ANTHROPIC_API_KEY", /\bsk-ant-[A-Za-z0-9_-]{20,}/g, true),
  P("openrouter", "OPENROUTER_API_KEY", /\bsk-or-v1-[A-Za-z0-9]{20,}\b/g),
  P("openai", "OPENAI_API_KEY", /\bsk-(?:proj-|svcacct-|admin-|live-|test-)?[A-Za-z0-9_-]{20,}/g, true),
  P("stripe", "STRIPE_SECRET_KEY", /\b(?:sk|rk)_(?:live|test|prod)_[A-Za-z0-9]{16,}\b/g),
  P("stripe", "STRIPE_PUBLISHABLE_KEY", /\bpk_(?:live|test)_[A-Za-z0-9]{16,}\b/g),
  P("stripe", "STRIPE_WEBHOOK_SECRET", /\bwhsec_[A-Za-z0-9_-]{16,}/g, true),
  P("github", "GITHUB_TOKEN", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, true),
  P("gitlab", "GITLAB_TOKEN", /\bgl(?:pat|dt|ft|rt|soat|ptt|agent|cbt|oas|imt|ffct)-[A-Za-z0-9_-]{20,}(?:\.[0-9a-z]{9})?/g),
  P("gitlab", "GITLAB_RUNNER_TOKEN", /\bGR1348941[\w-]{20}/g),
  P("aws", "AWS_ACCESS_KEY_ID", /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g),
  P("aws", "AWS_BEARER_TOKEN_BEDROCK", /\bABSK[A-Za-z0-9+/]{109,269}={0,2}/g),
  P("google", "GOOGLE_API_KEY", /\bAIza[0-9A-Za-z_-]{35}/g),
  P("google", "GOOGLE_ACCESS_TOKEN", /\bya29\.[A-Za-z0-9_-]{30,}/g),
  P("google", "GOOGLE_CLIENT_SECRET", /\bGOCSPX-[A-Za-z0-9_-]{28}/g),
  P("azure", "AZURE_CLIENT_SECRET", /(?<![\w~.-])[a-zA-Z0-9_~.]{3}\dQ~[a-zA-Z0-9_~.-]{31,34}(?![\w~-])/g),
  P("slack", "SLACK_TOKEN", /\bxox[abeoprs]-[0-9A-Za-z-]{10,}|\bxoxe\.xox[bp]-\d-[A-Za-z0-9]{100,}|\bxapp-\d-[A-Za-z0-9]+-\d+-[a-z0-9]+/g),
  P("slack", "SLACK_WEBHOOK_URL", /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9+/]{40,60}/g),
  P("discord", "DISCORD_WEBHOOK_URL", /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/\d{17,20}\/[\w-]{60,}/g),
  P("teams", "TEAMS_WEBHOOK_URL", /https:\/\/[a-z0-9]+\.webhook\.office\.com\/webhookb2\/[\w@/-]{60,}/g),
  P("telegram", "TELEGRAM_BOT_TOKEN", /\b\d{8,12}:AA[\w-]{33}(?![\w-])/g),
  P("resend", "RESEND_API_KEY", /\bre_[A-Za-z0-9_]{20,}/g, true),
  P("sendgrid", "SENDGRID_API_KEY", /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g),
  P("brevo", "BREVO_API_KEY", /\bxkeysib-[a-f0-9]{64}-[A-Za-z0-9]{16}\b/g),
  P("groq", "GROQ_API_KEY", /\bgsk_[A-Za-z0-9]{20,}\b/g, true),
  P("xai", "XAI_API_KEY", /\bxai-[A-Za-z0-9]{60,}\b/g),
  P("perplexity", "PERPLEXITY_API_KEY", /\bpplx-[A-Za-z0-9]{40,}\b/g),
  P("huggingface", "HUGGINGFACE_TOKEN", /\b(?:hf_|api_org_)[A-Za-z0-9]{20,}\b/g, true),
  P("replicate", "REPLICATE_API_TOKEN", /\br8_[A-Za-z0-9]{37}\b/g),
  P("supabase", "SUPABASE_ACCESS_TOKEN", /\bsbp_[A-Za-z0-9]{20,}\b|\bsb_secret_[A-Za-z0-9_-]{20,}/g, true),
  P("notion", "NOTION_TOKEN", /\bntn_[0-9]{11}[A-Za-z0-9]{35}\b/g),
  P("linear", "LINEAR_API_KEY", /\blin_(?:api|oauth)_[A-Za-z0-9]{40,}\b/g),
  P("figma", "FIGMA_TOKEN", /\bfig[doru]_[A-Za-z0-9_-]{36,}/g, true),
  P("shopify", "SHOPIFY_ACCESS_TOKEN", /\bshp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}\b/g),
  P("square", "SQUARE_ACCESS_TOKEN", /\b(?:EAAA|sq0atp-|sq0csp-)[\w-]{22,60}/g, true),
  P("shippo", "SHIPPO_API_TOKEN", /\bshippo_(?:live|test)_[a-fA-F0-9]{40}\b/g),
  P("duffel", "DUFFEL_API_TOKEN", /\bduffel_(?:test|live)_[A-Za-z0-9_=-]{43}/g),
  P("easypost", "EASYPOST_API_KEY", /\bEZ[AT]K[A-Za-z0-9]{54}\b/g),
  P("flutterwave", "FLUTTERWAVE_SECRET_KEY", /\bFLWSECK(?:_TEST)?-[A-Za-z0-9]{32}-X\b/g),
  P("facebook", "FACEBOOK_ACCESS_TOKEN", /\bEAA[A-Z][A-Za-z0-9]{100,}\b/g),
  P("npm", "NPM_TOKEN", /\bnpm_[A-Za-z0-9]{36}\b/g),
  P("pypi", "PYPI_TOKEN", /\bpypi-AgE[\w-]{50,1000}/g),
  P("rubygems", "RUBYGEMS_API_KEY", /\brubygems_[a-f0-9]{48}\b/g),
  P("clojars", "CLOJARS_TOKEN", /\bCLOJARS_[A-Za-z0-9]{60}\b/g),
  P("digitalocean", "DIGITALOCEAN_TOKEN", /\bdo[opr]_v1_[a-f0-9]{64}\b/g),
  P("fly", "FLY_API_TOKEN", /\bfo1_[\w-]{43}|\bfm(?:1[ar]|2)_[A-Za-z0-9+/]{100,}={0,3}/g),
  P("heroku", "HEROKU_API_KEY", /\bHRKU-AA[0-9A-Za-z_-]{58}/g),
  P("cloudflare", "CLOUDFLARE_ORIGIN_CA_KEY", /\bv1\.0-[a-f0-9]{24}-[a-f0-9]{146}\b/g),
  P("alibaba", "ALIBABA_ACCESS_KEY_ID", /\bLTAI[A-Za-z0-9]{20}\b/g, true),
  P("databricks", "DATABRICKS_TOKEN", /\bdapi[a-f0-9]{32}(?:-\d)?\b/g),
  P("clickhouse", "CLICKHOUSE_API_SECRET", /\b4b1d[A-Za-z0-9]{38}\b/g),
  P("planetscale", "PLANETSCALE_TOKEN", /\bpscale_(?:tkn|oauth|pw)_[\w=.-]{32,64}/g),
  P("pulumi", "PULUMI_ACCESS_TOKEN", /\bpul-[a-f0-9]{40}\b/g),
  P("doppler", "DOPPLER_TOKEN", /\bdp\.(?:pt|st|ct|sa|scim|audit)\.[A-Za-z0-9._-]{40,}/g),
  P("vault", "VAULT_TOKEN", /\bhv[bs]\.[\w-]{90,300}/g),
  P("terraform", "TF_API_TOKEN", /\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9_=-]{60,70}/g),
  P("grafana", "GRAFANA_TOKEN", /\bglc_[A-Za-z0-9+/]{32,400}={0,3}|\bglsa_[A-Za-z0-9]{32}_[A-Fa-f0-9]{8}\b/g),
  P("dynatrace", "DYNATRACE_API_TOKEN", /\bdt0c01\.[A-Za-z0-9]{24}\.[A-Za-z0-9]{64}\b/g),
  P("sentry", "SENTRY_AUTH_TOKEN", /\bsntryu_[a-f0-9]{64}\b|\bsntrys_eyJ[A-Za-z0-9+/=_]{60,}/g),
  P("postman", "POSTMAN_API_KEY", /\bPMAK-[A-Fa-f0-9]{24}-[A-Fa-f0-9]{34}\b/g),
  P("sourcegraph", "SOURCEGRAPH_TOKEN", /\bsgp_(?:(?:[a-fA-F0-9]{16}|local)_)?[a-fA-F0-9]{40}\b/g),
  P("airtable", "AIRTABLE_TOKEN", /\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}\b/g),
  P("typeform", "TYPEFORM_TOKEN", /\btfp_[A-Za-z0-9_.=-]{59}/g),
  P("maxmind", "MAXMIND_LICENSE_KEY", /\b[A-Za-z0-9]{6}_[A-Za-z0-9]{29}_mmk\b/g),
  P("openshift", "OPENSHIFT_TOKEN", /\bsha256~[\w-]{43}(?![\w-])/g),
  P("artifactory", "ARTIFACTORY_TOKEN", /\bAKCp[A-Za-z0-9]{69}\b|\bcmVmd[A-Za-z0-9]{59}\b/g),
  P("1password", "OP_SERVICE_ACCOUNT_TOKEN", /\bops_eyJ[A-Za-z0-9+/]{250,}={0,3}|\bA3-[A-Z0-9]{6}-(?:[A-Z0-9]{11}|[A-Z0-9]{6}-[A-Z0-9]{5})-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}\b/g),
  P("age", "AGE_SECRET_KEY", /\bAGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}\b/g),
  P("wallet", "WALLET_PRIVATE_KEY", /\b[xyzt]prv[1-9A-HJ-NP-Za-km-z]{100,112}\b/g),
  P("wallet", "WALLET_PRIVATE_KEY", /(?<![\w+/=-])(?:5[HJK][1-9A-HJ-NP-Za-km-z]{49}|[KL][1-9A-HJ-NP-Za-km-z]{51})(?![\w+/=-])/g, true),
  P("jwt", "ACCESS_TOKEN", /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{14,}\.eyJ[A-Za-z0-9_-]{14,}\.[A-Za-z0-9_-]{10,}/g),
];

/** How evenly a value uses its letters, in bits for each one. Words and paths stay under 3.5, drawn keys above. */
function entropy(value: string): number {
  const counts = new Map<string, number>();
  for (const letter of value) counts.set(letter, (counts.get(letter) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) bits -= (count / value.length) * Math.log2(count / value.length);
  return bits;
}

/**
 * "passwordConfirmation2", "documentation", "oauth2AccessToken": words, with a number after them at most, or one between
 * them. Some keys drawn by lot look like this too, 3 of 1,000 with 16 letters, so what follows a number has to be a word one can say.
 */
const WORDS = /^[A-Za-z]?[a-z]*(?:[A-Z][a-z]+)*(?:\d{1,3}(?:[A-Z](?=[a-z]*[aeiou])[a-z]{2,})+)?\d{0,3}$/;
/** An unbroken run of letters and digits that nobody would write by hand, or a long value of every sort of letter. */
const drawnByChance = (value: string) => (value.match(/[A-Za-z0-9]{16,}/g) ?? [])
  .some((run) => !WORDS.test(run) && entropy(run) >= 3 && (/\d/.test(run) || (run.length >= 30 && /[a-z]/.test(run) && /[A-Z]/.test(run) && entropy(run) >= 4)))
  || (value.length >= 40 && (value.match(/\d/g) ?? []).length >= 3 && /[a-z]/.test(value) && /[A-Z]/.test(value) && entropy(value) >= 4.3);

/** The name before the value: what it ends in says that a key follows, whatever stands in front of it. */
const KEY_NAME = String.raw`(?:api[ _-]?key|secret(?:[ _-]?key(?:[ _-]?base)?)?|access[ _-]?key(?:[ _-]?id)?|private[ _-]?key|signing[ _-]?key|encryption[ _-]?key|client[ _-]?key[ _-]?data|(?:access|auth|bearer|refresh|api|bot|deploy|personal)[ _-]?token|token|client[ _-]?secret|password|passwd|passphrase|pass(?<=^[ \t]{0,40}(?:-[ \t]{1,4})?["'\x60]?[\w.-]{0,40}?(?<![a-z])pass)(?![a-z])|credentials?|(?:openai|anthropic|mistral|gemini|groq|deepseek|cohere|together) key)`;
/** A name in capitals that ends like a password, or like a key, as in an .env file. */
const PASSWORD_NAME = /(?:PASSWORD|PASSWD|PWD|PASSPHRASE|(?:^|_|DB|SMTP|MAIL)PASS)(?:_?\d+)?$/;
const ENV_NAME = /(?:KEY|SECRET|TOKEN|CREDENTIALS?|KEY_BASE|_B64|(?:^|_)AUTH)(?:_?\d+)?$/;
/** Names that end the same way and hold nothing secret. */
const NOT_SECRET = /(?:public|publishable|cache|sort|primary|foreign|partition|row|idempotency|page|next|cursor|csrf|xsrf|object|group|query|translation|i18n|max)[_-]?(?:key|token)$/i;
/** What people write where a key goes, "changeme" in an example too, and code that reads one. */
const STAND_IN = /^(?:<.*>|\$.*|%.*%|\{.*|\[.*|x{4,}.*|\*+|\.{3,}|(?:process\.env|os\.environ|import\.meta)\b.*|.*(?:your|example|change[_-]?me|placeholder|replace|dummy|redacted|insert)[_-]?.*)$/i;
/** Words that stand where a password goes in every manual. */
const COMMON = /^(?:pass(?:word)?|passwd|secret|root|admin|postgres|user|test|true|false|null|none|undefined|empty|string|required|optional|hidden|enabled|disabled)$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** In capitals only: a name, "=", a value. */
const ENV_ASSIGNMENT_RE =
  /(^|[\s,;:(])(export[ \t]+)?([A-Z][A-Z0-9_]{1,63})=((?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s"'`,;)]+))/gm;
/** The same where the place itself says that a value follows: a line of a file or an environment, -e, "NAME=value". */
const ENV_LINE_RE =
  /(^[ \t]*(?:\d{1,6}[ \t]+)?(?:[+-][ \t]*)?(?:(?:export|set|ENV)[ \t]+)?|[ \t]-e[ \t]+)([A-Z][A-Z0-9_]{1,63})=("[^"\r\n]+"|'[^'\r\n]+'|[^\s"'`]\S*)/gm;
const ENV_QUOTED_RE = /(["'])([A-Z][A-Z0-9_]{1,63})=((?:(?!\\[nr])[^"'\r\n])+)(?=\1|\\[nr])/g;
/** `apiKey: "…"`, `"client_secret" = '…'`, `Authorization: Bearer …`. */
const NAMED_VALUE_RE = new RegExp(String.raw`(?<name>${KEY_NAME})["'\x60]?[ \t]*(?:=>|:=|=|:)[ \t]*["'\x60]?(?<value>[A-Za-z0-9_.+/=~-]{16,512})(?![A-Za-z0-9_.+/=~(\[-])|\b(?<scheme>Bearer|Basic|(?<=Authorization:[ \t]{0,4})(?:token|apikey|bot))[ \t]+(?<header>[A-Za-z0-9_.+/=~-]{20,})`, "gim");
/** The password in an address, with a name before it or none. It may hold "@": the last one ends it. */
const ADDRESS_RE = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'`{]{0,64}:([^\s/"'`]{6,200})@[\w.-]+/gi;

/** "WRONG_PASSWORD: 1001", "MAX_PASSWORD=1024": the number of an error, or a length. */
const isCount = (name: string, value: string) => /^\d{1,5}$/.test(value) && /(?:^|_)(?:ERR|ERROR|WRONG|INVALID|INCORRECT|BAD|MISSING|EMPTY|WEAK|EXPIRED|MIN|MAX)_/.test(name);
/** A password by the place it stands in: short and without a digit counts, a path or a word of a manual does not. */
const isPlacedPassword = (name: string, value: string) => value.length >= 4 && !isCount(name, value) && !STAND_IN.test(value) && !COMMON.test(value)
  && !/^(?:[A-Za-z]:)?[\\/]|^\.{1,2}[\\/]|^~|\(|:\/\//.test(value) && value.toLowerCase().replace(/[^a-z]/g, "") !== name.toLowerCase().replace(/[^a-z]/g, "");
/** The path of a key's file. Base64 begins with a slash too, but has no such ending and none of these folders. */
const KEY_FILE = /^(?:~|\.{1,2}|[A-Za-z]:)[\\/][\w.@~ \\/()-]*$|^\/(?:app|etc|home|mnt|opt|root|run|srv|tmp|usr|Users|var)\/[\w.@~ /()-]*$|^\/[\w.@/ -]*\.\w{2,5}$/;
const isEnvSecret = (name: string, value: string) => {
  const password = PASSWORD_NAME.test(name);
  if ((!password && !ENV_NAME.test(name)) || NOT_SECRET.test(name) || value.length < 8 || STAND_IN.test(value) || UUID.test(value) || !/\d/.test(value) || tokenAddress(name, value)) return false;
  // The shell's own "PWD=/home/…" is a folder.
  if (/^(?:OLD)?PWD$/.test(name) && /^(?:[A-Za-z]:)?[\\/]/.test(value)) return false;
  if (!password && KEY_FILE.test(value)) return false;
  // Words like "arrow_down2" and a count are no key, and GPG_KEY in Python's images is a public fingerprint.
  return password || !(/^(?:[a-z]+[_-])*[a-z]*\d{0,2}$|^\d+$/.test(value) || (name.endsWith("GPG_KEY") && /^[0-9A-F]{40}$/i.test(value)));
};
/** A wallet's or a contract's address: never a key, whatever stands before it. */
const CHAIN_ADDRESS = /^0x[0-9a-f]{40}$/i;
/** After the bare word "token" stands a token's address, as Solana writes one. */
const tokenAddress = (name: string, value: string) => /^-{0,2}token$/i.test(name) && /^[1-9A-HJ-NP-Za-km-z]{43,44}$/.test(value);
/** An address on a chain, or a transaction's hash. A key looks like the second, so there the name has to say so. */
const onChain = (name: string, value: string) => CHAIN_ADDRESS.test(value) || tokenAddress(name, value) || (/^(?:0x)?[0-9a-f]{64}$/i.test(value) && !/private|secret|api|password/i.test(name));
const isNamedSecret = (name: string, value: string) => !onChain(name, value) && !(/(?<![a-z])pass$/i.test(name) && /^[0-9a-f]{40}$/i.test(value)) && !NOT_SECRET.test(name) && !STAND_IN.test(value) && !UUID.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value)
  // A path, a version or words joined by signs are no key.
  && drawnByChance(value) && entropy(value) >= 3;
const isDrawn = (value: string) => !STAND_IN.test(value) && !UUID.test(value) && drawnByChance(value);
const isMixed = (value: string) => value.length >= 6 && !STAND_IN.test(value) && !COMMON.test(value) && /\d/.test(value) && /[A-Za-z]/.test(value);
const isPassword = (value: string) => value.length >= 4 && !STAND_IN.test(value) && !COMMON.test(value);

/** A picture, a font or a sound written into a file: its letters come by chance, and a run of them can look like any maker's key. */
const PACKED_DATA = /\bdata:[^,\s"'<>()]{0,100};base64,[A-Za-z0-9+/]+={0,2}/gi;

/** A place that says what stands in it. The first group is what goes before the value, the second the value. */
type Place = { readonly name: string; readonly rule: RegExp; readonly is: (value: string, before: string) => boolean };
const at = (name: string, rule: RegExp, is: Place["is"] = isPassword): Place => ({ name, rule, is });
/** Drawn by lot: digits and letters, and not words and numbers in a row as in "getUserById2Handler99". */
const isDrawnKey = (value: string) => {
  const tail = value.slice(value.lastIndexOf("_") + 1);
  return (tail.match(/\d/g) ?? []).length >= 2 && /[a-z]/i.test(tail) && entropy(tail) >= 3.2 && !/^(?:[A-Z][a-z]+(?![a-z])|[a-z]{3,}(?![a-z])|[A-Z]+(?=[A-Z][a-z]|\d|$)|\d+(?!\d))+$/.test(tail)
    // Stripe's checkout sessions and events are named this way too, and are no secrets.
    && !/^(?:cs|evt)_/.test(value);
};
/** The name in what stands before a value: "| token | " and "--token " are about a token. */
const nameIn = (before: string) => /[\w-]+(?=[^\w-]*$)/.exec(before)?.[0] ?? "";
/** A Solana key file: 64 bytes, and not a row that only counts up. */
const isKeyBytes = (value: string) => {
  const bytes = (value.match(/\d+/g) ?? []).map(Number);
  return bytes.every((byte) => byte <= 255) && !bytes.every((byte, index) => index === 0 || byte === (bytes[index - 1] ?? NaN) + 1);
};
/** What a secret is kept under, as in "--secret=stripe-key-v2": words with signs between them, and one says what it is. "sword-fish-42" may be the secret. */
const STORED_NAME = /^id=|^(?=(?:.*[-_/.])?(?:key|token|secret|password|credentials?|cert|api|db)(?![a-z]))(?:[a-z]{2,}\d{0,2}[-_/.])+(?:[a-z]{2,}\d{0,2}|v?\d{1,3})$/;
const PLACES: readonly Place[] = [
  // A key of a maker nobody knows, in the form most of them use: "pay_live_…", "acme_sk_…", "shop_secret_…".
  at("API_KEY", /(?<![\w.-])()((?:[a-z]{2,10}_){1,2}(?:live|test|prod|sandbox|secret|sk|pk|rk)_[A-Za-z0-9]{16,200})(?![\w-]|\.\w)/g, isDrawnKey),
  // A line of YAML or of a table: "password: Tr0ub4dor&3", "  POSTGRES_PASSWORD: hunter2", "MY_TOKEN     9f8e…".
  at("PASSWORD", /^([ \t]*(?:-[ \t]+)?(?:password|passwd|pass)[ \t]*:[ \t]+)([^\s"'()[\]{}<>.,;]{6,128})(?=[ \t]*\r?$)/gim, (value, before) => isMixed(value) && !/^(?:sha|md|utf|base|aes|rsa)-?\d+$/i.test(value) && !(/\bpass[ \t]*:/i.test(before) && /^[0-9a-f]{40}$/i.test(value))),
  at("PASSWORD", /^([ \t]*(?:-[ \t]+)?[A-Z0-9_]{0,40}(?:PASSWORD|PASSWD|_PASS)[ \t]*:[ \t]+)([^\s"'()[\]{}<>,;/]{4,128})(?=[ \t]*\r?$)/gm, (value, before) => isPassword(value) && !/^[A-Z_]+$|password/i.test(value) && !isCount(nameIn(before), value)),
  at("SECRET", /^([ \t]*(?:\|[ \t]*)?(?:[A-Z][A-Z0-9_]{0,40}(?:KEY|SECRET|TOKEN|PASSWORD)|password|token|secret)(?:[ \t]{2,}|[ \t]*\|[ \t]*))([^\s|"']{16,512})(?=[ \t]*(?:\|[ \t]*)?\r?$)/gm, (value, before) => isDrawn(value) && !onChain(nameIn(before), value)),
  // Commands.
  at("SECRET", /(--(?:api[_-]?key|(?:auth[_-]?|access[_-]?)?token|password|passwd|client[_-]?secret|secret)(?:[ \t]+|=)["']?)([^\s"'-][^\s"']{5,511})/g, (value, before) => isMixed(value) && !onChain(nameIn(before), value) && !(nameIn(before) === "--secret" && STORED_NAME.test(value))),
  at("PASSWORD", /(\bcurl\b[^\r\n]{0,200}?[ \t](?:-u|--user)[ \t]+["']?[^\s:"']{1,64}:)([^\s"']{4,200})/g),
  at("DATABASE_PASSWORD", /(\bmysql(?:dump|admin)?\b[^\r\n]{0,200}?[ \t]-p)(?!(?:rint(?:0|f)?|rune|thread|edantic(?:-errors)?)(?![^\s"'\x60;|&)]))([^\s"'-][^\s"']{3,200})/g, (value) => isPassword(value) && !/^[\d.]*:[\d.:]*$/.test(value)),
  // Files of names and passwords.
  at("PASSWORD", /(\bmachine[ \t]+(?:localhost|[\w-]{1,100}\.[\w.-]{1,100})\s{1,40}login[ \t]+\S{1,200}\s{1,40}password[ \t]+)(\S{4,200})/g),
  at("DATABASE_PASSWORD", /^([\w.*-]{1,100}:(?:\d{4,5}|\*):[\w*-]{1,64}:[\w*-]{1,64}:)([^\s:]{4,200})(?=\r?$)/gm, (value) => isPassword(value) && /\d/.test(value)),
  // Docker's login file, Kubernetes, PuTTY.
  at("REGISTRY_AUTH", /("_?auth"[ \t]*:[ \t]*")([A-Za-z0-9+/]{16,4000}={0,2})(?=")/g, (value) => /\d|=/.test(value)),
  at("PRIVATE_KEY", /^([ \t]*tls\.key:[ \t]*)([A-Za-z0-9+/]{40,}={0,2})/gm, () => true),
  at("PRIVATE_KEY", /(Private-Lines:[ \t]*\d{1,4}\r?\n)([A-Za-z0-9+/=]{8,100}(?:\r?\n[A-Za-z0-9+/=]{1,100}(?=\r?\n|$)){0,100})/g, () => true),
  // Addresses: a token in the place of the name, a signature, a password written for an address.
  at("ACCESS_TOKEN", /(\b[a-z][a-z0-9+.-]{1,20}:\/\/)([^\s:/@"'`?#]{20,200})(?=@[\w-])/gi, isDrawn),
  at("SIGNATURE", /([?&]X-(?:Amz|Goog)-(?:Signature|Security-Token)=)([^&\s"'<>]{20,2000})/g, (value) => !STAND_IN.test(value) && /\d/.test(value)),
  at("PASSWORD", /((?:password|passwd|pwd)=)([^&\s"'<>]{0,100}%[0-9A-F]{2}[^&\s"'<>]{0,100})/gi, (value) => isPassword(value) && /[g-z]/i.test(value) && !/^(?:%2F|%5C|~|[A-Za-z](?::|%3A))/i.test(value)),
  // Wallets: 64 letters a name right before them calls a key, a Solana key file, seed words by their name.
  at("WALLET_PRIVATE_KEY", /((?<!(?:public|role)[\w -]{0,20})(?:private[ _-]?key|secret[ _-]?key|(?<=[A-Za-z0-9])_PK(?![A-Za-z0-9]))["'`]?[ \t]{0,20}(?:(?:=>|:=|=|:|is(?![a-z]))[ \t]{0,20})?["'`]?)((?:0x)?[0-9a-f]{64})(?![0-9a-z])/gi, () => true),
  // Calls that take nothing but a private key, so there a bare one is never a hash.
  at("WALLET_PRIVATE_KEY", /((?:(?<![\w$])(?:new[ \t]+(?:ethers\.(?:utils\.)?)?(?:Wallet|SigningKey)|privateKeyTo(?:Account|Address)|Account\.from_key|vm\.(?:addr|startBroadcast))\(\s{0,40}|--private-key(?:[ \t]+|=))["'`]?)((?:0x)?[0-9a-fA-F]{64})(?![0-9a-zA-Z])/g, () => true),
  at("WALLET_PRIVATE_KEY", /^(\s*)(\[\s*(?:\d{1,3}\s*,\s*){63}\d{1,3}\s*\])(?=\s*$)/g, isKeyBytes),
  at("SEED_PHRASE", /((?:mnemonic|(?:seed|recovery)[ _-]?(?:phrase|words))["'`]?[ \t]*[=:][ \t]*["'`]?)((?:[a-z]{3,8}[ \t]+){11,23}[a-z]{3,8})(?=["'`]|[ \t]*\r?$)/gim, (value) => !/\b(?:the|and|for|with|that|this|you|your)\b/.test(value)),
];

/** The end of a private key whose beginning was cut off, as "tail" prints it: the lines of letters before the last one. */
function keyEnds(text: string): { start: number; value: string }[] {
  const found: { start: number; value: string }[] = [];
  for (const end of text.matchAll(/\n[^\S\n]{0,20}-----END[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----/g)) {
    let start = end.index;
    for (let line = 0; line < 200 && start > 0; line += 1) {
      const before = text.lastIndexOf("\n", start - 1) + 1;
      if (start - before > 200 || !/^[ \t]*[+-]?[A-Za-z0-9+/=]{4,}\r?$/.test(text.slice(before, start))) break;
      start = before;
      if (before) start -= 1;
    }
    if (text[start] === "\n") start += 1;
    const value = text.slice(start, end.index).trimEnd();
    if (value.length >= 40) found.push({ start, value });
  }
  return found;
}

/** What anvil lists under "Private Keys". A numbered list anywhere else is of transactions, say. */
function anvilKeys(text: string): { start: number; value: string }[] {
  const head = /^[ \t]*Private Keys[ \t]*\r?$/m.exec(text);
  if (!head) return [];
  return [...text.slice(head.index).matchAll(/^([ \t]*\(\d{1,3}\)[ \t]+)(0x[0-9a-f]{64})(?![0-9a-f])/gim)]
    .map((match) => ({ start: head.index + match.index + (match[1] ?? "").length, value: match[2] ?? "" }));
}

/** A Kubernetes secret: every entry under "data" is one, whatever it is called. A certificate is public, and so are the settings in another part of the file. */
function secretEntries(text: string): { start: number; value: string }[] {
  const found: { start: number; value: string }[] = [];
  let at = 0;
  for (const part of text.split(/^(?=---[ \t]*(?:#.*)?\r?$)/m)) {
    if (/^kind:[ \t]*Secret[ \t]*\r?$/m.test(part)) {
      for (const block of part.matchAll(/^(?:data|stringData):[ \t]*\r?\n(?:[ \t][^\r\n]*(?:\r?\n|$))+/gm)) {
        for (const entry of block[0].matchAll(/^([ \t]+(?![\w.-]*(?:\.crt|\.pub|namespace):)[\w.-]{1,100}:[ \t]+["']?)([^\s"'|>]{8,})/gm)) {
          found.push({ start: at + block.index + entry.index + (entry[1] ?? "").length, value: entry[2] ?? "" });
        }
      }
    }
    at += part.length;
  }
  return found;
}

const ALREADY_MASKED_RE = /^(?:[•*]+|\[redacted\]|\{\{SECRET:[A-Z][A-Z0-9_]{0,63}\}\})$/i;

/** Checks whether a secret identifier matches `^[A-Z][A-Z0-9_]{0,63}$`. */
export function isValidWorkSecretName(name: string): boolean {
  return WORK_SECRET_NAME_RE.test(name);
}

/**
 * Produces a non-sensitive metadata preview for secret lists (`maskedPreview`).
 * Short values reveal zero characters; values of at least 16 characters retain only the last 4 characters.
 */
export function maskSecretPreview(value: string): string {
  if (value.length < 16) return MASKED_SECRET_BULLETS;
  return `••••${value.slice(-4)}`;
}

function stripQuotes(raw: string): string {
  if (raw.length >= 2) {
    const first = raw[0];
    const last = raw[raw.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

function inferProviderForValue(value: string): string | null {
  for (const entry of PROVIDER_PATTERNS) {
    const probe = new RegExp(entry.pattern.source);
    if (probe.test(value) && (!entry.random || drawnByChance(value))) return entry.provider;
  }
  return null;
}

/** `next`: the number each base name goes on with, so many keys of one kind do not begin to count at two each time. */
function allocateUniqueName(baseName: string, usedNames: Set<string>, next: Map<string, number>): string {
  if (!usedNames.has(baseName)) {
    usedNames.add(baseName);
    return baseName;
  }
  for (let suffix = next.get(baseName) ?? 2; suffix < 1000; suffix += 1) {
    const tag = `_${suffix}`;
    const candidate = `${baseName.slice(0, 64 - tag.length)}${tag}`;
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      next.set(baseName, suffix + 1);
      return candidate;
    }
  }
  next.set(baseName, 1000);
  return baseName;
}

const SEED = 6;
/** A value longer than this is not looked for inside another: comparing it at every letter would cost too much. */
const LONGEST_INSIDE = 2_000;
/**
 * Every place where one of these values stands, from the first to the last, the longest one where two begin together and
 * none inside another. It walks the text once, however many values there are. Values under six letters are left out.
 * `overlapping`: also those that begin inside another, for whoever must leave nothing of either.
 */
export function placesOf(text: string, values: Iterable<string>, overlapping = false): { from: number; value: string }[] {
  const all = new Set([...values].filter((value) => value.length >= SEED));
  // By how a value begins, the lengths such values have: one look for each length, not one for each value.
  const lengths = new Map<string, Set<number>>();
  for (const value of all) lengths.set(value.slice(0, SEED), (lengths.get(value.slice(0, SEED)) ?? new Set()).add(value.length));
  const longestFirst = new Map([...lengths].map(([seed, some]) => [seed, [...some].sort((a, b) => b - a)]));
  const places: { from: number; value: string }[] = [];
  if (all.size === 0) return places;
  let end = 0;
  for (let from = 0; from + SEED <= text.length; from += 1) {
    const some = longestFirst.get(text.slice(from, from + SEED));
    const length = some?.find((one) => (one <= LONGEST_INSIDE || from >= end) && all.has(text.slice(from, from + one)));
    if (length === undefined) continue;
    places.push({ from, value: text.slice(from, from + length) });
    if (overlapping) end = Math.max(end, from + length);
    else from += length - 1;
  }
  return places;
}

type MaskSpan = { readonly start: number; readonly end: number; readonly value: string };

/** A name for a value found beside one, as an environment variable has it: "client_secret" is CLIENT_SECRET. */
function envNameOf(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^[^A-Z]+|_+$/g, "").slice(-64);
  return isValidWorkSecretName(words) ? words : "SECRET";
}

/**
 * Finds keys in a text: `NAME=value` where the name says so, a value that names its maker by how it begins, one that
 * follows a word such as "api_key", the password in an address, and what a place says is a value (PLACES). It gives each a name for keeping, and the text
 * without a single letter of them. `mark` is what stands in their place, by the order they were first found in.
 */
export function detectPastedSecrets(text: string, mark: (index: number) => string = () => MASKED_SECRET_BULLETS): SecretDetectionResult {
  const none: SecretDetectionResult = { secrets: [], maskedText: text, hasSecrets: false, values: [], spans: [] };
  // The shortest key here has more letters than this.
  if (text.length < 9) return none;

  const spans: MaskSpan[] = [];
  const extracted: DetectedSecret[] = [];
  const usedNames = new Set<string>();
  const nextNumber = new Map<string, number>();
  const nameOf = new Map<string, string>();
  /** Which letters belong to a value already, or to a picture. */
  const taken = new Uint8Array(text.length);
  for (const { index, 0: data } of text.matchAll(PACKED_DATA)) taken.fill(1, index, index + data.length);
  const setIn = new Map<string, number>();

  /** Keeps a value found at a place, once for each value, under a name nothing else has. */
  const keep = (start: number, value: string, baseName: string, provider: string | null) => {
    const end = start + value.length;
    if (CHAIN_ADDRESS.test(value) || taken.subarray(start, end).includes(1)) return;
    taken.fill(1, start, end);
    spans.push({ start, end, value });
    if (nameOf.has(value)) return;
    const name = allocateUniqueName(baseName, usedNames, nextNumber);
    nameOf.set(value, name);
    extracted.push({ name, value, provider, source: "provider_token" });
  };

  /** A name that is set, at the place of its value inside any quotes. A name that is set again holds its last value. */
  const set = (at: number, name: string, raw: string, placed: boolean) => {
    if (!isValidWorkSecretName(name)) return;
    const value = stripQuotes(raw);
    // No key and no password is shorter.
    if (value.length < 4 || CHAIN_ADDRESS.test(value) || value.includes("\0") || ALREADY_MASKED_RE.test(value)) return;
    const start = at + (value.length < raw.length ? 1 : 0);
    // Looked at first: two rules read the same line, and asking every maker a second time is slow with many lines.
    if (taken.subarray(start, start + value.length).includes(1)) return;
    const provider = inferProviderForValue(value);
    if (provider === null && !isEnvSecret(name, value) && !(placed && PASSWORD_NAME.test(name) && !NOT_SECRET.test(name) && isPlacedPassword(name, value))) return;
    spans.push({ start, end: start + value.length, value });
    taken.fill(1, start, start + value.length);
    usedNames.add(name);
    nameOf.set(value, name);
    const found: DetectedSecret = { name, value, provider, source: "env_assignment" };
    const before = setIn.get(name);
    if (before === undefined) setIn.set(name, extracted.push(found) - 1);
    else extracted[before] = found;
  };
  // Where the place says it is a value, it runs to the next gap, commas and quotes and all. So these look first.
  for (const match of text.matchAll(ENV_LINE_RE)) {
    const [, lead = "", name = "", raw = ""] = match;
    set(match.index + lead.length + name.length + 1, name, /^["']/.test(raw) ? raw : raw.replace(/(?<![,;)])[,;)]+$/, ""), true);
  }
  for (const match of text.matchAll(ENV_QUOTED_RE)) {
    const [, quote = "", name = "", raw = ""] = match;
    set(match.index + quote.length + name.length + 1, name, raw, true);
  }
  for (const match of text.matchAll(ENV_ASSIGNMENT_RE)) {
    const [, lead = "", exportPrefix = "", name = "", raw = ""] = match;
    set(match.index + lead.length + exportPrefix.length + name.length + 1, name, raw, false);
  }
  for (const { pattern, random, defaultName, provider } of PROVIDER_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      if (!random || drawnByChance(match[0])) keep(match.index, match[0], defaultName, provider);
    }
  }
  for (const match of text.matchAll(ADDRESS_RE)) {
    const password = match[1] ?? "";
    if (STAND_IN.test(password) || COMMON.test(password) || ALREADY_MASKED_RE.test(password)) continue;
    keep(match.index + match[0].lastIndexOf(`:${password}@`) + 1, password, "DATABASE_PASSWORD", null);
  }
  for (const match of text.matchAll(NAMED_VALUE_RE)) {
    const { name: word = "", value, scheme, header } = match.groups ?? {};
    // The whole name, read back from the word that says a key follows: looking for it from every letter is slow.
    const name = (/[\w.-]{0,40}$/.exec(text.slice(Math.max(0, match.index - 40), match.index))?.[0] ?? "") + word;
    const found = value ?? header ?? "";
    if (value ? isNamedSecret(name, found) : drawnByChance(found) && !STAND_IN.test(found)) {
      keep(match.index + match[0].lastIndexOf(found), found, scheme ? "ACCESS_TOKEN" : envNameOf(name), null);
    }
  }
  for (const { name, rule, is } of PLACES) {
    for (const match of text.matchAll(rule)) {
      const [, lead = "", value = ""] = match;
      if (is(value, lead) && !ALREADY_MASKED_RE.test(value)) keep(match.index + lead.length, value, name, null);
    }
  }
  for (const { start, value } of anvilKeys(text)) keep(start, value, "WALLET_PRIVATE_KEY", null);
  for (const { start, value } of keyEnds(text)) keep(start, value, "PRIVATE_KEY", "private key");
  for (const { start, value } of secretEntries(text)) if (!value.startsWith("{{") && !ALREADY_MASKED_RE.test(value)) keep(start, value, "SECRET", null);
  for (const line of text.matchAll(/\b(?:set-)?cookie[ \t]*:[^\r\n]{0,4000}/gi)) {
    for (const pair of line[0].matchAll(/((?:session|sess|sid|token|auth|jwt)[\w.-]{0,40}=)([^;\s"']{16,2000})/gi)) {
      const [, name = "", value = ""] = pair;
      if (isDrawn(value)) keep(line.index + pair.index + name.length, value, "SESSION_COOKIE", null);
    }
  }
  if (spans.length === 0) return none;

  spans.sort((a, b) => a.start - b.start);
  const values = [...new Set(spans.map(({ value }) => value))];
  const marks = new Map(values.map((value, index) => [value, mark(index)]));
  let cursor = 0;
  let maskedText = "";
  for (const { start, end, value } of spans) {
    maskedText += text.slice(cursor, start) + marks.get(value);
    cursor = end;
  }
  maskedText += text.slice(cursor);
  // The same value once more, in a place no rule reads: not a letter of it stays.
  const left = placesOf(maskedText, values);
  if (left.length > 0) {
    let at = 0;
    let out = "";
    for (const { from, value } of left) {
      out += maskedText.slice(at, from) + (marks.get(value) ?? MASKED_SECRET_BULLETS);
      at = from + value.length;
    }
    maskedText = out + maskedText.slice(at);
  }
  return { secrets: extracted, maskedText, hasSecrets: true, values, spans };
}

function utf8ToBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Scrubs raw, URL-encoded, and base64-encoded variants of secret values from reflected response text or errors.
 */
export function scrubSecretsFromText(text: string, secretValues: Iterable<string>): string {
  if (!text) return text;
  const candidates = new Set<string>();
  for (const raw of secretValues) {
    if (!raw || raw.length < 4) continue;
    candidates.add(raw);
    const urlEncoded = encodeURIComponent(raw);
    if (urlEncoded.length >= 4) candidates.add(urlEncoded);
    const b64 = utf8ToBase64(raw);
    if (b64.length >= 6) candidates.add(b64);
  }
  if (candidates.size === 0) return text;

  const sorted = [...candidates].sort((a, b) => b.length - a.length);
  let cleaned = text;
  for (const token of sorted) {
    if (cleaned.includes(token)) {
      cleaned = cleaned.replaceAll(token, REDACTED_SECRET_LABEL);
    }
  }
  return cleaned;
}
