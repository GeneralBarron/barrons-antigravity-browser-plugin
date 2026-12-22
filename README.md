# Barron's Antigravity Browser Plugin

By Andrew Barron. A Brave/Chrome sidebar that lets Gemini do browser work for you - reading pages, clicking, typing, filling forms - using Google's **Antigravity CLI** (`agy`). Each chat owns one red **Gemini** tab group and can only act on the tabs in it; you can have as many groups (chats) as you like, and Gemini works in its tabs in the background while you use other tabs.

**Name, install folder and version live only in `product.json`.** (Renamed from "Barron's Gemini Auto Browser" in 5.1.1; the old-name remover `installer/uninstall-old-version.cmd` is kept only as a template for a future rename; not built, built to `dist/`.) Change them there, then run `python3 installer/sync.py` (the build does this for you). A test fails if they are typed anywhere else.

**Install or update:** [download the newest Setup file](https://github.com/GeneralBarron/barrons-antigravity-browser-plugin/releases/latest/download/Barrons.Antigravity.Browser.Plugin.Setup.cmd) and double-click it (Windows, no admin rights needed). All versions are under [Releases](https://github.com/GeneralBarron/barrons-antigravity-browser-plugin/releases).

## How it fits together

```
Brave / Chrome                      Your computer
┌───────────────────────┐  ws://127.0.0.1:17890  ┌──────────────────────────┐
│ extension/            │◄──────────────────────►│ server/host.js (helper)  │
│  sidebar, settings,   │        /ext            │  - runs agy per chat     │
│  tab-group tools,     │                        │  - folders, uploads      │
│  approvals, site rules│                        │  - routes tool calls     │
└───────────────────────┘                        └──────────┬───────────────┘
                                                    /mcp     │ spawns
                                               ┌─────────────▼──────────────┐
                                               │ agy (Gemini)               │
                                               │  └ server/server.js (MCP   │
                                               │    relay "auto-browser")   │
                                               └────────────────────────────┘
```

- `extension/` - Manifest V3 extension (fixed ID `lkhalafpflmlokegidccjgpkefejekco`). Sidebar UI, settings page, browser tools, approvals, site rules, real input via the debugger API.
- `server/host.js` - background helper started at sign-in. Accepts one connection per browser (Brave and Chrome at once), keeps memory, skills, company workflows and sites in Antigravity's own files (`~/.gemini/config`, names starting with `abp-`; skills are self-managing: new ones expire after 30 unused days, used ones after 4 months, max 100), connected folders, Drive folders and log settings (`config.json`), and deletes Antigravity screenshots of sidebar chats after 30 days. Talks to the extension, runs one `agy` session per sidebar chat with locked-down permissions (no shell, no file writes; reads only screenshots, dropped files and connected folders).
- `server/connectors.js` - built-in connectors (Gmail, Calendar, Meet, Drive/Docs/Sheets/Slides, Jira, Confluence, NetSuite, Slack, Miro): website know-how + matching of Antigravity connectors.
- `server/server.js` - MCP relay that `agy` launches as the `auto-browser` server; forwards tool calls to the helper.
- `server/appchat.js` - looks up what the user typed in an Antigravity app chat, so "you asked for it" counts there too.
- `installer/` - `installer.ps1` (install/update/uninstall, no admin), `stub.cmd`, `sync.py` (copies `product.json` everywhere) and `build.py`, which produces the single double-click `dist/<name> Setup.cmd`.

## Slack control (optional)
Settings > Slack has the steps. The user makes a private Slack app from the text shown there and pastes its keys. The helper opens the
connection to Slack itself (Socket Mode), so there is no open port and no server. A direct message to the bot starts a chat in a new red tab
group, a reply in its thread goes on with it, "stop" ends it. Approvals are buttons in the thread. One Slack app per person and PC: with
two PCs on one app, Slack gives each message to either of them.

Forwarded emails (optional): a private Slack channel has an email address. An email the user forwards there gets a summary in its thread, made without
any tools. A tap on Continue, or a reply, turns it into a normal chat from Slack in a new red tab group. Emails from other addresses are ignored.

## Requirements

- Windows, Node.js (LTS), Antigravity CLI (`agy`), Brave or Chrome with Developer mode allowed.

## Test

```
node tests/run.js
```

See [tests/README.md](tests/README.md). Run before every release.

## Build

```
python3 installer/build.py
```

## Install / update

Run `Barrons Antigravity Browser Plugin Setup.cmd`. First install: Load unpacked from `%LOCALAPPDATA%\BarronsAntigravityBrowserPlugin\extension` (the path is copied for you). Updates: run Setup, then click reload on the extension.

Logs: `%LOCALAPPDATA%\BarronsAntigravityBrowserPlugin\host.log` (steps and tools only unless Settings → Log file → Detailed log is on; rotates at 5 MB)

See [PLAN.md](PLAN.md) for what's next.
