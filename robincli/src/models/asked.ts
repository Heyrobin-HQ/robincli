/** The model somebody names when they start RobinCLI (--model). */
import { CliError, EXIT } from "../../../cli/src/output.ts";
import type { Row } from "./catalog.ts";
import { findModel, type Profile } from "./profiles.ts";

type Lists = {
  /** HeyRobin's list as the last start left it. */
  saved: Row[] | undefined;
  /** Whether that was a short while ago. */
  isYoung: boolean;
  /** The models the program carries. */
  inside: () => Row[];
  read: (rows: Row[]) => Profile[];
  /** Gets HeyRobin's list, or null when it can't be had. */
  load: () => Promise<Row[] | null>;
};

/**
 * The models to start with, and the one that was named. HeyRobin's list comes after the first screen, so on a new computer
 * there is none yet, and later it can be an old one. Only then is a name that isn't known looked up there first.
 * `isPicked`: nobody typed this name now. It is what the person picked before.
 */
export async function atStart(wanted: string | undefined, { saved, isYoung, inside, read, load }: Lists, isPicked = false): Promise<{ known: Profile[]; model?: Profile }> {
  const known = read(saved ?? inside());
  if (wanted === undefined) return { known };
  const model = findModel(known, wanted);
  if (model) return { known, model };
  const rows = saved && isYoung ? saved : await load();
  if (!rows) throw new CliError(`I couldn't get the list of models from HeyRobin, so I don't know whether there is one called ${wanted}. Check your network, or try again in a moment.`);
  const all = read(rows);
  const found = findModel(all, wanted);
  if (!found && isPicked) throw new CliError(`I can't find ${wanted}, the model you picked. Choose another with /model in a chat, or name one with --model.`);
  if (!found) throw new CliError(`There is no model called ${wanted}. /model in a chat shows them all.`, EXIT.usage);
  return { known: all, model: found };
}
