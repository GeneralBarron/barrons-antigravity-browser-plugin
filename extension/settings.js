// Settings page. Product name/version: product.js.
const APP = self.PRODUCT.name;
const $ = (id) => document.getElementById(id);
document.title = `Settings - ${APP}`;
$('appname').textContent = APP;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const send = (type, extra = {}) => chrome.runtime.sendMessage({ type, ...extra });
const DEFAULTS = { approveRisky: true, autoApproveExplicit: true, inputMode: 'real', siteRules: [], connectors: {}, it: {} };
let settings = { ...DEFAULTS };
let folders = [];
let driveFolders = [];
let itServers = [], plugins = [];
let connectorList = [];

function status(t, err) { $('status').textContent = t; $('status').className = err ? 'muted err' : 'muted'; }
async function saveSettings() { await chrome.storage.local.set({ settings }); status('Saved.'); }

// ---------- folders (stored by the helper, which enforces them) ----------
function drawFolders() {
  $('folders').innerHTML = folders.length
    ? folders.map((f, i) => `<div class="item"><span class="p">📁 ${esc(f)}</span><button class="ghost small" data-rm="${i}">Remove</button></div>`).join('')
    : '<div class="empty-note">No folders connected.</div>';
}
function drawDrive() {
  $('drivefolders').innerHTML = driveFolders.map((f, i) => `<div class="item"><span class="p">🟢 Drive: <a href="${esc(f.url)}" target="_blank">${esc(f.name)}</a></span>
    <button class="ghost small" data-rmd="${i}">Remove</button></div>`).join('');
}
$('drivefolders') && ($('drivefolders').onclick = async (e) => {
  const i = e.target.dataset.rmd;
  if (i == null) return;
  const r = await send('set_drive_folders', { driveFolders: driveFolders.filter((_, j) => j !== Number(i)) });
  if (r && !r.error) { driveFolders = r.driveFolders || []; drawDrive(); status('Saved.'); }
});
async function setFolders(list) {
  const r = await send('set_folders', { folders: list });
  if (!r || r.error) return status((r && r.error) || 'Could not reach the helper.', true);
  folders = r.folders || [];
  drawFolders();
  status(r.bad && r.bad.length ? `Not found, skipped: ${r.bad.join(', ')}` : 'Saved. New chats can use these folders.', !!(r.bad && r.bad.length));
}
$('folders').onclick = (e) => { const i = e.target.dataset.rm; if (i != null) setFolders(folders.filter((_, j) => j !== Number(i))); };
$('pickFolder').onclick = async () => {
  status('A folder picker opened - it may be behind this window.');
  const r = await send('pick_folder');
  if (r && r.path) setFolders([...folders, r.path]);
  else status(r && r.error ? r.error : 'No folder chosen.', !!(r && r.error));
};
$('addFolder').onclick = () => { const p = $('folderPath').value.trim().replace(/^"|"$/g, ''); if (p) { $('folderPath').value = ''; setFolders([...folders, p]); } };

// ---------- site rules ----------
const RULE_NAMES = { allow: 'Allow', ask: 'Ask first', never: 'Never' };
function drawRules() {
  const r = settings.siteRules || [];
  $('rules').innerHTML = r.length ? r.map((x, i) => `<div class="item"><span class="p">${esc(x.site)}</span>
      <select data-i="${i}">${Object.entries(RULE_NAMES).map(([v, n]) => `<option value="${v}" ${v === x.rule ? 'selected' : ''}>${n}</option>`).join('')}</select>
      <button class="ghost small" data-rm="${i}">Remove</button></div>`).join('')
    : '<div class="empty-note">No site rules yet.</div>';
}
$('rules').onchange = (e) => { const i = e.target.dataset.i; if (i != null) { settings.siteRules[i].rule = e.target.value; saveSettings(); } };
$('rules').onclick = (e) => { const i = e.target.dataset.rm; if (i != null) { settings.siteRules.splice(Number(i), 1); drawRules(); saveSettings(); } };
$('addRule').onclick = () => {
  let site = $('ruleSite').value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, '');
  if (!site) return;
  settings.siteRules = [...(settings.siteRules || []).filter((x) => x.site !== site), { site, rule: $('ruleType').value }];
  $('ruleSite').value = '';
  drawRules(); saveSettings();
};

