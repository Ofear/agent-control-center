# What works, with proof

Checked on 2026-12-30: Ubuntu 26.04, Claude Desktop 19.39161.7 (engine 2.1.354), Claude Code CLI 2.1.340, Agent SDK 0.3.358, Node 24.22.1.
**Windows 11 itself is not tested yet.** On 2026-12-30 version 0.2.1 ran with the Windows version of Node 24.22.1 in Wine 10 (a tool that runs Windows programs on Linux): the start files, 126 unit tests, and 14 checks of the running page with Windows paths, for both places where Claude Desktop keeps its files. This does not cover: the real `claude.exe`, the mod inside Claude Desktop on Windows, Git for Windows, and the `claude://` link. Run `check.cmd` there, then one test session.

The real Desktop tests ran before the review fixes. After the fixes, the newest mod was tested again with the engine that Claude Desktop itself runs (2.1.354, from its own folder): 20 of 20 tests pass. Set `ACC_CLAUDE` to that file to repeat it. The Desktop window itself was not used for that second test.

"Real Desktop": a real Desktop session with the real model. "Real engine": the real Claude Code program with a scripted model (`tests/engine`).

| What | Desktop Code session, with the mod | Terminal session, with the mod | Any local session, no mod | Desktop session in WSL | Chat, Cowork, cloud |
|---|---|---|---|---|---|
| Find it | yes (real Desktop) | yes (real engine) | yes (real Desktop) | not tested | no |
| Live state | yes (real Desktop) | yes (real engine) | yes, every 5 seconds, when the `claude` program is found | not tested | no |
| See a question | yes (real Desktop) | yes (real engine) | yes, from the transcript | not tested | no |
| Answer a question | **yes (real Desktop)** | yes (real engine) | no: copy and open | no: plugins do not load there | no |
| Send a message, also while Claude works | **yes (real Desktop, idle session)** | yes (real engine) | no | no | no |
| Send changes to a plan | not tested by hand | yes (real engine) | no | no | no |
| Approve a plan or a permission | no: only in Claude | no: only in Claude | no | no | no |
| Go on after `/clear` | not tested by hand | yes (real engine) | yes | not tested | no |
| Block a file edit | **yes (real Desktop)** | yes, also while the page is closed (real engine) | no: found later by Git | no | no |
| Ask before a shell command | not tested by hand | yes, also in bypass mode (real engine) | no | no | no |
| Open the session | **yes (real Desktop)** | with `claude --desktop --resume` (from the docs, not tested) | same | not tested | no |

## How each part is done

| Part | Way | Documented? |
|---|---|---|
| List of live sessions | `claude agents --json` | yes: code.claude.com/docs/en/agent-view |
| Old sessions and transcripts | the chat files in `~/.claude/projects`. Read only (`transcripts.ts`) | the place is documented (code.claude.com/docs/en/agent-sdk/sessions), the fields inside are **not** |
| Events, answers, messages, blocks | A mod (plugin with a hooks module): `tool.call`, `tool.check`, `turn.start`, `turn.complete`, `session.state`, `$.prompt.submit` | yes: code.claude.com/docs/en/plugins/mods/reference |
| Open a Desktop session | The link `claude://claude.ai/epitaxy/<id>` that the Desktop app gives for its sessions | **no**. The app makes it, but the public docs do not name it |
| Open any other session | `claude --desktop --resume <id>` | yes: code.claude.com/docs/en/desktop |
| Desktop id of a session | `CLAUDE_CODE_HOST_SESSION_ID` in the session, or the Desktop file of the session | **no** |
| Names, pins and archive state of the sidebar | the files in `claude-code-sessions` in the data folder of Claude Desktop. Read only. Checked on Linux with real files, and with made-up files in the Windows folders. The Mac folder is not tested | **no** |
| Install the mod | `extraKnownMarketplaces` and `enabledPlugins` in the Claude settings | yes |
| Install from GitHub, start and stop the page from a chat | plugin with the program inside, `/control-center`, `$.process.run` | yes, with the real Claude Code program and a local copy of the repository (`tests/engine/plugin.test.ts`) |

If the link or the id changes, only "Open in Claude" stops working. If the files change, the page shows all sessions with the names from Claude Code.

## Can the page live inside Claude Desktop?

A mod can draw a small pane, but only in one session, with simple text and buttons. It cannot show a map of 500 sessions. So the page is a local web page. You can open it in the Browser pane of Claude Desktop. The mod adds the command `/control-center`, which shows the address.

## Try it again

`tests/engine/world.ts` starts the real `claude` program the same way Desktop does, in its own folders. `docs/evidence/m0-desktop-spike.log` is the log of the first real Desktop test.
