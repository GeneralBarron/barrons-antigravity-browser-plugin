# To-do

ON HOLD (Andrew, 2026-12-21): everything not marked DONE, while he tests Antigravity's own browser tools.

DONE in 5.1.7: bug 1, bug 2, extension reloads itself after an update (see PLAN.md).

Nothing below is built yet. Build in this order unless Andrew says otherwise.

## Bugs
1. ~~First icon click doesn't group the tab or open the sidebar~~ - FIXED 5.1.7 (cause: the "tab moved into a group"
   handler ran before the new chat knew its group and closed the sidebar; also retries grouping ~3 s, says so if it fails).
2. ~~Out of weekly limit looks like a network error~~ - FIXED 5.1.7 (quota checked before retrying; plain message with
   reset time and a model with quota left; warning before sending at 98%+).

## Installer
3. **Install dependencies automatically** - BUILT in 5.1.2, waiting for Andrew's clean-install test.
   Node LTS downloaded + SHA256-checked into the install folder if missing (or older than 18); agy installed in its own
   scope (Google's script turns on strict mode), then sign-in window with Business-account hint (skipped if `agy usage`
   works); setup stops early with Brave/Chrome links if neither is installed; `installer/dev-setup.cmd` for the dev PC.
   Check in the clean test: does `agy usage` exit non-zero when signed out (used to detect sign-in)?
   5.1.4: also offers the Antigravity app (optional): winget `Google.AntigravityIDE --scope user` (no admin), else
   opens antigravity.google/download. Clean test 2026-12-19: agy install + sign-in, app via winget, helper, MCP
   registration and steps page all worked. `agy usage` exits 0 when signed in (signed-out exit code still unchecked).
   5.1.5: app downloads in the background while the browser steps open; setup waits for it at the end.
   5.1.6: the optional app is the Antigravity chat app (antigravity-hub, "Agentic Desktop Application"), not the IDE:
   link scraped from antigravity.google/download, must be signed by Google LLC, installed per user with `/S /currentuser`.
   `GB_AUTO=y|n` runs setup without questions or browser pages (used to test updates).
   No more PATH warning from Google's agy script (folder added to PATH first).
   DONE in 5.3.0: launch the Antigravity app when setup has just installed it (not on updates / when it was already there).
4. **Extensions page step** - BUILT in 5.1.3, waiting for Andrew's clean-install test. Browsers ignore every
   `brave://`/`chrome://` URL given on the command line (tested), so Setup opens a local page
   (`installer/setup-help.html` -> `<install folder>\setup-help.html`) in Brave and/or Chrome with the steps and Copy
   buttons for the extensions address and the folder path; update mode shows the reload steps instead.

## First run
5. DONE in 5.3.0. **"Before you start" page** shown once: what Gemini can/can't do, where data goes (Gemini/Antigravity; Google speech
   for dictation in Chrome), approvals and site rules, user stays responsible. Tick to accept; store accepted version;
   show again only if the text changes.
6. DONE in 5.3.0. **First-time sidebar walkthrough**: tab groups & multiple chats, background work / Show tab, approvals & "you said
   it", question cards, attachments & folders, mic, History (pin/rename), memory & skills, settings, quota.
   Skippable; replay from Settings or a help button.

## Sidebar
7. DONE in 5.2.1. **Merge Model and Effort menus.** Effort = model variant. One Model menu (base models) + an Effort menu with only
   the levels that model offers (`agy -p "/effort" --output-format json`); hide for fixed-effort models. Send only the
   variant - never conflicting `--model` + `--effort`.
8. DONE in 5.2.1, % REMOVED in 5.3.2 (not exact per chat; exact tokens shown instead). **"% of weekly limit" instead of tokens.** Record quota % before/after each task: "This task used about X% of your
   weekly limit" on the finished turn + running total for the chat (tokens in a tooltip). Gentle notice when a chat
   gets long: slower, uses more of the limit, may lose early details; suggest a new chat (memory & skills carry over).
9. DONE in 5.2.1. **"Continue in a new chat" button** (with the long-chat notice): Gemini writes a short handoff (goal, done, left,
   key IDs/URLs, open questions); start a fresh agy conversation in the same tab group with it; old chat stays in
   History, linked. Hover text with pros (faster, less of the limit, less mix-up) and cons (only the summary carries
   over, small details may be lost, earlier pages/screenshots not seen unless reopened; old chat in History).
10. DONE in 5.3.0. **Projects / folders in History**: group chats by topic; a project can hold standing notes/instructions and
    preferred sites given to every chat in it; "New chat" inside a project; projects can be pinned.
