# Agent Control Center

A page on your own computer that shows all your Claude Code sessions.
It collects their questions, and it sends your answer to the right session.
You often do not need to open the chat.
It also works as an app on your phone.

## Install it as a Claude plugin

You need **Node.js** 22.13 or newer (https://nodejs.org), **Git**, and Claude Code or Claude Desktop.

**Claude Desktop:** press **+** next to the message box, then **Plugins**, then **Add marketplace**. Type `Ofear/agent-control-center`. Then add the plugin **control-center**.

**Terminal:**

```bash
claude plugin install control-center --marketplace Ofear/agent-control-center
```

Then start a **new** chat. In Claude Desktop the tab **Control Center** opens by itself next to the chat. It shows the chats that wait for you, with the goal of each chat and buttons for the answer, and the last active chats. Press **Open the big page** for the full page in your browser. In a terminal, type `/control-center` to open the page.

| Command | What it does |
|---|---|
| `/control-center` | Opens the tab in Claude Desktop. In a terminal it opens the page in the browser |
| `/control-center stop` | Closes the program. Claude goes on. New chats open no tab until you type `/control-center` again |

You can close the tab. It stays closed in this chat. The program has no window. It starts with the first tab, and runs until you type `stop` or turn off the computer. A chat that was open before the install needs a restart.

Did you use the zip before? First open its Settings, press **Remove the mod**, and close its window. Then run `claude plugin marketplace remove agent-control-center`, and install the plugin.

**New version:** run these two lines. Then start a new chat. The new version replaces the old one.

```bash
claude plugin marketplace update agent-control-center
claude plugin update control-center@agent-control-center
```

## Or use the zip

1. Install Node.js. Make the zip with `npm run package` (see "For developers"). Unzip it into a folder that stays, for example `C:\Tools\agent-control-center`.
2. Windows: open `start.cmd`. Linux or Mac: run `./start.sh`. The page opens in your browser. Keep the program window open. When you close it, the page stops and Claude goes on.
3. Open **Settings** and press **Install the mod**. The page shows the exact lines first. It saves a backup of your Claude settings.
4. Start a **new** Claude session, or restart an old one. A session loads the mod only when it starts.

## Use it on your phone

The phone reaches your computer through **Tailscale** (https://tailscale.com/download). It is a private network between your own devices. It is free for personal use.

1. Install Tailscale on the computer and on the phone. Use the same account.
2. On the computer, open **Settings**, then **Phone**, and press **Turn on phone access**. Then press **Add a phone**.
3. Point the camera of the phone at the picture and open the link. You can also type the address and the code.
4. Press **Install the app**. On an iPhone: press **Share**, then **Add to Home Screen**. The app on the iPhone asks one time for a new code.
5. Press **Turn on messages**. The phone then tells you when a chat waits for you.

The computer must be on, with this page and Tailscale running. On the phone you see the same chats, and you can answer questions and send messages. "Open on the computer" opens the chat on the computer, not on the phone. With two computers you get two apps.

**Who can open it:** only a device in your Tailscale network that also got a code from you. Each phone has its own key. Press **Remove** to end its access at once. A phone cannot make a code for another phone.

**What leaves the computer:** a message goes through the message service of the phone's browser (Google, Apple or Mozilla). It is encrypted, so only your phone can read it. The first start also makes a normal https certificate for the name of your computer in Tailscale. Such names are in a public list.

On Linux, Tailscale can say that you have no rights. Then run `sudo tailscale set --operator=$USER` one time.

## Good to know

You see the same sessions as in the sidebar of Claude Desktop, plus terminal sessions that run now. The filter **List** in "All chats" also shows archived and old terminal sessions.

**A chat that sleeps:** Claude Desktop stops the program of a chat that is off the screen for some time. Your answer then opens this chat for some seconds, until it works again. When you pressed the button in the tab, Claude Desktop then shows your chat again. After an answer from the big page or the phone, the opened chat stays on the screen. With several answers, the chats open one after the other.

**Families of chats:** a chat can start other chats, and they can start more. The lists show a child below its parent when both are in the same group. In "All chats" this works in the order of time. A card says who started the chat. A parent shows all chats below it, on every level, with the sum of their cost and all their pull requests. A copy ("fork") counts only its own part.

**Pull requests:** this view shows the open pull requests of all chats in one list. The ones that can be merged come first, then the ones that need a fix. The list comes from Claude Desktop, and the states come from GitHub.

**Costs:** this view shows the cost of the last 7 or 30 days, for each day, each project, and each family of chats. It reads all chats of these days. The first time this can take some seconds.

**What you see about a chat:** its goal (your first message), your last message, the turns, the tokens, the cost, its pull requests with their state, and links to Slack, issues, documents and designs. The cost is an estimate with the prices of the Claude API. With a plan at a fixed price you do not pay it. The state of a pull request comes from GitHub, through the `gh` program and your own login, when you open a card or the view "Pull requests". Without `gh` you see the last state that Claude Desktop knows.

While the page is closed, the mod saves the events and sends them later. A scope with **Block** still works.

The page uses port 4870 (examples: 4871). To use another port, set `ACC_PORT` before the start. The program uses the `claude` command, or the copy of it inside Claude Desktop. If it finds none, set `ACC_CLAUDE` to the full path of `claude.exe`.

In the zip, `check.cmd` (or `./start.sh --check`) shows what works on this computer. It changes nothing.
`start-example.cmd` (or `./start.sh --fixtures`) shows 500 made-up sessions, so you can try everything.

**Two places:** the tab in Claude Desktop is for quick answers. The big page also has the map, the filters, the scope and the settings. In Edge or Chrome you can also install the page as an app.

## What you can do

| View | What it shows |
|---|---|
| Home | First the chats that wait for you, as yellow notes. Then the last active chats, pinned chats, results to look at, and older chats. |
| One by one | One open point at a time. Start it on Home, or press `F`. |
| All chats | A table with sort and filters. |
| Pull requests | The open pull requests of all chats: can be merged, needs a fix, waits, draft. |
| Costs | The cost of the last 7 or 30 days, for each day, project and family of chats. |
| Map | All chats in groups by project. Groups where nothing runs or waits are behind a button. You can move and close groups. |
| Project impact | **Changes:** the parts of your system that change now, and which chat does it. First the ones that need care: outside the scope, or the same file in two chats. **Links:** a picture of the parts that use each other. Dashed: planned. Solid: changed. Dotted: may be affected. Red: outside the scope. |

**A waiting card explains itself.** A small Claude model reads the end of the chat and writes a briefing: what the chat is about, what was done, what the agent needs from you, and what each answer does. When the agent gave no answers, the briefing suggests some, and shows the exact text that they send. It uses your own Claude account and is a small cost for each card. The AI never answers by itself.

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
| Waiting cards in the tab of Claude Desktop | 4 rows, then a "Show all" button | no |
| Sessions in the list | not archived in Claude Desktop, or running now. Not in it: runs that a script started (`claude -p`, SDK), and runs of scheduled tasks, except the newest run of a task while it waits for you | filter "List" |
| Chats in the list when the list of Claude Desktop is not found (Settings shows it) | only the last 7 days, because nothing tells which chats are archived | filter "List" |
| Closed chats that Claude Desktop marks as waiting | found when they are at most 7 days old. Then the card stays until you answer or close it | no |
| Map of the project | made by itself for projects with a running session, but not for your whole home folder. When the home folder is a Git repository, each folder in it is its own project | button on the map |
| Old events and closed points are kept | 30 days | Settings |
| "No news" card | after 20 minutes | Settings |
| Briefings (AI texts on waiting cards) | on. Made before you look for the first 8 cards, and for the others when you open them | Settings |
| AI summaries of all chats in a project | off | Settings |
| Briefings and summaries made before you look | 60 per hour | Settings |
| Answers on the way per session | 1 | no |
| Answer is "not clear" | after 20 seconds with no result, or when a chat took it and does not start to work in 60 seconds | no |
| Message is "not sent" | when the session does not take it in 30 seconds. A chat that sleeps gets 90 seconds, because it must start first | no |
| Login link, and the code for a phone | works one time, for 5 minutes | no |
| Message on the phone | after a chat waits for 10 seconds and nobody opened it on the page. Not in the quiet time. Chats at the same moment are one message. When the network fails, it tries again every 30 seconds, up to 20 times | quiet time in Settings |
| "No connection" | when the program does not answer for 8 seconds, or says nothing for 45 seconds | no |
| Events kept by the mod while the page is closed | the last 500 per session | no |
| Code files read for the map | 4000 files, 300 KB each, 20 seconds | no |
| Text kept per message | 20,000 letters | no |
| Transcript of a busy session without the mod | read every 30 seconds | no |
| Risky answers (delete, push, deploy...) | need a second click | no |

## Your data

Everything is in `~/.agent-control-center` (Windows: `C:\Users\<you>\.agent-control-center`). The program works only on this computer, and on the phones that you add. Texts that look like keys or passwords are hidden before they are saved. This finds the common forms, not all. Nothing goes to another service, except for the briefings and AI summaries (the end of the chat goes to Claude, with your own account; you can turn it off in Settings), pull requests (GitHub) or messages on a phone (see "Use it on your phone").

## Remove it

Did you use a phone? First press **Turn off phone access** in Settings, while Tailscale is on.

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
