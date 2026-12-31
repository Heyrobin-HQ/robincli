# The RobinCLI guide

Everything RobinCLI does, in detail. For a first look, installing and building from source, start with the [README](../README.md).

- [Use](#use)
- [Scripts](#scripts)
- [Editors](#editors)
- [Trust](#trust)
- [Permissions](#permissions)
- [Keys](#keys)

## Use

```
robin                  start in this folder
robin -c | -r | -s id  go on with the last chat, pick one, or open by id
robin -w fix-price     work on a branch in a second checkout
robin pr 123           open a pull request in a checkout of its own
robin -p "question"    answer once and exit
robin doctor           check your setup and find the log
robin private          a Private chat, checked on this computer
robin login | logout | update
robin status | usage | keys | models | apps | mcp | config | setup | verify
```

`heyrobin` is a second name for the same program. Use `robin --help` or add `--help` to a command.

The first start signs in through the browser and asks for a theme, Ember or Dusk. If somebody is signed in with `heyrobin` on
the same computer, that sign-in is used. In scripts, set `HEYROBIN_API_KEY`.

Use `-w` with the same name to return to work in `~/.robincode/worktrees/<project>/<name>`. When you leave a new checkout
unchanged, Robin removes it and any branch he created for it. New commits, untracked files and ignored files stay.
`robin pr` needs `gh`. `robin config` lists the
server and the model for `robin private`. `/model` and `/effort` change the choices for a regular chat.

While Robin works, `enter` sends your words into the running answer and `tab` keeps them until he is done.
Meanwhile `/new`, `/resume` and `/fork` can open a second chat beside the first, which works on. The row at the top
names the open chats: `▸` works, `?` waits for you, `✓` is ready. Click a name or press `alt+1` to `alt+9` to go there. Each chat keeps its own
draft, mode and model, and a yes counts only where you gave it. A chat opened from Plan begins in Plan, one opened from Auto in Code.
`/close` takes the chat in sight out of the row, and `/resume` still has it. `/exit` ends them all, and asks first while one works.

Shift+Tab walks through Code, Plan and Auto. Code asks before what can't be taken back, before it writes outside the project
and the temporary folder, inside `.git` or into settings that start programs by themselves, such as `.mcp.json`, and when it can't tell what a command
deletes or overwrites. Auto asks before it deletes the project or its Git history, forces a push,
deletes a remote branch or moves a branch away from the last copy of a commit.
Plan reads without editing and offers to build the plan when it is ready. `/plan` can start with a message.
When Robin asks you to choose, pick an answer or write your own.

Auto still asks before it reads a private place that you named in the chat, before a key from the chat goes into a command
that may send it on, before it opens a page whose address nobody has named (the front page of a site aside), before it starts what a project brings, and
wherever a rule of yours says to ask.

Private places such as `~/.ssh` stay closed until you name one in the chat. `/` shows commands, `@` finds files and folders,
and `!` runs your own command. `@src/price.ts#10-25` adds just those lines. Paste or drop a picture to send it with your
message. Backspace removes it. Open the same folder again to pick up an unsent draft.
Search, rename or delete chats with `/resume`. Start a new chat from an earlier message with `/fork`.
Use `/rename name` to name the open chat. Robin can be picked up with the mouse. Drag him off the edge to send him away, and call him back with
`/robin`. `ctrl+p` searches commands and shortcuts without clearing your draft. `ctrl+shift+f` finds words in the chat,
`ctrl+g` opens your editor, and `alt+q` takes back the last waiting message. Type the first `!` or `/` yourself to run a command.
With an empty box, press `esc` twice to see what the last message changed. Enter takes it back. Leave the restored draft untouched to go
back one more message the same way. `/redo` brings the last undo back.
`ctrl+o` opens or closes the steps and thoughts of the last turn. Click a thought or an error to open it on its own.
Open `/diff` to compare the last message, the whole chat or uncommitted Git changes. Changed words stand out.
`/review` checks local changes without editing. Add a branch, commit or pull request number like `#12`. Pull requests need `gh`.
`/btw` asks a side question without tools or a saved message. Press `c` to copy the answer and `esc` to return.
`/copy` takes the last answer, `/copy code` the last code block and `/copy chat` the conversation as Markdown.
Use `ctrl+t` to cycle effort. At 60% the footer shows how much of the chat window you've used. At 85% it suggests `/compact`.
`/model` and `/usage` show the same limit for your plan. `/jobs` opens running commands and helpers. Enter shows the output.
Press `x` to stop one job, or `ctrl+x` while filtering.

## Scripts

`robin -p "Review this" -f diff.txt -f shot.png --json` sends the question with both files. Piped text goes first.
Choose a model with `-m` or `--model`, and effort with `--effort high`. `--plan` reads, `--auto` uses Auto for this run.
An unanswered permission question leaves that action undone. `-c` continues the last chat, `-s id` opens a saved one,
and `--no-session` leaves no chat file. With `-w`, file and session paths still start in the folder you called Robin from.

`--json` writes one event per line to stdout, with type `session`, `text`, `tool`, `result` or `error`.
Exit codes are 0 for completion, 1 for failure, 2 for incorrect use, 4 for sign-in or credit, and 5 for a missing answer.

## Editors

In an ACP editor such as Zed, set the agent command to `robin` with the single argument `acp`.
Sign in from the editor or run `robin login` first. Start a chat or open a saved one in its own folder.
Model and effort choices stay with that chat. The usual file rules and permission questions apply.

## Trust

The first start in a folder asks whether you know who made it. "Only look" means that everything in it is only looked at: its
instructions are files like any other, its commands, agents and MCP servers rest, and what you run there does not get your
keys from the environment. When a command does more than look, such as `npm test`, you are asked again, for this once or for
good. The first change to a file there asks as well, and that yes holds for the chat. The answer is kept for this
folder, or for the whole repository it lies in, and for none above or beside it. `/trust` changes it. An empty folder
needs no question, and a home folder is known only with `--trust`, for that run. With `-p` nobody is asked, so in a
folder you haven't said yes to RobinCLI only looks. `--trust` changes that for the one run. Before
Git is asked anything, it lists what the folder's own settings would start (Git 2.38 or newer). A folder whose Git settings
or links lead to another computer opens only with `--trust`,
or when you have said before that you know it.

In a folder you know, its instructions count, from files inside it alone. `project:` distinguishes a project command that
shares a name with another one. Its MCP servers and the commands in its `/` files start after a yes
that shows all of what they do, and of your environment a server gets the few variables that every program
needs, your proxy settings among them, and what its entry names. That yes holds for this
folder and this text, a server's own files in the project included.

`robin mcp add` lists the servers known by name, such as `github`, `context7`, `sentry` and `supabase`, and `robin mcp add <name>`
adds one ([the list](../robincli/src/tools/connectors.ts)). They are the website's connectors. The list says which take a key and from
which variable, such as `GITHUB_TOKEN`, and which work only on heyrobin.si.
`robin mcp add <name> --url <address>` saves any other personal server and opens your browser if it needs sign-in.
Ctrl+C keeps the server. Finish later with `robin mcp login <name>`. In a script, adding an address makes no connection.
`robin mcp` lists your servers. Use `/mcp` in a chat to see their tools or switch one off.
Personal servers live in `~/.robincode/agent/mcp.json`. Add `-l` for this project only, in `.robincode/mcp.json`.
Setups from Claude Code and OpenCode (`opencode.json`, `.opencode/`, `~/.config/opencode/`), `~/.codex/AGENTS.md` and
always-on `.cursor/rules/*.mdc` rules come along under the same trust, key hiding and server questions. A command's or
agent's `model` counts for that one message when your account has it.

A command that sends something asks and names the address. So does one that goes to an address you haven't named in the chat,
and one yes holds for that address as long as the chat does, or for good with Always. Two things are fetched without a question when a plain `curl`,
`wget` or `git clone` does nothing else: an address that stands letter for letter in a search or in a page that was read, and,
in a folder you know, what comes into the project over https from GitHub, PyPI and npm, or without redirects from
crates.io, Debian and Ubuntu. That includes plain `pip install` requests to PyPI. After 20 addresses of the second kind in one chat you are asked once, and in
Auto the next one is refused. A key that you gave in the chat asks each
time, unless the whole line stays on this computer. Pages on this computer or your own network open only when you name them.
A path such as `\\server\share` counts as an address, also behind a link. Text from the internet that a shell or a language is
to run asks for itself, wherever it was fetched from, and so does a file from there that another program installs or opens,
unless it is a picture or a document. So does the first command that runs something in a folder that was cloned or unpacked
from there, once per folder and also in a chat that is opened again, unless you wrote its address yourself.

Three things stay open. A name is looked up before a page is read and once more while it is read, and can lead elsewhere the
second time. The yes to an MCP server shows the server's own file, not what that file loads. And in a folder you know, code
runs without a question as long as no private place and no address stands in it. That counts for the files, too, that he wrote
in the chat and a program reads by itself, such as `package.json`, the `Makefile` or a `Dockerfile`, but not for a file that
other code loads, or for the tests that a test program finds. Code can hide where it goes: a script that walks through your
whole home folder reads the private places too, and one that puts an address together can send to it. Installing a package by
its name, or running `make` or `npm install` with a file that was fetched for it, runs the code of whoever made it.

## Permissions

`~/.robincode/permissions.json` says what runs without a question, what asks first and what never happens:

```jsonc
{
  "bash": {
    "*": "ask",
    "git status *": "allow",
    "npm run *": "allow",
    "git push *": "deny" // also inside a script
  },
  "edit": { "*.lock": "deny", "~/notes/*": "allow" },
  "read": { "*.env": "ask" },
  "webfetch": { "https://docs.python.org/*": "allow" },
  "send": { "files.example.com": "allow" },
  "projects": {
    "~/code/shop": { "bash": { "npm publish *": "ask" } }
  }
}
```

The last rule that fits counts, and those under `projects` come after the ones above. `*` is anything, `?` is one sign, and
the whole value has to fit. `"edit": "ask"` is short for `"edit": { "*": "ask" }`, and `"*"` in place of a name means every tool.

| Name | What a pattern is held against |
|---|---|
| `bash` | each command of a line, in PowerShell too. `git status *` is also `git status` alone |
| `read`, `edit` | the file, from the project's root or as a whole path. `edit` is every change, and both hold for the files in a command |
| `external_directory` | a place outside the project. Always, pressed for reading, keeps `read` |
| `connect`, `send` | the host that any program goes to, or sends something to. Who may send there may connect |
| `webfetch` | a page's address, or its host |
| `glob`, `grep`, `websearch` | what is looked for |
| `task` | the agent that a helper works as |
| an MCP tool, such as `mcp__tracker__create_issue` | nothing more: write `"allow"`, `"ask"` or `"deny"` behind it |

**Always** keeps what the question says for this project. For a package script it holds only for the same package
and the same script and hooks. `/permissions` shows every rule,
takes new ones and forgets old ones.

An `allow` holds in Auto and in a script as well, and says yes to its own words. One for a command that looks (`find *`) doesn't
answer when an option of it writes or starts something, one that doesn't name what is started (`git fetch *`) doesn't answer for a
program behind an option, and none answers in a line that changes `PATH` or what a name stands for, nor for the file behind `>`
where every command is asked about. Below a place outside the project, no `allow` opens a name that begins with a dot.

With `"edit": "deny"` for everything, a command may not write, delete or move a file, and a program that does nothing else (`touch`,
`mkdir`, `chmod`, `patch`, `git apply`, unpacking) doesn't run. About any other command that does more than look, such as `npm test`,
RobinCLI asks, since it can't see whether files change, and with nobody there it doesn't run. An `allow` for `bash` that names the command
answers that, and so does `"bash": "allow"` in the same file. `"edit": "ask"` asks about all of it.

What can't be taken back needs a rule that names it: `git push --force *` says yes to a forced push, `git push *` does not. No
`allow` lets the project itself or its Git history be deleted. None opens a private place, shows a key or gives one away, runs what came straight from
the internet or lies in a folder that was cloned from there, sets up something that starts by itself, writes into `.git`
or into settings that start programs, deletes outside the project, answers for a line that can't be read to its end, or changes anything in Plan. And none lets the
files with rules be changed: Code asks each time, and Auto leaves them alone. If one changes in some other way while RobinCLI
works, the earlier rules hold until you say that the new ones count. A `deny` and an `ask` hold in every mode.

If your own file can't be read, RobinCLI asks before everything that changes something, and a script leaves it alone. In an open window what the file said before goes on holding.

The rules of Claude Code (`permissions` in its `settings.json`) and of OpenCode (`permission` or `permissions` in its
`opencode.json`) count as well, and a block from OpenCode can be pasted as it is. A project you know can bring
`.robincode/permissions.json`, which can ask and forbid and never allow. When files disagree, a `deny` wins, then your own
file decides, then an `ask`, then an `allow` from your other programs. Of OpenCode's `policies`, what forbids a tool counts. A bare `"*": "allow"` only takes back a question of its own file.

`connect` and `send` hold for the addresses that can be seen in a call. Code can put one together that nobody sees before it
runs. For a wall around the network, use one of the system's.

## Keys

`~/.robincode/keybindings.json` changes shortcuts without RobinCLI ever rewriting that file. Set a name to a key (`"alt+p"`), a list of keys, or `[]` to unbind it. A letter or a digit needs `ctrl` or `alt` with it. `enter`, `esc`, `ctrl+b`, `ctrl+c` and keys inside an open window stay as they are, and `tab` stays with the two names that have it. If two names get the same key in the same place, they keep their usual keys, and `robin doctor` says which.

| Name | Default | What it does |
|---|---|---|
| `robin.commands` | `ctrl+p` | Open the command list |
| `robin.mode` | `shift+tab` | Switch between Code, Plan and Auto |
| `robin.effort` | `ctrl+t` | Next thinking effort |
| `robin.history` | `ctrl+r` | Search past prompts |
| `robin.editor` | `ctrl+g` | Write in your editor |
| `app.tools.expand` | `ctrl+o` | Show or hide details of the last turn |
| `app.message.followUp` | `tab` | Send the box once Robin finishes |
| `app.message.dequeue` | `alt+q`, `alt+up` | Take back the newest waiting message |
| `app.clear` | `ctrl+c` | Stop work, clear the box, or press twice to quit |
| `app.exit` | `ctrl+d` | Press twice on an empty box to quit |
| `app.suspend` | `ctrl+z` (macOS/Linux) | Suspend to the shell |
| `app.clipboard.pasteImage` | `ctrl+v`, `alt+v` | Paste from clipboard |
| `tui.altScreen.search` | `ctrl+shift+f` | Find in chat |
| `tui.altScreen.top`, `tui.altScreen.bottom` | `ctrl+home`, `ctrl+end` | Jump to the top or newest message |
| `tui.altScreen.pageUp`, `tui.altScreen.pageDown` | `pageUp`, `pageDown` | Scroll the chat by a page |
| `tui.altScreen.halfPageUp`, `tui.altScreen.halfPageDown` | none | Scroll the chat by half a page |
| `tui.altScreen.lineUp`, `tui.altScreen.lineDown` | none | Scroll the chat by a line |
| `tui.altScreen.previousPrompt`, `tui.altScreen.nextPrompt` | `ctrl+up`, `ctrl+shift+up`, `ctrl+down`, `ctrl+shift+down` | Jump to the previous or next message |
| `tui.input.newLine` | `shift+enter`, `alt+enter`, `ctrl+j`, `ctrl+enter` | Insert a new line |
| `tui.input.tab` | `tab` | Complete a command or path |
| `tui.editor.deleteWordBackward`, `tui.editor.deleteWordForward` | `ctrl+w`/`alt+backspace`/`ctrl+backspace`, `alt+d`/`alt+delete`/`ctrl+delete` | Delete the word before or after the cursor |
| `tui.editor.deleteToLineStart`, `tui.editor.deleteToLineEnd` | `ctrl+u`, `ctrl+k` | Delete to the start or end of the line |
| `tui.editor.undo` | `ctrl+z` (Windows), `ctrl+-` or `alt+z` (macOS/Linux) | Undo text in the box |
| `tui.editor.yank`, `tui.editor.yankPop` | `ctrl+y`, `alt+y` | Paste killed text or cycle it |
| `tui.editor.cursor*`, `tui.editor.jump*`, `tui.editor.deleteChar*`, `tui.editor.history*` | as usual | Move the cursor, delete a character, or walk prompt history |
