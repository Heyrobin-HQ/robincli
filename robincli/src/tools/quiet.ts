/**
 * What every command of the agent runs with, so that none waits for a person: no pager, no editor, no question for a
 * password. The list is Oh My Pi's (MIT, licences/oh-my-pi.txt), 1559cae, packages/coding-agent/src/exec/
 * non-interactive-env.ts, without CI and the language, which change what a project's own tools do.
 */
export const NON_INTERACTIVE_ENV: Readonly<Record<string, string>> = {
  // Disable pagers so commands don't block on interactive views.
  PAGER: "cat",
  GIT_PAGER: "cat",
  MANPAGER: "cat",
  SYSTEMD_PAGER: "cat",
  BAT_PAGER: "cat",
  DELTA_PAGER: "cat",
  GH_PAGER: "cat",
  GLAB_PAGER: "cat",
  PSQL_PAGER: "cat",
  MYSQL_PAGER: "cat",
  AWS_PAGER: "",
  HOMEBREW_PAGER: "cat",
  LESS: "FRX",
  // Disable terminal features that can block the process.
  TERM: "dumb",
  NO_COLOR: "1",
  // Python output reaches the preview as it is written. `2`, not `1`, marks the value as the
  // agent's: the shell hands it only to Python launchers, whose hooks keep it from the processes
  // they start (`crates/shell/src/host/python.rs`).
  PYTHONUNBUFFERED: "2",
  // Disable editor and terminal credential prompts.
  GIT_EDITOR: "true",
  VISUAL: "true",
  EDITOR: "true",
  GIT_TERMINAL_PROMPT: "0",
  // A config-file `sequence.editor` outranks GIT_EDITOR and would block `git rebase -i`.
  GIT_SEQUENCE_EDITOR: "true",
  // Git Credential Manager GUI/browser auth dialogs ignore GIT_TERMINAL_PROMPT.
  GCM_INTERACTIVE: "never",
  SSH_ASKPASS: "false",
  AGENT: "1",
  // Package manager defaults for unattended execution.
  npm_config_yes: "true",
  npm_config_update_notifier: "false",
  npm_config_fund: "false",
  npm_config_audit: "false",
  npm_config_progress: "false",
  PNPM_DISABLE_SELF_UPDATE_CHECK: "true",
  PNPM_UPDATE_NOTIFIER: "false",
  YARN_ENABLE_TELEMETRY: "0",
  YARN_ENABLE_PROGRESS_BARS: "0",
  // Cross-language/tooling non-interactive defaults.
  CARGO_TERM_PROGRESS_WHEN: "never",
  DEBIAN_FRONTEND: "noninteractive",
  PIP_NO_INPUT: "1",
  PIP_DISABLE_PIP_VERSION_CHECK: "1",
  TF_INPUT: "0",
  TF_IN_AUTOMATION: "1",
  GH_PROMPT_DISABLED: "1",
  COMPOSER_NO_INTERACTION: "1",
  CLOUDSDK_CORE_DISABLE_PROMPTS: "1",
};

/** The person's own key pays for the chat. It is nobody's business in a shell, and what a shell prints goes to the model. */
const KEY = "HEYROBIN_API_KEY";

/** Goes before every Bash command, on a line of its own. */
export const BASH_FIRST = `export ${Object.entries(NON_INTERACTIVE_ENV).map(([name, value]) => `${name}='${value}'`).join(" ")}; unset ${KEY}`;
/** The same for PowerShell: what would wait for a person. The pagers above are programs of Bash. ":" is Git's own word for no editor, and `true` needn't be there. */
const WAITS = { NO_COLOR: "1", GIT_EDITOR: ":", GIT_SEQUENCE_EDITOR: ":", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" };
export const POWERSHELL_FIRST = `Remove-Item Env:${KEY} -ErrorAction SilentlyContinue; $Error.Clear(); ${Object.entries(WAITS).map(([name, value]) => `$env:${name} = '${value}'`).join("; ")}`;