// ---------- safety & input ----------
$('approveRisky').onchange = () => { settings.approveRisky = $('approveRisky').checked; saveSettings(); };
$('autoApproveExplicit').onchange = () => { settings.autoApproveExplicit = $('autoApproveExplicit').checked; saveSettings(); };
document.querySelectorAll('input[name=input]').forEach((r) => { r.onchange = () => { settings.inputMode = r.value; saveSettings(); }; });

// ---------- memory ----------
let memItems = [];
function drawMemory() {
  $('memory').innerHTML = memItems.length ? memItems.map((m) => `<div class="item" data-id="${esc(m.id)}"><span class="p">${m.site ? `<i>[${esc(m.site)}]</i> ` : ''}${esc(m.text)}
      <span class="src">${m.source === 'gemini' ? '· saved by Gemini' : ''}</span></span>
      <button class="ghost small" data-edit="1">Edit</button><button class="ghost small" data-del="1">Delete</button></div>`).join('')
    : '<div class="empty-note">Nothing remembered yet.</div>';
}
$('memory').onclick = async (e) => {
  const row = e.target.closest('.item'); if (!row) return;
  const id = row.dataset.id;
  if (e.target.dataset.del) { const r = await send('delete_memory', { id }); if (r && r.items) { memItems = r.items; drawMemory(); status('Deleted.'); } }
  if (e.target.dataset.edit) {
    const m = memItems.find((x) => x.id === id);
    row.innerHTML = `<input class="edit" value="${esc(m.text)}"><button class="ghost small" data-save="1">Save</button>`;
    row.querySelector('[data-save]').onclick = async () => {
      const r = await send('update_memory', { id, text: row.querySelector('input').value });
      if (r && r.items) { memItems = r.items; drawMemory(); status('Saved.'); }
    };
  }
};
$('addMem').onclick = async () => {
  const text = $('memText').value.trim(); if (!text) return;
  const r = await send('add_memory', { text, site: $('memSite').value.trim() || undefined });
  if (r && r.items) { memItems = r.items; drawMemory(); $('memText').value = ''; $('memSite').value = ''; status('Saved.'); }
  else status((r && r.error) || 'Could not reach the helper.', true);
};

