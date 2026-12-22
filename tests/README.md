# Tests

Run from the repo root:

```
node tests/run.js
```

Needs only Node.js (installs the helper's `ws` dependency on first run). Takes about 45 seconds.

| File | What it is |
|------|------------|
| `run.js` | Runs everything, prints ✓/✗ per check, exits non-zero if anything fails. |
| `product.test.js` | Fails if the product name or version is typed anywhere but `product.json`, or the generated copies are stale. |
| `extension.test.js` | Loads `extension/background.js` into a **simulated browser** - a hand-made imitation of the Chrome/Brave extension APIs (tabs, tab groups, storage, debugger, side panel) with fake Gmail/Slack/Jira tabs. Checks group-owned chats (several groups, tabs moved in/out, group closed), working in background tabs, "what changed" reports, site rules, approvals ("you said it", recipient check, once-per-site question after a file was read), Gmail draft-only, Slack Enter, `press_keys`, `fill_form`, `site_api` reads and writes (worklog card, allow-for-chat), question cards, chat history and the icon toggle. |
| `helper.test.js` | Starts the real `server/host.js` on a random port with **fake browsers** (WebSocket clients posing as Brave and Chrome) and the fake Antigravity. Checks two browsers at once, permissions and instructions sent to Gemini, memory, network-error retry, resend after a browser restart, Antigravity-connector detection, connected folders (path safety, search), uploads, skills, light logging and screenshot clean-up. |
| `slack.test.js` | Slack control with the real helper against a **pretend Slack** (web API and connection): linking, who may give orders, answers, buttons, stop, posting as the user, reconnecting. |
| `fake-agy.js` | Stand-in for the Antigravity CLI. Speaks agy's real stream-json format and calls the MCP relay like the real one. Prompts containing `NETFAIL` / `REMEMBER` trigger a network error / a memory save. |
| `relay.test.js` | The real `server/server.js` against a stand-in helper: shared connection, Allow / Don't allow in the app, cancelled calls, helper restarts. |
| `uninstall.test.js` | Runs the real uninstaller script on a throwaway profile (Windows only). |
| `autotest.test.js` | The autotest for other computers (`installer/autotest.js`) with a fake browser and fake Antigravity, including that its report leaks nothing. |
| `bench.js` | Not part of `run.js`. `node tests/bench.js [rounds] [brave\|chrome]` runs the autotest's browser part on the code in this repo, in a headless browser of its own: real pages, clicks and times, before anything is installed (about 40 seconds). |
| `lib.js` | `check()` / `sleep()` helpers. |

**What these can't catch:** the real layout of Gmail, Slack, NetSuite etc. (the approval cards read fields from those pages), and real Antigravity behaviour beyond the format copied from `host.log`. Test those by hand after a release.
