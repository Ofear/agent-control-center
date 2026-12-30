# Decisions

1. **Mod plus local web page.** A mod is the only official way to answer a running session. A pane is too small for the map.
2. **The first answer wins.** For a question, the mod shows Claude's own box and also waits for the page. When the page answers first, Claude closes its box. This is the documented behavior of a hook that returns while `next` still runs.
3. **An answer is sent one time.** Order: `queued`, `sending`, `acknowledged`, `resolved`. The mod tells which actions it got. So the service knows the difference between "never arrived" (you can send again) and "not clear" (it is never sent again by itself). The mod checks the question or the turn again right before it answers.
4. **No approvals from the page.** Permissions and plan approval stay in Claude.
5. **All sessions at once.** The first version asked for folders before it showed anything. The user did not want that step (2026-12-30). Now all folders are on. The user can still pick only some folders in Settings; then the mod sends nothing and saves nothing in the others.
6. **Rules before AI.** Cards, order and scope come from fixed rules. AI only writes short summaries, and only when it is on. AI text never changes a scope and never answers.
7. **One scope rule for both sides.** `scope-match.ts` is used by the mod and by the service.
8. **SQLite from Node.** `node:sqlite` needs no extra package, so one zip works on Windows, Linux and Mac.
9. **Git blame is careful.** Files that were already changed at the first look are not blamed on a session. A file that only Git found is marked as a guess. With two sessions in one folder, Git changes are given to none of them.
10. **"May be affected" is one step only.** Parts that use a changed part are shown dotted. They are never counted as changed.

11. **The key is not a cookie.** A cookie for 127.0.0.1 goes to every local server. The page keeps its key in the browser storage, which belongs to one address and port.
12. **The approved folder is the limit.** When Git points to a bigger folder, the page still reads only the approved one.
13. **The scope keeps its folders.** The path rules are saved when you approve a scope. A later change of the map does not change the rule.
14. **Same list as Claude Desktop.** Names, pins and the archive state come from the small files that Claude Desktop keeps for its sidebar. The program only reads them, and only these fields: ids, title, folder, archived, pinned, times, and its short note after the last turn ("blocked" and what it needs). With that note, the page and Claude Desktop agree on which chats wait for the user. Each account has its own folder there; `config.json` tells which account is in use, and nothing else is taken from it. When the files are not there, all sessions are shown with the names from Claude Code.
15. **Home before the map.** The first version opened on the map, with fixed lists on both sides. With real chats nothing stood out (2026-12-30). Now Home answers one question first: what waits for me? Yellow is used only for that.
16. **Text from agents is formatted, but never HTML.** `Markdown.tsx` makes React elements only. Links open only for `https`.
17. **A plugin that holds the whole program.** The user wanted to install it from GitHub and not carry a zip (2026-12-30). `plugin/` holds the mod and the built program, so an install needs no build. It is made by `npm run package` and it is in Git, because Claude copies that folder as it is.
18. **The page starts only when the user asks.** `/control-center` starts it without a window. It does not start by itself with each chat. It does not get the session values of the chat (`CLAUDE*`, and `ANTHROPIC_*` in Claude Desktop), because it lives longer than the chat.
19. **The login link is for the user only.** The command marks its text as "display only", so the link does not go to the model.
20. **An own reader for chat files.** The Agent SDK has a closed license, so a public plugin must not hold a copy of it. `transcripts.ts` reads only the end of a file, so it is also faster. On 276 real chats it found every message that the SDK found. The SDK is used only in the tests.

## Not built

- A second way that takes over sessions with the SDK. The mod works on the real sessions, so it is not needed.
- Android, Codex, voice: phase 5 of the plan. Dictation tools such as Wispr Flow can type into the answer box.
- Merge from the page. It shows a link to the pull request.
- Automatic answers by rules.