// ---------- skills ----------
let skillItems = [];
function drawSkills() {
  const ago = (t) => { const d = Math.round((Date.now() - t) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : `${d} days ago`; };
  $('skills').innerHTML = skillItems.length ? [...skillItems].sort((a, b) => (b.pinned - a.pinned) || (b.lastUsed - a.lastUsed)).map((k) => `<div class="item" data-id="${esc(k.id)}">
      <span class="p"><i>${esc(k.site)}</i> · <b>${esc(k.title)}</b>
      <span class="src">· ${k.state === 'learned' ? 'learned' : 'new'} · used ${k.uses}× · last ${ago(k.lastUsed)}</span>
      <details><summary class="src">Steps</summary><pre class="raw">${esc(k.steps)}</pre></details></span>
      <button class="ghost small" data-pin="1">${k.pinned ? 'Unpin' : 'Pin'}</button><button class="ghost small" data-del="1">Delete</button></div>`).join('')
    : '<div class="empty-note">No skills yet. Gemini saves them after finishing tasks.</div>';
}
$('skills').onclick = async (e) => {
  const row = e.target.closest('.item'); if (!row) return;
  const id = row.dataset.id, k = skillItems.find((x) => x.id === id);
  let r;
  if (e.target.dataset.pin) r = await send('update_skill', { id, pinned: !k.pinned });
  if (e.target.dataset.del) r = await send('delete_skill', { id });
  if (r && r.items) { skillItems = r.items; drawSkills(); status('Saved.'); }
};
$('workLog').onchange = async () => {
  const r = await send('set_worklog', { on: $('workLog').checked });
  status(r && !r.error ? (r.workLog ? 'Work log on.' : 'Work log off.') : 'Could not reach the helper.', !r || !!r.error);
};
$('openWorkLog').onclick = () => send('open_worklog');
$('detailedLog').onchange = async () => {
  const r = await send('set_logging', { detailed: $('detailedLog').checked });
  status(r && !r.error ? 'Saved.' : 'Could not reach the helper.', !(r && !r.error));
};

// ---------- connectors & Antigravity connectors ----------
function drawConnectors() {
  const cs = settings.connectors || {};
  const itOn = Object.entries(settings.it || {}).filter(([, v]) => v && v.enabled).map(([n]) => n);
  $('connectors').innerHTML = connectorList.map((c) => {
    const o = cs[c.id] || {};
    const it = itServers.filter((x) => x.connector === c.id && itOn.includes(x.name));
    // Which one is used when Antigravity has one too - said in plain words on the connector itself
    const appSide = [...itServers.filter((x) => x.connector === c.id).map((x) => x.plugin || x.name),
                     ...plugins.filter((p) => p.connector === c.id && !p.off && !p.servers.length).map((p) => p.name)];
    const uses = o.enabled === false ? '' : it.length
      ? `The ${[...new Set(it.map((x) => x.plugin || x.name))].join(', ')} plugin is used first, everywhere. This connector is the backup.`
      : appSide.length ? `In app chats the ${[...new Set(appSide)].join(', ')} plugin is used first. In sidebar chats, this connector.` : '';
    return `<div class="conn" data-id="${c.id}"><div><div class="nm">${esc(c.name)}</div>
        <div class="stat">${o.enabled === false ? 'Off' : esc(c.does || '')}</div>${uses ? `<div class="uses">↳ ${esc(uses)}</div>` : ''}</div>
      <label class="switch"><input type="checkbox" data-c="enabled" ${o.enabled === false ? '' : 'checked'}> On</label>
      ${c.id === 'gmail' ? `<div class="opts"><label class="switch"><input type="checkbox" data-c="draftOnly" ${o.draftOnly ? 'checked' : ''}> Draft only - Gemini never clicks Send in Gmail</label></div>` : ''}
    </div>`;
  }).join('');
  $('itlist').innerHTML = itServers.length ? itServers.map((x) => {
    const v = (settings.it || {})[x.name] || {};
    return `<div class="item" data-n="${esc(x.name)}"><span class="p"><b>${esc(x.plugin || x.name)}</b> <span class="src">${x.plugin ? '' : 'added in Antigravity settings · '}can be used from the sidebar</span>
      <br><span class="why">${v.enabled ? '✓ On in sidebar chats' + (v.allowChanges ? ' (can make changes)' : ' (read only)') : 'Works in app chats. Switch on to use it in sidebar chats too.'}</span></span>
      <label class="switch"><input type="checkbox" data-i="enabled" ${v.enabled ? 'checked' : ''}> Use in sidebar</label>
      <label class="switch"><input type="checkbox" data-i="allowChanges" ${v.allowChanges ? 'checked' : ''}> Allow changes</label></div>`;
  }).join('') : '';
  const cli = plugins.filter((p) => !p.servers.length);
  $('pluginlist').innerHTML = cli.map((p) => `<div class="item apponly" title="This plugin runs as a program on your computer. Sidebar chats aren't allowed to run programs, so it can't be used from the sidebar."><span class="p"><b>${esc(p.name)}</b>${p.desc ? ` <span class="src">${esc(p.desc)}</span>` : ''}
    <br><span class="why">🚫 ${p.off ? 'Switched off in the Antigravity app.' : 'Only works in chats started from the Antigravity app - not from the sidebar.'}</span></span></div>`).join('');
  if (!itServers.length && !cli.length) $('itlist').innerHTML = '<div class="empty-note">No plugins yet. Add them in the Antigravity app (Customizations → Plugins), then press Refresh.</div>';
}
async function loadPlugins() {
  const cfg = await send('get_config');
  if (cfg && !cfg.error) { itServers = cfg.itServers || []; plugins = cfg.plugins || []; connectorList = cfg.connectors || connectorList; drawConnectors(); }
  return cfg;
}
$('refreshPlugins').onclick = async () => { const c = await loadPlugins(); status(c && !c.error ? 'Up to date.' : 'Could not reach the helper.', !(c && !c.error)); };
window.addEventListener('focus', () => loadPlugins());   // back from the Antigravity app: show what was added
$('connectors').onchange = (e) => {
  const id = e.target.closest('.conn').dataset.id, k = e.target.dataset.c;
  settings.connectors = { ...(settings.connectors || {}), [id]: { ...((settings.connectors || {})[id] || {}), [k]: e.target.checked } };
  saveSettings(); drawConnectors();
};
$('itlist').onchange = (e) => {
  const n = e.target.closest('.item').dataset.n, k = e.target.dataset.i;
  settings.it = { ...(settings.it || {}), [n]: { ...((settings.it || {})[n] || {}), [k]: e.target.checked } };
  saveSettings(); drawConnectors();
};

// ---------- defaults ----------
let chosenModel = () => '';
$('replayTour').onclick = () => chrome.storage.local.set({ termsAccepted: 0, tourDone: false }).then(() => status('The intro shows next time you open the sidebar.'));
$('model').addEventListener('modelchange', () => chrome.storage.local.set({ model: chosenModel(), effort: '' }).then(() => status('Saved.')));

(async () => {
  const st = await chrome.storage.local.get(['settings', 'model', 'models', 'modelNames']);
  settings = { ...DEFAULTS, ...(st.settings || {}) };
  $('approveRisky').checked = settings.approveRisky !== false;
  $('autoApproveExplicit').checked = settings.autoApproveExplicit !== false;
  const radio = document.querySelector(`input[name=input][value=${settings.inputMode === 'simulated' ? 'simulated' : 'real'}]`);
  if (radio) radio.checked = true;
  drawRules();
  chosenModel = modelMenus($('model'), $('effort'), st.models || [], st.modelNames || {}, st.model || '');
  const cfg = await send('get_config');
  if (cfg && !cfg.error) {
    folders = cfg.folders || []; driveFolders = cfg.driveFolders || []; itServers = cfg.itServers || []; plugins = cfg.plugins || []; connectorList = cfg.connectors || [];
    drawFolders(); drawDrive(); drawConnectors();
    const mem = await send('get_memory'); memItems = (mem && mem.items) || []; drawMemory();
    if (mem && mem.file) $('memFile').textContent = mem.file;
    loadWorkflows(); loadSites();
    const sk = await send('get_skills'); skillItems = (sk && sk.items) || []; drawSkills();
    $('detailedLog').checked = !!cfg.detailedLog;
    $('workLog').checked = !!cfg.workLog;
  }
  else {
    const off = `<div class="empty-note">The helper isn't running, so this can't be shown. Start "${esc(APP)}" from the Start menu.</div>`;
    $('folders').innerHTML = off; $('memory').innerHTML = off; $('connectors').innerHTML = off; $('skills').innerHTML = off;
    $('workflows').innerHTML = off; $('sites').innerHTML = off;
  }
  $('about').innerHTML = `<b>${esc(APP)}</b> by ${esc(self.PRODUCT.author)}${self.PRODUCT.email ? ` · <a href="mailto:${esc(self.PRODUCT.email)}">${esc(self.PRODUCT.email)}</a>` : ''}<br>Extension ${esc(self.PRODUCT.version)}` + (cfg && cfg.version ? ` · helper ${esc(cfg.version)}` : '');
})();


// ---------- company workflows ----------
let wfItems = [];
const day = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function drawWorkflows() {
  $('workflows').innerHTML = wfItems.length ? wfItems.map((w) => `<div class="item" data-id="${esc(w.id)}">
      <span class="p"><b>${esc(w.title)}</b> <span class="src">· saved ${day(w.updated)}${w.when ? ` · used for: ${esc(w.when)}` : ''}</span><br>
      <a class="src" href="${esc(w.url)}" target="_blank" rel="noopener">${esc(w.url)}</a>
      <details data-view="1"><summary class="src">View what was saved</summary><pre class="raw">Loading…</pre></details></span>
      <button class="ghost small" data-refresh="1" title="Read the document again (after it changed)">Refresh</button>
      <button class="ghost small" data-del="1" title="Stop using this workflow in every chat">Delete</button></div>`).join('')
    : '<div class="empty-note">None yet. Paste the address of a document that explains a company process.</div>';
}
async function loadWorkflows() { const r = await send('get_workflows'); wfItems = (r && r.items) || []; drawWorkflows(); }
$('workflows').addEventListener('toggle', async (e) => {
  const d = e.target; if (!d.open || !d.dataset.view) return;
  const id = d.closest('.item').dataset.id;
  const r = await send('workflow_text', { id });
  d.querySelector('pre').textContent = (r && r.text) || '(not found)';
}, true);
$('workflows').onclick = async (e) => {
  const row = e.target.closest('.item'); if (!row || e.target.tagName !== 'BUTTON') return;
  const w = wfItems.find((x) => x.id === row.dataset.id);
  if (e.target.dataset.del) {
    if (!confirm(`Delete "${w.title}"? Gemini stops using it in every chat.`)) return;
    const r = await send('delete_workflow', { id: w.id }); wfItems = (r && r.items) || []; drawWorkflows(); status('Deleted.');
  }
  if (e.target.dataset.refresh) {
    e.target.disabled = true; status('Reading the document again…');
    const r = await send('add_workflow', { url: w.url, when: w.when, id: w.id }).catch((x) => ({ error: String(x) }));
    e.target.disabled = false;
    if (!r || r.error) return status((r && r.error) || 'Could not read it.', true);
    wfItems = r.items || wfItems; drawWorkflows(); status('Refreshed.');
  }
};
$('addWf').onclick = async () => {
  const url = $('wfUrl').value.trim();
  if (!/^https?:\/\//i.test(url)) return status('Paste a full web address (starting with https://).', true);
  $('addWf').disabled = true; status('Reading the document in your browser…');
  const r = await send('add_workflow', { url, when: $('wfWhen').value.trim() }).catch((x) => ({ error: String(x) }));
  $('addWf').disabled = false;
  if (!r || r.error) return status((r && r.error) || 'Could not read it.', true);
  wfItems = r.items || []; drawWorkflows(); $('wfUrl').value = ''; $('wfWhen').value = '';
  status(`Saved "${r.item.title}" - every chat will follow it.`);
};

// ---------- company sites ----------
let siteItems = [], bmFolder = null;
function drawSites() {
  const mine = siteItems.filter((x) => x.from !== 'bookmarks'), bm = siteItems.filter((x) => x.from === 'bookmarks');
  $('sites').innerHTML = (mine.length ? mine.map((x) => `<div class="item" data-url="${esc(x.url)}"><span class="p"><b>${esc(x.name || '')}</b> ${esc(x.url)}</span>
      <button class="ghost small" data-del="1">Delete</button></div>`).join('') : '') +
    (bmFolder ? `<div class="item"><span class="p">📑 Bookmarks folder <b>${esc(bmFolder.name)}</b> <span class="src">· ${bm.length} site(s), kept up to date</span>
      <details><summary class="src">Show</summary>${bm.map((x) => `<div class="src">${esc(x.name || '')} - ${esc(x.url)}</div>`).join('')}</details></span></div>` : '') ||
    '<div class="empty-note">None yet.</div>';
  $('bmDisconnect').hidden = !bmFolder;
}
async function saveSites(sites, extra = {}) {
  const r = await send('set_sites', { sites, ...extra });
  if (!r || r.error) return status((r && r.error) || 'Could not save.', true);
  siteItems = r.sites || []; bmFolder = r.bookmarkFolder || null; drawSites(); status('Saved.');
}
async function loadSites() {
  const r = await send('get_sites'); siteItems = (r && r.sites) || []; bmFolder = (r && r.bookmarkFolder) || null; drawSites();
  const f = await send('bookmark_folders');
  $('bmFolder').innerHTML = '<option value="">Connect a bookmarks folder…</option>' +
    ((f && f.folders) || []).map((x) => `<option value="${esc(x.id)}">${esc(x.name)} (${x.count})</option>`).join('');
}
$('addSite').onclick = () => {
  let url = $('siteUrl').value.trim();
  if (url && !/^https?:\/\//i.test(url)) url = 'https://' + url;
  try { new URL(url); } catch { return status('Enter a web address, e.g. https://yourcompany.atlassian.net', true); }
  saveSites([...siteItems, { name: $('siteName').value.trim(), url, from: 'user' }]);
  $('siteName').value = ''; $('siteUrl').value = '';
};
$('sites').onclick = (e) => {
  const row = e.target.closest('.item'); if (!row || !e.target.dataset.del) return;
  saveSites(siteItems.filter((x) => !(x.from !== 'bookmarks' && x.url === row.dataset.url)));
};
$('bmFolder').onchange = async () => {
  const id = $('bmFolder').value; if (!id) return;
  const name = $('bmFolder').selectedOptions[0].textContent.replace(/\s*\(\d+\)$/, '');
  const r = await send('bookmarks_in', { folderId: id });
  await saveSites([...siteItems.filter((x) => x.from !== 'bookmarks'), ...((r && r.items) || [])], { bookmarkFolder: { id, name } });
  $('bmFolder').value = '';
};
$('bmDisconnect').onclick = () => saveSites(siteItems.filter((x) => x.from !== 'bookmarks'), { bookmarkFolder: null });

// ---------- Slack (the keys go to the helper, which keeps them encrypted; this page never gets them back) ----------
let slackState = {}, mailTyped = false;
function slackManifest() {
  const asMe = $('slackAsMe').checked, mail = $('slackMail').checked;
  return JSON.stringify({
    display_information: { name: APP.slice(0, 35), description: 'Controls the browser on my own PC. Private: works only for the person who set it up.' },
    features: { app_home: { home_tab_enabled: false, messages_tab_enabled: true, messages_tab_read_only_enabled: false }, bot_user: { display_name: APP.slice(0, 80), always_online: false } },
    oauth_config: { scopes: { bot: ['chat:write', 'im:history', ...(mail ? ['groups:history', 'files:read'] : [])], ...(asMe ? { user: ['chat:write', 'channels:read', 'groups:read', 'im:write', 'users:read'] } : {}) } },
    settings: { event_subscriptions: { bot_events: ['message.im', ...(mail ? ['message.groups'] : [])] }, interactivity: { is_enabled: true }, org_deploy_enabled: false, socket_mode_enabled: true, token_rotation_enabled: false },
  }, null, 2);
}
function drawSlack(r) {
  if (!r || (r.error && r.on === undefined)) { $('slackState').innerHTML = `<span class="p err">${esc((r && r.error) || 'Could not reach the helper.')}</span>`; return; }
  slackState = r;
  const where = r.team ? ` (${esc(r.team)})` : '';
  const text = !r.keys ? 'Not set up.' : !r.on ? `Off${where}.` : r.error ? `⚠ ${esc(r.error)}` : !r.connected ? 'Connecting…'
    : !r.linked ? `Connected${where}, but not linked to you yet.` : `Connected${where}. ${r.canPost ? 'Gemini can also post as you, with your Allow.' : 'Posting as you is not set up.'}`;
  $('slackState').innerHTML = `<span class="p">${text}</span>` + (r.keys ? `<button class="small${r.on ? ' ghost' : ''}" data-on="${r.on ? '' : '1'}">Turn ${r.on ? 'off' : 'on'}</button><button class="ghost small" data-forget="1">Remove keys</button>` : '');
  $('slackCode').hidden = !r.code; $('slackPin').textContent = r.code || '';
  const m = r.mail || {};
  if (document.activeElement !== $('slackMailFrom') && !mailTyped) $('slackMailFrom').value = m.from || '';
  $('slackMailState').textContent = !r.keys ? 'Set up the bot first.' : m.error ? `⚠ ${m.error}` : !m.from ? 'Off.' : !m.linked ? 'Address saved. Now write "email" in the private channel.' : !r.on ? 'Set up, but Slack is turned off.' : 'On. To turn it off, empty the box and save.';
}
const loadSlack = async () => drawSlack(await send('get_slack').catch(() => null));
function drawManifest() { $('slackManifest').textContent = slackManifest(); $('slackUserRow').hidden = !$('slackAsMe').checked; }
$('slackAsMe').onchange = $('slackMail').onchange = drawManifest;
$('slackMailFrom').oninput = () => { mailTyped = true; };
$('slackMailSave').onclick = async () => {
  const r = await send('slack_mail', { from: $('slackMailFrom').value }).catch((x) => ({ error: String(x) }));
  if (!r || (r.error && r.on === undefined)) return status((r && r.error) || 'Could not save.', true);
  mailTyped = false; drawSlack(r); status(r.mail.from ? 'Saved.' : 'Emails are off.');
};
$('slackCopy').onclick = async () => { await navigator.clipboard.writeText(slackManifest()); status('Copied. Paste it on the JSON tab in Slack.'); };
$('slackState').onclick = async (e) => {
  const d = e.target.dataset;
  if (d.on !== undefined) drawSlack(await send('slack_on', { on: !!d.on }));
  if (d.forget && confirm('Remove the Slack keys from this computer? You can set it up again later. To withdraw them in Slack too, delete the app at api.slack.com/apps.')) drawSlack(await send('slack_forget'));
};
$('slackConnect').onclick = async () => {
  $('slackConnect').disabled = true; status('Checking the keys with Slack…');
  const r = await send('slack_connect', { app: $('slackApp').value, bot: $('slackBot').value, user: $('slackAsMe').checked ? $('slackUser').value : '' }).catch((x) => ({ error: String(x) }));
  $('slackConnect').disabled = false;
  if (!r || (r.error && r.on === undefined)) return status((r && r.error) || 'Could not connect.', true);
  ['slackApp', 'slackBot', 'slackUser'].forEach((id) => { $(id).value = ''; });
  $('slackSetup').open = false; drawSlack(r); status(r.linked ? 'Connected.' : 'Connected. Now send the number to the bot.');
};
drawManifest(); loadSlack();
setInterval(() => { if (!document.hidden && slackState.on) loadSlack(); }, 3000);
