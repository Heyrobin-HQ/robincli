/** Where a key goes that stands in a command, for whoever has to ask before (pi/secrets.ts). */
import { look, type Shell } from "./commands.ts";
import { goesTo } from "./hosts.ts";
import { staysHere } from "./reads.ts";

/** The hosts, "unknown" when nobody can tell, or null when nothing in the line hands it on. */
export const reaches = (command: string, shell: Shell = "bash"): string[] | "unknown" | null => (staysHere(command, shell) ? null : goesTo(look(command, undefined, undefined, shell)));
