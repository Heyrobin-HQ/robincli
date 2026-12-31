/** The CLI shares its settings file with us. A RobinCLI chat takes its model and effort from the picker. */
import { configPath, readConfig, writeConfig, checkConfigValue } from "../../cli/src/config.ts";
import type { Io } from "../../cli/src/io.ts";
import { CliError, EXIT } from "../../cli/src/output.ts";

const names = ["server", "privateModel"] as const;
export async function config(argv: string[], io: Io): Promise<number> {
  const [action = "list", key, ...rest] = argv.filter((word) => word !== "--json");
  const say = (line: string) => io.stdout.write(line + "\n");
  if (action === "path") {
    say(configPath(io));
    return EXIT.ok;
  }
  const settings = await readConfig(io);
  if (action === "list") {
    if (argv.includes("--json")) say(JSON.stringify(Object.fromEntries(names.map((name) => [name, settings[name]])), null, 2));
    else for (const name of names) say(`${name} = ${settings[name] ?? "(default)"}`);
    return EXIT.ok;
  }
  const name = names.find((name) => key === name);
  if (!name) throw new CliError("Choose server or privateModel. In a chat, use /model or /effort.", EXIT.usage);
  if (action === "get") say(settings[name] ?? "");
  else if (action === "set" || action === "unset") {
    if (action === "unset") delete settings[name];
    else {
      if (rest.length !== 1) throw new CliError(`Give one value for ${name}.`, EXIT.usage);
      try {
        settings[name] = String(checkConfigValue(name, rest[0]!));
      } catch {
        throw new CliError(name === "server" ? "Give an https address without a path." : "Give a model name.", EXIT.usage);
      }
    }
    await writeConfig(io, settings);
    io.stderr.write(`${name} ${action === "set" ? "set" : "back to the default"}.\n`);
  } else throw new CliError("Choose get, set, unset, list or path.", EXIT.usage);
  return EXIT.ok;
}
