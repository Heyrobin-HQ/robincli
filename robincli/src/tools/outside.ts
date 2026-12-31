/**
 * What takes something away outside this folder, such as a database, a cluster or what runs in a cloud. /undo brings none
 * of it back, so Robin asks. Few and exact: looking, a dry run and help ask nothing.
 */
import type { Risk } from "./loss.ts";

type Loss = { name: RegExp; is: (words: string[], args: string[]) => boolean; ask: string; yes: string };

/** Options whose value stands in the next word, so that it isn't taken for a word of the program. */
const VALUED = /^(-n|--namespace|--context|--kube-context|--cluster|--kubeconfig|--user|--server|--profile|--region|--output|--endpoint-url|--token|--scope|--cwd|--team|--project|--subscription|--schema|-f|--file|-p|--project-name|-R|--repo|-c|--config)$/;
const words = (args: string[]) => args.filter((arg, i) => !arg.startsWith("-") && !VALUED.test(args[i - 1] ?? ""));
/** `--dry-run=none` and `=false` are real runs. */
const onlyShows = (args: string[]) => args.some((arg) => /^(--dry-?run(=(?!(false|none)$).*)?|--help|-help)$/.test(arg));

/** The texts behind an option that takes a statement: `-c "..."`, `-Atc "..."`, `--eval=...`. */
const texts = (args: string[], option: RegExp, long: string) =>
  args.flatMap((arg, i) => (option.test(arg) || arg === long ? [args[i + 1] ?? ""] : arg.startsWith(`${long}=`) ? [arg.slice(long.length + 1)] : []));
const DROPS = /(^|;)\s*(drop|truncate)\s|\balter\s+table\b[^;]*\bdrop\b/i;

const DATABASE = "Shall I empty this database? What is in it is lost and can't be brought back.";
const VOLUMES = "Shall I delete Docker volumes? What they hold is lost and can't be brought back.";
const CLOUD = "Shall I delete this in the cloud? It is gone there and can't be brought back.";

