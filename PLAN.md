# Plan (product renamed to Barron's Antigravity Browser Plugin in 5.1.1)

Status: **built in 5.0.0** (December 2026). Tested with simulated browsers and a stand-in for Antigravity; not yet tested on Windows.

---

## 1. Fixes

| # | Problem | Fix |
|---|---------|-----|
| 1.1 | "The sidebar session for this tab group has ended" mid-task. Cause (from host.log): the extension was installed in Brave **and** Chrome; both copies fought over the single helper connection every 3 seconds, so Gemini's actions sometimes landed in the browser that didn't own the chat. | The helper accepts one connection per browser at the same time. Each chat is tied to the browser it started in; tool calls, approvals and events go only to that browser. |
| 1.2 | A background (service worker) restart can briefly forget active sessions. | The extension finishes reloading its session list before handling any action. The helper keeps chats alive for 60 s while the extension reconnects and resends any action that was in flight. |
| 1.3 | Antigravity's connection to Google occasionally drops (`tls: bad record MAC`, `retryable: true`). | Retry automatically (up to 2 times, a few seconds apart). The chat shows "Connection to Google dropped - retrying..." instead of the raw error. |
| 1.4 | Gemini opened a new tab instead of using the tab the sidebar was opened on. | Default is to work in the current tab. New tabs only when asked, or when the current page must be kept (comparing pages, unsaved form). |
| 1.5 | Long links/code made the chat scroll sideways. | Long text wraps. |

## 2. Sidebar

- **Collapsible progress.** While working, one line: `Working 1m 12s - Setting the date filter to last month`.
  The timer ticks every second; the description changes at most every 5 seconds. A small ▸ expands the full step list (Claude-style).
  When done it collapses to `Worked for 1m 40s - 23 steps` (still expandable) and only Gemini's actual answer shows as a message.
- **Less narration.** Gemini gives a status sentence only when it starts a new stage of the task, not before every click or key press.
- **Approvals and errors** stay as their own cards outside the collapsed steps.
- **No ✕ button.** Clicking the extension icon again closes the sidebar (where the browser supports it); Brave's own sidebar button also works.
  Access ends when the red Gemini tab group is closed or ungrouped, or its tabs are closed.
- **New icon:** Andrew's face in a red ring (toolbar, extensions page, settings). Already added in `extension/icons/`.
- **Chat history:** rename (✎) and pin (📌). Pinned chats stay on top and never fall off the 50-chat limit.

## 3. Approvals - "you said it, it's approved"

Goal: no pop-up for actions you explicitly asked for; a pop-up with a Send/Submit button for anything you didn't.

- If **your own message in this chat** explicitly asks for the action - e.g. *"send Simon a Slack message saying I'll be 5 minutes late"*, *"email the report to Kevin"*, *"create a Jira ticket for..."* - Gemini does it without asking.
- Otherwise the sidebar shows a card with the exact content and a **Send** / **Submit** button (plus Edit and Cancel).
- How it's enforced (so a web page can't fake it): when Gemini wants to skip approval, it must quote the words from your message that asked for it. The extension checks that the quote really appears in a message **you** typed in this chat and that it's an instruction to send/submit/create. If the check fails, the card is shown.
- Content check: if what's being sent goes to a different person or says something materially different from what you asked, the card is shown.
- Always shown regardless: purchases and payments, deletes, uploads, and sites set to "Ask first".
- After any send, a small receipt card shows what went out and where.
- Settings toggle: "Skip approval when my message explicitly says to do it" (on by default).

## 4. Memory

- A simple list of things Gemini should remember (your name/IDs, preferences, how a site works).
- Stored by the helper on your computer (`memory.json`), so it survives removing the extension and is shared by Brave and Chrome.
- **Settings → Memory:** view, add, edit, delete.
- Gemini saves memories itself when useful. A **"Memory updated"** card in the chat shows exactly what was saved, with **Undo**.
- Site know-how (e.g. "NetSuite time search: Lists → Search → Time; the date filter is the Month dropdown") is saved as memory tagged with the site and used automatically on that site.
- Memory is included at the start of every chat.

## 5. Connectors

All connectors are built in and on by default (no install step). Settings shows a **Connectors** list with each one's status.

Each connector has two ways of working:

- **Browser connection (default, works today):** Gemini uses the app's website in the red tab group with your existing login, plus built-in know-how for that app (search syntax, direct links, reading data straight from the site where possible). No IT involvement.
- **IT connection (optional):** if IT sets up the official connection for that app in Antigravity (e.g. Google's Workspace MCP servers, Atlassian's), the sidebar uses it automatically - faster and more reliable - and the list shows "IT connection".

| Connector | Browser connection does | Notes |
|-----------|------------------------|-------|
| **Gmail** | Search by link (`from:simon after:2026/12/01`), read threads, write replies/new mail, send. Restores the unread mark on emails it opened that were unread. Optional "Draft only" setting. | Approval card shows To/CC/Subject/body. |
| **Google Calendar** | Search events; create invites from a pre-filled event form (title, time, guests, room); add a Google Meet link. | Card shows the invite before guests are notified. |
| **Google Meet** | New Meet link (`meet.new`); Meet links on invites (via Calendar). | Little else to automate. |
| **Google Drive / Docs / Sheets / Slides** | Search Drive; read Docs/Sheets/Slides as text; edit through the website. **"Connect this folder"** button in the sidebar when you're viewing a Drive folder - connected Drive folders appear in Settings next to G: folders. | A Drive file picker would need IT's Google Cloud setup, so not included. |
| **Jira** | Read/search tickets directly from Jira's data feed with your login (JQL); create/edit through the site. | Card lists the ticket fields. |
| **Confluence** | Search and read pages from Confluence's data feed; edit through the site. | |
| **NetSuite** | Know-how for searches and saved searches; export results as CSV instead of reading the screen. | Uses your NetSuite memory (employee, common searches). |
| **Slack** | Through the Slack website (app.slack.com - same login as the desktop app): search, read channels and DMs, post messages. | The desktop app can't be controlled from a browser extension. Approval rule from section 3. |
| **Miro** | Read boards from screenshots, simple edits. | Weakest - boards are drawn as an image. Real work needs Miro's IT connection. |
| **Your Antigravity connectors** | Any connector already added to your own Antigravity setup (e.g. GitHub for programmers) shows up in the list and can be switched on for the sidebar. | Off by default. |

## 6. For programmers

- Their existing Antigravity connectors can be enabled in the sidebar (section 5).
- The sidebar can test their own web apps in a real logged-in browser.
- Nothing IDE-specific planned.

## 7. Not doing (for now)

- Saved shortcut prompts / slash commands; right-click "Ask Gemini".
- Window-wide sidebar (it stays per tab group; open it on a tab with the icon).
- Drive file picker (needs IT Google Cloud setup).

## 8. Build & release

- Version 5.0.0, delivered as `Barrons Gemini Auto Browser Setup.cmd` (built with `python3 installer/build.py`).
- Update path: run Setup, then click reload on the extension. No remove/re-add needed (same install folder).

## Version 5.1 (built)