11. DONE in 5.3.0. **Hand-drawn flat icons** for attach and microphone (our own SVGs, cartoonish Noun-Project style, no third-party
    icons), light/dark themes; mic turns red while listening.
12. DONE in 5.2.0 (groups named after the chat, default "Antigravity"). **Name the tab groups "Antigravity" instead of "Gemini"** (less confusing). Group title, sidebar/UI text, setup
    steps page, docs and tests that say "Gemini group". Keep the red colour. Wait for the next full batch.

## Antigravity app (approved 2026-12-19)
13. **Start browser work from the Antigravity chat app.** BUILT in 5.1.8 (helper + extension; plugin packaging still open). The app and agy share `~/.gemini/config/mcp_config.json`,
    where Setup already registers `auto-browser`. Helper: accept tool calls with no sidebar session (no `GB_SESSION`),
    open a new red group for them, show progress/approvals in that group's sidebar. Ship it as an Antigravity plugin
    (skill with how to use the browser tools + the MCP server) if that installs cleanly. Also the way Claude tests in
    Andrew's real browser (agy -p ... -> auto-browser -> real Brave).
14. DONE in 5.3.2 (Andrew approved). **Review folders/files and connector classes.** RECOMMENDATION:
    keep attachments and connected local folders in the extension (they serve sidebar chats; agy may only read those
    folders); app chats use the app's own files. Drive folders: keep, but prefer the app's Google Drive connector when
    present (already offered to sidebar chats). Keep the two classes - "through your browser" (website + know-how, works
    everywhere, even on locked-down PCs) and "through Antigravity" (API/MCP, faster for reading) - renamed in Settings to
    those plain words. Original note: Do connected local/Drive folders and attachments still belong in
    the extension, or in the Antigravity app? Re-check "browser connection" vs "Antigravity connector". Recommend first.
15. ~~Sidebar default size too big~~ - it's the panel width, which only the browser controls (no extension API).
    Drag the panel's left edge once; Brave/Chrome remember the width for all sidebars. The layout works down to ~320 px.

## Ideas not approved yet (ask first)
- Read and use boxes from other sites inside a page (apps in Jira or Confluence, embedded forms). Now only a screenshot shows them, which costs two
  extra steps. The way in is there since 5.6 (`run(..., frameId)`, `inspectAt`). Build it if the autotest's report shows such boxes.
- Enter in an open drop-down list without approval (it picks an entry, but the form around it has a Save button, so it asks).
- Flash the browser's taskbar button when an approval waits there.
- Start a chat from the Antigravity app and have it use the user's browser tabs (register `auto-browser` in the app's
  MCP config; helper accepts requests with no sidebar, opens a new Gemini group, shows progress/approvals in the sidebar).

