# RobinCLI

**HeyRobin in your terminal.** Chat with any model on your HeyRobin account, get one-shot answers in scripts and pipes, and let an agent work on the files in your project. Every edit, command and tool call waits for your approval.

HeyRobin's API accepts x402 payments in USDG on Robinhood Chain (chain ID 4663).

<p align="center">
  <img src="assets/robincli.gif" alt="RobinCLI in a terminal: a pixel robin thinks, searches the web, edits a file and runs a test, then hops onto the next message" width="860">
</p>

## Features

- **Every model in one place.** Pick by id or let `auto` choose. `robin models` lists the price and capabilities of each.
- **Project agent.** Once you trust a folder, RobinCLI reads it freely. Edits ask first unless you allow them for the project, and every shell command, delete and local tool call asks.
- **Private mode.** With `--private`, requests are sealed to a model running in a confidential-computing enclave. Each answer's attestation is checked on your machine, and `robin verify` shows the evidence.
- **A screen with a robin in it.** The robin turns to look while you type and acts out what the agent is doing: thinking, searching the web, reading, editing, running a command. It sits on your latest message instead of standing in front of it, and jumps when a turn is done. Hover over it, or pick it up and drop it. Knock on it and it minds; keep knocking and it sees stars, spins, and drops off to sleep. When your allowance or credit runs out, it shows that too.
- **Usage at a glance.** `robin usage` shows spend per day, per model and per key as charts, plus your plan allowance and credit left.
- **Script friendly.** `-p` answers once and exits, reads stdin when piped, and supports `--output json` or `stream-json`. Exit codes are stable.
- **Your tools.** Connect apps on your HeyRobin account (Notion, Robinhood and more) and local MCP servers for project work.
- **Conversations that persist.** Continue the last one in a folder with `-c`, or pick one with `robin resume`.

## Requirements

- Node.js **22.18** or newer
- A HeyRobin account ([heyrobin.si](https://heyrobin.si)) or a HeyRobin API key

## Installation

```sh
npm install -g heyrobin
```

This installs the `robin` command. `heyrobin` and `heyrobincli` are aliases for it.

## Quick start

```sh
robin login            # opens the browser to sign in
robin                  # start a conversation in this folder
robin "explain this repo"
robin usage            # spend, allowance and credit
```

## Usage

```text
robin                         start a conversation here
robin "question"              start one with this question
robin -p "question"           answer once and exit; reads stdin when piped
robin -c                      continue the last conversation in this folder
robin resume [id]             pick a saved conversation

robin login | logout | status
robin models [--private]      models with price and capabilities
robin usage                   plan, allowance, credit and recent spend
robin keys list | create | revoke <id>
robin verify                  check the Private enclaves on this machine; sends no prompt
robin apps [connect | on | off <name>]
robin mcp list | add | remove | check
robin init                    write HEYROBIN.md, this project's rules file
robin config get | set | list | path
robin doctor                  check the setup; calls no model
robin update
```

### Options

| Option | Description |
| --- | --- |
| `-m, --model <id>` | A model id, or `auto` (default) |
| `--effort <level>` | `low`, `medium`, `high`, `xhigh` or `ultra` |
| `--private` | Sealed and checked on this machine when signed in; the Private route when on an API key |
| `--no-web` | No web search or page reading |
| `--edits ask\|auto\|plan` | How file edits are handled (default `ask`) |
| `--no-project` | Conversation only, with no file or command tools |
| `--allow-edit` | One-shot runs: edit project files without asking |
| `--allow-run "<command>"` | One-shot runs: this exact command runs without asking (repeatable) |
| `--allow-tool server/tool` | One-shot runs: this local MCP tool runs without asking (repeatable) |
| `--max-steps <n>` | Stop after this many steps |
| `--output text\|json\|stream-json`, `--json` | Output format |
| `--no-history` | Don't save this conversation |
| `--pay credit` | Let this request use credit when the plan would refuse it |
| `--server <url>` | Use another HeyRobin server |

### In scripts and pipes

```sh
git diff | robin -p "write a commit message for this diff"
robin -p "summarise" --output json < notes.md
```

| Exit code | Meaning |
| --- | --- |
| `0` | Done |
| `1` | Failed |
| `2` | Bad command line |
| `3` | Needed an approval nobody could give |
| `4` | Not signed in, or key refused |
| `5` | Out of allowance or credit |
| `130` | Interrupted |

## The interactive screen

The home screen shows your plan, your credit and how much of each allowance window is left. The footer keeps the tightest window in view, and says in red when a window is used up or the credit has run out. While a turn runs, the footer names the step ("Searching the web", "Editing jump.js") and the robin acts it out.

| Input | What it does |
| --- | --- |
| Click a `▸` line | Open that step: the file read, or the command's output |
| Wheel, Page Up / Page Down | Scroll the conversation |
| Drag over text | Select it; letting go copies it to the clipboard |
| Double-click, triple-click | Copy a word or an address, or the whole line |
| Shift-drag | The terminal's own selection (in most terminals) |
| Esc | Stop the running turn |
| Ctrl-C twice | Leave |

The animated screen needs a true-colour terminal of at least 60 columns by 20 rows. Anywhere else, and in CI, RobinCLI opens on the classic screen. Set `HEYROBIN_CLASSIC=1` to always use the classic screen.

## Configuration

| Variable | Purpose |
| --- | --- |
| `HEYROBIN_API_KEY` | Use an API key instead of a signed-in session (billed to the key's credit, under its cap) |
| `HEYROBIN_MODEL` | Default model |
| `HEYROBIN_SERVER_URL` | Another HeyRobin server |
| `HEYROBIN_HOME` | Where settings and saved conversations live (default `~/.heyrobin`) |
| `HEYROBIN_CREDENTIAL_STORE` | Set to `file` to keep credentials in a file under `HEYROBIN_HOME` |
| `HEYROBIN_CLASSIC` | Use the classic screen instead of the animated one |
| `HEYROBIN_NO_MOTION` | Use the classic screen, without animation |
| `HEYROBIN_NO_MOUSE` | Leave the mouse to the terminal, so its own selection works without Shift |
| `HEYROBIN_PLAIN` | Use the plain prompt instead of the interactive screen |
| `HEYROBIN_NO_UPDATE_CHECK` | Don't check for new versions |
| `NO_COLOR` | Turn colour off |

Persistent settings are managed with `robin config`.

## Security

- Sign-in tokens and API keys are kept in the macOS Keychain, encrypted with Windows DPAPI, or in libsecret on Linux. If those aren't available, they go in a file under `HEYROBIN_HOME`.
- Nothing in a project folder is read until you trust that folder.
- No switch approves everything. Commands, deletes and local tool calls always ask.
- Private-mode attestations are verified locally, with no trust in the server's own report.

## License

[MIT](LICENSE)
