/** Local checks only. Do not contact a provider, start a tool, or print an exception from someone else's configuration. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import { loadMcpConfig } from "../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/mcp/config.js";
import type { Io } from "../../../cli/src/io.ts";
import { EXIT } from "../../../cli/src/output.ts";
import { powershellOf } from "../../../cli/src/programs.ts";
import { AccountLink } from "../account/link.ts";
import { CALLED } from "../called.ts";
import { lastCrash, logFile } from "../diagnostics.ts";
import { claudeHome, mcpServers } from "../tools/claude.ts";
import { PERMISSIONS_FILE, sources } from "../tools/permissions.ts";
import { leadsAway, mayAsk } from "../tools/repo.ts";
import { ownFile } from "../tools/rule-files.ts";
import { keepIn, trusted } from "../tools/trust.ts";
import { loadKeybindings } from "./keybindings.ts";
import { findShell, shellTool } from "./shell.ts";

export async function doctor(io: Io, home: string, json: boolean): Promise<number> {
  const rows: Record<string, string> = {};
  let failed = false;
  const check = (label: string, problem?: string) => {
    if (problem) failed = true;
    rows[label] = problem ?? "ok";
  };
  const cwd = process.cwd();
  const link = await AccountLink.open(io, home, () => {}).catch(() => undefined);
  check("Sign-in", link?.ready ? undefined : `Run ${CALLED} login.`);
  const local = !(await leadsAway(cwd).catch(() => true));
  const repo = local && await mayAsk(cwd).catch(() => undefined);
  check("Git", !repo || !repo.git ? "Install Git 2.38 or later." : repo.verdict === "no" ? "Check Git and the repository settings." : undefined);
  try {
    const path = shellTool() === "powershell" ? powershellOf() : findShell();
    check("Shell", existsSync(path) ? undefined : "Install Bash or PowerShell.");
  } catch {
    check("Shell", "Install Bash.");
  }
  try {
    keepIn(new ProjectTrustStore(join(home, "agent")));
    const { troubles } = sources(local ? cwd : home);
    const fault = troubles.find(({ file }) => file === ownFile());
    check("Rules", fault ? `Check ${PERMISSIONS_FILE}${fault.line ? ` on line ${fault.line}` : ""}.` : undefined);
  } catch {
    check("Rules", `Check ${PERMISSIONS_FILE}.`);
  }
  try {
    const projectTrusted = local && trusted(cwd);
    const servers = mcpServers(local ? cwd : home, claudeHome(), projectTrusted);
    const own = loadMcpConfig({ cwd, agentDir: join(home, "agent"), projectTrusted });
    const count = servers.size + own.servers.filter((entry) => entry.scope === "global").length;
    const bad = [...servers.values()].some(({ config }) => config.type === "sse" || (!config.command && !config.url));
    const broken = own.errors.length ? `Check ${own.errors[0]?.startsWith(join(home, "agent")) ? "~/.robincode/agent" : ".robincode"}/mcp.json.` : undefined;
    check("MCP servers", broken ?? (bad ? "Open /mcp to check your servers." : undefined));
    if (!bad && !broken && count) rows["MCP servers"] += ` (${count})`;
  } catch {
    check("MCP servers", "Open /mcp to check your servers.");
  }
  try {
    const keys = loadKeybindings(home).doctor();
    if (keys.failed) failed = true;
    rows.Keys = keys.value;
  } catch {
    check("Keys", "Check ~/.robincode/keybindings.json.");
  }
  const crash = lastCrash(home);
  rows["Last crash"] = crash ? `${crash.toLocaleString()}. ${CALLED} -c goes on with your chat.` : "ok";
  rows.Log = logFile;
  const plain = Object.entries(rows).map(([label, value]) => label.padEnd(15) + value).join("\n");
  io.stdout.write((json ? JSON.stringify(rows) : plain) + "\n");
  return failed ? EXIT.failed : EXIT.ok;
}
