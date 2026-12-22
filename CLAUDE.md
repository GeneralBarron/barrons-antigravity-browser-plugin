# CLAUDE.md - handover for Claude Code

Owner: Andrew Barron (awbarron84@gmail.com; public contact info@andrewbarron.net, shown in About). Product name/version live ONLY in `product.json`.

## What this is
A Brave/Chrome sidebar extension + local Node helper that lets Gemini (via Google's **Antigravity CLI, `agy`**)
control the user's own browser, like Claude's browser extension. Built for **Windows PCs without admin
rights, also with a managed Chrome**. Brave is the main browser; Chrome also supported.
Read `README.md` (architecture) and `PLAN.md` (what each version added). The to-do list is `TODO.md`.

## Layout
- `extension/` - MV3 extension (fixed ID via `key`; private key not in repo). `background.js` (chats = tab groups,
  tools, approvals, site rules, CDP input), `sidepanel.*`, `settings.*`, `permission.*` (mic grant), `product.js` (generated).
- `server/host.js` - helper on ws://127.0.0.1:17890 (`/ext` for the extension, `/mcp` + token for the relay). Runs one
  `agy --input-format stream-json --output-format stream-json --settings <perms>` per chat. Memory, skills, config,
  log rotation, screenshot clean-up. `server/server.js` - MCP relay agy launches as server `auto-browser`.
  `server/connectors.js` - website know-how for Gmail/Calendar/Meet/Drive/Jira/Confluence/NetSuite/Slack/Miro.
  `server/slack.js` (connection, keys, linking, posting) and `server/slackchat.js` (messages to chats, approval buttons, answers) - Slack control.
  `server/appchat.js` - finds what the user typed in an Antigravity app chat (for "you asked for it").
- `installer/` - `installer.ps1` + `stub.cmd` -> `build.py` makes `dist/<name> Setup.cmd` (self-extracting, no admin,
  installs to %LOCALAPPDATA%\<product.json folder>). `sync.py` copies product.json everywhere (build runs it).
- `tests/` - `node tests/run.js` (simulated browser + fake agy + pretend Slack; about 405 checks). Must pass before every release.
- `installer/autotest.js` + `autotest.cmd` -> `dist/Autotest <name>.cmd`: tests an installed copy on a computer without Claude or developer
  tools. Writes a report to the desktop for the user to paste back; the report must never hold page text, answers, addresses or names.
  After installing a release here, run `node tests/smoke.js` (real browsers + real agy, ~2 small tasks).
- `tests/bench.js` - the autotest's browser part on the code in this repo, in a headless Brave or Chrome of its own (the installed copy isn't touched).
  Run it after changing `background.js`: the simulated browser misses timing, focus and frames. `start()` in it is handy for other experiments.

## How Andrew works
- **Discuss, then build.** When he says "add it to the list / don't build yet", only update `TODO.md`.
- Delivers by running the single **Setup .cmd**, then clicking reload on the extension. Bump `product.json` version per release.
- Release steps (stop at the first failure; never pipe a check through tail): build.py -> tests/run.js -> install here (GB_AUTO=n) -> tests/smoke.js -> commit + push -> `python3 installer/release.py` (GitHub Release with the Setup and Autotest .cmd).
- **Every update includes an autotest for computers without developer tools** (Andrew, 2026-12-21): extend `installer/autotest.js` so it checks or measures what the release
  changed, above all what couldn't be tested here. It is a download on the release next to the Setup file; release.py stops without it.
- Keep answers short and plain. Explain trade-offs to users in hover text / plain words in the UI.
- Commit as `Andrew Barron <awbarron84@gmail.com>` with a Co-Authored-By Claude line; push to `main`.

## Rules that must not regress
- Gemini acts only on tabs in its own red "Gemini" group; each group = one chat; unlimited groups.
- agy permissions (sidebar chats): allow `mcp(auto-browser/*)` + `read_file(*)`; deny `command(*)`, `write_file(*)`, `execute_url(*)`.
  The plugin adds no file limits of its own (5.4, Andrew): list_folder / search_files / upload_file work on any path.