1. About shows "by Andrew Barron"; icon without the red ring.
2. "IT connections" renamed **Antigravity connectors** everywhere.
3. **Works in the background**: no tab switching; clicks/keys via the debugger with focus emulation; screenshots via CDP (falls back to a brief switch-and-back if Chrome won't paint a hidden tab). Per-chat **Show tab** switch in the sidebar.
4. Sidebar keeps your scroll position; "↓ New messages" button.
5. **Groups own the chats**: icon on a group tab opens/closes that group's chat; on any other tab it starts a new group. Moving a tab out removes its access, badge and sidebar. Closing a group ends its chat (kept in History). Unlimited groups.
6. **product.json** is the single place for name/version (`installer/sync.py`, test guards it).
7. **Question cards** (`ask_user`): 2-4 choices or your own answer; "?" badge and group title while waiting.
8. **Dictation**: 🎤 in Chrome (one-time mic permission page); in Brave it points to Windows voice typing (Win+H).
9. **site_api writes** (POST/PUT/PATCH; DELETE always asks) with plain-words cards ("Log 3h 15m on PROJ-346 for Aug 17") and "Allow all like this for this chat". Jira worklogs show up in Tempo - confirm on first real use.
10. **fill_form** and **press_keys** (one step instead of one per field/key).
11. **Skills**: Gemini saves how it did a task per site; up to 5 matching skills are given to it; they expire on their own. Settings → Skills to pin/delete.
12. **Faster steps**: actions return what changed on the page, `read_page` defaults to 12k chars with `query`, shorter waits, screenshots only for canvas apps.
13. **Light logging** by default; Detailed log switch in Settings.
14. Antigravity screenshots of sidebar chats deleted after 30 days, and when a chat is deleted from History.

## Version 5.1.1
- Renamed to **Barron's Antigravity Browser Plugin**; install folder `BarronsAntigravityBrowserPlugin` (both from product.json). Old-version migration removed; standalone `Uninstall old Barrons Gemini Auto Browser.cmd` cleans up the old name.

## Version 5.1.2
- Setup installs Node.js LTS itself (no admin, checksum-verified) and walks through the first Antigravity sign-in;
  stops early with download links if neither Brave nor Chrome is installed. `installer/dev-setup.cmd` for the dev PC.
- Tests run on Windows again (Node won't start a `.cmd` stand-in; the helper now runs a `.js` stand-in with Node).
  `build.py` finds `npm.cmd` on Windows.

## Version 5.1.3
- The last setup step is a page in the browser (steps + Copy buttons for `brave://extensions` / `chrome://extensions`
  and the extension folder), because browsers refuse to open those pages from the command line. Update mode shows
  the reload steps.

## Version 5.1.4
- Setup offers to install the Antigravity app too (optional; per-user via winget, or opens the download page).

## Version 5.1.5
- The Antigravity app installs in the background, so the browser steps open straight away; setup reports the result at the end.
- agy's folder goes on PATH before Google's installer runs (no more "not in your PATH" warning).

## Version 5.1.6
- The optional app is now the Antigravity chat app (not the Antigravity IDE): downloaded from Google's page,
  signature checked (Google LLC), installed for the current user in the background.

## Version 5.1.7
- Fixed: first icon click on a tab didn't open the sidebar (reproduced in a Brave test copy driven by the debugging
  protocol). Grouping retries for ~3 s when the browser is busy, and the sidebar says so if it can't.
- Fixed: a used-up weekly limit showed as "Connection to Google dropped" / "stopped unexpectedly". Now: "You've used
  your weekly Gemini limit - it resets Friday, December 25th at 3:53 p.m." plus a model with quota left; warns before sending.
- The extension reloads itself when the helper is newer (after Setup), so updates need no clicks. Setup waits for each
  open browser to come back with the new version; it opens the steps page only for one that doesn't.
- Extension problems (sidebar/grouping) are written to host.log.

## Version 5.1.8
- Browser work can start outside the sidebar: the Antigravity app (and agy run by hand) already has the `auto-browser`
  connection (shared `~/.gemini/config/mcp_config.json`). A request with no sidebar session opens a new background tab
  in its own red group in the browser used last; the group title says "app"; clicking the icon shows the steps and
  approval cards. An app chat has no user messages in the sidebar, so sends/submits/changes always ask. Stop works.
- Removed the old "attach to the one busy chat" fallback (agy does pass our session id to the relay - checked), so an
  outside request can never land in a sidebar chat.

## Version 5.1.9
- Setup installs an Antigravity plugin (`%USERPROFILE%\.gemini\config\plugins\<folder>`) with an always-on rule:
  for tasks on websites use the `auto-browser` tools (the user's own browser), not the app's built-in browser.
  The app had picked its built-in browser (language_server.log: "Browser actuator ... profile=hub").
- The tools' instructions now say they work in the user's own Brave/Chrome, signed in as them.

## Version 5.2.0
- Tab groups are named after their chat: "Antigravity" until the first message, then its first words (or the name
  the user gives it in History). App tasks name their group via the new `start_task` tool (2-4 word title).
- App tasks with both Brave and Chrome open: `start_task`/first call says so, Gemini asks the user which browser,
  then calls `start_task` with `browser`. Each `start_task` = a new group.
- Setup page: new sections "Use it from the Antigravity app" and "Use it from your phone (Remote Control)"
  (Settings > Application > Enable Remote Control; phone opens https://antigravity.google.com - a web page, no app).

## Version 5.2.1
- #7 One Model menu (models, not variants) + an Effort menu with only that model's levels (hidden when there's one);
  only the variant id is sent (`--model gemini-helium-high`), never a separate `--effort` (shared `extension/models.js`).
- #8 Each finished task shows "about X% of your weekly limit" (limit left before vs after, from `agy usage --json`);
  the header shows the chat's running total (tokens in the hover text). A gentle "chat is getting long" notice at
  10% of the limit or ~200k tokens of context.
- #9 "Continue in new chat" (header button + in the long-chat notice): a one-off `agy -p ... --conversation <id>` with
  no tools writes a handoff note; the same tab group starts a fresh conversation that gets the note with the next
  message; the old chat stays in History (`from` link).

## Version 5.3.0
- #5 "Before you start" over the sidebar the first time (what it does/won't do, where data goes, approvals, you're in
  charge); tick "I understand"; shown again only when `TERMS_VERSION` in `intro.js` changes.
- #6 8-step walkthrough after it; Skip; replay with the new ? button or Settings > About.
- #10 Projects in History: name, standing notes and preferred sites given to every chat in it (system note);
  "New chat here", move chats between projects, pin projects; deleting a project keeps its chats.
- #11 Our own hand-drawn SVG icons for attach and mic (follow light/dark; mic red while listening).
- Setup opens the Antigravity app after installing it.
- Fixes: History opened under the chat instead of replacing it (`[hidden]` was overridden by CSS); "1 tabs".

## Version 5.3.1 - speed and token use (3 measured rounds, real Gemini, sidebar, 3 tasks)
Baseline -> now: heading on example.com 23s/106k tokens -> ~11s/65k; Wikipedia search 30s, 14 steps/177k -> ~13s,
2 steps/51k; Hacker News top 3 10.7s/48k -> 2.5s/16.5k. agy's own base prompt is ~13.4k tokens (no flag shrinks it), so
the lever is fewer model rounds - each round re-reads the whole chat.
- Round 1: tool cheat-sheet in the system note and MCP instructions (`server/tools.js`), so Gemini stops reading each
  tool's schema file (agy made it `read_file ~/.gemini/antigravity-cli/mcp/auto-browser/*.json` - a whole extra round);
  the current page's outline (3500 chars, refs usable) goes with each message when it changed; step labels fixed.
- Round 2: open_url and any click/type that loads a new page return the new page's outline; system note says to answer
  from it instead of re-reading / screenshots.
- Round 3: agy starts when a sidebar chat opens (stopped after 10 idle minutes); site know-how only for sites in the
  group, the rest added to the tool result when Gemini first opens that site (Gmail draft-only always included).
- Per-turn token log line in host.log (`turn done in ...`). Medium effort measured: not faster on these tasks.
- Fixes from exploratory testing: scroll without amount; unreachable sites/non-addresses reported as errors;
  "% of weekly limit" hover text says other use of the account at the same time counts too.
- Prefetch and new-page outlines respect site rules (never for "Never" sites, "Ask first" only once allowed).

## Version 5.3.2
- Removed "% of weekly limit" per task/chat: Antigravity only reports an account-wide "% left", so other use at the
  same time got counted (Andrew: show only what the chat used, or remove). The header now shows the chat's exact token
  count; the Quota bars show the weekly % left. No more `agy usage` calls around every turn. Long-chat notice now at
  400k tokens or 15 turns.
- #14 Settings > Connectors in plain words: "Through your browser" / "Through Antigravity". Drive folders are read
  through a Google Drive connector when one is on, else in the browser. Connected folders/attachments stay in the
  extension (sidebar chats); the app uses its own files.
- Checked: agy's ~13.4k-token base prompt can't be trimmed (skills.json/plugins.json only add; --disable-slash-commands
  changes nothing), so further savings must come from fewer model rounds.

## Version 5.3.4
- Approve from the phone (#16): for app chats the approval is also asked by the Antigravity app itself (MCP
  elicitation; agy declares `elicitation: {form, url}`), so it works from Remote Control on a phone. Gemini can't see
  or answer it. Whichever answer comes first (app or sidebar) counts; the other is withdrawn. App-chat approvals wait
  170 s (agy's tool-call limit is 3 min).
- Settings > Log file > "Work log for improvements" (off by default): one JSON line per task in `work-log/` (request,
  sites, steps with timing/errors, tokens), kept 14 days, "Open log folder" button.
- `node tests/smoke.js`: after installing an update, checks the helper version, that each open browser reloaded the
  extension, and runs one small real task in each browser (app path). Run it after every release.

## Version 5.3.5
- Releases: every version is published on GitHub (Releases, tag v<version>) with the Setup .cmd attached, by
  `python3 installer/release.py`. The latest is always at .../releases/latest.
- Contact email info@andrewbarron.net next to the author name: Settings > About (mailto link), the extension's
  details, the Antigravity app plugin and the setup page. Lives in product.json ("email").

## Version 5.3.6
- Sign-in safety, enforced in code (before it was only an instruction to Gemini): typing into password/code/card
  fields, typing usernames into a sign-in form, and clicking sign-in/account/"Allow" buttons on sign-in pages or
  identity providers (accounts.google.com, Microsoft, Okta, ...) are blocked - even if the user asks. Landing on a
  sign-in page adds `sign_in_needed` to the result; the sidebar shows "Please sign in to <site>" with "Show the tab".
  Tested for real (the-internet.herokuapp.com/login blocked; httpbin form still fills).
- The old-name uninstaller is no longer built or released; the script stays
  in installer/ as a template for a future rename.

## Version 5.3.7
- FIX: the sidebar crashed on start since 5.3.2 (`chatTokens` used before it was declared) - no buttons worked and
  Quota stayed on "Loading…". New test `tests/pages.test.js` starts every extension page's scripts and fails on any
  error (it catches this bug).
- `agy` calls (usage/models) always answer: if agy hangs (e.g. not signed in / no plan), it and its children are
  killed after 20-30 s and the Quota section says so, with Try again. The sidebar also gives up after 60 s.
- Setup page: Remote Control section removed (some accounts don't have it); approvals text mentions the app.

## Version 5.3.8
- Settings > Connectors redesigned: "1 · Through Antigravity" first (used first when it can do the job), then
  "2 · Through your browser", each with its own short explanation. Each browser connector shows a one-line summary of
  what it can do, and a "↳" line saying which is used when Antigravity has one too.
- Plugins added in the Antigravity app (%USERPROFILE%\.gemini\config\plugins) now show in Settings, read fresh each
  time (Refresh button, and on returning to the page) - no browser restart. Plugins with a data connection
  (mcp_config.json) can be switched on for sidebar chats; command-line plugins (Google's Gmail/Drive/Calendar...:
  policy.json/binaries.json) are marked "Antigravity app chats only" - sidebar chats can't run programs (safety rule).
- Checked Google's "Chrome DevTools" plugin: it drives its own separate Chrome profile (not signed in as the user)
  via Puppeteer, with no tab-group limit, approvals or sign-in block. A developer/debugging tool, not a replacement.

## Version 5.3.9
- Settings: Antigravity plugins that can't be used from the sidebar (command-line plugins) are greyed out with "Only works in
  chats started from the Antigravity app - not from the sidebar." (Andrew's request).

## Version 5.3.10
- Settings split into two sections (Andrew): "Antigravity plugins" (each with its state: usable from the sidebar
  when switched on, or greyed out "only works in chats started from the Antigravity app") and "Browser connectors"
  (work wherever the chat starts, used only when no matching plugin can do the job).
- tests/smoke.js reports real tasks as skipped (not failed) when the Antigravity quota is used up.
- 5.3.9 was released while its smoke test showed failures (quota used up, not a bug); release steps now stop on any failure.

## Version 5.3.11
- Standalone `Uninstall <name>.cmd` (built to `dist/`): stops the helper, removes the auto-browser connection and the Antigravity app plugin, shortcuts and files (also for the older names), opens each browser's extensions page so you can click Remove. Optional, default No: uninstall the Antigravity CLI, delete its sign-in/settings/history, or delete just the sidebar's Antigravity chat records.

## Version 5.3.12
- Default model is **Gemini Helium Medium** (`defaultModel` in product.json), set on a fresh install and once per new version; a reload of the same version keeps your choice; skipped if the account doesn't offer it. The sidebar falls back to Antigravity's default if the saved model isn't offered.

## Version 5.3.13
- Quota bar says "Weekly limit used" (Antigravity's bucket is named "Weekly Limit Remaining").
- Model menu "Default" is now "Antigravity's choice", with hover text; if the saved model isn't offered any more, the sidebar says so and falls back to it. "Using:" shows a readable model name before the chat starts.
- Accounts billed to a company Google Cloud project: plain note instead of "no quota summary" error; no near-limit warnings; not mistaken for "out of quota". Rate-limit errors (429 / resource exhausted) explained in plain words.
- Chats started from the Antigravity app: banner "This chat is in the Antigravity app" + Open Antigravity app button (helper finds the installed app and brings it forward); no model menus, quota or chat box; the step list, approvals and questions stay.

## Version 5.3.14
- Antigravity app chats: the plugin's rules and tool instructions now say **connectors first** - use Gmail / Google Drive / Docs / Calendar / Atlassian connectors to search and read, and the browser only when no connector covers it, the connector fails, the task needs the website itself, or the user asks. (Before, the rules listed Gmail and Drive as browser tasks.)

## Version 5.4.0
- **A chat stays where it started.** Antigravity-app chats are approved in the app (its own Allow / Don't allow prompt); the sidebar shows those cards read-only and only offers buttons if the app can't ask. App chats ask questions in the app, not in the sidebar.
- **One store, shared with the Antigravity app:** memory is an Antigravity rule (`~/.gemini/config/rules/abp-memory.md`), skills are Antigravity skills (`~/.gemini/config/skills/abp-*`), loaded by Antigravity on demand. Moved once from the old memory.json / skills.json. Settings edits the same files.
- **Company workflows** (Settings): paste a document's address (Google Doc/Slides/Sheets, Confluence, any page); it's read in your browser and saved as a skill every chat follows. View, refresh, delete.
- **Company sites** (Settings): paste your main work URLs, or connect a bookmarks folder (kept in sync); saved as a rule every chat sees.
- **"You said it" now covers purchases, deletes and uploads** too (the old "always ask" rule is gone), and the quote must ask for that kind of action.
- **No file limits of our own:** Gemini can read, find and upload any file you point to (e.g. Downloads). Sidebar chats still can't run programs or change files.
- Uninstaller can optionally delete the saved memory/skills/workflows/sites.

## Version 5.4.1
- Closing the Antigravity app's approval prompt without answering counts as "not allowed" straight away (Gemini is told and asks you in the chat), instead of waiting ~3 minutes. If the app couldn't show the prompt at all, the sidebar card gets buttons.

## Version 5.5.0
Full review for tokens, speed and safety. Measured against 5.4.1 with the same script in real Brave (test pages, not real Gemini tasks).

**Fewer tokens**
- Tool results are compact text instead of indented JSON. Finding buttons on a big page: 37,800 -> 3,600 characters; 50 tickets through the site's data connection: 11,800 -> 8,500 or less.
- Sidebar chats start with about a third less instructions (8,200 -> 5,400 characters); the page outline isn't sent twice. The plugin's rule, which every Antigravity chat gets, grew by about 960 characters because it now holds the tool list.
- Opening a tab or switching to one returns the page straight away, saving a step.

**Speed**
- A slow image or ad no longer holds a page up (9.2 s -> 1.7 s in the test).
- Pages that fill in late are waited for (5.4.1 returned them empty). The cost: simple pages take about 0.2 to 0.5 s longer than before.

**Safety**
- After Gemini read a file on the computer, the first time it opens or types on a site that isn't one of your work sites, it asks once.
- Ctrl+Enter, Enter or Space on a focused Send button, line breaks in typed text, Delete and # now ask like a click does. In 5.4.1 these could send without asking.
- "The email from Bob" no longer counts as you asking to send an email.
- A redirect to an "Ask first" site doesn't hand its page over before you're asked.
- An approval that ran out of time can't act any more when pressed late.

**Fixed**
- Google Docs, Sheets and Slides: their text couldn't be read (Company workflows saved the page's menus instead). Refresh workflows added from Google files.
- If the Antigravity app closes during an approval, the sidebar gets the buttons at once.
- Two actions sent together could open two tab groups. A helper restart no longer leaves Gemini waiting.
- Instructions that contradicted each other (where approvals happen, deletes, connected folders, Jira changes).
- Uninstaller: deletes the sidebar's Antigravity chats (newer file type) and saved memory in every case.
- Editing memory keeps notes you added to the file yourself. Setup works when no other Antigravity plugin was ever installed.

## Version 5.6.0
Two more passes over tokens and speed. The times compare 5.5.0 and 5.6.0 in real Brave, on test pages and public websites. Not tested yet: real Gemini tasks and the real Antigravity app. The Autotest below does that on your PC.

**Fewer steps for Gemini** (every step makes it read the whole chat again, about 20,000 tokens or more)
- A whole table row, such as an order line, is one step instead of about 7. It stops if something unexpected comes up and says how far it got.
- A task starts and opens its first page in one step, and opening a page can return only the parts asked for.
- Gemini can ask for several steps at once. They are done in order; if one fails, the clicks behind it are left out.
- Pages inside a page (pop-up windows, text editors) can be read and used. Before, only a screenshot showed them.

**Smaller results**
- Pages come as whole sentences and table rows, with the main part first.
- Data from Jira and Confluence: lists a third of the size, comments half, Confluence pages two thirds.

**Speed**

| | 5.5.0 | 5.6.0 |
|---|---|---|
| Fill in 6 fields in a background tab | 2.6 to 5.5 s | 0.3 to 0.7 s |
| Screenshot of a background tab | 4.4 s | 0.2 s |
| Open a Google Sheet / Doc / Slides file | 3.7 / 2.5 / 2.0 s | 0.7 / 0.7 / 0.3 s |
| Click that the page reacts to at once | 0.8 s | 0.3 s |
| Public Jira pages | 3 to 4 s, often half empty | 4 to 7 s, complete |

**Fixed**
- A page's own message box or yes/no question froze the tab. Now Gemini gets the text, and a yes needs your OK.
- A link that opens a new tab: Gemini carries on in that tab.
- "Go back" skipped pages that Gemini had opened itself.
- Setup could stop near the end if another program was using the clipboard. Updates now leave the clipboard alone.
- Chats in the Antigravity app: if the app closes an approval by itself, that no longer counts as your "no"; the sidebar asks instead.

**Approvals and safety**
- Chats in the Antigravity app: if your own message asked for exactly that action, you aren't asked again, as in sidebar chats. To check this, the helper looks up your message in the app's chat file on your computer. It doesn't keep or log it.
- Boxes from another site inside a page, such as a payment form: a click on Send, Pay or Delete now asks first, and password fields are refused. In 5.5.0 a click by position got through without a question.

**Good to know**
- The browser's "started debugging this browser" bar shows more often: also while Gemini waits for a page that is slow to fill in.
- The work log (off unless you turned it on) also notes when each step started and whether it changed anything.
- New download: the Autotest checks the installed plugin on your PC and writes a report without page text or names.

## Version 5.7.0
**New: Slack control** (off until you set it up in Settings > Slack)
- Send your own private Slack bot a message, for example from your phone. Gemini does it in the browser on your PC and answers in the thread. A reply in the thread carries on, "stop" ends it.
- Anything that sends, changes, buys or deletes shows **Allow** and **Don't allow** buttons in Slack. This always asks, also when your message said to do it. No answer within about 3 minutes means it isn't done.
- Gemini can post in Slack as you, from any chat, if you allow it during setup. Every message asks first.

**Safety**
- The bot only takes orders from the person who linked it with the number in Settings, and only in their direct chat with it.
- While Slack control is on, Slack's website is closed to Gemini in every chat. Otherwise a web page could talk it into approving things as you. Gemini also can't search or read Slack then. The Slack desktop and phone apps aren't affected.
- Chats from Slack can't use files on your PC, and Antigravity connectors only read there.
- The Slack keys are encrypted for your Windows account and stay on your PC.

**Good to know**
- Your PC must be awake and signed in, with Brave or Chrome open. Messages from while it was off aren't carried out later.
- Your company may need to approve the Slack app. Settings > Slack has the text of the app to show your administrator.
- Not tested yet: a real Slack workspace, and Slack messages with the real Gemini. Tested: a pretend Slack with a real browser. The Autotest checks whether your network lets the helper reach Slack.

## Version 5.8.0
**New: start a chat by forwarding an email** (part of Slack control, off until you set it up in Settings > Slack)
- Forward an email to the address of a private Slack channel. Gemini writes a short summary under it, with what it could do next.
- Tap **Continue**, or reply with what you want, and it goes on in your browser. What you typed above the forwarded email is shown with the button.
- Emails that came while your PC was off are read when it's back (up to 7 days).

**Safety**
- Only emails from the addresses you enter count. Because a sender can be faked, Gemini has no tools at all until you tap or reply.
- Text in the email never counts as your request, and nothing from such a chat is saved to memory or skills. Sites that aren't your work sites ask first.
- While Slack control is on, Gemini can't send email to a Slack channel's address, so it can't give itself work.

**Good to know**
- The bot needs two more permissions for this: `groups:history` and `files:read`. If you set it up with 5.7.0, copy the app text again and install the app again.
- Your Slack workspace must allow incoming email, which needs a paid plan.
- Attachments aren't opened.
- Not tested yet: a real Slack workspace, and real Gemini. The Autotest has a check for both.
