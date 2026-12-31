/**
 * Who pays for a model call (AccountLink.payer): the plan where the server lets it, else service credit. Everything that
 * names a price, a share or a limit follows from it.
 */
export type Payer = "credit" | "plan";
