// Built-in connectors.
// Each connector = know-how for using an app through its website (the "browser connection"),
// plus patterns for recognising an "Antigravity connector" (an official MCP server that IT has set up
// in Antigravity) for the same app.

const CONNECTORS = [
  {
    id: 'gmail', name: 'Gmail', sites: ['mail.google.com'], it: /gmail/i,
    does: 'Searches and reads email (keeps unread ones unread), writes drafts and replies.',
    howto: (o) => [
      'Gmail (mail.google.com): to search, open https://mail.google.com/mail/u/0/#search/<url-encoded Gmail query> ' +
      '(operators: from:, to:, subject:, after:YYYY/MM/DD, before:, is:unread, has:attachment, label:) instead of clicking through menus.',
      'Opening an email in Gmail marks it read. Before opening an email, note whether it is unread (its row is bold / says unread). ' +
      'After reading an email that was unread, put it back to unread with the "Mark as unread" button (find_elements "Mark as unread"), ' +
      'unless the user asked you to mark it read.',
      'To write: use the Compose button or Reply, fill To / Subject / body, then click Send.',
      o.draftOnly ? 'DRAFT-ONLY IS ON: never click Send in Gmail. Leave the email as a draft and tell the user it is ready in Drafts.' : '',
    ],
  },
  {
    id: 'calendar', name: 'Google Calendar', sites: ['calendar.google.com'], it: /calendar/i,
    does: 'Searches your calendar and creates invites with guests and a Meet link.',
    howto: () => [
      'Google Calendar: search with https://calendar.google.com/calendar/u/0/r/search?q=<url-encoded text>. ' +
      'To create an invite, open https://calendar.google.com/calendar/u/0/r/eventedit?text=<title>&dates=<YYYYMMDDTHHMMSS>/<YYYYMMDDTHHMMSS>' +
      '&details=<url-encoded>&location=<url-encoded>&add=<email>,<email>&ctz=<IANA time zone> in a tab, check the form, add a Google Meet ' +
      'link with the "Add Google Meet video conferencing" button if wanted, then click Save (Gmail-style "Send" for guests).',
    ],
  },
  {
    id: 'meet', name: 'Google Meet', sites: ['meet.google.com'], it: /meet/i,
    does: 'Makes instant meeting links.',
    howto: () => ['Google Meet: https://meet.new creates an instant meeting link. Meet links on invites are added in Google Calendar.'],
  },
  {
    id: 'drive', name: 'Google Drive, Docs, Sheets & Slides', sites: ['drive.google.com', 'docs.google.com'], it: /drive|docs|sheets|slides/i,
    does: 'Finds files and reads Docs as text and Sheets as tables.',
    howto: () => [
      'Google Drive: search with https://drive.google.com/drive/search?q=<url-encoded text>. On a Google Doc, Sheet or Slides tab, ' +
      'read_page returns the document text / current sheet as CSV. Edit through the website.',
    ],
  },
  {
    id: 'jira', name: 'Jira', sites: ['atlassian.net', 'jira'], it: /atlassian|jira/i,
    does: 'Searches issues fast with JQL, reads details, creates and edits issues, logs time.',
    howto: () => [
      'Jira: to read or search issues, use site_api (GET, with the user\'s login) on the Jira site that is open in a group tab, e.g. ' +
      '/rest/api/3/search/jql?jql=<url-encoded JQL>&fields=summary,status,assignee,priority,updated&maxResults=50 or /rest/api/3/issue/<KEY>. ' +
      'Use JQL such as assignee = currentUser() AND resolution = Unresolved. Changes are one site_api request too: POST /rest/api/3/issue to create, ' +
      'PUT /rest/api/3/issue/<KEY> {"fields":{...}} to edit (long text fields need ADF JSON), POST /rest/api/3/issue/<KEY>/comment, and to log time ' +
      'POST /rest/api/3/issue/<KEY>/worklog {"timeSpentSeconds":11700,"started":"2026-08-17T09:00:00.000+0000","comment":{ADF}} (Tempo shows Jira worklogs). ' +
      'If the site needs fields you don\'t know, use its Create button.',
    ],
  },
  {
    id: 'confluence', name: 'Confluence', sites: ['atlassian.net/wiki', 'confluence'], it: /atlassian|confluence/i,
    does: 'Searches and reads pages fast; edits on the site.',
    howto: () => [
      'Confluence: search with site_api GET /wiki/rest/api/search?cql=<url-encoded CQL>&limit=25 (e.g. text ~ "budget" AND type = page), ' +
      'read a page with /wiki/api/v2/pages/<id>?body-format=view (comes as plain text). Edit pages through the website (the API replaces the whole page).',
    ],
  },
  {
    id: 'netsuite', name: 'NetSuite', sites: ['netsuite.com'], it: /netsuite/i,
    does: 'Runs searches and saved searches and reads results, exporting to CSV.',
    howto: () => [
      'NetSuite: searches live under Reports/Lists > Search (search.nl?searchtype=<Type>). Saved searches: /app/common/search/savedsearchlist.nl. ' +
      'On a results page, prefer the Export - CSV button or read_page over screenshots. Remember the user\'s employee and common searches in memory.',
    ],
  },
  {
    id: 'slack', name: 'Slack', sites: ['app.slack.com', 'slack.com'], it: /slack/i,
    does: 'Searches messages and posts in channels and DMs on the Slack website.',
    howto: () => [
      'Slack: use the Slack website (https://app.slack.com, same login as the desktop app). Search with the search bar ' +
      '(from:@name, in:#channel, after:YYYY-MM-DD). To message someone, open the DM or channel, type in the message box and press Enter.',
    ],
  },
  {
    id: 'miro', name: 'Miro', sites: ['miro.com'], it: /miro/i,
    does: 'Reads boards from screenshots and makes small edits.',
    howto: () => ['Miro: boards are drawn on a canvas - read them with screenshots and use click_at for simple edits. Keep edits small.'],
  },
];

