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
18. **The program starts without a window.** Until version 0.4.0 it started only with `/control-center`. Since 0.5.0 the tab starts it (see 26). It does not get the session values of the chat (`CLAUDE*`, and `ANTHROPIC_*` in Claude Desktop), because it lives longer than the chat.
19. **The login link is for the user only.** The command marks its text as "display only", so the link does not go to the model.
20. **An own reader for chat files.** The Agent SDK has a closed license, so a public plugin must not hold a copy of it. `transcripts.ts` reads only the end of a file, so it is also faster. On 276 real chats it found every message that the SDK found. The SDK is used only in the tests.
21. **The phone uses the same page, not a second app.** The user asked for an app on the phone (2026-12-30). The page can be installed, so there is one code for all devices, and no app store.
22. **Tailscale brings the phone in.** The program still listens only on 127.0.0.1. Tailscale gives a private way in from everywhere, and the https that an installed app and its messages need. Normal Wi-Fi without https would show the key to others in the network, and the phone would not install the page. The page asks Tailscale to share only its own port, and does not touch other shared pages.
23. **Each phone has its own key.** So one phone can be removed. The key of the browser on the computer never goes to a phone.
24. **The phone hears about a chat after 10 seconds.** An answer at the computer in this time means no message. The messages use the open Web Push standard. The code is short and is tested with the example of the standard (RFC 8291), so it needs no package.
25. **The worker file runs only on the phone.** It opens the app also when the computer is off. The page on the computer works as before.
26. **A tab inside Claude Desktop.** The user installed the plugin, started Claude and saw nothing (2026-12-31). Now a tab opens by itself, one time in each chat, and the program starts when the tab is drawn. So `claude -p` and terminal chats start nothing. After `stop`, new chats open no tab until the user types the command again. The tab asks the program every 2 seconds and is drawn again only when something changed, so typed text stays. A card opens only by a press, and after an answer the tab shows all chats again, so a double click cannot answer another chat.
27. **The tab has the look of the page.** The first tab was plain boxes with thin lines, and the user did not like it (2026-12-31). A tab cannot load the page, its style file or its font. It can draw boxes with any color, big text and columns. So the tab uses the same yellow and red cards, the same order and the same groups. The weaker cards are a thin yellow over the background of Claude, so they fit light and dark.
28. **A new install must show the real state at once.** On the first Windows computer every chat was "now", nothing waited, and 2782 chats were counted (2026-12-31). Now the time of a chat is the time of its last message, because Claude also writes notes into old chat files. Opening or closing a chat is not work. The last question is read again for chats that were opened again, and for closed chats that Claude Desktop marks as waiting in the last 7 days. A question stays when its chat is closed. Runs of scripts are not in the list. The data folder of Claude Desktop comes from the path of its own `claude` program.
29. **The first look must be fast with thousands of chats.** The Windows computer has more than 3600 chats, and version 0.5.1 needed about 10 minutes, because it started Git for each chat, one by one (2026-12-31). Now running, waiting and new chats come first, in parts of 200. Git does not start for deleted folders, and runs 8 times at once for the others. With 3600 made-up chats and a slow Git, all waiting chats show after 3 seconds. The tab says when it still reads the older chats.

## Not built

- A second way that takes over sessions with the SDK. The mod works on the real sessions, so it is not needed.
- Codex, voice: phase 5 of the plan. Dictation tools such as Wispr Flow can type into the answer box.
- Merge from the page. It shows a link to the pull request.
- Automatic answers by rules.
