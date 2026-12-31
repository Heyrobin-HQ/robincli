# RobinCLI

**A coding agent in your terminal, with undo built in.**

Say what you want in your own words. RobinCLI reads your project, changes the files, runs the tests and tells you what it did. It runs on your [HeyRobin](https://heyrobin.si) account, so you can choose the model and change it in the middle of a chat.

HeyRobin's API accepts x402 payments in USDG on Robinhood Chain (chain ID 4663).

<p align="center">
  <img src="assets/robincli.gif" alt="RobinCLI in a terminal: asked why a game character can jump in the air, it reads two files, shows the change it made, runs the tests and answers, while a pixel robin stands on the input box" width="880">
</p>

```sh
npm install -g heyrobin
```

[Website](https://heyrobin.si) · [npm](https://www.npmjs.com/package/heyrobin) · [The full guide](docs/guide.md) · [API keys](https://heyrobin.si/keys)

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Commands](#commands)
- [In a chat](#in-a-chat)
- [Connectors](#connectors)
- [Scripts and CI](#scripts-and-ci)
- [Permissions and privacy](#permissions-and-privacy)
- [Update and uninstall](#update-and-uninstall)
- [Troubleshooting](#troubleshooting)
- [Build from source](#build-from-source)
- [License](#license)

## Features

| | |
| --- | --- |
| **Undo** | `/undo` takes back what the last message changed, and can bring back files a shell command deleted. `/redo` brings it back. |
| **Code, Plan and Auto** | `Shift+Tab` switches. Code asks before what can't be taken back, Plan reads without editing, and Auto asks less often. |
| **Your choice of model** | `/model` switches models without starting over. `/effort` sets how long the model thinks. |
| **Review** | `/diff` shows what changed. `/review` checks local changes, a branch or a pull request without editing. |
| **Several chats** | `/new` opens a second chat while the first works on. `robin -w` gives a task a checkout of its own. |
| **Private chats** | `robin private` talks to a model in a confidential-computing enclave and checks its proof on your computer. |
| **Connectors** | GitHub, Sentry, Supabase, Linear, Notion and more, added by name. Any other MCP server works by its address. |
| **Project rules** | Reads `AGENTS.md` and `CLAUDE.md` in folders you trust. |
| **Scripts** | `robin -p` answers once and exits, with JSON output and stable exit codes. |
| **Robin** | He stands on the input box while you work. Pick him up with the mouse, or drag him off the edge to send him away. `/robin` calls him back. |

## Requirements

| | |
| --- | --- |
| **System** | Windows x64, or Linux x64 and arm64 with glibc. There is no version for macOS yet. |
| **Node.js** | 18 or newer, for npm. RobinCLI brings the Node.js it runs on. |
| **Account** | A HeyRobin account. `robin` signs you in through your browser. |

## Installation

**Windows**

```sh
npm install -g heyrobin
```

**Linux**

```sh
npm install -g --allow-scripts=heyrobin heyrobin
```

You get `robin`, and `heyrobin` as a second name for the same program.

**Coming from 0.1?** From 0.2.0 on, RobinCLI is a new program under the same name. `npm install -g heyrobin@latest` brings it, and you stay signed in. The older program is in this repository's history.

**On a Mac**, stay on the older program for now: `npm install -g heyrobin@0.1.2`.

**Coming from the `robincode` package?** It is this program under its earlier name, and your chats and settings come along. Both install a command called `robin`, so remove that one first:

```sh
npm uninstall -g robincode
npm install -g heyrobin
```

## Quick start

**1. Start in your project.**

```sh
cd your-project
robin
```

**2. Sign in.** The first start opens your browser. To use an API key instead, make one at [heyrobin.si/keys](https://heyrobin.si/keys) with a credit limit and put it in `HEYROBIN_API_KEY`.

**3. Say what you need**, for example:

```text
Find out why the checkout test fails and fix it
```

## Commands

```text
robin                  start in this folder
robin -c               go on with the last chat
robin -r               pick a saved chat
robin -w fix-price     work on a branch in a second checkout
robin pr 123           open a pull request in a checkout of its own (needs gh)
robin -p "question"    answer once and exit
robin private          a Private chat, which stays out of history

robin login | logout   sign in or out
robin status | usage   your account, and what you spent
robin models | keys    models with their prices, and your API keys
robin apps | mcp       apps on your account, and your connectors
robin acp              the agent for editors such as Zed
robin verify           check the proof behind Private
robin doctor           check your setup and find the log
```

Add `--help` to a command to read more.

## In a chat

| Input | What it does |
| --- | --- |
| `/` | Shows the commands |
| `@` | Names a file or a folder. `@src/price.ts#10-25` adds just those lines |
| `!` | Runs a command of your own |
| `Shift+Tab` | Switches between Code, Plan and Auto |
| `Enter` while Robin works | Sends your words into the running answer |
| `Tab` while Robin works | Keeps them until he is done |
| `Esc` | Stops |
| `Ctrl+O` | Opens or closes the steps of the last turn |
| `Ctrl+P` | Searches commands and shortcuts |

The [guide](docs/guide.md#keys) lists every shortcut and how to change it.

## Connectors

```sh
robin mcp add            # the connectors RobinCLI knows by name
robin mcp add context7   # library docs, no sign-in
robin mcp add sentry     # opens your browser to sign in
robin mcp add github     # uses the key in GITHUB_TOKEN
```

Add any other MCP server by its address, or as a program on your computer:

```sh
robin mcp add my-server --url https://example.com/mcp
robin mcp add my-tool -- node ./server.mjs
```

`robin mcp` lists what you added, and `/mcp` in a chat shows the tools or switches one off. For a connector that takes a key, RobinCLI saves the name of the variable and never the key.

## Scripts and CI

```sh
git diff | robin -p "Review this" --json
```

`--json` writes one event per line. In a script nobody can answer a question, so what would need your yes is not done. Add `--trust` to let it work in a folder you know.

| Exit code | Meaning |
| --- | --- |
| `0` | Completed |
| `1` | Failed |
| `2` | Incorrect use |
| `4` | Sign-in or credit |
| `5` | No answer |

## Permissions and privacy

- **It asks first.** In Code, RobinCLI asks before it writes outside your project, changes settings that start programs, or runs a command whose effect it can't tell. `/permissions` shows your rules and changes them.
- **Trust is per folder.** Until you say you know a folder, its instructions, commands and connectors rest.
- **Private places stay closed.** Folders such as `~/.ssh` are not read until you name one in the chat.
- **What leaves your computer.** Your messages, and the parts of your project that a task needs, go to HeyRobin and the model you chose. A connector gets what its tools are called with.

What this can't catch is written down too, under [Trust](docs/guide.md#trust) and [Permissions](docs/guide.md#permissions) in the guide.

## Update and uninstall

```sh
npm install -g heyrobin@latest
npm uninstall -g heyrobin
```

On Linux, add `--allow-scripts=heyrobin` when you update. Your chats and settings stay in `~/.robincode`; delete that folder to remove them.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| `EEXIST: file already exists` while installing | Run `npm uninstall -g robincode`, then install again. |
| `robin` opens another program | Use `heyrobin`. It is the same program. |
| `You are not signed in` | Run `robin login`. In a script, set `HEYROBIN_API_KEY`. |
| Anything else | Run `robin doctor`. It names the log file and calls no model. |

## Build from source

You need Node.js 24 or newer.

```sh
git clone https://github.com/Heyrobin-HQ/robincli.git
cd robincli
npm ci --ignore-scripts --prefix cli
npm ci --prefix robincli
cd robincli
npm run build
node dist/robincode/cli.js
```

`npm run typecheck` checks the types. The build downloads `fd` and `ripgrep` for your system and checks both against the sums in [vendor.mjs](robincli/scripts/vendor.mjs).

| Folder | What it holds |
| --- | --- |
| [`robincli/`](robincli) | The program, its build and its installers |
| [`cli/`](cli) | Sign-in, Private chats and screen code that the program shares with the first RobinCLI |
| [`docs/`](docs) | The guide |

RobinCLI stands on [Pi](https://github.com/earendil-works/pi), pinned to one exact version and not changed.

## License

[MIT](LICENSE). The programs and code that come with RobinCLI keep their own licenses, listed in [`robincli/licences`](robincli/licences) and in the `THIRD-PARTY-NOTICES.txt` of every package.