const DEFAULTS = Object.fromEntries(CONNECTORS.map((c) => [c.id, { enabled: true }]));

// Returns connector know-how for the enabled connectors.
// Does a connector cover this address (or bare host name)?
function covers(c, where) {
  const w = String(where || '').toLowerCase().replace(/^https?:\/\//, '');
  return !!w && c.sites.some((site) => w.includes(site.split('/')[0]) || w.includes(site));
}
// Know-how lines. With `hosts` (the sites in the chat's tab group), only those sites get their full know-how up front
// - the rest comes with the page when Gemini opens it (tipsFor) - which keeps every model round smaller.
// Safety lines (draft-only) are always included.
function connectorNotes(opts = {}, hosts = null) {
  const lines = [], later = [];
  for (const c of CONNECTORS) {
    const o = { ...DEFAULTS[c.id], ...(opts[c.id] || {}) };
    if (o.enabled === false) continue;
    const all = c.howto(o).filter(Boolean);
    if (!hosts || hosts.some((h) => covers(c, h))) lines.push(...all);
    else { lines.push(...all.filter((l) => /DRAFT-ONLY/.test(l))); later.push(c.name); }
  }
  if (later.length) lines.push(`Know-how for ${later.join(', ')} comes with the page when you open those sites.`);
  return lines;
}
function tipsFor(opts = {}, url) {
  const c = CONNECTORS.find((x) => covers(x, url) && ({ ...DEFAULTS[x.id], ...(opts[x.id] || {}) }).enabled !== false);
  return c ? { id: c.id, lines: c.howto({ ...DEFAULTS[c.id], ...(opts[c.id] || {}) }).filter(Boolean) } : null;
}

// Which connector (if any) an Antigravity connector (MCP server name) belongs to.
function matchConnector(serverName) {
  const c = CONNECTORS.find((x) => x.it.test(serverName));
  return c ? c.id : null;
}

module.exports = { CONNECTORS, DEFAULTS, connectorNotes, matchConnector, tipsFor, covers };
