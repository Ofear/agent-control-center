# Agent Control Center

A page on your own computer that shows all your Claude Code sessions.
It collects their questions, and it sends your answer to the right session.
You often do not need to open the chat.

## Install it as a Claude plugin

You need **Node.js** 22.13 or newer (https://nodejs.org), **Git**, and Claude Code or Claude Desktop.

**Claude Desktop:** press **+** next to the message box, then **Plugins**, then **Add marketplace**. Type `Ofear/agent-control-center`. Then add the plugin **control-center**.

**Terminal:**

```bash
claude plugin install control-center --marketplace Ofear/agent-control-center
```

Then start a **new** chat and type `/control-center`. The page opens in your browser. It shows the chats of this computer.

| Command | What it does |
|---|---|
| `/control-center` | Starts the page if it does not run, and opens it |
| `/control-center stop` | Closes the page. Claude goes on |

The page has no window. It runs until you type `stop` or turn off the computer. A chat that was open before the install needs a restart.

Did you use the zip before? First open its Settings, press **Remove the mod**, and close its window. Then run `claude plugin marketplace remove agent-control-center`, and install the plugin.

**New version:** run these two lines. Then start a new chat and type `/control-center`. The new version replaces the old page.

```bash
claude plugin marketplace update agent-control-center
claude plugin update control-center@agent-control-center
```

## Or use the zip

1. Install Node.js. Make the zip with `npm run package` (see "For developers"). Unzip it into a folder that stays, for example `C:\Tools\agent-control-center`.
2. Windows: open `start.cmd`. Linux or Mac: run `./start.sh`. The page opens in your browser. Keep the program window open. When you close it, the page stops and Claude goes on.
3. Open **Settings** and press **Install the mod**. The page shows the exact lines first. It saves a backup of your Claude settings.
4. Start a **new** Claude session, or restart an old one. A session loads the mod only when it starts.

## Good to know

You see the same sessions as in the sidebar of Claude Desktop, plus terminal sessions that run now. The filter **List** in "All chats" also shows archived and old terminal sessions.

While the page is closed, the mod saves the events and sends them later. A scope with **Block** still works.

The page uses port 4870 (examples: 4871). To use another port, set `ACC_PORT` before the start. The program uses the `claude` command, or the copy of it inside Claude Desktop. If it finds none, set `ACC_CLAUDE` to the full path of `claude.exe`.

In the zip, `check.cmd` (or `./start.sh --check`) shows what works on this computer. It changes nothing.
`start-example.cmd` (or `./start.sh --fixtures`) shows 500 made-up sessions, so you can try everything.

**Inside Claude Desktop:** you can open the login link in the Browser pane of Claude Desktop. In Edge or Chrome you can also install the page as an app.

## What you can do

| View | What it shows |
|---|---|
| Home | First the chats that wait for you, as yellow notes. Then the last active chats, pinned chats, results to look at, and older chats. |
| One by one | One open point at a time. Start it on Home, or press `F`. |
| All chats | A table with sort and filters. |
| Map | All chats in groups by project. You can move and close groups. |
| Project impact | The parts of your system. Dashed: planned. Solid: changed. Dotted: may be affected. Red: outside the scope. |

Click a chat to open it at the side.

Keys: `J` `K` next and previous, `1` to `9` choose an answer, `S` later, `O` open in Claude, `F` one by one, `/` search, `Esc` close.

## Scope

In a session, press **Set a scope**. For each part of the system, pick Allow or Never.

- **Warn me**: nothing is blocked. You get a card when a file outside the scope changes.
- **Block**: the mod stops `Edit`, `Write` and `NotebookEdit` outside the scope. A shell command that can change files asks for your OK in Claude, also in "bypass permissions" mode.

This is **not a full wall**. After you allow a shell command, it can change any file. MCP tools and other programs are not blocked. The page finds such changes later with Git. Files outside the project folder are not checked. After `/clear`, the new session keeps the scope of the old one.

## What it cannot do

- Sessions **without the mod** are read-only here. You can copy an answer and open the session.
- **Permissions** (OK for a command) and **plan approval** stay in Claude. The page shows them and opens the session. You can send changes to a plan from the page.
- Normal Chat, Cowork and cloud sessions are not shown, also when they are in the sidebar of Claude Desktop.
- Desktop sessions that run in WSL cannot load mods. For terminal sessions in WSL, run a second copy of this program inside WSL.

`docs/capabilities.md` has the full list, with the proof for each line.

## Limits that are built in

| Limit | Value | Change it |
|---|---|---|
| Folders that are read | all; you can pick only some | Settings |
| Notes, last active chats and older chats on Home | 9, 10 and 12, then a "Show all" button | no |
| Sessions in the list | not archived in Claude Desktop, or running now | filter "List" |
| Map of the project | made by itself for projects with a running session, but not for your whole home folder. When the home folder is a Git repository, each folder in it is its own project | button on the map |
| Old events and closed points are kept | 30 days | Settings |
| "No news" card | after 20 minutes | Settings |
| AI summaries | off; 30 per hour when on | Settings |
| Answers on the way per session | 1 | no |
| Answer is "not clear" | after 20 seconds with no result | no |
| Message is "not sent" | when the session does not take it in 30 seconds | no |
| Login link | works one time, for 5 minutes | no |
| Events kept by the mod while the page is closed | the last 500 per session | no |
| Code files read for the map | 4000 files, 300 KB each, 20 seconds | no |
| Text kept per message | 20,000 letters | no |
| Transcript of a busy session without the mod | read every 30 seconds | no |
| Risky answers (delete, push, deploy...) | need a second click | no |

## Your data

Everything is in `~/.agent-control-center` (Windows: `C:\Users\<you>\.agent-control-center`). The page works only on this computer. Texts that look like keys or passwords are hidden before they are saved. This finds the common forms, not all. Nothing goes to another service, except when you turn on AI summaries (Claude) or pull requests (GitHub).

## Remove it

**Plugin:** type `/control-center stop`. Then run `claude plugin uninstall control-center@agent-control-center` and `claude plugin marketplace remove agent-control-center`, or remove it on the Plugins page of Claude Desktop. Delete `~/.agent-control-center`.

**Zip:** open Settings and press **Remove the mod**. Close the program window. Delete the program folder and `~/.agent-control-center`.

If the page does not start: open `~/.claude/settings.json` and delete the two entries with `agent-control-center`. The backup files are in `~/.agent-control-center`.

## For developers

In the zip, the code is in the folder `source`. `docs/decisions.md` tells why it is built this way.

```bash
npm install
npm run build
npm test            # rules, service, and the real Claude Code program with a scripted model
npm run test:e2e    # browser tests (first: npx playwright install chromium)
npm run package     # makes plugin/ (the installed files) and release/agent-control-center-<version>.zip
```

## License

MIT, see `LICENSE`. The licenses of the packages inside the built program are in `plugin/THIRD-PARTY.txt`.
