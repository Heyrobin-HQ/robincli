/** Exit codes, the CLI's own errors, and the shapes printed for scripts. */

export const EXIT = {
  ok: 0,
  failed: 1,
  usage: 2,
  needsApproval: 3,
  auth: 4,
  money: 5,
  privateCheck: 6,
  interrupted: 130,
} as const;

export class CliError extends Error {
  readonly exit: number;
  constructor(message: string, exit: number = EXIT.failed) {
    super(message);
    this.exit = exit;
  }
}

/** The exit code for a refusal the server named with `code` and `status`. */
export function exitForCode(code: string, status = 0): number {
  if (code === "rate_limited") return EXIT.failed;
  if (code === "model_required") return EXIT.usage;
  if (status === 401 || /unauthor|invalid_api_key|invalid_key|key_disabled|key_expired|sign_in|signed_out|session/.test(code)) return EXIT.auth;
  if (status === 402 || /allowance|credit|limit_reached|over_limit|plan_|payment/.test(code)) return EXIT.money;
  return EXIT.failed;
}

export type OutputMode = "text" | "json" | "stream-json";

export type PrivateCheck = { id: string; label: string; status: "pass" | "fail" | "skip"; detail?: string };
/** How private a turn was: the Private route (the provider says so), or sealed and checked on this machine. */
export type PrivateLabel =
  | { level: "route"; verification: "provider_reported"; model: string }
  | { level: "sealed"; verification: "checked_on_this_machine"; provider: string; model: string; verified: boolean; checks: PrivateCheck[] }
  | null;

export interface RunResult {
  v: 1;
  ok: boolean;
  text: string;
  model: string | null;
  steps: number;
  usage: { input_tokens: number; output_tokens: number };
  sources: { n: number; url: string; title?: string }[];
  refused: { kind: "approval" | "question" | "tool"; name: string; summary?: string }[];
  private: PrivateLabel;
  session: string | null;
  /** The files this run changed in the project, in order; empty when it used no project tools. */
  changes: { path: string; change: "created" | "edited" | "moved" | "deleted"; to?: string }[];
  error?: { code: string; message: string };
}

/** One line of `--output stream-json`: the event inside a versioned envelope. */
export function streamLine(event: Record<string, unknown>): string {
  return `${JSON.stringify({ v: 1, ...event })}\n`;
}

export function dollars(micro: string | number | bigint | null | undefined): string {
  if (micro === null || micro === undefined || micro === "") return "-";
  let value: bigint;
  try {
    value = BigInt(micro);
  } catch {
    return "-";
  }
  const negative = value < 0n;
  const cents = ((negative ? -value : value) + 5_000n) / 10_000n;
  const text = `$${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
  return negative ? `-${text}` : text;
}