const LOSSES: Loss[] = [
  { name: /^(terraform|tofu|pulumi|cdk)$/, is: (_, args) => args.some((arg) => arg.toLowerCase() === "destroy") || (args.includes("apply") && args.some((arg) => /^--?destroy$/.test(arg))), ask: "Shall I tear down what is running? What it holds is lost.", yes: "Tear it down" },
  { name: /^(terraform|tofu)$/, is: ([verb]) => verb === "apply", ask: "Shall I change what is running? What this replaces or removes there is lost.", yes: "Change it" },
  { name: /^prisma$/, is: ([a, b], args) => (a === "migrate" && b === "reset") || (a === "db" && b === "push" && args.includes("--force-reset")), ask: DATABASE, yes: "Empty it" },
  { name: /^supabase$/, is: ([a, b]) => a === "db" && b === "reset", ask: DATABASE, yes: "Empty it" },
  { name: /^dropdb$/, is: (_, args) => !args.includes("-V") && !args.includes("--version"), ask: DATABASE, yes: "Delete it" },
  { name: /^psql$/, is: (_, args) => texts(args, /^-[a-zA-Z]*c$/, "--command").some((text) => DROPS.test(text)), ask: DATABASE, yes: "Run it" },
  { name: /^(mysql|mariadb)$/, is: (_, args) => texts(args, /^-[a-zA-Z]*e$/, "--execute").some((text) => DROPS.test(text)), ask: DATABASE, yes: "Run it" },
  { name: /^mysqladmin$/, is: (all) => all.includes("drop"), ask: DATABASE, yes: "Delete it" },
  { name: /^(mongosh|mongo)$/, is: (_, args) => texts(args, /^-[a-zA-Z]*e$/, "--eval").some((text) => text.includes("dropDatabase")), ask: DATABASE, yes: "Delete it" },
  { name: /^redis-cli$/, is: (all) => all.some((word) => /^flush(all|db)$/i.test(word)), ask: DATABASE, yes: "Empty it" },
  { name: /^(rails|rake)$/, is: (all) => all.some((word) => /^db:(drop|reset)(:\w+)*$/.test(word)), ask: DATABASE, yes: "Empty it" },
  { name: /^(python[\d.]*|py)$/, is: ([script = "", verb]) => /(^|[\\/])manage\.py$/.test(script) && verb === "flush", ask: DATABASE, yes: "Empty it" },
  { name: /^manage\.py$/, is: ([verb]) => verb === "flush", ask: DATABASE, yes: "Empty it" },
  { name: /^php$/, is: ([script = "", verb]) => /(^|[\\/])artisan$/.test(script) && verb === "migrate:fresh", ask: DATABASE, yes: "Empty it" },
  { name: /^artisan$/, is: ([verb]) => verb === "migrate:fresh", ask: DATABASE, yes: "Empty it" },
  {
    name: /^docker(-compose)?$/,
    is: (all, args) => {
      const down = args.indexOf("down");
      const isDown = down >= 0 && (all[0] === "compose" || all[0] === "down") && args.slice(down).some((arg) => /^(-[a-zA-Z]*v[a-zA-Z]*|--volumes(=true)?)$/.test(arg));
      return isDown || (all[0] === "volume" && /^(rm|remove|prune)$/.test(all[1] ?? "")) || (all[0] === "system" && all[1] === "prune" && args.includes("--volumes"));
    },
    ask: VOLUMES,
    yes: "Delete them",
  },
  { name: /^kubectl$/, is: ([verb]) => verb === "delete", ask: "Shall I delete this in the cluster? It can't be brought back.", yes: "Delete it" },
  { name: /^helm$/, is: ([verb]) => verb === "uninstall" || verb === "delete", ask: "Shall I uninstall this from the cluster? It can't be brought back.", yes: "Uninstall it" },
  { name: /^gh$/, is: ([a, b]) => a === "repo" && b === "delete", ask: "Shall I delete this repository on GitHub? Its code and issues can't be brought back.", yes: "Delete it" },
  { name: /^gh$/, is: ([a, b]) => a === "release" && b === "delete", ask: "Shall I delete this release on GitHub? Its files can't be brought back.", yes: "Delete it" },
  { name: /^gh$/, is: ([a], args) => a === "api" && texts(args, /^-[a-zA-Z]*X$/, "--method").concat(args.flatMap((arg) => /^-X(.+)$/.exec(arg)?.[1] ?? [])).some((verb) => /^["']?delete["']?$/i.test(verb)), ask: "Shall I delete this on GitHub? It can't be brought back.", yes: "Delete it" },
  { name: /^aws$/, is: (all, args) => (all[0] === "s3" && /^(rm|rb)$/.test(all[1] ?? "")) || args.some((arg, i) => arg.startsWith("delete-") && !args[i - 1]?.startsWith("--")), ask: CLOUD, yes: "Delete it" },
  { name: /^(gcloud|az)$/, is: (all) => all.includes("delete"), ask: CLOUD, yes: "Delete it" },
  { name: /^vercel$/, is: ([verb]) => verb === "rm" || verb === "remove", ask: CLOUD, yes: "Delete it" },
  { name: /^(fly|flyctl)$/, is: (all) => all.includes("destroy"), ask: CLOUD, yes: "Delete it" },
  { name: /^(npm|pnpm)$/, is: ([verb]) => verb === "unpublish", ask: "Shall I take this package back from the registry? That version can't be published again.", yes: "Unpublish it" },
];
/** The package managers also run a program of the project by its name alone: `yarn prisma ...`. */
const ALSO_RUNS = /^(yarn|pnpm|bun)$/;

/** The question about one program and its words, or undefined when it takes nothing away. */
export function outsideRisk(program: string, args: string[]): Risk | undefined {
  // `bunx prisma@5`.
  const name = program.replace(/(?<=.)@[\w.^~-]*$/, "");
  if (onlyShows(args)) return undefined;
  if (ALSO_RUNS.test(name) && args[0] && LOSSES.some((loss) => !ALSO_RUNS.test(args[0]!) && loss.name.test(args[0]!))) return outsideRisk(args[0], args.slice(1));
  const all = words(args);
  const found = LOSSES.find((loss) => loss.name.test(name) && loss.is(all, args));
  return found && { ask: found.ask, yes: found.yes };
}
