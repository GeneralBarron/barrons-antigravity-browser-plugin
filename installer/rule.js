// Writes the Antigravity rule that comes with the plugin (installer/agy-plugin/rules/AGENTS.md): the shared browser
// instructions from server/tools.js plus the part for chats in the Antigravity app. Run by sync.py (so by every build).
const fs = require('fs');
const path = require('path');
const { SHARED } = require('../server/tools');

const RULE = `# The user's own browser

The auto-browser tools work in the user's own Brave or Chrome, signed in as them, only on the tabs in your own red tab group.

${SHARED}

## Chats in the Antigravity app only (skip this if you were told you are in the browser sidebar)

- Connectors first: if another connector or plugin you have covers the service (Gmail, Drive, Docs, Sheets, Calendar, Atlassian...), use it to search, read or draft. Use auto-browser when none covers the site or task (NetSuite, Tempo, internal sites...), when it fails or can't do the step, when the task needs the website itself, or when the user asks for the browser.
- For websites use auto-browser, not the built-in browser, unless the user asks for that by name.
- Start each new browser task with start_task: a 2-4 word title and the url of the first page. Keep the same group for follow-ups. If it says Brave and Chrome are both open, ask the user which one, then call it again with browser set.
- Sending, submitting, buying, deleting and other changes wait for the user's Allow / Don't allow (here in the app or in the browser sidebar). Not needed when the user asked for exactly that: pass user_said = their own words from this chat, verbatim.
- Ask the user questions in this chat, not with ask_user (that shows in the browser).
- If a tool says the browser isn't connected, ask the user to open Brave or Chrome.
`;
module.exports = { RULE };
if (require.main === module) {
  const file = path.join(__dirname, 'agy-plugin', 'rules', 'AGENTS.md');
  if (fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') !== RULE) { fs.writeFileSync(file, RULE); console.log('updated installer/agy-plugin/rules/AGENTS.md'); }
}