- Never sign in: password/code fields, sign-in forms and identity-provider pages are blocked in code (the user signs in). Approvals for send/submit/create/API writes unless the user's own message asked for it
  (`user_said` verbatim check incl. recipients, and the quote must ask for that kind of action - "tell Simon" doesn't approve a delete).
  Since 5.4 (Andrew) this applies to purchases, deletes and uploads too. Gmail draft-only option.
  Since 5.6 (Andrew, 2026-12-21) the user's words count in app chats too: `appchat.js` reads them from the app's own chat file, only from the one chat
  whose latest calls match this connection's; none or several match = ask. Never keep or log them.
  All of this also counts in pages inside the page, including those of other sites (`inspectAt`: it looks from within, never guesses from outside).
  After Gemini read a local file in a chat, the first time it opens or types on a site that isn't a work site or built-in
  connector asks once (5.5, Andrew: a page could trick it into passing the file on). App chats: the helper can't see the app's own file reads.
- A chat stays where it started: sidebar chats approve in the sidebar; Antigravity-app chats approve in the app (MCP elicitation
  Allow / Don't allow) and the sidebar card is read-only (buttons only if the app can't ask).
- Slack control (5.7, Andrew, off by default): chats from Slack approve in Slack, by button only. Everything risky asks there: `user_said` and
  "Ask me before risky actions" off have no effect. No local files, connectors read only. Only the linked user's own typed messages in the bot's DM count.
  While it's on, Slack's website is closed to Gemini in EVERY chat, in code (`slackClosed` in background.js and the helper): signed in as the user, a page could
  talk it into ordering the bot or pressing Allow. `slack_send` posts as the user through Slack's API, asks every time, and never writes to the bot.
  Emails (5.8, Andrew, off by default): what is forwarded to one private channel's address. Only from the user's own addresses, and those can be faked, so the first
  look has NO tools (`MAIL_TOOLS`, and `mailOnly` in the helper) and the browser waits for the user's tap on Continue or reply (Andrew: always, no setting to skip it).
  Email text and the note above it never count as the user's words and never reach the extension; no memory or skills from such a chat; a site that isn't a work site
  asks once. Gemini can't write to a `…@workspace.slack.com` address in any chat (`noSlackMail`).
  Keys are encrypted with Windows DPAPI in `slack.json`; never log keys or messages, never commit any.
- One store for memory, skills, company workflows and company sites, in Antigravity's own files (server/store.js):
  `~/.gemini/config/rules/abp-memory.md`, `abp-sites.md`, `~/.gemini/config/skills/abp-*`. Shared by the app and sidebar chats.
- Work in background tabs (no focus stealing) unless the chat's "Show tab" is on.
- Name, install folder and version never hard-coded - all in `product.json` (a test enforces it). MCP name
  `auto-browser` stays fixed. Formerly "Barron's Gemini Auto Browser" / "Gemini Brave Bridge"; no migration code -
  `installer/uninstall.cmd` is the standalone uninstaller (built to dist/, covers old names too);
  `installer/uninstall-old-version.cmd` (not built any more) is kept only as a template if the name changes again.

## Antigravity facts learned
- The plugin rule (`~/.gemini/config/plugins/<folder>/rules/AGENTS.md`) is in every chat's prompt, sidebar chats too; MCP `instructions`
  never reach Gemini. So shared instructions live in `SHARED` (server/tools.js); `installer/rule.js` writes AGENTS.md from it. Don't edit AGENTS.md by hand.
- agy lists MCP tools by name only; without the cheat sheet in the rule, Gemini reads each tool's schema file first (an extra round).
- Google Docs/Sheets/Slides exports redirect to googleusercontent.com, so pages can't fetch them; the extension's worker can (`googleText`).
- agy stream-json events are nested: `{"event":"step_update","step_update":{...}}`, `{"event":"result","result":{...}}`.
- Effort is a model variant (model IDs like `gemini-helium-low/medium`); `agy -p "/effort" --output-format json` lists levels.
- CLI chats don't appear in the Antigravity app. Antigravity SDK needs an API key/Vertex (not Google login) - not used.
- Accounts billed to a Google Cloud project: sign in in the CLI with `/logout`, `/login` -> Business account.

## Browser facts learned (measured in Brave/Chrome 159)
- Background tab without the debugger: timers run once a second and `requestAnimationFrame` never fires, so clicks and screenshots took 1-5 s. A tiny
  `Page.startScreencast` (pictures not sent) makes the browser draw it normally. Do the timing in the worker, not in the page.
- `tab.pendingUrl` is set while the page itself loads; `status: 'loading'` without it is only a frame loading.
- `chrome.tabs.goBack` skips pages nobody clicked on, so all those Gemini opened. `Page.getNavigationHistory` + `navigateToHistoryEntry` doesn't.
- A page's alert/confirm/"leave this page?" stops everything in that tab, `executeScript` too: handle `Page.javascriptDialogOpening` before anything else.
- `executeScript` with `allFrames`/`frameIds` works in frames of other sites; a frame is recognized by its place in `parent[i]`, which both sides can see.
  Clicks only arrive in such a frame once it was drawn.
- One tool call = one model round = 2-4 s and 20,000+ tokens; that outweighs everything a tool result can save. agy gives up on a call after 3 minutes.

## Dev machine
Andrew's personal Windows laptop/desktop: test for real (real agy, real Brave/Chrome, read host.log and the
extension's service-worker console). Jira/Tempo/NetSuite/Slack accounts aren't available there - a free
Atlassian site covers most Jira testing; the rest is checked with the autotest.
**This repo is public:** never put employer, colleague, customer or ticket details, real IDs or addresses in files, tests, commit messages or release notes. Use made-up samples (example.com, acme, PROJ-1).