16. BUILT in 5.3.4 (some accounts don't have Remote Control - the app-side approval still applies): **Approve from the phone** (found 2026-12-19). With Remote Control, a task started from the phone stops at
    approval cards, which only show in the browser sidebar on the computer. Idea: a second approval path that the
    app itself shows (not Gemini's own answer - it must stay the user's click).
    5.3.4: app chats also ask in the Antigravity app itself (MCP elicitation: Allow / Don't allow, shown by the app -
    Gemini never sees or answers it); first answer (app or sidebar) wins. agy gives up on a tool call after 3 min, so
    app-chat approvals wait 170 s, then Gemini is told to ask the user and retry. Headless agy leaves the question
    unanswered (fails closed).

## Backlog
24. **Check with real Gemini tasks** (not done yet for 5.5.0 and 5.6.0): `node tests/smoke.js`, or `dist/Autotest <name>.cmd` on another PC;
    from 5.6.0 also: whether the app still closes approvals by itself, and whether its chat file is found (host.log: "found the app chat");
    that Gemini no longer reads the tool schema files first; that a file read shows up as `read_file`/`view_file` in agy's events
    (host.log: "a local file was read"), as the once-per-site question depends on it.
17. **Clean Windows account install test** (Andrew, 2026-12-19: later). New user, no Node/agy/app: run the Setup .cmd,
    check every step, the help page, the app launch, first sidebar chat.
18. **Trial**: turn on Settings > Log file > "Work log for improvements" for a few days of normal use and go through
    `%LOCALAPPDATA%\<folder>\work-log\*.jsonl` (never commit these files). Look for slow/repeated tasks -> optimisations and skills.
19. DONE in 5.3.13. **Quota bar label** (Andrew, 2026-12-19, don't build yet): show "Weekly limit used" instead of agy's bucket name
    "Weekly Limit Remaining" - the bar fills up as it's used (it already shows "% used").
20. DONE in 5.3.13. **"Antigravity's choice" model** (Andrew, 2026-12-19, don't build yet): rename the model menu's "Default" to
    "Antigravity's choice", with hover text: no model is sent, Antigravity picks (it doesn't say which); the org admin
    decides which models are allowed. Keep it as the safe fallback: if a chat's chosen model is no longer offered
    (admin removed it), switch to Antigravity's choice automatically with a short notice instead of failing.
21. **Refresh: Antigravity App first, plugin fills gaps** (Andrew, 2026-12-19, analysis done, not decided).
    Fact: on work accounts the app's own `/browser` drives the user's desktop Google Chrome (v144+) via remote
    debugging (Chrome DevTools MCP), with the user's sign-ins - no tab group, no send/submit approvals, only a site
    allowlist; not Brave. `/browser` itself not tested yet.
    Plan if we go ahead: move memory -> Antigravity rules file, skills -> SKILL.md, site know-how -> skills in our
    plugin, projects -> Antigravity projects (agy --project), drop connected folders; use the user's Antigravity
    permission settings (forward agy's own allow prompts to the sidebar) instead of our fixed list; keep tab group,
    approvals, never-sign-in, draft-only, background tabs. Sidebar chat history must stay (CLI chats aren't in the app).
    Decide after testing `/browser`: if it works and approvals aren't needed, the plugin's value is Brave
    + approvals + in-browser chat.
22. DONE in 5.3.13 (rate-limit errors guessed from the usual 429/RESOURCE_EXHAUSTED wording - check a real one). **Quota with a Google Cloud project account** (Andrew, 2026-12-21, bug). After switching agy to a company
    Google Cloud project, the sidebar shows `Error: no quota summary is available for this account` and "Using: -".
    `agy usage` has no weekly-limit summary for Cloud-project/enterprise billing (usage is billed to the project).
    Detect this and show a plain note instead of an error, e.g. "Billed to your company's Google Cloud project - no
    weekly limit to show", hide the bars and the near-limit warnings, and keep the per-chat token count. Make sure the
    quota-exhausted handling (#2) doesn't misread this as "out of quota". Check "Using: -" still shows the model.
    Also check what limit/rate errors look like on a Cloud project (e.g. 429 / resource exhausted) and show those plainly.
23. DONE in 5.3.13 (banner + Open Antigravity app; no deep link to the conversation and no Remote Control link yet). **Chats started from the Antigravity app: don't pretend to be the chat - link to it** (Andrew, 2026-12-21).
    Today the sidebar shows "Request from the Antigravity app" plus its own Model/Effort menus, which don't match what
    the app uses (app was on Gemini Carbon Medium). Andrew: showing only part of the text makes no sense.
    No simple supported way to mirror the app's text: tool calls don't carry it, the app's conversation files are
    undocumented (protobuf - brittle), and having Gemini copy every update into the sidebar costs tokens.
    Decided direction:
    - For app chats the sidebar is an **activity + approvals panel**: header "This chat is in the Antigravity app",
      the steps it took in this tab group, approval/question cards, receipts. No fake user message, no Model/Effort
      menus, no quota (say "Model and usage: see the Antigravity app"). Chat box disabled or relabelled.
    - **"Open in Antigravity app" button**: helper brings the app window to the front (launch/focus the installed app;
      it's single-instance). There's no documented deep link to a specific conversation - re-check `antigravity://`
      handlers on Windows (registry HKCU\Software\Classes) before giving up.
    - If Remote Control is on, optionally also offer "Open in browser": https://antigravity.google.com/r/<instance-id>
      (?p=c%2F<conversation-id> when the conversation id is known - check whether the brain/<id> path in the app's
      tool calls or screenshot paths reveals it). Instance id from `agy remote-control status`.
    - Keep sends/submits/changes ALWAYS asking for app chats.

## Slack control
24. BUILT in 5.7.0. **Slack control** (Andrew, 2026-12-22): message a private Slack bot, the helper runs it in the browser. Still to check for real: a real
    Slack workspace, a work network, whether Slack marks messages that other apps post in the user's name (`bot_id`/`app_id`; the helper skips those),
    and that Antigravity really refuses `read_file` in a chat from Slack.
    Left out on purpose: searching or reading Slack, files to or from Slack, alerts from Antigravity app chats.
25. BUILT in 5.8.0. **Start a chat from a forwarded email** (Andrew, 2026-12-22). Still to check for real: what Slack's email messages look like now (built from a sample
    of 2022: `files[0].mode === 'email'` with `from` and `plain_text`), whether two extra permissions are enough, whether the company allows incoming email.
    Left out on purpose: attachments, and starting without the tap (Andrew: no). Idea, not approved: `agentapi new-conversation`, so that Slack and emails open chats in the Antigravity app.
