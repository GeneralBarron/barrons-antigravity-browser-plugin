// Background service worker (Brave & Chrome). Product name/version: product.js (from product.json).
// Each chat owns one red tab group, named after the chat ("Antigravity" until it has a name). Clicking the toolbar icon on a tab in a group opens
// (or closes) that group's chat; on any other tab it starts a new group and chat. Gemini may only
// act on tabs inside its own group, subject to the user's site rules and approvals.
importScripts('product.js');

const BG_VERSION = self.PRODUCT.version;
const APP = self.PRODUCT.name;
const HOST = 'ws://127.0.0.1:17890/ext';
const GROUP_TITLE = 'Antigravity';
// Tab group names: the chat's name, cut short to fit the tab strip.
function shortName(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= 28) return t;
  const cut = t.slice(0, 28), i = cut.lastIndexOf(' ');
  return (i > 12 ? cut.slice(0, i) : cut) + '…';
}
// Antigravity connectors switched on for sidebar chats
const itChosen = () => Object.entries(settings.it || {}).filter(([, v]) => v && v.enabled).map(([name, v]) => ({ name, allowChanges: !!v.allowChanges }));
const groupName = (s) => (s && s.title) || GROUP_TITLE;

let ws = null;
let keepAlive = null;
const sessions = {};        // sid -> { groupId, soloTab, active, windowId, allowedSites, apiAllow, historyId, conversationId, bringToFront }
const bound = new Set();    // live session ids
const logs = {};            // sid -> [events] for replay when a panel reloads
const approvals = {};       // id -> { key, resolve, timer, req }
const questions = {};       // id -> { key, resolve, timer }
const openPanels = {};      // tabId -> number of open sidebar pages on that tab
const DEFAULT_SETTINGS = { approveRisky: true, autoApproveExplicit: true, inputMode: 'real', siteRules: [], connectors: {}, it: {} };
let settings = { ...DEFAULT_SETTINGS };
let slackUp = false, slackOn = false;       // Slack control (Settings > Slack), told by the helper
let clientId = null;
const newSid = () => 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const hasGroup = (s) => s && s.groupId != null && s.groupId !== -1;

// Everything that depends on saved state waits for this (a restarted service worker must not
// treat live chats as ended, and must drop chats whose group disappeared meanwhile).
const ready = (async () => {
  const st = await chrome.storage.local.get(['settings', 'clientId']);
  settings = { ...DEFAULT_SETTINGS, ...(st.settings || {}) };
  clientId = st.clientId || (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
  if (!st.clientId) await chrome.storage.local.set({ clientId });
  const ss = await chrome.storage.session.get(['sessions', 'logs']).catch(() => ({}));
  for (const [k, s] of Object.entries(ss.sessions || {})) {
    if (!/^s/.test(k)) continue; // chats from older versions (keyed by tab) are not carried over
    let alive = false;
    if (hasGroup(s)) { try { await chrome.tabGroups.get(s.groupId); alive = true; } catch {} }
    else if (s.soloTab != null) { try { await chrome.tabs.get(s.soloTab); alive = true; } catch {} }
    if (alive) { sessions[k] = { apiAllow: [], bringToFront: false, ...s }; bound.add(k); if (ss.logs && ss.logs[k]) logs[k] = ss.logs[k]; }
  }
})();

chrome.storage.onChanged.addListener((ch, area) => {
  if (area === 'local' && ch.settings) settings = { ...DEFAULT_SETTINGS, ...(ch.settings.newValue || {}) };
});

// ---------- sessions / tab groups ----------
const grouping = new Set(); // tabs a new chat is grouping; their group change isn't a "moved in/out"

chrome.runtime.onInstalled.addListener(init);
// Fresh install or new version: start on the recommended model (product.json "defaultModel").
// Once per version, so reloading the same version keeps the user's own choice.
chrome.runtime.onInstalled.addListener(async (d) => {
  if (d.reason !== 'install' && d.reason !== 'update') return;
  const want = self.PRODUCT.defaultModel;
  if (!want) return;
  const st = await chrome.storage.local.get(['defaultModelFor', 'models']);
  if (st.defaultModelFor === self.PRODUCT.version) return;
  const known = Array.isArray(st.models) && st.models.length ? st.models.includes(want) : true;
  await chrome.storage.local.set({ defaultModelFor: self.PRODUCT.version, ...(known ? { model: want, effort: '' } : {}) });
});
chrome.runtime.onStartup.addListener(init);
function init() {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  chrome.sidePanel.setOptions({ enabled: false }).catch(() => {});
  ready.then(() => { for (const k of Object.keys(sessions)) markTabs(k); });
  connect();
}

function sessionOfTab(tab) {
  for (const [k, s] of Object.entries(sessions)) {
    if (hasGroup(s) ? tab.groupId === s.groupId : s.soloTab === tab.id) return k;
  }
  return null;
}
const panelPath = (sid, tabId) => `sidepanel.html?s=${encodeURIComponent(sid)}&on=${tabId}`;
function enablePanel(tabId, sid) {
  return chrome.sidePanel.setOptions({ tabId, path: panelPath(sid, tabId), enabled: true }).catch(() => {});
}
function unmarkTab(tabId) {
  chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
  chrome.sidePanel.setOptions({ tabId, enabled: false }).catch(() => {});
  detach(tabId);
}

// Synchronous work first: sidePanel.open must run directly inside the click.
// Sessions are looked up from memory; if the worker just woke up, `sessions` may still be loading,
// so a click on an unknown tab waits for `ready` before deciding to start a new chat.
chrome.action.onClicked.addListener((tab) => {
  const known = sessionOfTab(tab);
  if (known != null) {
    if (openPanels[tab.id] > 0 && chrome.sidePanel.close) { chrome.sidePanel.close({ tabId: tab.id }).catch(() => {}); return; }
    chrome.sidePanel.setOptions({ tabId: tab.id, path: panelPath(known, tab.id), enabled: true });
    chrome.sidePanel.open({ tabId: tab.id }).catch((e) => hostLog(`sidebar didn't open: ${e.message}`));
    return;
  }
  const sid = newSid();
  grouping.add(tab.id); // until startSession knows the new group (see tabs.onUpdated)
  chrome.sidePanel.setOptions({ tabId: tab.id, path: panelPath(sid, tab.id), enabled: true });
  chrome.sidePanel.open({ tabId: tab.id }).catch((e) => hostLog(`sidebar didn't open: ${e.message}`));
  ready.then(async () => {
    const t = await chrome.tabs.get(tab.id).catch(() => tab);
    const late = sessionOfTab(t); // the worker was asleep and this tab already belongs to a chat
    if (late != null) { grouping.delete(tab.id); enablePanel(tab.id, late); toPanelTab(tab.id, { type: 'reload' }); return; }
    startSession(t, sid);
  });
});

// Each sidebar page keeps a port open, so we know which tabs show it.
chrome.runtime.onConnect.addListener((port) => {
  if (!port.name.startsWith('panel:')) return;
  const tabId = Number(port.name.split(':')[1]);
  openPanels[tabId] = (openPanels[tabId] || 0) + 1;
  port.onDisconnect.addListener(() => { openPanels[tabId] = Math.max(0, (openPanels[tabId] || 1) - 1); });
});

async function startSession(tab, sid) {
  const s = { groupId: null, soloTab: null, active: tab.id, windowId: tab.windowId, allowedSites: [], apiAllow: [], historyId: null,
              conversationId: null, bringToFront: false };
  sessions[sid] = s;
  bound.add(sid);
  // Speed: start Gemini now, while the user types, instead of when the first message is sent (~1.5 s).
  if (!/^(app|slack)-/.test(sid)) chrome.storage.local.get('model').then((p) => toHost({ type: 'warm', tabId: sid, model: p.model || '', it: itChosen() })).catch(() => {});
  grouping.add(tab.id);
  try {
    s.groupId = await groupNewTab(tab);
    await chrome.tabGroups.update(s.groupId, { title: GROUP_TITLE, color: 'red', collapsed: false }).catch(() => {});
  } catch (e) {
    s.groupId = null; s.soloTab = tab.id;
    hostLog(`couldn't group the tab: ${e.message}`);
    pushEvent(sid, { kind: 'notice', text: tab.pinned
      ? "Pinned tabs can't go in a tab group, so this chat works in this tab only. Unpin it and click the icon again to use a group."
      : "The browser didn't let me make a tab group just now, so this chat works in this tab only. Close this chat's sidebar and click the icon again to try once more." });
  } finally { grouping.delete(tab.id); }
  markTabs(sid);
  saveState();
  toPanelTab(tab.id, { type: 'session_ready' });
}

// A request from the Antigravity app (or agy run by hand): new background tab in its own red group.
// The sidebar can't open itself (browsers need a click), so the group title says what's going on;
// clicking the icon on that group shows the steps and any approval cards.
async function startExternal(sid, title) {
  try {
    const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    const tab = await chrome.tabs.create({ ...(w ? { windowId: w.id } : {}), url: 'about:blank', active: false });
    await startSession(tab, sid);
    const s = sessions[sid];
    s.external = true; s.historyId = 'h' + Date.now(); s.title = title ? shortName(title) : null;
    record(sid, { kind: 'notice', text: 'Started from the Antigravity app - the chat and its approvals are there. This panel just shows what it does in this tab group.', t: Date.now() });
    setGroupState(sid, '');
    saveState();
    toHost({ type: 'external_ready', tabId: sid });
  } catch (e) {
    toHost({ type: 'external_ready', tabId: sid, error: String((e && e.message) || e) });
  }
}

// A message from Slack: a new chat in its own background group, or the next message in one that's open. The helper only
// takes a message for such a chat when Slack sent one, so nothing typed or made up here can pass for the user's.
async function slackPrompt(sid, m) {
  try {
    if (!sessions[sid]) {
      const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
      const tab = await chrome.tabs.create({ ...(w ? { windowId: w.id } : {}), url: 'about:blank', active: false });
      await startSession(tab, sid);
      const s = sessions[sid];
      s.slack = true; s.title = shortName(m.title || m.text);
      record(sid, { kind: 'notice', text: 'Started from Slack - the chat and its approvals are there. This panel just shows what it does in this tab group.', t: Date.now() });
    }
    const p = await chrome.storage.local.get(['model', 'effort']);
    const r = await submit(sid, { text: m.text, model: p.model || '', effort: p.effort || '' });
    for (const ev of r.events) toPanel(sid, { type: 'event', ev });
    toHost({ type: 'slack_ready', tabId: sid });
  } catch (e) {
    toHost({ type: 'slack_ready', tabId: sid, error: String((e && e.message) || e) });
  }
}

// Right after tabs close (or during a tab drag) the browser briefly refuses tab edits
// ("Tabs cannot be edited right now"), so keep trying for about 3 seconds.
async function groupNewTab(tab) {
  let last;
  for (let i = 0; i < 12; i++) {
    try { return await chrome.tabs.group({ createProperties: { windowId: tab.windowId }, tabIds: [tab.id] }); }
    catch (e) { last = e; if (!/cannot be edited|dragging/i.test(e.message || '')) break; await new Promise((r) => setTimeout(r, 250)); }
  }
  throw last;
}
// Short notes in the helper's host.log, for problems the user can't see in the sidebar.
function hostLog(text) { toHost({ type: 'log', text: String(text).slice(0, 500) }); }

async function sessionTabs(sid) {
  const s = sessions[sid];
  if (!s) return [];
  if (hasGroup(s)) { try { return await chrome.tabs.query({ groupId: s.groupId }); } catch { return []; } }
  if (s.soloTab != null) { try { return [await chrome.tabs.get(s.soloTab)]; } catch { return []; } }
  return [];
}

async function markTabs(sid) {
  for (const t of await sessionTabs(sid)) {
    enablePanel(t.id, sid);
    chrome.action.setBadgeText({ tabId: t.id, text: '●' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ tabId: t.id, color: '#d93025' }).catch(() => {});
  }
}

function setGroupState(sid, state) { // '', 'working', 'needs approval', 'question'
  const s = sessions[sid];
  if (!hasGroup(s)) return;
  s.state = state;
  chrome.tabGroups.update(s.groupId, { title: state ? `${groupName(s)} · ${state}` : groupName(s) }).catch(() => {});
}

// Ends a chat: its history entry stays, the helper conversation stops, the tabs lose their marks.
async function endSession(sid, { closePanel, ungroup } = {}) {
  const tabs = await sessionTabs(sid);
  await saveHistory(sid).catch(() => {});
  for (const [id, a] of Object.entries(approvals)) if (a.key === sid) finishApproval(id, { allow: false });
  for (const [id, q] of Object.entries(questions)) if (q.key === sid) finishQuestion(id, null);
  delete sessions[sid];
  bound.delete(sid);
  delete logs[sid]; delete appWords[sid]; delete plainRead[sid]; delete lanes[sid];
  toHost({ type: 'end', tabId: sid });
  toPanel(sid, { type: 'ended' });
  for (const t of tabs) {
    chrome.action.setBadgeText({ tabId: t.id, text: '' }).catch(() => {});
    if (closePanel) chrome.sidePanel.setOptions({ tabId: t.id, enabled: false }).catch(() => {});
    detach(t.id);
  }
  if (ungroup && tabs.length) chrome.tabs.ungroup(tabs.map((t) => t.id)).catch(() => {});
  saveState();
}

// Tabs moved into a group join its chat; tabs moved out lose access, badge and sidebar.
chrome.tabs.onUpdated.addListener(async (tabId, info, tab) => {
  if (!('groupId' in info)) return;
  if (grouping.has(tabId)) return; // a new chat is putting this tab in its group right now
  await ready;
  const sid = sessionOfTab(tab);
  if (sid != null) { enablePanel(tabId, sid); markTabs(sid); return; }
  unmarkTab(tabId);
  for (const [k, s] of Object.entries(sessions)) {
    if (s.active === tabId) { const rest = await sessionTabs(k); s.active = rest.length ? rest[0].id : null; saveState(); }
  }
});
chrome.tabGroups.onRemoved.addListener(async (group) => {
  await ready;
  for (const [k, s] of Object.entries(sessions)) if (s.groupId === group.id) endSession(k);
});
chrome.tabs.onRemoved.addListener(async (tabId) => {
  unfinished.delete(tabId);
  await ready;
  delete openPanels[tabId];
  for (const [k, s] of Object.entries(sessions)) if (!hasGroup(s) && s.soloTab === tabId) endSession(k);
});

function saveState() { chrome.storage.session.set({ sessions, logs }).catch(() => {}); }

function record(key, ev) {
  const log = (logs[key] = logs[key] || []);
  const last = log[log.length - 1];
  if (ev.kind === 'text' && last && last.kind === 'text' && last.step === ev.step) log[log.length - 1] = ev;
  else log.push(ev);
  if (log.length > 500) log.splice(0, log.length - 500);
  if (ev.kind !== 'text' || ev.done) saveState();
}
function toPanel(sid, msg) { chrome.runtime.sendMessage({ to: 'panel', sid, ...msg }).catch(() => {}); }
function toPanelTab(tabId, msg) { chrome.runtime.sendMessage({ to: 'panel', onTab: tabId, ...msg }).catch(() => {}); }
function pushEvent(key, ev) { ev.t = ev.t || Date.now(); record(key, ev); toPanel(key, { type: 'event', ev }); }

// ---------- chat history ----------
async function saveHistory(key) {
  const s = sessions[key];
  if (!s || !s.historyId) return;
  const events = (logs[key] || []).filter((e) => e.kind !== 'approval').slice(-400);
  const first = events.find((e) => e.kind === 'user');
  const { history = [] } = await chrome.storage.local.get('history');
  const old = history.find((h) => h.id === s.historyId) || {};
  const entry = { id: s.historyId, title: old.renamed ? old.title : (first ? first.text.slice(0, 80) : 'Chat'), renamed: !!old.renamed,
                  pinned: !!old.pinned, updated: Date.now(), conversationId: s.conversationId, from: s.linkedFrom || old.from || null, project: s.project || null, events };
  await chrome.storage.local.set({ history: trimHistory([entry, ...history.filter((h) => h.id !== s.historyId)]) });
}
function trimHistory(list) {
  // pinned chats never fall off; keep the 50 newest of the rest
  const byNewest = [...list].sort((a, b) => (b.updated || 0) - (a.updated || 0));
  return [...byNewest.filter((h) => h.pinned), ...byNewest.filter((h) => !h.pinned).slice(0, 50)];
}

// ---------- approvals ----------
// agy gives up on a tool call after 3 minutes. Stop waiting just before that: a later "Allow" would act after
// Gemini was already told it failed (and might do it again).
const ANSWER_MS = 170 * 1000;
const started = {};   // chat -> start times of its actions in progress (one action can ask twice: site rule, then send)
const answerTime = (key) => Math.max(5000, Math.min(Date.now(), ...(started[key] || [])) + ANSWER_MS - Date.now());
function approve(key, req) {
  return new Promise((resolve) => {
    const id = 'a' + Date.now() + Math.random().toString(36).slice(2, 6);
    const timer = setTimeout(() => finishApproval(id, { allow: false, timeout: true }), answerTime(key));
    approvals[id] = { key, resolve, timer, req };
    const s = sessions[key] || {}, app = !!(s.external || s.slack);   // Slack chats are approved in Slack in the same way
    // Chats started in the Antigravity app are approved in the app (Allow / Don't allow). The sidebar shows the
    // card read-only, and only gets buttons if the app can't ask (helper answers with approval_where).
    pushEvent(key, { kind: 'approval', id, ...req, ...(app ? { inApp: true } : {}), ...(s.slack ? { inSlack: true } : {}) });
    if (app) toHost({ type: 'approval_remote', tabId: key, id, text: approvalText(req, s.slack ? 2500 : 400) });
    setGroupState(key, s.slack ? 'waiting for you in Slack' : app ? 'waiting for you in the app' : 'needs approval');
    sessionTabs(key).then((tabs) => tabs.forEach((t) => chrome.action.setBadgeText({ tabId: t.id, text: '!' }).catch(() => {})));
  });
}
function approvalText(req, max) {
  const d = req.details || {}, cut = (t) => (String(t).length > max ? `${String(t).slice(0, max)}…\n(cut: ${String(t).length - max} more characters)` : String(t));
  const lines = [req.title || 'Allow this?', req.detail || ''];
  if (d.recipients && d.recipients.length) lines.push('To: ' + [].concat(d.recipients).join(', '));
  if (d.kind === 'slack' && d.channel) lines.push('To: ' + d.channel);
  if (d.subject) lines.push('Subject: ' + d.subject);
  if (d.body) lines.push(cut(d.body));
  if (d.message) lines.push(cut(d.message));
  (d.lines || []).forEach((l) => lines.push(Array.isArray(l) ? `${l[0]}: ${l[1]}` : String(l)));
  return lines.filter(Boolean).join('\n');
}
function finishApproval(id, res) {
  const a = approvals[id];
  if (!a) return;
  clearTimeout(a.timer);
  delete approvals[id];
  if (sessions[a.key] && (sessions[a.key].external || sessions[a.key].slack)) toHost({ type: 'approval_closed', id, how: res.allow ? 'Allowed on your PC.' : res.timeout ? 'No answer in time, so it was not done.' : 'Not done.' });
  pushEvent(a.key, { kind: 'approval_done', id, allow: !!res.allow, timeout: !!res.timeout, dismissed: !!res.dismissed });
  setGroupState(a.key, sessions[a.key] ? 'working' : '');
  markTabs(a.key);
  a.resolve(res);
}

// ---------- questions (ask_user) ----------
function ask(key, q) {
  return new Promise((resolve) => {
    const id = 'q' + Date.now() + Math.random().toString(36).slice(2, 6);
    const timer = setTimeout(() => finishQuestion(id, null, true), answerTime(key));
    questions[id] = { key, resolve, timer };
    pushEvent(key, { kind: 'question', id, question: String(q.question || '').slice(0, 500),
                     options: (q.options || []).map(String).filter(Boolean).slice(0, 4), multi: !!q.multi });
    setGroupState(key, 'question');
    sessionTabs(key).then((tabs) => tabs.forEach((t) => chrome.action.setBadgeText({ tabId: t.id, text: '?' }).catch(() => {})));
  });
}
function finishQuestion(id, answer, timeout) {
  const q = questions[id];
  if (!q) return;
  clearTimeout(q.timer);
  delete questions[id];
  pushEvent(q.key, { kind: 'question_done', id, answer: answer || '', skipped: !answer, timeout: !!timeout });
  setGroupState(q.key, sessions[q.key] ? 'working' : '');
  markTabs(q.key);
  q.resolve(answer);
}

// Gemini can ask for several steps in one go, and they arrive together. They are done in order, so that they can't get in
// each other's way (typing in two fields at once); only requests for a site's data go side by side, and so do new tabs once
// they are open. When one fails, those behind it that would do something on a page are left out: they were meant for a page
// that looks different now.
const lanes = {};   // chat -> its steps that aren't finished, in order
async function inOrder(key, cmd, a, t0, work) {
  const lane = lanes[key] = lanes[key] || [], write = /^(POST|PUT|PATCH|DELETE)$/i.test(a.method || '');
  const me = { read: cmd === 'site_api' && !write, tab: cmd === 'new_tab', off: null };
  const before = lane.filter((x) => !(me.read && x.read)).map((x) => (me.tab && x.tab ? x.open : x.done));
  let done, open; me.done = new Promise((r) => { done = r; }); me.open = new Promise((r) => { open = r; });
  lane.push(me);
  try {
    await Promise.all(before);
    if (me.off === 'stopped') throw new Error('Not done: the user stopped this, or it took too long.');
    if (me.off && (write || /^(click|type|fill|select_o|press|upload)/.test(cmd))) throw new Error("Not done: the step before it failed, so the page isn't as you expected.");
    if (before.length && Date.now() - t0 > 120000) throw new Error('Not done: the step before it took too long. Look at the page, then ask for this step again.');
    return await work(open);
  } catch (e) { for (const x of lane.slice(lane.indexOf(me) + 1)) x.off = x.off || 'failed'; throw e; }
  finally { lane.splice(lane.indexOf(me), 1); open(); done(); }
}

// agy gave up on this chat's tool call (timed out or stopped): its open cards must not act any more.
function cancelWaiting(key) {
  for (const x of lanes[key] || []) x.off = 'stopped';
  for (const [id, a] of Object.entries(approvals)) if (a.key === key) finishApproval(id, { allow: false, timeout: true });
  for (const [id, q] of Object.entries(questions)) if (q.key === key) finishQuestion(id, null, true);
}

const norm = (t) => String(t || '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
const SEND_VERBS = /\b(send|sent|email|e-mail|mail|message|msg|dm|reply|respond|post|submit|create|add|schedule|invite|book|set up|setup|save|update|log|file|enter|forward|tell|let .* know|ask)\b/;
// The quote must ask for this kind of action: "tell Simon..." doesn't approve a delete.
const ACTION_VERBS = { send: SEND_VERBS, purchase: /\b(buy|purchase|order|pay|check ?out|subscribe|renew)\b/,
  delete: /\b(delete|remove|trash|cancel|clear|discard|erase)\b/, upload: /\b(upload|attach|add the file|add the files|put)\b/ };
// "the email from Bob" names a thing, it doesn't ask to send one: such nouns don't count as the request.
const NOUNS = /\b(my|the|this|that|these|those|an?|any|all|each|every|last|latest|unread|new|recent|his|her|their|our|your|which|what|\w+'s)\s+(e-?mails?|mails?|messages?|msgs?|dms?|posts?|files?|orders?|logs?|books?|invites?|schedules?|updates?|reply|replies)\b/g;
const appWords = {};   // app chat -> what the user typed there (the helper looks it up; Gemini can't fill it in)
function userTexts(key) { return [...(logs[key] || []).filter((e) => e.kind === 'user').map((e) => e.text), ...(appWords[key] || [])].map(norm); }

// "You said it, it's approved": the quote must really be in a message the user typed in this chat,
// must ask for this kind of action, and the recipients must be ones the user mentioned.
function explicitlyRequested(key, quote, details, category = 'send') {
  if (!settings.autoApproveExplicit) return false;
  const q = norm(quote).replace(/^["“]|["”]$/g, '');
  if (q.length < 6) return false;
  const texts = userTexts(key);
  if (!texts.some((t) => t.includes(q)) || !(ACTION_VERBS[category] || SEND_VERBS).test(q.replace(NOUNS, ' '))) return false;
  const all = texts.join(' \n ');
  for (const r of (details && details.recipients) || []) {
    const tokens = norm(r).split(/[\s,<>@.()]+/).filter((w) => w.length > 2 && !['the', 'and', 'com', 'org', 'net', 'www'].includes(w));
    if (tokens.length && !tokens.some((w) => all.includes(w))) return false;
  }
  return true;
}

const fromSlack = (key) => !!(sessions[key] && sessions[key].slack);
// Decide what happens before a risky action. category: send | purchase | delete | upload | null
async function gateAction(key, category, info, userSaid, where, extra = {}) {
  if (!category) return { auto: false, asked: false };
  if (category === 'send') noSlackMail(info.details);
  // From Slack everything asks, whatever the settings say: words are no proof of who holds the phone
  if (fromSlack(key)) { extra = { ...extra, chatOption: false, allowed: false }; userSaid = null; }
  else if (!settings.approveRisky && !extra.must) return { auto: false, asked: false };
  // "you said it": any kind of action (send, buy, delete, upload) goes ahead if the user's own message asked for exactly that
  if (userSaid && explicitlyRequested(key, userSaid, info.details, category)) return { auto: true, asked: false };
  if (category === 'send' && extra.allowed) return { auto: true, asked: false };
  const title = extra.title || cardTitle(category, info, where);
  const r = await approve(key, { title, detail: where, details: info.details, category, box: extra.box, chatOption: !!extra.chatOption,
                                 chatLabel: extra.chatLabel, button: extra.button || (category === 'send' ? buttonText(info.label) : 'Allow') });
  if (!r.allow && r.dismissed) throw new Error('The user closed the approval prompt without answering, so it was not done. Ask them in the chat whether to try again - do not retry on your own.');
  if (!r.allow && r.timeout && fromSlack(key)) throw new Error('No answer from the user in time, so it was not done. Say so in your answer and stop; when they reply in Slack that they want it, do it again - it asks again.');
  if (!r.allow) throw new Error(r.timeout ? 'No answer from the user in time, so it was not done. Ask the user in the chat. When they ask for it in words (like "yes, send it to Pat"), try again with those words as user_said.' : 'The user declined this action. Do not retry it - tell the user.');
  return { auto: false, asked: true, forChat: !!r.forChat };
}
function buttonText(label) {
  const t = String(label || '').replace(/[\u200b-\u200f\u202a-\u202e]/g, '').replace(/\s*\(.*?\)\s*$/, '').trim();
  return t && t.length < 20 ? t : 'Send';
}
function cardTitle(category, info, where) {
  const d = info.details || {};
  if (category === 'purchase') return `Buy / pay on ${where}?`;
  if (category === 'delete') return `${info.label || 'Delete'} on ${where}?`;
  if (category === 'upload') return `Upload "${info.name}" to ${where}?`;
  if (d.kind === 'email') return 'Send this email?';
  if (d.kind === 'slack') return 'Send this Slack message?';
  if (d.kind === 'event') return 'Save this calendar invite?';
  return `${info.label || 'Submit'} on ${where}?`;
}
function receipt(key, category, info, where, auto) {
  const d = info.details || {};
  const what = d.kind === 'api' ? `${info.label}` : d.kind === 'email' ? `Email sent${d.subject ? `: "${d.subject}"` : ''}` : d.kind === 'slack' ? `Slack message sent${d.channel ? ` in ${d.channel}` : ''}`
    : `${info.label || 'Done'} on ${where}`;
  pushEvent(key, { kind: 'receipt', text: what, details: d, auto });
}

const hostOf = (url) => { try { return new URL(url).hostname.toLowerCase(); } catch { return ''; } };
// While Slack control is on, all of Slack's website is closed to Gemini, in every chat: signed in as the user it could
// give the bot orders or press Allow there (a web page may try to talk it into that).
function isSlackSite(url) { return /^slack:/i.test(url || '') || /(^|\.)slack(-gov)?\.com\.?$/.test(hostOf(String(url || '').replace(/^(blob|filesystem|view-source):/i, ''))); }
const slackClosed = (url) => slackOn && isSlackSite(url);
// Slack channels can have an email address (…@workspace.slack.com). An email there would reach the user's own bot, so Gemini may not write to one.
const SLACK_MAIL = /@(?:[\w-]+\.)+slack(?:-gov)?\.com(?![\w-])/i;
function noSlackMail(what) {
  if (!slackOn) return;
  let t = JSON.stringify(what || ''); try { t += decodeURIComponent(t); } catch { t += t.replace(/%40/g, '@'); }
  if (SLACK_MAIL.test(t)) throw new Error("Emails to a Slack channel's address are blocked while Slack control is on: Gemini must not be able to give the bot work. Don't try another way.");
}
function siteRule(url) {
  if (slackClosed(url)) return 'never';
  const h = hostOf(url);
  if (!h) return 'allow';
  for (const r of settings.siteRules || []) {
    const p = String(r.site || '').toLowerCase().trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, '');
    if (p && (h === p || h.endsWith('.' + p))) return r.rule;
  }
  return 'allow';
}
async function checkSite(key, url, doing) {
  if (slackClosed(url)) throw new Error("Slack's website is blocked while Slack control is on: Gemini must not be able to write to the bot or answer approvals. Don't try another way. To post in Slack as the user there is slack_send.");
  if (!/^https?:/i.test(url || '')) return;
  const rule = siteRule(url), h = hostOf(url), s = sessions[key];
  if (rule === 'never') throw new Error(`The user has blocked ${h} in settings - you can't use that site.`);
  if (rule === 'ask' && s && !s.allowedSites.includes(h)) {
    const r = await approve(key, { title: `Let Gemini use ${h}${fromSlack(key) ? ' in this chat' : ''}?`, detail: `${doing} (this site is set to "Ask first")`, chatOption: !fromSlack(key) });
    if (!r.allow) throw new Error(r.timeout ? 'No answer from the user, so the site was not used.' : `The user did not allow using ${h}. Do not retry.`);
    if (r.forChat || fromSlack(key)) { s.allowedSites.push(h); saveState(); }
  }
}
// Gemini may read files on this computer. If it did in this chat, a web page could try to talk it into passing the
// contents on - in an address, or typed into the page. So after a file was read, the first time it opens or types on a
// site that isn't one of the user's own (work sites, built-in connectors) asks once. guard = { file, trusted } (helper).
async function checkLeak(key, url, guard) {
  const s = sessions[key], h = hostOf(url);
  if (!guard || !s || !h || (!settings.approveRisky && !s.slack)) return;
  if ((guard.trusted || []).some((t) => h === t || h.endsWith('.' + t)) || (s.leakOk || []).includes(h)) return;
  // the user's own words name both the file and the site: that is the task
  const mail = !!guard.mail, said = userTexts(key).join(' \n '), stem = norm(guard.file).replace(/\.[a-z0-9]{1,5}$/, '');
  if (!mail && stem.length > 3 && said.includes(stem) && said.includes(h.replace(/^www\./, ''))) return;
  const r = await approve(key, { title: mail ? `Use ${h} in this chat about a forwarded email?` : `Use ${h} after reading "${guard.file}"?`, button: 'Allow',
    detail: mail ? `${h} isn't one of your work sites. A link in the email may lead there, and the site could receive what was in the email. Allow this only if you expect it to use that site now.` : `Gemini read a file on your computer in this chat, and ${h} isn't one of your work sites. Allow this only if you expect it to use that site now - the site could receive what was in the file.` });
  if (!r.allow) throw new Error(r.timeout ? 'No answer from the user in time, so the site was not used. Ask them in your reply.' : `The user did not allow using ${h}${mail ? '' : ' after a file was read'}. Do not retry - tell the user.`);
  s.leakOk = [...(s.leakOk || []), h]; saveState();
}
const draftHost = (url) => /(^|\.)mail\.google\.com$/.test(hostOf(url));
const draftOnly = (url) => /(^|\.)mail\.google\.com$/.test(hostOf(url)) && settings.connectors && settings.connectors.gmail && settings.connectors.gmail.draftOnly;

// ---------- connection to the local helper ----------
const hostWaiters = {};
let rid = 1;
function hostUp() { return ws && ws.readyState === WebSocket.OPEN; }
function toHost(msg) { if (hostUp()) { ws.send(JSON.stringify(msg)); return true; } return false; }
function hostRequest(msg, timeout = 6 * 60 * 1000) {
  return new Promise((resolve) => {
    const id = rid++;
    if (!toHost({ ...msg, rid: id })) return resolve({ error: `The helper isn't running. Start "${APP}" from the Start menu.` });
    const t = setTimeout(() => { delete hostWaiters[id]; resolve({ error: 'The helper did not answer.' }); }, timeout);
    hostWaiters[id] = (data) => { clearTimeout(t); resolve(data); };
  });
}
// Setup restarts the helper with the new version; the extension then reloads itself to run the new files
// (they're already on disk). Once per version, so a mismatch can never loop.
async function reloadIfUpdated(version) {
  const mine = chrome.runtime.getManifest().version;
  if (!version || version === mine) return;
  const { reloadedFor } = await chrome.storage.local.get('reloadedFor');
  if (reloadedFor === version) return;
  await chrome.storage.local.set({ reloadedFor: version });
  hostLog(`extension ${mine} is older than the helper (${version}) - reloading to pick up the update`);
  setTimeout(() => chrome.runtime.reload(), 300);
}
const browserName = () => (navigator.brave ? 'brave' : /Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome');

async function connect() {
  await ready;
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;
  const v = encodeURIComponent(chrome.runtime.getManifest().version);
  try { ws = new WebSocket(`${HOST}?client=${encodeURIComponent(clientId)}&browser=${browserName()}&v=${v}`); } catch { return; }
  ws.onopen = () => {
    clearInterval(keepAlive);
    keepAlive = setInterval(() => { if (hostUp()) ws.send('{"type":"ping"}'); }, 20000);
    for (const t of bound) toPanel(t, { type: 'host', up: true });
  };
  ws.onclose = () => { clearInterval(keepAlive); ws = null; for (const t of bound) toPanel(t, { type: 'host', up: false }); };
  ws.onerror = () => {};
  ws.onmessage = async (e) => {
    await ready;
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'reply') { const w = hostWaiters[m.rid]; if (w) { delete hostWaiters[m.rid]; w(m.data); } return; }
    if (m.type === 'host_info' || m.type === 'slack_state') {
      const st = m.type === 'slack_state' ? m : m.slack || {};
      slackOn = !!st.on; slackUp = !!st.connected;
      for (const t of bound) toPanel(t, { type: 'slack', on: slackOn, connected: slackUp });
      return m.type === 'host_info' ? reloadIfUpdated(m.version) : undefined;
    }
    if (m.type === 'slack_prompt') return slackPrompt(String(m.tabId), m);
    if (m.type === 'external_start') return startExternal(String(m.tabId), m.title);
    if (m.type === 'approval_answer') return finishApproval(String(m.id), { allow: !!m.allow, dismissed: !!m.dismissed, viaApp: true });
    if (m.type === 'approval_where') {   // the app couldn't ask: let the sidebar card take the answer
      const a = approvals[String(m.id)];
      if (a && !m.inApp) { pushEvent(a.key, { kind: 'approval_fallback', id: String(m.id) }); setGroupState(a.key, 'needs approval'); }
      return;
    }
    if (m.type === 'event') {
      const key = String(m.tabId);
      if (!bound.has(key)) return;
      const s = sessions[key];
      if (m.ev.kind === 'init' && s && m.ev.conversation_id) { s.conversationId = m.ev.conversation_id; saveState(); }
      if (m.ev.kind === 'handoff' && s) {   // the old chat stays in History; this chat carries on with a new one
        await saveHistory(key);
        s.linkedFrom = s.historyId; s.historyId = 'h' + Date.now(); s.conversationId = null; logs[key] = [];
        saveState();
      }
      if (['result', 'error', 'exit', 'stopped'].includes(m.ev.kind)) setGroupState(key, '');
      pushEvent(key, m.ev);
      if (['result', 'error', 'stopped', 'memory'].includes(m.ev.kind)) saveHistory(key);
    } else if (m.type === 'models' || m.type === 'usage') {
      toPanel(String(m.tabId), m);
    } else if (m.type === 'tool_cancel') {
      cancelWaiting(String(m.tabId));
    } else if (m.type === 'tool') {
      const sock = ws;
      sock.send(JSON.stringify({ type: 'tool_ack', id: m.id }));
      let reply;
      const key = String(m.tabId), t0 = Date.now();
      (started[key] = started[key] || []).push(t0);
      if (Array.isArray(m.words)) appWords[key] = m.words;
      try {
        if (!bound.has(key)) throw new Error('The chat for this tab group has ended (the group was closed), so access was removed.');
        reply = { result: withNotes(key, await inOrder(key, m.cmd, m.args || {}, t0, (opened) => runTool(key, m.cmd, m.args || {}, m.guard, opened))) };
      } catch (err) {
        reply = { error: String((err && err.message) || err) };
      } finally {
        started[key].splice(started[key].indexOf(t0), 1);
        if (!started[key].length) delete started[key];
      }
      if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ type: 'tool_result', id: m.id, ...reply }));
    }
  };
}
chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
setInterval(connect, 3000);
connect();

// ---------- messages from the sidebar & settings page ----------
// A message from the user (sidebar or Slack) on its way to Gemini. Returns what the sidebar shows for it.
async function submit(key, msg) {
  const s = sessions[key];
  if (!s) return { events: [{ kind: 'error', text: 'This chat has ended (its tab group was closed). Click the extension icon on a tab to start a new one.' }] };
  if (!s.historyId) s.historyId = 'h' + Date.now();
  const tabs = await sessionTabs(key);
  const cur = tabs.find((t) => t.id === s.active) || tabs[0] || {};
  const hosts = [...new Set(tabs.map((t) => hostOf(t.url)).filter(Boolean))];
  const tab = { title: cur.title, url: cur.url, hosts, group: tabs.map((t) => `${t.id}${t.id === cur.id ? '*' : ''}: ${t.title}`).join(' | ') };
  // Speed: send the start of the current page's outline with the message, so Gemini usually skips its first
  // read_page round (each round re-reads the whole chat: seconds and tokens). Only on sites it may use freely.
  const rule = /^https?:/i.test(cur.url || '') ? siteRule(cur.url) : 'never';
  if (cur.id && rule !== 'never' && (rule !== 'ask' || s.allowedSites.includes(hostOf(cur.url)))) {
    const o = await Promise.race([readOutline(cur.id, QUICK_OUTLINE).catch(() => null), sleep(1500).then(() => null)]);
    if (o && (o.outline || o.text)) { tab.outline = o.outline || o.text; tab.outlineCut = !!o.truncated; }
  }
  const ev = { kind: 'user', text: msg.text, files: (msg.files || []).map((f) => f.name), t: Date.now() };
  record(key, ev);
  if (!s.title) s.title = shortName(msg.text);   // the group takes the chat's name
  setGroupState(key, 'working');
  const it = itChosen();
  const { projects = [] } = await chrome.storage.local.get('projects');
  const project = projects.find((p) => p.id === s.project) || null;
  if (!toHost({ type: 'prompt', tabId: key, text: msg.text, model: msg.model, effort: msg.effort, tab, files: msg.files || [],
                connectors: settings.connectors || {}, it, project })) {
    const err = { kind: 'error', text: `The helper isn't running. Start "${APP}" from the Start menu, or sign out and back in.` };
    record(key, err); setGroupState(key, '');
    return { events: [ev, err] };
  }
  return { events: [ev] };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.to === 'panel') return;
  const key = msg.sid != null ? String(msg.sid) : null;
  (async () => {
    await ready;
    switch (msg.type) {
      case 'hello': {
        connect();
        const tabs = await sessionTabs(key);
        const s = sessions[key];
        return { host: hostUp(), events: logs[key] || [], tabs: tabs.length, active: bound.has(key), bgVersion: BG_VERSION,
                 bringToFront: !!(s && s.bringToFront), slack: { on: slackOn, connected: slackUp },
                 pending: [...Object.entries(approvals).filter(([, a]) => a.key === key).map(([id]) => id),
                           ...Object.entries(questions).filter(([, q]) => q.key === key).map(([id]) => id)] };
      }
      case 'current_tab': {
        const s = sessions[key];
        const tabs = await sessionTabs(key);
        const [act] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        const t = (act && tabs.find((x) => x.id === act.id)) || tabs.find((x) => s && x.id === s.active) || {};
        return { url: t.url, title: t.title, count: tabs.length };
      }
      case 'prompt': return fromSlack(key) ? { events: [{ kind: 'error', text: 'This chat is in Slack - reply there.' }] } : submit(key, msg);
      case 'stop': toHost({ type: 'stop', tabId: key }); return {};
      case 'continue_new': return { sent: toHost({ type: 'handoff', tabId: key }) };
      case 'new_chat': {
        logs[key] = [];
        if (sessions[key]) { sessions[key].historyId = null; sessions[key].conversationId = null; sessions[key].allowedSites = []; sessions[key].leakOk = []; sessions[key].apiAllow = []; sessions[key].title = null; setGroupState(key, ''); }
        saveState(); toHost({ type: 'new_chat', tabId: key }); return {};
      }
      case 'get_models': return { sent: toHost({ type: 'get_models', tabId: key, fresh: !!msg.fresh }) };
      case 'get_usage': return { sent: toHost({ type: 'get_usage', tabId: key, fresh: !!msg.fresh }) };
      case 'approval_reply': finishApproval(msg.id, { allow: !!msg.allow, forChat: !!msg.forChat }); return {};
      case 'question_reply': finishQuestion(msg.id, msg.answer ? String(msg.answer).slice(0, 2000) : null); return {};
      case 'set_front': if (sessions[key]) { sessions[key].bringToFront = !!msg.on; saveState(); } return {};
      case 'memory_undo': {
        const r = await hostRequest({ type: 'delete_memory', id: msg.id }, 10000);
        pushEvent(key, { kind: 'memory_undone', id: msg.id });
        return r;
      }
      case 'history_list': {
        const { history = [], projects = [] } = await chrome.storage.local.get(['history', 'projects']);
        const items = history.map((h) => ({ id: h.id, title: h.title, updated: h.updated, pinned: !!h.pinned, project: h.project || null }));
        items.sort((a, b) => (b.pinned - a.pinned) || (b.updated - a.updated));
        return { items, projects, current: sessions[key] && sessions[key].historyId, currentProject: sessions[key] && sessions[key].project };
      }
      // Projects: a name, standing notes and preferred sites given to every chat in it; chats are filed under one.
      case 'project_save': {
        const { projects = [] } = await chrome.storage.local.get('projects');
        const p = msg.project || {};
        const clean = { id: p.id || 'p' + Date.now(), name: String(p.name || 'Project').trim().slice(0, 80) || 'Project',
                        notes: String(p.notes || '').slice(0, 4000), sites: String(p.sites || '').slice(0, 500), pinned: !!p.pinned };
        await chrome.storage.local.set({ projects: [clean, ...projects.filter((x) => x.id !== clean.id)] });
        return { project: clean };
      }
      case 'project_delete': {   // its chats stay, just no longer filed under it
        const { projects = [], history = [] } = await chrome.storage.local.get(['projects', 'history']);
        history.forEach((h) => { if (h.project === msg.id) h.project = null; });
        Object.values(sessions).forEach((s) => { if (s.project === msg.id) s.project = null; });
        await chrome.storage.local.set({ projects: projects.filter((x) => x.id !== msg.id), history });
        saveState();
        return {};
      }
      case 'project_new_chat': {
        logs[key] = [];
        if (sessions[key]) Object.assign(sessions[key], { historyId: null, conversationId: null, allowedSites: [], leakOk: [], apiAllow: [], project: msg.id || null, title: null });
        saveState(); toHost({ type: 'new_chat', tabId: key }); setGroupState(key, '');
        return {};
      }
      case 'history_open': {
        const s = sessions[key];
        const { history = [] } = await chrome.storage.local.get('history');
        const h = history.find((x) => x.id === msg.id);
        if (!s || !h) return { error: 'Not found' };
        s.historyId = h.id; s.conversationId = h.conversationId || null; s.allowedSites = []; s.leakOk = []; s.apiAllow = []; s.project = h.project || null;
        s.title = shortName(h.title); setGroupState(key, s.state || '');
        logs[key] = [...h.events];
        saveState();
        toHost({ type: 'resume', tabId: key, conversationId: h.conversationId || null });
        return { events: logs[key] };
      }
      case 'history_update': {
        const { history = [] } = await chrome.storage.local.get('history');
        const h = history.find((x) => x.id === msg.id);
        if (h) {
          if (typeof msg.title === 'string' && msg.title.trim()) {
            h.title = msg.title.trim().slice(0, 80); h.renamed = true;
            for (const [k, s] of Object.entries(sessions)) if (s.historyId === h.id) { s.title = shortName(h.title); setGroupState(k, s.state || ''); }
          }
          if (typeof msg.pinned === 'boolean') h.pinned = msg.pinned;
          if (msg.project !== undefined) {
            h.project = msg.project || null;
            Object.values(sessions).forEach((s) => { if (s.historyId === h.id) s.project = h.project; });
            saveState();
          }
          await chrome.storage.local.set({ history: trimHistory(history) });
        }
        return {};
      }
      case 'history_delete': {
        const { history = [] } = await chrome.storage.local.get('history');
        const gone = history.find((h) => h.id === msg.id);
        await chrome.storage.local.set({ history: history.filter((h) => h.id !== msg.id) });
        if (gone && gone.conversationId) toHost({ type: 'forget_conversation', conversationId: gone.conversationId });
        return {};
      }
      case 'end_session': await endSession(key, { closePanel: true, ungroup: true }); return {};
      case 'get_config': return hostRequest({ type: 'get_config' }, 10000);
      case 'set_folders': return hostRequest({ type: 'set_folders', folders: msg.folders }, 20000);
      case 'set_drive_folders': return hostRequest({ type: 'set_drive_folders', driveFolders: msg.driveFolders }, 10000);
      case 'add_drive_folder': return hostRequest({ type: 'add_drive_folder', url: msg.url, name: msg.name }, 10000);
      case 'pick_folder': return hostRequest({ type: 'pick_folder' });
      case 'get_memory': return hostRequest({ type: 'get_memory' }, 10000);
      case 'add_memory': return hostRequest({ type: 'add_memory', text: msg.text, site: msg.site }, 10000);
      case 'update_memory': return hostRequest({ type: 'update_memory', id: msg.id, text: msg.text }, 10000);
      case 'delete_memory': return hostRequest({ type: 'delete_memory', id: msg.id }, 10000);
      case 'get_slack': case 'slack_forget': return hostRequest({ type: msg.type }, 15000);
      case 'slack_mail': return hostRequest({ type: 'slack_mail', from: msg.from }, 15000);
      case 'slack_on': return hostRequest({ type: 'slack_on', on: !!msg.on }, 15000);
      case 'slack_connect': return hostRequest({ type: 'slack_connect', app: msg.app, bot: msg.bot, user: msg.user }, 90000);
      case 'open_app': return hostRequest({ type: 'open_app' }, 25000);
      case 'get_skills': return hostRequest({ type: 'get_skills' }, 10000);
      case 'get_workflows': return hostRequest({ type: 'get_workflows' }, 10000);
      case 'workflow_text': return hostRequest({ type: 'workflow_text', id: msg.id }, 10000);
      case 'delete_workflow': return hostRequest({ type: 'delete_workflow', id: msg.id }, 10000);
      case 'add_workflow': {   // read the document in the user's browser (signed in), then save it for every chat
        const doc = await readDocument(String(msg.url || ''));
        return hostRequest({ type: 'add_workflow', url: doc.url, title: doc.title, text: doc.text, when: msg.when, id: msg.id }, 20000);
      }
      case 'get_sites': return hostRequest({ type: 'get_sites' }, 10000);
      case 'set_sites': return hostRequest({ type: 'set_sites', sites: msg.sites, ...('bookmarkFolder' in msg ? { bookmarkFolder: msg.bookmarkFolder } : {}) }, 10000);
      case 'bookmark_folders': return { folders: await bookmarkFolders() };
      case 'bookmarks_in': return { items: await bookmarksIn(msg.folderId) };
      case 'update_skill': return hostRequest({ type: 'update_skill', id: msg.id, pinned: msg.pinned }, 10000);
      case 'delete_skill': return hostRequest({ type: 'delete_skill', id: msg.id }, 10000);
      case 'show_signin_tab': {   // the user pressed "Show the tab" on a sign-in card
        const t = await chrome.tabs.get(Number(msg.tab)).catch(() => null);
        if (!t) return { error: 'That tab is closed.' };
        await chrome.tabs.update(t.id, { active: true });
        await chrome.windows.update(t.windowId, { focused: true }).catch(() => {});
        return { ok: true };
      }
      case 'set_logging': return hostRequest({ type: 'set_logging', detailed: !!msg.detailed }, 10000);
      case 'set_worklog': return hostRequest({ type: 'set_worklog', on: !!msg.on }, 10000);
      case 'open_worklog': return hostRequest({ type: 'open_worklog' }, 10000);
      case 'status': return { host: hostUp(), bgVersion: BG_VERSION };
    }
    return {};
  })().then(sendResponse);
  return true;
});

// ---------- real input (Chrome DevTools Protocol) - works on background tabs, no focus needed ----------
const attached = new Set();
const detachTimers = {};
const acting = {};    // tab -> what Gemini is doing on it right now (see act)
const boxes = {};     // tab -> a message box of the page itself (alert, confirm...) that is still open
const used = new Set();   // tabs Gemini clicked or typed in: leaving such a page can bring up "unsaved changes"
const endless = new Set();   // addresses whose answer never ends (they wait for news): nothing to wait for
chrome.debugger.onDetach.addListener((src) => { attached.delete(src.tabId); delete boxes[src.tabId]; });
function detach(tabId) {
  if (boxes[tabId] && attached.has(tabId)) { detachTimers[tabId] = setTimeout(() => detach(tabId), 30000); return; }   // only this connection can still answer it
  if (attached.has(tabId)) chrome.debugger.detach({ tabId }).catch(() => {});
  attached.delete(tabId);
}
async function dbg(tabId) {
  if (!attached.has(tabId)) {
    await chrome.debugger.attach({ tabId }, '1.3');
    attached.add(tabId);
    const tell = (method, params) => chrome.debugger.sendCommand({ tabId }, method, params).catch(() => {});
    await Promise.all([
      tell('Emulation.setFocusEmulationEnabled', { enabled: true }),   // the page behaves as if it were in front: not slowed down, not paused
      tell('Page.enable'),   // to answer the page's own message boxes, which stop everything on that tab
      tell('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 }),   // to know when an answer is still on its way
      // Browsers draw a background tab once per second, so every click and every reaction could take a second. A tab that is
      // being recorded is drawn normally: this records it at the size of an icon, and the pictures are not even sent here.
      tell('Page.startScreencast', { format: 'jpeg', quality: 1, maxWidth: 16, maxHeight: 16, everyNthFrame: 100000 }),
    ]);
  }
  clearTimeout(detachTimers[tabId]);
  detachTimers[tabId] = setTimeout(() => detach(tabId), 30000); // hides the "being debugged" bar when idle
}
const siteOf = (url) => hostOf(url).split('.').slice(-2).join('.');
if (chrome.debugger.onEvent) chrome.debugger.onEvent.addListener(({ tabId }, method, p) => {
  if (method === 'Page.javascriptDialogOpening') return void messageBox(tabId, p);
  if (method === 'Page.javascriptDialogClosed') {
    delete boxes[tabId];
    // the user answered in the page itself: the card has nothing left to ask
    for (const [id, x] of Object.entries(approvals)) if (x.req.box === tabId) finishApproval(id, { allow: !!p.result });
    return;
  }
  const a = acting[tabId];
  if (!a) return;
  const now = Date.now();
  if (method === 'Page.windowOpen') { a.opens = now; if (a.maybe && now - a.maybe.at < 1000) claim(a, a.maybe.tab); }
  else if (method === 'Network.requestWillBeSent') {
    // only what the action set off: started right after it, or right after the page got or showed something
    const path = String(p.request.url).split(/[?#]/)[0];
    if (/^(XHR|Fetch|Document|Script)$/.test(p.type) && siteOf(path) === a.site && !endless.has(path) && now - Math.max(a.t0, a.moved) < 500) a.open.set(p.requestId, path);
  } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed' ||
             (method === 'Network.responseReceived' && /event-stream/.test(p.response && p.response.mimeType))) { if (a.open.delete(p.requestId)) a.moved = now; }
});
// A click that opens a new tab or window: the user stays on the tab they were looking at, and Gemini gets the new one.
function claim(a, tab) {
  const s = sessions[a.key];
  a.tab = tab.id; a.moved = Date.now();
  if (s && s.bringToFront) return;
  if (tab.windowId === a.win) { if (tab.active && a.front) chrome.tabs.update(a.front, { active: true }).catch(() => {}); }
  else if (a.focused) chrome.windows.update(a.win, { focused: true }).catch(() => {});
}
if (chrome.tabs.onCreated) chrome.tabs.onCreated.addListener((tab) => {
  for (const a of Object.values(acting)) {
    const s = sessions[a.key];
    // For many links the browser names the tab in front as the opener. The page's own signal (Page.windowOpen) tells then;
    // without the debugger, landing in this chat's group has to do.
    if (tab.openerTabId === a.id || Date.now() - (a.opens || 0) < 1000 || (!a.net && s && hasGroup(s) && tab.groupId === s.groupId)) claim(a, tab);
    else a.maybe = { tab, at: Date.now() };
  }
});
// The page's own message box. An alert only has OK. A question ("Remove all lines?") follows the same rule as a risky button:
// yes if the user approved this very kind of action or asked for it, otherwise they are asked. "Leave this page?" is always no.
function messageBox(tabId, p) {
  const box = boxes[tabId] = { type: p.type, text: String(p.message || '').replace(/\s+/g, ' ').trim().slice(0, 500) };
  const a = acting[tabId];   // none: the user may be working in this tab themselves
  if (a && a.notes.length < 10) return answerBox(tabId, box, a);   // a page that keeps bringing them up is left to the user
}
async function answerBox(tabId, box, a) {
  if (box.busy) return;
  box.busy = true;
  let yes = false, note;
  if (box.type === 'alert') { yes = true; note = `The page showed a message: "${box.text}"`; }
  else if (box.type === 'confirm') {
    const category = /\b(buy|purchase|pay|order)\b/i.test(box.text) ? 'purchase' : /\b(delete|remove|discard|erase|void|clear|lose|lost)\b/i.test(box.text) ? 'delete' : 'send';
    try {
      if (!a.ok || (category !== 'send' && category !== a.ok)) {
        const g = await gateAction(a.key, category, { label: 'OK', details: { kind: 'box', lines: [['The page asks', box.text]] } }, a.said, a.host, { title: `Answer OK on ${a.host}?`, button: 'OK', box: tabId });
        if (g.asked || g.auto) receipt(a.key, category, { label: `Answered OK to "${box.text.slice(0, 80)}"` }, a.host, g.auto);
      }
      yes = true;
    } catch (e) { a.refused = e; }
    note = `The page asked: "${box.text}" - answered ${yes ? 'OK' : 'Cancel'}.`;
  } else if (box.type === 'beforeunload') a.stayed = true;
  else note = `The page asked for text: "${box.text}" - closed without an answer.`;
  if (boxes[tabId] === box) {   // else the user was quicker
    await chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', { accept: yes }).catch(() => {});
    delete boxes[tabId];
  }
  a.moved = Date.now();
  if (note) a.notes.push(note);
}
// A box still open from before (it came up late): the page stands still until it's answered.
async function clearBox(key, id) {
  if (!boxes[id] || acting[id]) return;
  const a = { key, id, host: hostOf((await chrome.tabs.get(id)).url), notes: [] };
  await answerBox(id, boxes[id], a);
  if (a.notes.length) (boxNotes[key] = boxNotes[key] || []).push(...a.notes);
  if (a.refused) throw a.refused;
}
const plainRead = {};   // chat -> Jira issues and comments whose rich text it only saw as plain text
const boxNotes = {};   // chat -> what such boxes said, for its next result
function withNotes(key, out) {
  const n = boxNotes[key];
  if (!n) return out;
  delete boxNotes[key];
  const page_message = n.join('\n');
  return out && typeof out === 'object' && !Array.isArray(out) ? { page_message, ...out } : { page_message, result: out };
}
const STUCK = "The page isn't answering. It may be busy or showing a message box of its own: ask the user to look at this tab, or try again in a moment.";
// Never wait for ever on a page that is stuck. The time the user takes to answer a message box doesn't count.
function unstuck(tabId, p, ms = 15000) {
  return new Promise((ok, no) => {
    let left = ms;
    const t = setInterval(() => { if (!(boxes[tabId] && boxes[tabId].busy) && (left -= 250) <= 0) { clearInterval(t); no(new Error(STUCK)); } }, 250);
    p.then((v) => { clearInterval(t); ok(v); }, (e) => { clearInterval(t); no(e); });
  });
}
const cdp = (tabId, method, params) => unstuck(tabId, chrome.debugger.sendCommand({ tabId }, method, params));
async function realClick(tabId, x, y, count = 1) {
  await dbg(tabId);
  used.add(tabId);
  await Promise.race([cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }), sleep(50)]);   // answered with the next picture drawn
  for (let i = 1; i <= count; i++) {
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: i });
    await cdp(tabId, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: i });
  }
}
const KEYS = {
  Enter: { code: 'Enter', vk: 13, text: '\r' }, Tab: { code: 'Tab', vk: 9 }, Escape: { code: 'Escape', vk: 27 },
  Backspace: { code: 'Backspace', vk: 8 }, Delete: { code: 'Delete', vk: 46 }, ArrowLeft: { code: 'ArrowLeft', vk: 37 },
  ArrowUp: { code: 'ArrowUp', vk: 38 }, ArrowRight: { code: 'ArrowRight', vk: 39 }, ArrowDown: { code: 'ArrowDown', vk: 40 },
  Home: { code: 'Home', vk: 36 }, End: { code: 'End', vk: 35 }, PageUp: { code: 'PageUp', vk: 33 }, PageDown: { code: 'PageDown', vk: 34 },
  ' ': { code: 'Space', vk: 32, text: ' ' }, Space: { code: 'Space', vk: 32, text: ' ', key: ' ' },
};
for (let i = 1; i <= 12; i++) KEYS['F' + i] = { code: 'F' + i, vk: 111 + i };
const PUNCT = { '-': [189, 'Minus'], '=': [187, 'Equal'], ',': [188, 'Comma'], '.': [190, 'Period'], '/': [191, 'Slash'], ';': [186, 'Semicolon'],
  "'": [222, 'Quote'], '[': [219, 'BracketLeft'], ']': [221, 'BracketRight'], '\\': [220, 'Backslash'], '`': [192, 'Backquote'] };
async function realKey(tabId, key, mods = {}) {
  await dbg(tabId);
  used.add(tabId);
  const modifiers = (mods.alt ? 1 : 0) | (mods.ctrl ? 2 : 0) | (mods.shift ? 8 : 0);
  let k = KEYS[key];
  if (!k && key.length === 1) {
    const up = key.toUpperCase();
    if (/[A-Z]/.test(up)) k = { code: 'Key' + up, vk: up.charCodeAt(0), text: key };
    else if (/[0-9]/.test(key)) k = { code: 'Digit' + key, vk: key.charCodeAt(0), text: key };
    else if (PUNCT[key]) k = { code: PUNCT[key][1], vk: PUNCT[key][0], text: key };
    else return cdp(tabId, 'Input.insertText', { text: key }); // symbols and accented letters
  }
  if (!k) throw new Error(`Unknown key: ${key}`);
  const text = modifiers & 3 ? undefined : k.text;
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: k.key || key, code: k.code, windowsVirtualKeyCode: k.vk, text, modifiers });
  await cdp(tabId, 'Input.dispatchKeyEvent', { type: 'keyUp', key: k.key || key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers });
}
// "Ctrl+Enter" -> { key: 'Enter', ctrl: true }; anything that isn't a key ("Cable 5 m") is text to type -> { text }
const KEY_NAMES = { return: 'Enter', esc: 'Escape', del: 'Delete', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', pgup: 'PageUp', pgdn: 'PageDown' };
for (const k of Object.keys(KEYS)) KEY_NAMES[k.toLowerCase()] = k;
function parseKey(spec) {
  const parts = String(spec).split('+'), last = parts.pop() || '+', key = last.length === 1 ? last : KEY_NAMES[last.trim().toLowerCase()], m = { key };
  for (const p of parts.map((x) => x.trim().toLowerCase())) {
    if (/^(ctrl|control|cmd|command|meta)$/.test(p)) m.ctrl = true; else if (p === 'shift') m.shift = true; else if (/^(alt|option)$/.test(p)) m.alt = true; else if (p) return { text: String(spec) };
  }
  return key ? m : { text: String(spec) };
}
// What press_keys does, one after the other: text (a tab character or line break in it is that key), then keys.
function keySteps(a) {
  const text = String(a.text ?? '').split(/([\t\n])/).filter(Boolean).map((t) => (t === '\t' ? { key: 'Tab' } : t === '\n' ? { key: 'Enter' } : { text: t }));
  return [...text, ...(Array.isArray(a.keys) ? a.keys : a.keys ? [a.keys] : []).filter((k) => String(k)).map(parseKey)].slice(0, 100);
}
async function realType(tabId, ref, x, y, text, submit) {
  await realClick(tabId, x, y);
  await run(tabId, pageCursor, [ref]);
  await realKey(tabId, 'a', { ctrl: true });
  if (text) await cdp(tabId, 'Input.insertText', { text });
  else await realKey(tabId, 'Backspace');
  if (submit) await realKey(tabId, 'Enter');
}
const useReal = () => settings.inputMode !== 'simulated';

// Screenshot without bringing the tab to the front. Chrome may not paint a hidden tab, so if the
// capture stalls we briefly show the tab, capture it, and switch back to what the user was looking at.
async function shoot(tabId, s) {
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);
  const t = await chrome.tabs.get(tabId);
  if (!t.active || s.bringToFront) {
    try {
      await dbg(tabId);
      const r = await withTimeout(cdp(tabId, 'Page.captureScreenshot', { format: 'jpeg', quality: 60 }), 4000);
      if (r && r.data) return r.data;
    } catch {}
  }
  if (t.active) {
    const dataUrl = await chrome.tabs.captureVisibleTab(t.windowId, { format: 'jpeg', quality: 60 });
    return dataUrl.split(',')[1];
  }
  const [prev] = await chrome.tabs.query({ active: true, windowId: t.windowId });
  await chrome.tabs.update(tabId, { active: true });
  await sleep(250);
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(t.windowId, { format: 'jpeg', quality: 60 });
    return dataUrl.split(',')[1];
  } finally { if (prev && prev.id !== tabId) chrome.tabs.update(prev.id, { active: true }).catch(() => {}); }
}

// ---------- browser tools (scoped to the session's tab group) ----------
async function run(tabId, func, args = [], ms, frameId) {   // frameId: in a page shown inside the tab's page
  // undefined can't be passed into a page ("unserializable"); optional arguments the model left out become null
  const [r] = await unstuck(tabId, chrome.scripting.executeScript({ target: { tabId, ...(frameId ? { frameIds: [frameId] } : {}) }, func, args: args.map((x) => (x === undefined ? null : x)), injectImmediately: true }), ms);
  const v = r ? r.result : undefined;
  if (v && v.__err) throw new Error(v.__err);   // an exception inside the page never reaches us, so page functions return it
  return v;
}
// What is at a point (mode 'point') or has the cursor ('active'). A page of another site shown inside this one (a payment form,
// an app in Jira) can only be looked at from within, so it goes on in there: the same rules count (asking before Send, Pay or
// Delete, never signing in). site = the address of the page it ended up in, if that's another one (frame = its number).
async function inspectAt(tabId, mode, x, y) {
  let info = await run(tabId, pageInspect, [mode, null, x, y]), site, frame;
  for (let i = 0; info && info.inside != null && i < 5; i++) {
    const all = await unstuck(tabId, chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: pagePlace, injectImmediately: true }), 5000);
    const f = all.find((r) => r.result && r.result.place === info.inside);
    if (!f) return { ...info, site, frame };   // the browser lets nobody in there (its PDF viewer)
    site = f.result.url; frame = f.frameId;
    info = await run(tabId, pageInspect, [mode, null, info.x, info.y], 5000, frame);
  }
  return site ? { ...info, site, frame } : info;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- when is a page ready? ----------
// The timing runs here, not in the page: browsers slow down a background tab's own timers to one per second.
const look = (tabId, begin) => Promise.race([sleep(2000).then(() => null),
  chrome.scripting.executeScript({ target: { tabId }, func: pageState, args: [!!begin], injectImmediately: true }).then(([r]) => (r && r.result) || null, () => null)]);
// Waits until a page that is opening is worth reading: its text is there and has stopped growing. One slow image or ad must
// not hold things up, but a page that only has its menu (or "Loading") so far gets longer. was = the page before it.
async function loaded(tabId, was, timeout = 15000, had) {
  const start = Date.now();
  unfinished.delete(tabId);
  let doc = null, first = 0, len = -1, since = 0, calm = 0, blind = 0, pause = 50;
  while (Date.now() - start < timeout) {
    if (acting[tabId] && acting[tabId].stayed) return;
    if (boxes[tabId] && !boxes[tabId].busy) return;   // nobody to answer it: the page stands still
    const t = await chrome.tabs.get(tabId);
    if (had && had.got && !t.pendingUrl && googleFile(t.url)) return void unfinished.add(tabId);   // its text is here already
    const w = t.pendingUrl || boxes[tabId] ? null : await look(tabId), now = Date.now();
    if (!w) blind = !t.pendingUrl && !boxes[tabId] && t.status === 'complete' ? blind + 1 : 0;   // nothing to look at: an error page or a PDF
    else if (w.doc === undefined) return;
    if (blind > 2) return;
    if (w && !(w.doc === was && now - start < 1000)) {   // was: the old page is still there (a download never replaces it)
      if (w.doc !== doc) { doc = w.doc; first = now; len = -1; calm = 0; }   // a redirect or reload starts over
      if (w.len !== len) { len = w.len; since = now; }
      const still = now - since, ran = now - first;
      if (w.parsing) { if (w.len > 200 && still >= 1500) return; }
      else if (!w.scripts || (!w.wait && w.age > 3000 && w.idle > 200)) return;   // nothing can change it, or it was open already
      else if (!w.wait) { calm = calm || now; if (still >= (t.status === 'complete' ? 200 : 350) || now - calm >= 1200) return; }
      else {
        if (Math.min(still, w.idle) >= [0, 500, w.busy ? 3000 : 2200][w.wait] || ran >= [0, 2500, 10000][w.wait]) return;
        // Still not filled in: browsers slow down and pause pages in background tabs. Treated as if in front, it carries on.
        if (w.hidden && ran >= 800 && useReal() && !attached.has(tabId)) await dbg(tabId).catch(() => {});
      }
      pause = Math.max(50, w.cost * 3);   // looking at a big page takes a moment: leave the page time for its own work
    }
    await sleep(pause);
  }
  if ((await chrome.tabs.get(tabId)).pendingUrl) throw new Error(`The site hasn't answered after ${Math.round(timeout / 1000)} seconds. Try read_page in a moment.`);
}
// After an action: waits for what it set off (changes in the page, requests to the site, a new page) and no longer.
// first = how long to wait for something to start happening.
async function settled(tabId, a, first) {
  const end = Date.now();
  let pause = 40;
  for (;;) {
    await sleep(pause);
    if (boxes[tabId]) { if (!boxes[tabId].busy) return; continue; }
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) return;
    const w = t.pendingUrl ? null : await look(tabId), now = Date.now(), ran = now - end;
    if (t.pendingUrl || (w && w.doc !== a.doc)) return loaded(tabId);
    if (!w) { if (ran > 3000) return; continue; }
    if (w.doc === undefined) return;
    pause = Math.max(40, w.cost * 3);
    if (w.n !== a.n) { a.n = w.n; a.moved = now; }
    if (a.open.size) {   // an answer is on its way
      if (ran < 6000) continue;
      for (const path of a.open.values()) endless.add(path);
      return;
    }
    if (w.busy > a.busy && ran < 6000 && w.idle < 3000) continue;   // a "loading" sign that wasn't there before
    if (t.status === 'loading' && !a.loading && w.frames && ran < (a.net ? 500 : 3000)) continue;   // a page inside the page is on its way (a pop-up window); with the debugger its request is followed above
    if (w.url !== a.url && w.wait === 2) return loaded(tabId);   // another view of the same app that is still empty
    if (a.tab) return;
    if (!w.n) { if (ran >= first && now - a.moved >= first) return; }   // also when only the address changed: the content follows
    else if (Math.min(w.idle, now - a.moved) >= 150 || ran >= 1500) return;
  }
}
// A page Gemini just landed on: its outline comes along (saves a read_page round), and a note if it's a sign-in page.
async function landed(key, id, okUrl, query, had) {
  const t = await chrome.tabs.get(id), page = { title: t.title, url: t.url };
  const [o, sn] = await Promise.all([outlineFor(key, id, page.url, hostOf(okUrl), query, had), signinNote(key, id)]);
  return { ...page, ...(o || {}), ...(sn ? { sign_in_needed: sn } : {}) };
}
// Everything around one action on a page: watch the tab, do it, wait for what it sets off, report what changed.
// first = ms to wait for a first reaction; ok = the kind of action the user approved for it; said = their words for it.
async function act(key, id, { first = 400, ok = null, said, query } = {}, doIt) {
  await finish(id);
  const net = useReal() && await dbg(id).then(() => true, () => false);
  await clearBox(key, id);
  const t = await chrome.tabs.get(id), host = hostOf(t.url);
  const a = { key, id, ok, said, host, site: siteOf(t.url), net, url: null, doc: null, n: 0, busy: 0, loading: t.status === 'loading', win: t.windowId, open: new Map(), notes: [], tab: null, t0: Date.now(), moved: 0 };
  acting[id] = a;
  try {
    const [before, w, front, focus] = await Promise.all([snap(id), look(id, true), chrome.tabs.query({ active: true, windowId: t.windowId }), chrome.windows.getLastFocused().catch(() => null)]);
    if (w) { a.doc = w.doc; a.url = w.url; a.busy = w.busy || 0; }
    a.front = front[0] && front[0].id; a.focused = !!(focus && focus.focused && focus.id === t.windowId);
    a.t0 = a.moved = Date.now();
    const out = (await doIt(a)) || {};
    await settled(id, a, net ? first : Math.max(first, 700));
    if (a.refused) throw new Error([a.refused.message, ...a.notes].join('\n'));
    if (a.stayed) a.notes.push('The page has changes that are not saved, so it was not left. Save them first, or ask the user.');
    const notes = a.notes.length ? { page_message: a.notes.join('\n') } : {}, tab = a.tab && await adopt(key, a.tab);
    if (tab) {
      sessions[key].active = tab.id; saveState();
      await loaded(tab.id);
      return { ...out, ...notes, opened: 'in a new tab, now the current one', tab_id: tab.id, ...(await landed(key, tab.id, `https://${host}/`)) };
    }
    const now = await changes(key, id, before, query);
    if (a.inside && now.changed === 'no visible change') now.changed = `not known: that went to a page from ${a.inside} shown inside this one, and only a screenshot shows it. Look before you do it again.`;
    return { ...out, ...notes, ...now };
  } finally { if (acting[id] === a) delete acting[id]; }
}
// Opens another page in a tab, or closes it (close = true). A page with unsaved changes asks "Leave this page?" and stands
// still until that is answered. The answer is to stay, so nothing is lost, and Gemini is told.
async function leave(key, id, go, close, had) {
  if (used.has(id) && useReal()) await dbg(id).catch(() => {});   // only a page someone clicked or typed in can ask
  await clearBox(key, id);
  const t = await chrome.tabs.get(id), was = close ? null : ((await look(id)) || {}).doc;
  const a = acting[id] = { key, id, host: hostOf(t.url), notes: [], open: new Map() };
  try {
    let gone = false;
    const p = Promise.resolve(go()).then(() => { gone = true; });
    if (attached.has(id)) for (let i = 0; i < 40 && !a.stayed; i++) {   // until the browser moved on or the question came up
      const n = await chrome.tabs.get(id).catch(() => null);
      if (!n || (gone && !n.pendingUrl && i > 3)) break;
      await sleep(25);
    }
    if (!a.stayed) await Promise.race([p, sleep(5000)]);
    if (!a.stayed && !close) await loaded(id, was, 15000, had);
    if (a.stayed) throw new Error(`This page has changes that are not saved, so it was not ${close ? 'closed' : 'left'}. Save them first${close ? '' : ', open the other address with new_tab'}, or ask the user.`);
    used.delete(id);
    if (a.refused) throw new Error([a.refused.message, ...a.notes].join('\n'));
    return a.notes.length ? { page_message: a.notes.join('\n') } : {};
  } finally { if (acting[id] === a) delete acting[id]; }
}
// A tab that a page opened itself joins the chat's group (the browser usually does that already).
async function adopt(key, tabId) {
  const s = sessions[key];
  try {
    let t = await chrome.tabs.get(tabId);
    if (hasGroup(s) && t.groupId !== s.groupId) { await chrome.tabs.group({ groupId: s.groupId, tabIds: [tabId] }); t = await chrome.tabs.get(tabId); }
    if (hasGroup(s) && t.groupId !== s.groupId) return null;
    markTabs(key);
    return t;
  } catch { return null; }
}
// Optional (per chat): show the tab Gemini is working on.
async function maybeFront(s, tabId) {
  if (!s.bringToFront) return;
  const t = await chrome.tabs.get(tabId);
  if (!t.active) { await chrome.tabs.update(tabId, { active: true }); await sleep(120); }
}
function normUrl(u) {
  let url = String(u || '');
  if (!/^[a-z]+:/i.test(url)) url = 'https://' + url;
  if (!/^https?:/i.test(url)) throw new Error('Only http(s) URLs are allowed');
  let host = '';
  try { host = new URL(url).hostname; } catch { throw new Error(`"${u}" is not a web address.`); }
  if (!host.includes('.') && host !== 'localhost' && !/^\[/.test(host)) throw new Error(`"${u}" is not a web address - give a full one like example.com.`);
  return url;
}
// "What changed" after an action, so Gemini rarely needs a screenshot or another read_page to see the result.
// Compares the page's outline before and after; new lines keep their [ref], so a dialog that opened can be used at once.
const snap = (id) => run(id, pageOutline, [300000, true]).catch(() => null);
async function changes(key, id, before, query) {
  const after = await snap(id);
  if (!before || !after) { const t = await chrome.tabs.get(id); return { title: t.title, url: t.url }; }
  if (before.url !== after.url) {   // a new page: give its outline now
    const page = await landed(key, id, before.url, query);
    return withFocus({ ...page, navigated: true }, after);
  }
  const old = new Set(before.lines), now = new Set(after.lines), inDialog = new Set(after.dialog || []);
  const added = after.lines.map((l, i) => ({ l, d: inDialog.has(i) })).filter((x) => !old.has(x.l));
  const removed = before.lines.filter((l) => !now.has(l)).length;
  const out = { ...(after.title !== before.title ? { title: after.title } : {}), changed: added.length || removed ? `${added.length} new line(s), ${removed} gone` : 'no visible change' };
  const show = [];
  let room = QUICK_OUTLINE;
  for (const x of [...added.filter((x) => x.d), ...added.filter((x) => !x.d)]) {   // an open dialog first
    const l = x.l.length > 300 ? x.l.slice(0, 299) + '…' : x.l;
    if ((room -= l.length + 1) < 0) break;
    show.push(l);
  }
  if (show.length) out.new_text = show;
  if (added.length > show.length) out.note = `${added.length - show.length} more new lines - read_page with a query for the part you need.`;
  return withFocus(out, after);
}
function withFocus(out, after) {
  if (after.focus) out.focused = after.focus;
  if (after.alert) out.alert = after.alert;
  return out;
}
// Start of a page's outline (refs usable right away), only on sites Gemini may use without asking.
const QUICK_OUTLINE = 3500;
// Is this a sign-in page? (visible password field, or an identity provider like accounts.google.com)
function pageSignin() {
  const idp = /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|login\.microsoft\.com|okta\.com|oktapreview\.com|auth0\.com|onelogin\.com|duosecurity\.com|pingone\.com|id\.atlassian\.com|appleid\.apple\.com|login\.salesforce\.com|login\.netsuite\.com|signin\.aws\.amazon\.com|jumpcloud\.com)$/i.test(location.hostname);
  const has = (d) => [...d.querySelectorAll('input[type=password]')].some((f) => { const b = f.getBoundingClientRect(); return b.width > 0 && b.height > 0; }) ||
    [...d.querySelectorAll('iframe,frame')].some((f) => { try { return f.clientWidth > 0 && f.contentDocument && has(f.contentDocument); } catch { return false; } });   // also in a frame of the same site
  return idp || has(document) ? location.hostname : null;
}
const SIGNIN_ERR = (h) => `SIGN-IN NEEDED on ${h}. You must never sign in for the user: no typing usernames, emails, passwords or codes, and no clicking sign-in, account or "Allow" buttons on sign-in pages. Stop now and ask the user to sign in themselves in that tab (red tab group), then continue when they say they're done.`;
const GONE = (ref) => `Element ${ref} isn't on the page any more (it changed).`;
function needSignin(key, id, h) {
  const s = sessions[key];
  if (s) { s.signinAsked = s.signinAsked || {}; if (s.signinAsked[h] && Date.now() - s.signinAsked[h] < 60000) return; s.signinAsked[h] = Date.now(); }
  pushEvent(key, { kind: 'signin', host: h, tab: id });
  setGroupState(key, 'sign in needed');
  chrome.action.setBadgeText({ tabId: id, text: '🔑' }).catch(() => {});
}
async function signinNote(key, id) {
  const h = await run(id, pageSignin).catch(() => null);
  if (!h) return null;
  needSignin(key, id, h);
  return `This is a sign-in page (${h}). Don't sign in: ask the user to sign in themselves in this tab, then carry on.`;
}
// Google Docs, Sheets and Slides draw their text as a picture, so it comes from their text export (user's login).
// Asked for here, not in the page: the export is sent on to another Google address, which pages may not read.
const googleFile = (url) => String(url || '').match(/^https:\/\/docs\.google\.com\/(spreadsheets|document|presentation)(\/u\/\d+)?\/d\/([\w-]{20,})/);
async function googleText(url) {
  const m = googleFile(url);
  if (!m) return null;
  const sheet = m[1] === 'spreadsheets', gid = (url.match(/[#?&]gid=(\d+)/) || [])[1];
  const what = sheet ? `export?format=csv${gid ? `&gid=${gid}` : ''}` : m[1] === 'document' ? 'export?format=txt' : 'export/txt';   // no gid: the first sheet, like the page
  try {
    const r = await fetch(`https://docs.google.com/${m[1]}${m[2] || ''}/d/${m[3]}/${what}`, { credentials: 'include', signal: AbortSignal.timeout(8000) });
    if (!r.ok || (r.headers.get('content-type') || '').includes('text/html')) return null;   // no access, or a sign-in page
    const name = ((r.headers.get('content-disposition') || '').match(/filename\*=UTF-8''([^;]+)/i) || [])[1];
    return { source: sheet ? 'current sheet as CSV (values only; hyperlinks not included)' : 'document text', text: (await r.text()).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'), ...(name ? { name: decodeURIComponent(name).replace(/\.\w+$/, '') } : {}) };
  } catch { return null; }
}
// Opening one of those: its text is asked for along with the page, and once it's there nobody has to wait for the page.
function ahead(url) {
  if (!googleFile(url)) return null;
  const x = { url, got: null };
  x.wait = googleText(url).then((g) => { x.got = g; });
  return x;
}
const unfinished = new Set();   // tabs whose page wasn't waited for: whatever needs the page itself does so first
const finish = async (id) => { if (unfinished.delete(id)) await loaded(id); };
async function readOutline(id, max, had) {
  const t = await chrome.tabs.get(id), g = had && had.got && (googleFile(t.url) || [])[3] === googleFile(had.url)[3] ? had.got : await googleText(t.url);
  if (!g) { await finish(id); return run(id, pageOutline, [max]); }
  return { title: g.name && t.status === 'loading' ? g.name : t.title, url: t.url, source: g.source, truncated: g.text.length > max, text: g.text.slice(0, max) };
}
// okHost = the site already cleared for this action; a click or redirect can end on another one that must be asked about.
// query = Gemini only wants the parts with these words (saves it a second look at a big page).
async function outlineFor(key, id, url, okHost, query, had) {
  const rule = siteRule(url), h = hostOf(url), s = sessions[key];
  if (!/^https?:/i.test(url || '') || rule === 'never') return null;
  if (rule === 'ask' && h !== okHost && !(s && s.allowedSites.includes(h))) return { note: `The user set ${h} to "Ask first" - read_page asks them.` };
  const r = await readOutline(id, query ? 300000 : QUICK_OUTLINE, had).catch(() => null), o = r && query ? matching(r, query, QUERY_MAX) : r;
  const body = o && (o.outline || o.text);   // Google Docs, Sheets and Slides give their text
  return body ? { ...(o.outline ? { outline: body } : { title: o.title, source: o.source, text: body }), ...(o.note ? { note: o.note } : o.truncated ? { note: 'First part of the page - read_page with a query for more.' } : {}) } : null;
}
// The parts of a page that match a query: the lines with its words, the lines around them, the heading above and the first
// row of their table (the column names). If it gets too long the best matches stay; once a line has all the words, lines
// with only some of them get little room. Nothing found: the start of the page.
const QUERY_MAX = 6000;
function matching(r, query, max) {
  const all = String(r.outline ?? r.text ?? ''), lines = all.split('\n'), phrase = String(query).toLowerCase().replace(/\s+/g, ' ').trim();
  let words = phrase.split(/[\s|]+/).filter((w) => w.length > 1 && !/^(of|in|to|the|an|and|or|for|on|at|by|is)$/.test(w)); if (!words.length) words = [phrase];
  const hits = [], keep = new Set(), row = (l) => / \| |\t/.test(l || '');
  lines.forEach((l, i) => { const t = l.toLowerCase(), n = words.filter((w) => t.includes(w)).length; if (n) hits.push({ i, n: t.includes(phrase) ? 99 : n }); });
  let size = 0, cut = false, full = false;
  for (const h of hits.sort((x, y) => y.n - x.n || x.i - y.i)) {
    const some = h.n < words.length, near = [h.i, h.i - 1, h.i + 1];
    if (!some) full = true;
    let k = h.i; if (row(lines[k])) { while (row(lines[k - 1])) k--; near.push(k); }
    for (k = h.i; k >= 0 && h.i - k < 300; k--) if (/^#/.test(lines[k])) { near.push(k); break; }
    const more = near.filter((i, j) => i >= 0 && i < lines.length && !keep.has(i) && near.indexOf(i) === j), need = more.reduce((n, i) => n + lines[i].length + 3, 0);   // 3: the line breaks and a "…"
    if (size && size + need > (full && some ? Math.min(max, 1500) : max)) { cut = true; break; }
    size += need; for (const i of more) keep.add(i);
  }
  let text = '', last = -1;
  for (const i of [...keep].sort((x, y) => x - y)) { text += (last >= 0 && i > last + 1 ? '…\n' : '') + lines[i] + '\n'; last = i; }
  const { outline, text: _, truncated, ...rest } = r, put = (t) => (outline != null ? { outline: t } : { text: t });
  if (!hits.length) return { ...rest, ...put(all.slice(0, QUICK_OUTLINE)), truncated: all.length > QUICK_OUTLINE, note: `Nothing on this page matches "${short(query, 60)}" - here is its start.` };
  return { ...rest, ...put(text.trimEnd().slice(0, max)), truncated: cut || text.length > max + 1, ...(cut || text.length > max + 1 ? { note: 'The best matches - use more exact words, or max_chars for more.' } : {}) };
}
const short = (t, max) => (String(t).length > max ? String(t).slice(0, max - 1) + '…' : String(t));

// site_api changes in plain words, e.g. "Log 3h 15m on PROJ-346 for Aug 17"
function apiDescribe(method, url, body) {
  const u = new URL(url);
  const b = body && typeof body === 'object' ? body : {};
  const dur = (sec) => { const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60); return [h && `${h}h`, m && `${m}m`].filter(Boolean).join(' ') || `${sec}s`; };
  const day = (d) => { const t = new Date(String(d).slice(0, 10) + 'T12:00:00'); return isNaN(t) ? String(d) : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };
  const adfText = (n) => !n ? '' : typeof n === 'string' ? n : n.text ? n.text : (n.content || []).map(adfText).join(' ');
  const wl = u.pathname.match(/\/rest\/api\/\d+\/issue\/([A-Z][A-Z0-9]+-\d+)\/worklog(?:\/(\d+))?/);
  const lines = [];
  let label;
  if (wl && method !== 'DELETE') {
    const secs = b.timeSpentSeconds || 0;
    label = `${method === 'POST' ? 'Log' : 'Change worklog to'} ${secs ? dur(secs) : b.timeSpent || '?'} on ${wl[1]}${b.started ? ` for ${day(b.started)}` : ''}`;
    if (b.comment) lines.push(['Description', adfText(b.comment).slice(0, 200)]);
  } else if (wl) label = `Delete worklog ${wl[2] || ''} on ${wl[1]}`;
  else {
    const verb = { POST: 'Create', PUT: 'Update', PATCH: 'Update', DELETE: 'Delete' }[method] || method;
    label = `${verb} ${u.pathname.replace(/^\/rest\/api\/\d+\//, '')}`;
  }
  for (const [k, v] of Object.entries(b).slice(0, 10)) {
    if (k === 'comment' && wl) continue;
    const val = typeof v === 'object' ? (adfText(v) || JSON.stringify(v)) : String(v);
    lines.push([k, val.slice(0, 200)]);
  }
  return { label, details: { kind: 'api', lines, method, path: u.pathname } };
}
const apiPattern = (method, url) => {
  const u = new URL(url);
  return `${method} ${u.host}${u.pathname.replace(/[A-Z][A-Z0-9]+-\d+/g, '{key}').replace(/\/\d+(?=\/|$)/g, '/{id}')}`;
};

async function runTool(key, cmd, a, guard, opened = () => {}) {
  if (cmd !== 'slack_send') noSlackMail(a);
  const s = sessions[key];
  // one key at a time was a tool of its own until 5.6 (saved skills may still name it)
  if (cmd === 'press_key') { cmd = 'press_keys'; a = { ...a, keys: [`${a.ctrl ? 'Ctrl+' : ''}${a.alt ? 'Alt+' : ''}${a.shift ? 'Shift+' : ''}${a.key}`] }; }
  if (!s) throw new Error('No active Gemini chat for this tab group.');
  if (cmd === 'slack_send') {   // the helper found the channel or person, and posts it once this is allowed. Every message asks (Andrew): it goes out in the user's name
    await gateAction(key, 'send', { label: 'Send', details: { kind: 'slack', channel: `${a.to}${a.outside ? ' (also has people from outside your company)' : ''}`, message: a.text } }, null, '', { must: true, title: 'Send this Slack message as you?' });
    return { ok: true };
  }
  if (cmd === 'ask_user' && s.slack) return { answer: null, note: 'Put the question in your answer and stop there - the user replies in Slack.' };
  if (cmd === 'ask_user') {
    const answer = await ask(key, a);
    return answer ? { answer } : { answer: null, note: 'No answer from the user yet. Put the question in your reply and stop there - they will answer in the chat.' };
  }
  const tabs = await sessionTabs(key);
  if (!tabs.length) throw new Error("This chat's tab group has no tabs left.");
  const allowed = new Set(tabs.map((t) => t.id));
  const pick = (id) => {
    if (id != null) {
      if (!allowed.has(Number(id))) throw new Error(`Tab ${id} is not in this chat's tab group - you can only use: ${[...allowed].join(', ')}`);
      return Number(id);
    }
    return allowed.has(s.active) ? s.active : tabs[0].id;
  };
  const use = (id) => { s.active = id; saveState(); return id; };
  const tabOf = (id) => tabs.find((t) => t.id === id) || {};
  // every action on a page first passes the site rules; the tab only becomes "current" afterwards
  const onTab = async (doing) => { const id = pick(a.tab_id); await checkSite(key, tabOf(id).url, doing); use(id); await maybeFront(s, id); await clearBox(key, id); return id; };
  // the kind of action the user agreed to (null = nobody was asked)
  const agreed = (g, category) => (g && (g.asked || g.auto) ? category : null);
  const where = (id, info) => { const h = hostOf(tabOf(id).url), f = info && hostOf(info.site); return f && f !== h ? `${f} (inside ${h})` : h; };
  const noSignin = (id, info) => { if (info && info.signin) { const h = hostOf(info.site) || hostOf(tabOf(id).url); needSignin(key, id, h); throw new Error(SIGNIN_ERR(h)); } };
  const noDraft = (id, category) => { if (category === 'send' && draftOnly(tabOf(id).url)) throw new Error('Draft-only is on for Gmail: leave the email as a draft and tell the user.'); };

  // Looks at an element before acting on it. If it's gone (the page re-rendered), Gemini gets the page as it is now.
  const inspect = async (id, mode, ref) => {
    const info = await run(id, pageInspect, [mode, ref]);
    if (info && !info.missing) { noSignin(id, info); return info; }
    const o = await outlineFor(key, id, tabOf(id).url, where(id));
    throw new Error(`${GONE(ref)} Use a [ref] from the page as it is now:\n${(o && (o.outline || o.text)) || '(read_page to see it)'}`);
  };
  // Typing on a page after a local file was read (see checkLeak)
  const noLeak = (id) => checkLeak(key, tabOf(id).url, guard);
  // The same rules for what is at a point or has the cursor, also in a page of another site shown inside the page
  const maySpot = async (id, info, doing) => {
    if (info && info.site) {
      await checkSite(key, info.site, doing);
      if (acting[id]) acting[id].inside = hostOf(info.site) || 'another page';
    }
    noSignin(id, info);
    return info;
  };

  // A key can send, delete or press a focused button: check before pressing it. Returns null when it's harmless.
  const gateKey = async (id, k) => {
    if (!/^(Enter|Space| |Delete|#)$/.test(k.key)) return null;
    const info = (await maySpot(id, await inspectAt(id, 'active'), 'Type on the page')) || {};
    const url = info.site || tabOf(id).url || '';
    let category = null;
    if (k.key === 'Delete' || k.key === '#') {   // Drive, Gmail...: deletes the selected item when not typing in a field
      if (!info.editable && (k.key === 'Delete' || draftHost(url))) { category = 'delete'; info.label = 'Delete the selected item'; }
    } else if (!info.editable && info.keyCategory) category = info.keyCategory;   // Enter or Space presses the focused button
    else if (k.key === 'Enter' && k.ctrl) {   // Ctrl+Enter sends in Gmail, Jira, chats...; in Google Docs it's a page break
      if (info.editable && hostOf(url) !== 'docs.google.com') { category = info.submitCategory || 'send'; info.label = 'Send'; }
    } else if (k.key === 'Enter' && !k.shift) category = info.submitCategory || null;
    if (!category) return null;
    noDraft(id, category);
    return { info, category, g: await gateAction(key, category, info, a.user_said, where(id, info)) };
  };
  const keyReceipt = (id, gate) => { if (gate) receipt(key, gate.category, gate.info, where(id, gate.info), gate.g.auto); };

  switch (cmd) {
    case 'list_tabs':
      return tabs.map((t) => ({ tab_id: t.id, title: t.title, url: String(t.url || '').slice(0, 300), ...(t.id === pick() ? { current: true } : {}), ...(siteRule(t.url) !== 'allow' ? { site_rule: siteRule(t.url) } : {}) }));
    case 'new_tab': {
      const url = a.url ? normUrl(a.url) : 'about:blank';
      if (url !== 'about:blank') { await checkSite(key, url, `Open ${url}`); await checkLeak(key, url, guard); }
      if (!hasGroup(s)) throw new Error('This tab could not be put in a group (is it pinned?), so new tabs are not available.');
      const base = await chrome.tabs.get(pick());
      const had = ahead(url), t = await chrome.tabs.create({ url, windowId: base.windowId, index: base.index + 1, active: !!s.bringToFront });
      await chrome.tabs.group({ groupId: s.groupId, tabIds: [t.id] });
      use(t.id);
      markTabs(key);
      opened();
      if (url === 'about:blank') return { tab_id: t.id };
      await loaded(t.id, null, 15000, had);
      return { tab_id: t.id, ...(await landed(key, t.id, url, a.query, had)) };
    }
    case 'switch_tab': {
      const id = pick(a.tab_id);
      await checkSite(key, tabOf(id).url, 'Switch to this tab');
      use(id);
      await maybeFront(s, id);
      await loaded(id);
      return { tab_id: id, ...(await landed(key, id, tabOf(id).url, a.query)) };
    }
    case 'close_tab': {
      const id = pick(a.tab_id);
      if (tabs.length <= 1) throw new Error("Can't close the last tab in the group.");
      await leave(key, id, () => chrome.tabs.remove(id), true);
      if (s.active === id) s.active = tabs.find((t) => t.id !== id).id;
      saveState();
      return 'closed';
    }
    case 'read_page': {
      const id = await onTab('Read the page');
      const max = Number(a.max_chars) || 12000;
      const all = a.query ? 300000 : max, r = a.mode === 'text' ? await finish(id).then(() => run(id, pageText, [all])) : await readOutline(id, all);
      if (a.query && r) return matching(r, a.query, Number(a.max_chars) || QUERY_MAX);
      if (r && r.truncated) r.note = 'Cut short - pass query to get just the part you need, or max_chars for more.';
      return r;
    }
    case 'find_elements': { const id = await onTab('Look for buttons and fields'); await finish(id); return run(id, pageOutline, [0, false, String(a.query || '')]); }
    case 'site_api': {
      const cur = tabOf(pick(a.tab_id));
      let url;
      try { url = new URL(String(a.url || ''), cur.url).href; } catch { throw new Error('Bad URL'); }
      if (typeof a.body === 'string') try { a.body = JSON.parse(a.body); } catch {}   // JSON sent as text would arrive as one long string
      const origin = new URL(url).origin;
      const host = tabs.find((t) => { try { return new URL(t.url).origin === origin; } catch { return false; } });
      if (!host) throw new Error(`Open ${origin} in a tab in this chat's group first (site_api only works on sites open in the group).`);
      const method = String(a.method || 'GET').toUpperCase();
      if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new Error('method must be GET, POST, PUT, PATCH or DELETE');
      await checkSite(key, url, method === 'GET' ? 'Read data from the site' : 'Change data on the site');
      // a big search or a slow save may take a while; agy gives up after 3 minutes
      const ask = (body) => run(host.id, pageFetch, [url, method, body, !!a.raw], 120000).catch((e) => { throw e.message !== STUCK ? e : new Error(`${hostOf(url)} didn't answer within 2 minutes. ${method === 'GET' ? 'Ask for less, or try again later.' : 'The change may still have gone through: look before you try again.'}`); });
      if (method === 'GET') {
        await checkLeak(key, url, guard);
        const { rich, ...out } = (await ask(null)) || {};
        for (const i of rich || []) (plainRead[key] = plainRead[key] || new Set()).add(i);
        return out;
      }
      const path = new URL(url).pathname.split('/'), lost = /^PU|^PA/.test(method) && plainRead[key] && path.find((x) => plainRead[key].has(x));
      if (lost && /"type":\s*"doc"/.test(JSON.stringify(a.body))) {   // only said once: replacing the text on purpose is fine
        path.forEach((x) => plainRead[key].delete(x));
        throw new Error(`Nothing was changed yet: you read the text of ${lost} without its formatting (tables, pictures, mentions), so this would remove it. Read it with raw=true and change only what's needed, or send this again if all of it should be replaced.`);
      }
      const info = apiDescribe(method, url, a.body);
      const pattern = apiPattern(method, url);
      const category = method === 'DELETE' ? 'delete' : 'send';
      const g = await gateAction(key, category, info, a.user_said, hostOf(url), {
        title: `${info.label}?`, button: method === 'DELETE' ? 'Delete' : 'Allow', always: true,
        allowed: (s.apiAllow || []).includes(pattern), chatOption: category === 'send', chatLabel: 'Allow all like this for this chat' });
      if (g.forChat) { s.apiAllow = [...(s.apiAllow || []), pattern]; saveState(); }
      const out = await ask(a.body == null ? null : JSON.stringify(a.body));
      if (out && out.status >= 200 && out.status < 300) receipt(key, category, info, hostOf(url), !g.asked);
      return out;
    }
    case 'click': {
      const id = await onTab('Click on the page');
      const info = await inspect(id, 'click', a.ref);
      noDraft(id, info.category);
      const g = await gateAction(key, info.category, info, a.user_said, where(id));
      return act(key, id, { ok: agreed(g, info.category), said: a.user_said }, async () => {
        if (useReal()) { try { await realClick(id, info.x, info.y); } catch (e) { if (e.message === STUCK) throw e; await run(id, pageClick, [a.ref]); } }
        else await run(id, pageClick, [a.ref]);
        if (info.category === 'send' || g.asked) receipt(key, info.category, info, where(id), g.auto);
      });
    }
    case 'click_at': {
      const id = await onTab('Click on the page');
      const dpr = (await run(id, () => window.devicePixelRatio)) || 1;
      const x = Number(a.x) / dpr, y = Number(a.y) / dpr;
      const info = (await maySpot(id, await inspectAt(id, 'point', x, y), 'Click on the page')) || {};
      noDraft(id, info.category);
      const g = await gateAction(key, info.category, info, a.user_said, where(id, info));
      return act(key, id, { ok: agreed(g, info.category), said: a.user_said }, async (doing) => {
        if (info.site) {   // clicks only arrive in there once it was drawn, which a background tab may not have been yet
          doing.inside = hostOf(info.site) || 'another page';
          if (useReal()) { await dbg(id); await Promise.race([sleep(600), run(id, () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1)))), [], 1000, info.frame).catch(() => {})]); }
        }
        if (useReal()) await realClick(id, x, y, a.double ? 2 : 1);
        else await run(id, (px, py) => { const el = document.elementFromPoint(px, py); if (el) el.click(); }, [x, y]);
        if (info.category === 'send' || g.asked) receipt(key, info.category, info, where(id, info), g.auto);
      });
    }
    case 'type_text': {
      const id = await onTab('Type on the page');
      await noLeak(id);
      const info = await inspect(id, 'type', a.ref);
      let g = { auto: false, asked: false };
      if (a.submit && info.submitCategory) {
        noDraft(id, info.submitCategory);
        info.details = info.details || {};
        if (info.details.kind === 'slack') info.details.message = String(a.text || '');
        g = await gateAction(key, info.submitCategory, info, a.user_said, where(id));
      }
      const text = String(a.text ?? '');
      return act(key, id, { first: a.submit ? 400 : info.suggests ? 900 : 200, ok: agreed(g, info.submitCategory), said: a.user_said }, async () => {
        if (useReal() && !info.isSelect) {
          try { await realType(id, a.ref, info.x, info.y, text, !!a.submit); }
          catch (e) { if (e.message === STUCK) throw e; await run(id, pageType, [a.ref, text, !!a.submit]); }
        } else await run(id, pageType, [a.ref, text, !!a.submit]);
        if (a.submit && info.submitCategory) receipt(key, info.submitCategory, info, where(id), g.auto);
      });
    }
    case 'fill_form': {
      const id = await onTab('Fill in a form');
      const fields = Array.isArray(a.fields) ? a.fields.slice(0, 40) : [];
      if (!fields.length && a.click_ref == null) throw new Error('fill_form needs fields.');
      if (fields.length) await noLeak(id);
      return act(key, id, { first: a.click_ref != null ? 400 : 200, said: a.user_said }, async (doing) => {
        const done = [];
        for (const f of fields) {
          const info = await inspect(id, 'fill', f.ref);
          const value = String(f.value ?? '');
          if (info.isSelect || info.isToggle || !useReal()) done.push(await run(id, pageFill, [f.ref, value]));
          else {
            try { await realType(id, f.ref, info.x, info.y, value, false); done.push(`[${f.ref}] typed`); }
            catch (e) { if (e.message === STUCK) throw e; done.push(await run(id, pageFill, [f.ref, value])); }
          }
        }
        if (a.click_ref != null) {
          const info = await inspect(id, 'click', a.click_ref);
          noDraft(id, info.category);
          const g = await gateAction(key, info.category, info, a.user_said, where(id));
          doing.ok = agreed(g, info.category); doing.t0 = doing.moved = Date.now();
          if (useReal()) { try { await realClick(id, info.x, info.y); } catch (e) { if (e.message === STUCK) throw e; await run(id, pageClick, [a.click_ref]); } }
          else await run(id, pageClick, [a.click_ref]);
          if (info.category === 'send' || g.asked) receipt(key, info.category, info, where(id), g.auto);
        }
        return { filled: done.length };
      });
    }
    case 'select_option': {
      const id = await onTab('Choose an option');
      await inspect(id, 'select', a.ref);
      return act(key, id, { first: 200, said: a.user_said }, async () => ({ result: await run(id, pageSelect, [a.ref, String(a.value)]) }));
    }
    case 'press_keys': {   // a whole row of an order in one step: "Cable", Tab, "3", Tab, Enter
      const id = await onTab('Type on the page');
      const steps = keySteps(a), words = steps.reduce((n, k) => n + (k.text || '').length, 0);
      if (!steps.length && a.ref == null) throw new Error('press_keys needs text or keys.');
      if (words > 5000) throw new Error('Text too long for press_keys (max 5000 characters) - use type_text.');
      const writing = steps.some((k) => k.text || (k.key.length === 1 && !k.ctrl && !k.alt));
      if (writing) await noLeak(id);
      const last = steps[steps.length - 1] || {};
      return act(key, id, { first: last.key === 'Enter' ? 400 : 200, said: a.user_said }, async (doing) => {
        if (a.ref != null) {
          const info = await inspect(id, 'type', a.ref);
          if (useReal()) { try { await realClick(id, info.x, info.y); } catch (e) { if (e.message === STUCK) throw e; } }
          await run(id, pageFocus, [a.ref]);
        }
        const cursor = async () => { const at = await maySpot(id, await inspectAt(id, 'active').catch(() => null), 'Type on the page'); if (at && at.site && writing) await checkLeak(key, at.site, guard); return at; };
        let at = await cursor(), field = false, fresh = true, typed = false, n = 0;
        const stop = (why) => ({ stopped: `Did ${n} of ${steps.length} steps, not ${steps.slice(n).map((k) => JSON.stringify(k.text ?? k.key)).join(', ').slice(0, 200)}: ${why}` });
        if (a.clear) { if (useReal()) { await realKey(id, 'a', { ctrl: true }); await realKey(id, 'Backspace'); } else await run(id, pageInsert, ['', true]); }
        for (; n < steps.length; n++) {
          const k = steps[n], writes = !!k.text || (k.key.length === 1 && !k.ctrl && !k.alt);
          if (!fresh && (writes || /^(Enter|Space| |Delete)$/.test(k.key))) { at = await cursor(); fresh = true; }
          const inField = !!(at && (at.editable || at.isSelect));   // a space or # typed into a field is just text
          // the cursor left the fields (the end of the row, a list that opened): the rest would end up somewhere else
          if (writes && field && !inField) return stop(`the cursor is no longer in a field${at && at.label ? ` (it is on "${at.label}")` : ''}.`);
          field = field || inField;
          const seen = doing.notes.length;
          const press = async (one) => {
            const g = !inField || one.key === 'Enter' ? await gateKey(id, one) : null;
            doing.ok = g && agreed(g.g, g.category); doing.t0 = doing.moved = Date.now();
            if (useReal()) await realKey(id, one.key, one); else await run(id, pageKey, [one.key, !!one.shift]);
            keyReceipt(id, g);
          };
          try {
            if (!k.text) await press(k);
            else if (useReal()) for (const ch of k.text) await press({ key: ch });
            else await run(id, pageInsert, [k.text, false]);
          } catch (e) { if (n) e.message += ` (Done before that: ${n} of ${steps.length} steps.)`; throw e; }
          if (writes) typed = true; else if (/^(Tab|Enter|Escape|Arrow|Page|Home|End| |Space)/.test(k.key) || k.ctrl || k.alt) fresh = false;
          const next = steps[n + 1];
          if (!next) continue;
          // What this step set off comes first: suggestions for what was typed, a value that is looked up once the field is left, a new row
          const list = writes && at && at.suggests && /^(Tab|Enter|Arrow)/.test(next.key || '');
          if (list || k.key === 'Enter' || (k.key === 'Tab' && typed) || boxes[id] || doing.notes.length > seen) {
            await look(id, true); doing.n = 0;
            await settled(id, doing, list ? 900 : k.key === 'Enter' ? 300 : 150);
            typed = typed && list;
            const w = await look(id), why = doing.notes.length > seen ? 'the page showed a message.' : doing.refused || doing.tab ? 'see below.' : w && w.doc !== doing.doc ? 'another page opened.' : null;
            if (why) { n++; return stop(why); }
          }
        }
        return {};
      });
    }
    case 'scroll': {   // read_page covers the whole page already, so what matters is anything that loads while scrolling
      const id = await onTab('Scroll');
      return act(key, id, { first: 250 }, () => run(id, pageScroll, [a.direction || 'down', a.amount]));
    }
    case 'go_back': {
      const id = await onTab('Go back');
      // The browser's own "back" skips pages nobody clicked on, so all those Gemini only opened and read.
      return act(key, id, { first: 700 }, async () => {
        if (!useReal() || !(await dbg(id).then(() => true, () => false))) return void (await run(id, () => { history.back(); }));
        const h = await cdp(id, 'Page.getNavigationHistory'), to = ((h && h.entries) || [])[h.currentIndex - 1];
        if (!to || !/^https?:/.test(to.url)) throw new Error('There is no earlier page in this tab.');
        await cdp(id, 'Page.navigateToHistoryEntry', { entryId: to.id });
      });
    }
    case 'open_url': {
      const id = pick(a.tab_id);
      const url = normUrl(a.url);
      await checkSite(key, url, `Open ${url}`);
      await checkLeak(key, url, guard);
      use(id);
      // only the part after # differs: nothing loads, the page itself changes (Gmail searches) - wait for that change
      const [was, now] = [String(tabOf(id).url || ''), url].map((u) => u.split('#')[0]);
      if (was === now && url.includes('#') && url !== tabOf(id).url) return act(key, id, { first: 1000, query: a.query }, () => chrome.tabs.update(id, { url }).then(() => null));
      const had = ahead(url), notes = await leave(key, id, () => chrome.tabs.update(id, { url }), false, had);
      // The browser shows its own error page when a site can't be reached; pages can't be read there.
      const ok = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => 1, injectImmediately: true }).then(() => true, (e) => !/error page|chrome-error/i.test(String(e && e.message)));
      if (!ok) throw new Error(`Couldn't load ${url} - the site can't be reached (check the address, or the user's connection/VPN).`);
      return { ...notes, ...(await landed(key, id, url, a.query, had)) };
    }
    case 'screenshot': {
      const id = await onTab('Take a screenshot');
      if (unfinished.has(id)) await finish(id); else await sleep(100);
      const dims = await run(id, () => ({ w: Math.round(innerWidth * devicePixelRatio), h: Math.round(innerHeight * devicePixelRatio) })).catch(() => null);
      const image = await shoot(id, s);
      return { image, mimeType: 'image/jpeg', width: dims && dims.w, height: dims && dims.h };
    }
    case 'upload_file': {
      const id = await onTab('Upload a file');
      const info = await inspect(id, 'upload', a.ref);
      info.name = a.name;
      await gateAction(key, 'upload', info, a.user_said, where(id), { always: true });
      const out = await run(id, pageSetFiles, [a.ref, a.name, a.mime, a.data]);
      receipt(key, 'upload', { ...info, label: `Uploaded ${a.name}` }, where(id), false);
      return out;
    }
    default: throw new Error(`Unknown tool: ${cmd}`);
  }
}

// ---------- in-page functions (each must be self-contained) ----------
// How the page is doing: which document it is, how much text it shows, when it last changed, and whether it looks finished.
// begin = count changes from now on.
function pageState(begin) {
  const t0 = performance.now();
  const w = window.__gbWatch = window.__gbWatch || { doc: Math.random().toString(36).slice(2), n: 0, from: 0, last: Date.now(), net: 0 };
  const root = document.body || document.documentElement, watch = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-expanded', 'aria-hidden', 'aria-selected', 'aria-checked', 'aria-invalid'] };
  // Pages inside the page (a pop-up window, a text editor) count as part of it
  const docs = [], fresh = [];
  const dig = (d) => { for (const f of d.querySelectorAll('iframe,frame')) { let x = null; try { x = docs.length < 10 && f.clientWidth > 50 && f.clientHeight > 20 && f.contentDocument; } catch {} if (x && x.body) { docs.push(x); if (x.URL === 'about:blank' && /^https?:/.test(f.src)) fresh.push(x); dig(x); } } };
  dig(document);
  if (w.root !== root) {
    if (w.o) w.o.disconnect();
    w.root = root; w.seen = null; w.docs = new WeakSet();
    w.o = new MutationObserver((l) => { w.n += l.length; w.last = Date.now(); });
    w.o.observe(root, watch);
    if (!w.p) try {   // scripts and data that arrived: more text may follow
      w.p = new PerformanceObserver((l) => { for (const e of l.getEntries()) if (/^(script|fetch|xmlhttprequest)$/.test(e.initiatorType)) w.net = Math.max(w.net, performance.timeOrigin + e.responseEnd); });
      w.p.observe({ type: 'resource', buffered: true });
    } catch {}
  }
  for (const x of docs) if (!w.docs.has(x)) { w.docs.add(x); w.o.observe(x.body, watch); w.n++; w.last = Date.now(); }
  if (begin) w.from = w.n;
  const now = Date.now(), load = performance.getEntriesByType('navigation')[0];
  if (w.seen !== w.n || now - w.at > 400) {   // reading the text costs time on a big page: only after a change
    const shadow = (el) => [...el.querySelectorAll('*')].slice(0, 3000).reduce((sum, e) => sum + (e.shadowRoot ? [...e.shadowRoot.children].filter((c) => !/^(STYLE|SCRIPT|LINK)$/.test(c.tagName)).reduce((k, c) => k + (c.innerText || '').trim().length, 0) + shadow(e.shadowRoot) : 0), 0);
    const main = document.querySelector('main,[role=main]'), text = [document, ...docs].map((d) => (d.body ? d.body.innerText.trim() : '')).join('\n').trim();
    w.len = text.length; if (w.len < 200 && document.body) w.len += shadow(document.body);
    w.main = main ? main.innerText.trim().length : -1;
    // things that say "still loading"
    w.busy = fresh.length + docs.filter((x) => x.readyState === 'loading').length; w.mainBusy = false;
    for (const e of [document, ...docs].flatMap((d) => [...d.querySelectorAll('[aria-busy=true],[role=progressbar],progress:not([value]),[class*=spinner i],[class*=skeleton i],[class*=shimmer i],[class*=loading i]:not(img,picture),[data-testid*=spinner i],[data-testid*=skeleton i],[data-testid*=loading i]')])) {
      const r = e.getBoundingClientRect();
      if (r.width < 5 || r.height < 5 || w.busy > 50) continue;
      const st = getComputedStyle(e);
      if (st.visibility !== 'hidden' && st.opacity !== '0') { w.busy++; if (main && main.contains(e)) w.mainBusy = true; }
    }
    const frame = main && w.main < 400 && [...main.querySelectorAll('iframe')].some((f) => { const r = f.getBoundingClientRect(); return r.width > 200 && r.height > 150; });
    // 2 = nothing there yet, only a heading, or only the menu around an empty main part; 1 = little text, it may still fill in; 0 = looks fine
    const empty = main && !frame && w.len < 1500 && (w.main < 40 || (w.main < 400 && w.mainBusy));
    const bare = () => ![document, ...docs].some((d) => d.querySelector('a[href],button,input,select,textarea,[role=button],[contenteditable=true],canvas,embed,object')) &&
      w.len - [...document.querySelectorAll('h1,h2,h3,[role=heading]')].reduce((k, e) => k + e.innerText.trim().length, 0) < 20;
    w.wait = !w.len || document.querySelector('[aria-busy=true]') && w.len < 1500 || (w.len < 200 && /loading|please wait/i.test(text)) || empty ? 2 : w.len >= 200 ? 0 : bare() ? 2 : 1;
    w.seen = w.n; w.at = now;
  }
  return { doc: w.doc, url: location.href, n: w.n - w.from, len: w.len, wait: w.wait, busy: w.busy, frames: docs.length, idle: now - Math.max(w.last, w.net), scripts: document.scripts.length,
           parsing: document.readyState === 'loading', hidden: document.hidden, cost: performance.now() - t0, age: load && load.loadEventEnd ? performance.now() - load.loadEventEnd : 0 };
}

// The page as text for Gemini, one line per paragraph, list item, table row (cells separated by |) or control. Links are
// [12 label], other controls [12] button: label. Order: open dialogs, the main part, then what is around it (menus).
// snap = true: for before/after comparisons (every line, plus focus and alert). find = words: only the controls that match.
function pageOutline(maxChars, snap, find) {
  const SEL = 'a[href],button,input:not([type=hidden]),textarea,select,summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=checkbox],[role=radio],[role=option],[role=switch],[role=combobox],[role=textbox],[role=searchbox],[role=spinbutton],[contenteditable=""],[contenteditable=true],[onclick]';
  const DIALOG = 'dialog[open],[role=dialog],[role=alertdialog],[aria-modal=true]', CELL = 'td,th,[role=gridcell],[role=cell],[role=columnheader],[role=rowheader]';
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|CANVAS|VIDEO|AUDIO|OBJECT|EMBED)$/, AROUND = /^(navigation|banner|contentinfo|complementary|menubar)$/;
  // Finds an element by its ref, also inside shadow DOM (where document.querySelector can't look)
  const els = window.__gbEls = window.__gbEls || new Map();
  window.__gbEl = (r) => { const w = els.get(String(r)), e = w && w.deref(); return e && e.isConnected && e.ownerDocument.defaultView ? e : document.querySelector(`[data-gb-ref="${r}"]`); };
  const inner = (f) => { try { return f.contentDocument && f.contentDocument.body ? f.contentDocument : null; } catch { return null; } };   // the page in a frame, if it's from the same site
  let view = window, frameName = '';   // of the page being read (a frame has its own)
  let n = window.__gbRef || 0;
  const all = snap || find != null, limit = all ? 1e9 : maxChars;
  const dialogs = [], main = [], around = [], found = [], done = new Set();
  let out = main, size = 0, cut = false, nested = 0;
  let cur = '', mark = '', words = false, refs = 0, gap = false, joined = 0, bits = [];   // the line being put together
  const sq = (t) => String(t || '').replace(/\s+/g, ' ').trim(), short = (t, max) => (t.length > max ? t.slice(0, max - 1) + '…' : t);
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom + view.scrollY > 0; };
  const br = (keep) => {   // end of the line
    if (joined) { if (cur && !/\s$/.test(cur)) cur += ' '; return; }
    const t = keep ? cur.replace(/\s+$/, '') : sq(cur);
    if (t && (refs || /[\p{L}\p{N}]/u.test(t))) {   // lone bullets and separators are left out, single digits are not
      if (snap && !words && !nested && bits.length > 1) for (const b of bits) out.push({ t: b });   // one control per line, so only the one that changed is new
      else out.push({ t: mark + t, c: refs > 0 && !words && !/^#/.test(mark) && t.length <= 40 });
      size += t.length + 1; mark = '';
      if (size > limit) cut = true;
    }
    cur = ''; words = false; refs = 0; gap = false; bits = [];
  };
  const add = (t, ref) => {
    if (!t) return;
    if (gap && t.trim()) { if (cur.trim()) cur = cur.trimEnd() + (ref || /\]$/.test(cur.trimEnd()) ? ' ' : ' | '); gap = false; }
    cur += t;
    if (ref) refs++; else if (/[\p{L}\p{N}]/u.test(t)) words = true;
  };
  const refOf = (el) => {
    let ref = el.getAttribute('data-gb-ref');
    if (!ref) { ref = String(++n); el.setAttribute('data-gb-ref', ref); }
    if (!els.has(ref)) els.set(ref, new WeakRef(el));
    return ref;
  };
  // What a control is called: its own label first, never the value of a field
  const nameOf = (el, tag) => {
    const field = /^(INPUT|TEXTAREA|SELECT)$/.test(tag), root = el.getRootNode(), by = el.getAttribute('aria-labelledby');
    let l = by && root.getElementById ? by.split(/\s+/).map((i) => { const e = root.getElementById(i); return e ? e.innerText || e.textContent : ''; }).join(' ') : '';
    l = sq(l) || sq(el.getAttribute('aria-label'));
    if (!l && field) l = /^(submit|button|reset)$/.test(el.type) ? sq(el.value || el.type) : sq([...(el.labels || [])].map((x) => [...x.querySelectorAll('select')].reduce((t, c) => t.replace(c.innerText, ' '), x.innerText)).join(' '));   // without the options of a list inside it
    if (!l && !field && !el.isContentEditable) l = sq(el.innerText);
    if (!l) l = sq(el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || el.title || el.alt);
    if (!l && !field) { const x = el.querySelector('[aria-label],[title],[alt]:not([alt=""]),svg title'); if (x) l = sq(x.getAttribute('aria-label') || x.getAttribute('title') || x.getAttribute('alt') || x.textContent); }
    return l || sq(el.getAttribute('data-tooltip') || el.getAttribute('data-testid') || (field ? el.name || el.id : ''));
  };
  const stateOf = (el, tag, type) => {
    const on = (a) => el.getAttribute(a) === 'true', w = [];
    if (/^(checkbox|radio)$/.test(type)) w.push(el.checked ? 'checked' : 'unchecked');
    else if (el.hasAttribute('aria-checked')) w.push(on('aria-checked') ? 'checked' : 'unchecked');
    if (on('aria-selected')) w.push('selected');
    if (on('aria-expanded')) w.push('open');
    if (el.disabled || on('aria-disabled')) w.push('disabled');
    if (el.required || on('aria-required')) w.push('required');
    if (on('aria-invalid')) w.push('invalid');
    return w.length ? ` (${w.join(', ')})` : '';
  };
  let lastLink = '';
  const nums = new Map();   // numbered list -> the number it is at
  const control = (el, tag, name, label) => {   // label: the visible <label> of a hidden checkbox or file field
    const src = label ? el.control : el, type = src.tagName === 'INPUT' ? src.type : '', role = el.getAttribute('role');
    const kind = type ? (/^(checkbox|radio)$/.test(type) ? type : /^(submit|button|reset|image)$/.test(type) ? 'button' : type === 'file' ? 'file upload' : role === 'combobox' ? role : type === 'text' ? 'field' : `${type} field`)
      : role && !/^(presentation|none|row|gridcell|cell|listitem|img)$/.test(role) ? role : tag === 'A' && el.hasAttribute('href') ? 'link' : tag === 'TEXTAREA' ? 'text area' : tag === 'SELECT' ? 'select' : tag === 'SUMMARY' ? 'summary' : el.isContentEditable || tag === 'BODY' ? 'textbox' : 'button';
    if (kind === 'link') {
      if (!name) return false;   // nothing to call it by
      const k = `${el.href || ''} ${name}`; if (k === lastLink) return false;   // picture and title of the same item
      lastLink = k;
    }
    let extra = stateOf(src, tag, type);
    if (tag === 'SELECT') extra += ` = "${sq((el.selectedOptions[0] || {}).text)}" options: ${[...el.options].slice(0, 15).map((o) => sq(o.text)).join(' | ')}${el.options.length > 15 ? ` | … ${el.options.length - 15} more` : ''}`;
    else if ((tag === 'INPUT' || tag === 'TEXTAREA') && kind !== 'button' && !/^(checkbox|radio|file|password)$/.test(type) && el.value) extra += ` = "${short(sq(el.value), tag !== 'TEXTAREA' ? 200 : el.readOnly || el.disabled ? 2000 : 500)}"`;
    const ref = refOf(el), text = kind === 'link' ? `[${ref} ${short(name, 300)}${extra}]` : `[${ref}] ${kind}: ${short(name, 300)}${extra}`;
    if (find != null) found.push({ ref, kind, name: short(name, 100) + extra, href: el.href ? String(el.href).replace(location.origin, '') : '' });
    bits.push(text);
    if (kind === 'link') add(text, true); else { if (cur && !/\s$/.test(cur)) cur += ' '; add(text, true); cur += ' '; }
    return true;
  };
  const kidsOf = (el) => (el.shadowRoot ? el.shadowRoot.childNodes : el.tagName === 'SLOT' && el.assignedNodes().length ? el.assignedNodes() : el.childNodes);
  const inside = (fn) => {   // the lines something makes on its own (a table cell)
    const o = [out, cur, mark, words, refs, gap, size, joined, bits];
    out = []; cur = ''; mark = ''; words = false; refs = 0; gap = false; joined = 0; bits = []; nested++;
    fn(); br();
    const r = out; nested--;
    [out, cur, mark, words, refs, gap, size, joined, bits] = o;
    return r;
  };
  // side = it sits next to its neighbours (a cell, or an item in a row of a flex/grid layout): no line break around it
  const walk = (node, side, space) => {
    if (cut) return;
    if (node.nodeType === 3) {
      if (!/^pre|break-spaces/.test(space || '')) return add(node.nodeValue.replace(/\s+/g, ' '));
      node.nodeValue.split('\n').forEach((l, i) => { if (i) br(space === 'pre'); add(l); });
      return;
    }
    if (node.nodeType !== 1 || done.has(node)) return;
    const el = node, tag = el.tagName;
    if (SKIP.test(tag) || el.getAttribute('aria-hidden') === 'true') return;
    if (tag === 'BR') return br();
    if (tag === 'IFRAME' || tag === 'FRAME') {
      if (!seen(el)) return;
      const d = inner(el), r = el.getBoundingClientRect(), old = [view, frameName];
      br();
      if (d) { view = d.defaultView; frameName = sq(el.title || el.getAttribute('aria-label')); walk(d.body); [view, frameName] = old; }
      else if (r.width >= 300 && r.height >= 150 && !/doubleclick|syndication|adservice|adsystem|adnxs|criteo|taboola|outbrain|recaptcha/i.test(el.src)) { let h = ''; try { h = new URL(el.src).hostname; } catch {} if (h) add(`(a page from ${h} is embedded here - only a screenshot shows it)`); }
      return br();
    }
    const st = getComputedStyle(el), role = el.getAttribute('role');
    if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse') return;
    if (tag === 'svg') {   // icons by name, charts by their labels
      const t = sq(el.getAttribute('aria-label') || (el.querySelector('title') || {}).textContent || [...el.querySelectorAll('text')].map((x) => x.textContent).join(' '));
      if (t && seen(el)) add(` ${short(t, 300)} `);
      return;
    }
    if (tag === 'IMG') { if (el.alt && el.width <= 64 && el.height <= 64) add(` ${short(sq(el.alt), 80)} `); return; }
    const inline = side || /^(inline|contents|ruby)/.test(st.display);
    const edge = () => { if (!inline) br(); else if (st.display !== 'inline' && st.display !== 'contents' || parseFloat(st.marginLeft) + parseFloat(st.paddingLeft) >= 3) { if (cur && !/\s$/.test(cur)) cur += ' '; } };
    const pick = (e) => !!e && e.matches(SEL) && seen(e);
    if (tag === 'LABEL') {   // shown as the name of its field; a hidden checkbox (drawn by the site) is used through its label
      const c = el.control, own = c && [...el.querySelectorAll(SEL)].every((x) => x === c);
      if (own && pick(c)) { if (el.contains(c)) { edge(); walk(c, inline); edge(); } return; }
      if (own && /^(checkbox|radio|file)$/.test(c.type) && !c.disabled && seen(el)) { edge(); control(el, tag, sq(el.innerText) || nameOf(c, c.tagName), true); edge(); return; }
    }
    const row = tag === 'TR' || role === 'row';
    const hit = tag === 'BODY' ? view !== window && (el.isContentEditable || el.ownerDocument.designMode === 'on') : tag !== 'FORM' && (el.matches(SEL) || (st.cursor === 'pointer' && tag !== 'LABEL' && el.parentElement && getComputedStyle(el.parentElement).cursor !== 'pointer' && !el.querySelector(SEL) && el.innerText.length < 300 && sq(el.innerText || el.title)));
    if (hit && !row && st.display !== 'contents' && !seen(el) && ![...el.querySelectorAll('*')].slice(0, 50).some(seen)) return;   // for screen readers only ("Skip to content")
    if (hit && seen(el) && !row) {
      const edit = el.isContentEditable || role === 'textbox' || tag === 'BODY';
      const more = !/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(tag) && (edit || [...el.querySelectorAll(SEL)].some(seen));   // it holds other controls or text to read
      edge();
      if (more) { const a = sq(el.getAttribute('aria-label')) || (tag === 'BODY' ? frameName || 'text editor' : ''); if (tag !== 'A' || a) control(el, tag, a || (edit ? nameOf(el, tag) : '')); else refs++, cur += `[${refOf(el)}] `; }
      else { control(el, tag, nameOf(el, tag)); edge(); return; }
    } else if (row) {
      const cells = [...el.querySelectorAll(CELL)].filter((c) => c.parentElement.closest('tr,[role=row]') === el && getComputedStyle(c).display !== 'none');
      if (cells.length > 1) {
        br();
        const parts = cells.map((c) => inside(() => walk(c, true)).map((x) => x.t)), flat = parts.map((p) => p.join(' '));
        const own = hit && !el.querySelector(SEL) ? `[${refOf(el)}] row: ` : '';
        // a row of data becomes one line, empty cells included (columns stay in step); tables used for layout stay as they are
        if (parts.every((p) => p.length <= 4) && flat.join('').length <= 1500) { if (flat.some((x) => /[\p{L}\p{N}]/u.test(x))) { cur = own + flat.map((x, i) => x + (cells[i].colSpan > 1 && i < cells.length - 1 ? ' |'.repeat(Math.min(cells[i].colSpan, 20) - 1) : '')).join(' | '); refs = 1; words = true; br(); } }
        else for (const p of parts) for (const t of p) { cur = t; refs = 1; words = true; br(); }
        return;
      }
    }
    if (/^H[1-6]$/.test(tag) || role === 'heading') {
      br(); const old = mark; mark = '#'.repeat(Number(tag[1]) || Number(el.getAttribute('aria-level')) || 2) + ' ';
      joined++; for (const c of kidsOf(el)) walk(c, true); joined--; br(); mark = old; return;
    }
    if (tag === 'DETAILS' && !el.open) { for (const c of el.children) if (c.tagName === 'SUMMARY') walk(c); return; }
    if (!main.of && out !== around && !snap && find == null && (/^(NAV|FOOTER|ASIDE)$/.test(tag) || AROUND.test(role || '') || (tag === 'HEADER' && !el.closest('article,section')))) {
      br(); const o = out, s = size, c0 = cut; out = around; size = 0; for (const c of kidsOf(el)) walk(c); br(); out = o; size = s; cut = c0; return;
    }
    edge();
    if (tag === 'LI' && /decimal/.test(st.listStyleType) && el.parentElement.tagName === 'OL') { const p = el.parentElement, i = nums.has(p) ? nums.get(p) + 1 : p.start; nums.set(p, i); mark = mark || `${i}. `; }
    else if (tag === 'LI' || role === 'listitem') mark = mark || '- ';
    const rowLayout = /grid/.test(st.display) || (/flex/.test(st.display) && !/^column/.test(st.flexDirection));
    if (rowLayout && !joined) {   // things next to each other stay on one line: "Assignee | Pat"
      let mid = null;
      for (const c of kidsOf(el)) {
        const r = c.nodeType === 1 && c.tagName !== 'SLOT' ? c.getBoundingClientRect() : null;
        if (r && !r.height && !r.width) { walk(c); continue; }
        const small = r && r.height <= 60, m = small ? r.top + r.height / 2 : null;
        if (small && mid !== null && Math.abs(m - mid) <= 14) gap = !!cur.trim(); else if (r) br();
        walk(c, !!small, st.whiteSpace);
        if (r && !small) br();
        mid = m;
      }
    } else for (const c of kidsOf(el)) walk(c, false, st.whiteSpace);
    edge();
    if (tag === 'LI' || role === 'listitem') mark = '';
  };
  const part = (list, el) => { out = list; size = 0; cut = false; walk(el); br(); done.add(el); return cut; };
  let over = false;
  const root = document.body || document.documentElement;
  const tops = [...document.querySelectorAll(DIALOG)].filter((d) => seen(d) || [...d.children].some(seen));
  for (const f of document.querySelectorAll('iframe')) {   // a window the page draws around a frame is a dialog too
    if (f.clientWidth < 200 || f.clientHeight < 100 || !inner(f)) continue;
    for (let e = f.parentElement, i = 0; e && e !== document.body && i < 8; e = e.parentElement, i++) { const s = getComputedStyle(e); if (/absolute|fixed/.test(s.position) && Number(s.zIndex) >= 1000 && seen(e)) { if (!tops.includes(e)) tops.push(e); break; } }
  }
  for (const d of tops) if (!tops.some((x) => x !== d && x.contains(d))) over = part(dialogs, d) || over;
  let best = 0, m = null;
  for (const x of document.querySelectorAll('main,[role=main]')) { const l = done.has(x) || !seen(x) ? 0 : x.innerText.length; if (l > best) { best = l; m = x; } }
  if (m) { main.of = m; over = part(main, m) || over; over = part(around, root) || over; } else over = part(main, root) || over;
  window.__gbRef = n;
  if (snap) {
    const lines = [...dialogs, ...main, ...around].map((x) => x.t); let a = document.activeElement, title = '';
    while (a && inner(a)) { title = sq(a.title || a.getAttribute('aria-label')); a = inner(a).activeElement; }
    const al = [...document.querySelectorAll('[role=alert],[role=alertdialog],[aria-live=assertive]')].find((x) => seen(x) && sq(x.innerText));
    return { url: location.href, title: document.title, lines, dialog: dialogs.map((_, i) => i), alert: al ? short(sq(al.innerText), 300) : '',
             focus: a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) ? short(nameOf(a, a.tagName), 60) || (a.tagName === 'BODY' ? title || 'text editor' : a.tagName.toLowerCase()) : '' };
  }
  if (find != null) {
    const w = String(find).toLowerCase().split(/\s+/).filter(Boolean), hay = (e) => `${e.name} ${e.href}`.toLowerCase(), max = w.length ? 60 : 100;
    let list = found.filter((e) => (w.length ? w.every((x) => hay(e).includes(x)) : e.name)), note;
    if (!list.length && w.length > 1) { list = found.filter((e) => w.some((x) => hay(e).includes(x))); if (list.length) note = 'Nothing has all of these words - these have some of them.'; }
    if (list.length > max) note = `${list.length - max} more - ${w.length ? 'use more words' : 'pass a query'} to narrow it down`;
    // addresses only for a search (they are long), without the site's own name
    return { elements: list.slice(0, max).map((e) => `[${e.ref}] ${e.kind}: ${e.name}${w.length && e.href ? ` -> ${e.href.slice(0, 150)}` : ''}`).join('\n') || 'nothing matched - try other words, or read_page', ...(note ? { note } : {}) };
  }
  // Short controls in a row (menus, toolbars) share a line. Then fit everything in: what's around the main part gets what's left, at least a corner.
  const tidy = (list) => { const o = []; let open = false; for (const x of list) { if (x.c && open && o[o.length - 1].length < 200) o[o.length - 1] += ' ' + x.t.replace(/^(- |\d+\. )/, ''); else o.push(x.c ? x.t.replace(/^(- |\d+\. )/, '') : x.t); open = x.c; } return o; };
  const take = (list, room) => {
    let s = '';
    for (const l of list) { if (s.length + l.length + 1 > room) { over = true; if (room - s.length > 80) s += l.slice(0, room - s.length - 2) + '…\n'; break; } s += l + '\n'; }
    return s;
  };
  const A = tidy(around), D = take(tidy(dialogs), main.length || A.length ? maxChars * 0.6 : maxChars);
  const M = take(tidy(main), maxChars - D.length - Math.min(A.join('\n').length + 25, 900, maxChars / 4)), left = maxChars - D.length - M.length - 25;
  const R = left > 60 ? take(A, left) : '';
  return { title: document.title, url: location.href, truncated: over, outline: (D + M + (R ? (D || M ? '--- rest of the page:\n' : '') + R : '')).trimEnd() };
}

function pageText(maxChars) {
  const read = (d) => (d.body ? d.body.innerText : '') + [...d.querySelectorAll('iframe,frame')].map((f) => { try { return f.clientWidth > 50 && f.clientHeight > 20 && f.contentDocument ? '\n\n' + read(f.contentDocument) : ''; } catch { return ''; } }).join('');
  const text = read(document).replace(/\n{3,}/g, '\n\n').trim();
  return { title: document.title, url: location.href, truncated: text.length > maxChars, text: text.slice(0, maxChars) };
}

// Where this page sits: its number among the pages inside its parent, from the top down ("0", "2.1"). Both sides can see that.
function pagePlace() {
  const at = [];
  for (let w = window; w !== w.parent && at.length < 10; w = w.parent) { let i = 0; while (i < w.parent.length && w.parent[i] !== w) i++; at.unshift(i); }
  return { place: at.join('.'), url: location.href };
}

// Finds the element (by ref, by point, or the focused one), scrolls it into view, flashes a red
// outline, and describes it: label, whether the action is risky (send / purchase / delete), and
// what would be sent (email fields, Slack message, form values) for the approval card.
function pageInspect(mode, ref, px, py) {
  const inner = (f) => { try { return f.contentDocument && f.contentDocument.body ? f.contentDocument : null; } catch { return null; } };   // the page in a frame, if it's from the same site
  // where the frame an element is in sits on the whole page
  const shift = (e) => { let x = 0, y = 0, f = e && e.ownerDocument !== document && e.ownerDocument.defaultView && e.ownerDocument.defaultView.frameElement; while (f) { const b = f.getBoundingClientRect(); x += b.left + f.clientLeft; y += b.top + f.clientTop; f = f.ownerDocument !== document && f.ownerDocument.defaultView.frameElement; } return { x, y }; };
  let el;
  if (mode === 'point') {
    el = document.elementFromPoint(px, py);
    for (let i = 0; el && (el.shadowRoot || inner(el)) && i < 10; i++) {
      const b = inner(el) ? el.getBoundingClientRect() : null, o = b ? shift(el) : null;
      const x = b ? inner(el).elementFromPoint(px - o.x - b.left - el.clientLeft, py - o.y - b.top - el.clientTop) : el.shadowRoot.elementFromPoint(px - shift(el).x, py - shift(el).y);
      if (!x || x === el) break; el = x;
    }
  } else if (mode === 'active') {
    el = document.activeElement;
    while (el && (inner(el) || (el.shadowRoot && el.shadowRoot.activeElement))) el = inner(el) ? inner(el).activeElement : el.shadowRoot.activeElement;
    if (!el || (el.tagName === 'BODY' && !el.isContentEditable && el.ownerDocument.designMode !== 'on')) return null;
  } else {
    el = window.__gbEl && window.__gbEl(ref);
    if (!el) return { missing: true };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });   // smooth scrolling would move it after we measured
  }
  if (!el) return { label: '', category: null };
  if (mode !== 'click' && /^I?FRAME$/.test(el.tagName) && el.contentWindow && !inner(el)) {   // a page of another site: see inspectAt
    const at = [], b = el.getBoundingClientRect(), s = shift(el), k = b.width / el.offsetWidth || 1;
    for (let w = el.contentWindow; w !== w.parent && at.length < 10; w = w.parent) { let i = 0; while (i < w.parent.length && w.parent[i] !== w) i++; at.unshift(i); }
    return { label: '', category: null, inside: at.join('.'), x: (px - s.x - b.left) / k - el.clientLeft, y: (py - s.y - b.top) / k - el.clientTop };
  }
  const clean = (t) => String(t || '').trim().replace(/\s+/g, ' ');
  const own = el.getBoundingClientRect(), o = shift(el), r = { left: own.left + o.x, top: own.top + o.y, width: own.width, height: own.height };
  if (mode !== 'active') {
    const box = document.createElement('div');
    const isPt = mode === 'point';
    box.style.cssText = isPt
      ? `position:fixed;left:${px - 9}px;top:${py - 9}px;width:18px;height:18px;border-radius:50%;border:3px solid #d93025;background:rgba(217,48,37,.25);`
      : `position:fixed;left:${r.left - 3}px;top:${r.top - 3}px;width:${r.width + 6}px;height:${r.height + 6}px;border:2px solid #d93025;border-radius:5px;box-shadow:0 0 0 4px rgba(217,48,37,.25);`;
    box.style.cssText += 'z-index:2147483647;pointer-events:none;transition:opacity .4s';
    if (!isPt) {
      const tag = document.createElement('div');
      tag.textContent = 'Gemini · ' + mode;
      tag.style.cssText = 'position:absolute;top:-20px;left:-2px;background:#d93025;color:#fff;font:11px/16px system-ui,sans-serif;padding:0 6px;border-radius:4px;white-space:nowrap';
      box.appendChild(tag);
    }
    document.documentElement.appendChild(box);
    setTimeout(() => { box.style.opacity = '0'; }, 700);
    setTimeout(() => box.remove(), 1100);
  }
  const host = location.hostname;
  const btn = el.closest('button,[role=button],a,input[type=submit],input[type=button],[role=menuitem]') || el;
  const framed = el.ownerDocument !== document || window !== window.top;   // in a page inside the page
  const labelOf = (b) => clean(b.tagName === 'BODY' && framed ? b.getAttribute('aria-label') || (b.ownerDocument.defaultView.frameElement || {}).title || 'text editor' : b.getAttribute('aria-label') || b.getAttribute('data-tooltip') || b.innerText || b.value || b.title).slice(0, 80);
  const label = labelOf(btn);
  const searchy = (t) => /search|filter|find|query|\bgo\b|lookup/i.test(t) || (/^(submit|search|go|apply)$/i.test(label) && /search/i.test(location.href));
  const PURCHASE = /\b(buy|purchase|pay|place (your )?order|checkout|check out|complete (purchase|order))\b/i;
  const DELETE = /\b(delete|remove|discard|empty trash|permanently|deactivate|cancel (my )?(account|subscription))\b/i;
  const SEND = /^(send|send now|send invite|send invitation|submit|post|publish|reply|reply all|forward|invite|share|book|reserve|confirm|approve|sign|save|save changes|save (and|&) close|create|update|schedule)\b/i;
  const catOf = (t) => {
    if (!t || t.length > 60 || searchy(t)) return null;
    return PURCHASE.test(t) ? 'purchase' : DELETE.test(t) ? 'delete' : SEND.test(t) ? 'send' : null;
  };
  // what is about to go out
  let details = null;
  if (/(^|\.)mail\.google\.com$/.test(host)) {
    const c = el.closest('[role=dialog]') || el.closest('.M9,.AD,.nH form') || document;
    const recips = [...c.querySelectorAll('[email]')].map((e) => { const n = e.getAttribute('name'); const m = e.getAttribute('email'); return n && n !== m ? `${n} <${m}>` : m; });
    const subj = c.querySelector('input[name=subjectbox]');
    const body = c.querySelector('[aria-label="Message Body"],[g_editable=true]');
    details = { kind: 'email', recipients: [...new Set(recips)].slice(0, 20), subject: subj ? subj.value : '', body: body ? clean(body.innerText).slice(0, 800) : '' };
  } else if (/(^|\.)slack\.com$/.test(host)) {
    const box = document.querySelector('[data-qa="message_input"] [contenteditable=true], .ql-editor[contenteditable=true]');
    const ch = clean((document.querySelector('[data-qa="channel_name"],[data-qa="channel_header_name"]') || {}).innerText || document.title.split(' - ')[0]).slice(0, 60);
    details = { kind: 'slack', channel: ch, recipients: ch ? [ch.replace(/^[#@]/, '')] : [], message: box ? clean(box.innerText).slice(0, 800) : '' };
  } else {
    const scope = el.closest('[role=dialog]') || el.closest('form,[role=form]') || (framed ? el.ownerDocument.body : null);
    if (scope) {
      const lines = [];
      for (const f of scope.querySelectorAll('input:not([type=hidden]):not([type=password]):not([type=submit]):not([type=button]),textarea,select,[contenteditable=true],[role=textbox],[role=combobox]')) {
        if (lines.length >= 12) break;
        const fr = f.getBoundingClientRect();
        if (fr.width < 1 || fr.height < 1) continue;
        let lab = f.getAttribute('aria-label') || f.placeholder || f.name || '';
        if (f.id) { const l = f.ownerDocument.querySelector(`label[for="${CSS.escape(f.id)}"]`); if (l) lab = l.innerText; }
        const val = f.tagName === 'SELECT' ? ((f.selectedOptions[0] || {}).text || '') : ['checkbox', 'radio'].includes(f.type) ? (f.checked ? 'yes' : '') : (f.value ?? f.innerText);
        if (clean(val)) lines.push([clean(lab).slice(0, 40) || 'Field', clean(val).slice(0, 200)]);
      }
      details = { kind: /calendar\.google\.com$/.test(host) ? 'event' : 'form', lines };
    }
  }
  // pressing Enter / submit in this field: what would that do?
  let submitCategory = null;
  const editable = el.isContentEditable || el.ownerDocument.designMode === 'on' || ['INPUT', 'TEXTAREA'].includes(el.tagName);
  if (editable) {
    const chat = /(^|\.)(teams\.microsoft\.com|teams\.cloud\.microsoft|teams\.live\.com|chat\.google\.com|web\.whatsapp\.com|discord\.com|messenger\.com|web\.telegram\.org)$/.test(host);
    const boxName = clean(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('data-placeholder'));
    const msgBox = /^(message|send a message|type a (new )?message|write a (message|reply)|reply)\b/i.test(boxName) && !/^message body/i.test(boxName);
    if (/(^|\.)slack\.com$/.test(host) && el.closest('[data-qa="message_input"],.ql-editor,[contenteditable=true]')) submitCategory = 'send';
    else if ((el.isContentEditable || el.tagName === 'TEXTAREA') && (chat || msgBox)) submitCategory = 'send';   // Enter sends in chat apps
    else if (el.tagName === 'INPUT') {
      const form = el.form || el.closest('form');
      const hint = [el.name, el.placeholder, el.getAttribute('aria-label'), el.type, form && form.getAttribute('action'), form && form.getAttribute('role')].join(' ');
      if (form && !(el.type === 'search' || searchy(hint))) {
        const sb = form.querySelector('button[type=submit],input[type=submit],button:not([type])');
        submitCategory = sb ? (catOf(labelOf(sb)) || null) : null;
      }
    }
  }
  // Sign-in safety: Gemini never signs in for the user (no usernames, passwords or codes, no sign-in buttons)
  const SECRET = /passw|passcode|\bpin\b|otp|one.?time|verification.?code|security.?code|auth.?code|2fa|mfa|totp|cvv|cvc|card.?number|cc-number|cc-csc/i;
  const shown = (f) => { const b = f.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(f).visibility !== 'hidden'; };
  const idp = /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|login\.microsoft\.com|okta\.com|oktapreview\.com|auth0\.com|onelogin\.com|duosecurity\.com|pingone\.com|id\.atlassian\.com|appleid\.apple\.com|login\.salesforce\.com|login\.netsuite\.com|signin\.aws\.amazon\.com|jumpcloud\.com)$/i.test(host);
  const secret = el.tagName === 'INPUT' && (el.type === 'password' || SECRET.test([el.name, el.id, el.autocomplete, el.getAttribute('aria-label'), el.placeholder].join(' ')));
  const pwForm = el.closest('form,[role=form],[role=dialog]') || (idp ? document : framed ? el.ownerDocument : null);
  const loginForm = !!(pwForm && [...pwForm.querySelectorAll('input[type=password]')].some(shown));
  const SIGNIN = /^(sign ?in|log ?in|login|log on|sign on|continue|next|verify|submit|use (another|this) account|continue (as|with)|sign in with|log in with|allow|accept|authori[sz]e|approve)\b/i;
  const signin = idp || secret || (loginForm && (editable || SIGNIN.test(label))) ||
    ((mode === 'click' || mode === 'point') && /^(sign ?in|log ?in) with\b|^continue with (google|microsoft|apple|sso)/i.test(label));
  return {
    x: Math.round(mode === 'point' ? px : r.left + r.width / 2), y: Math.round(mode === 'point' ? py : r.top + r.height / 2),
    signin: signin ? (secret ? 'secret' : idp ? 'idp' : 'form') : null,
    label, tag: el.tagName.toLowerCase(), isSelect: el.tagName === 'SELECT',
    isToggle: el.tagName === 'INPUT' && ['checkbox', 'radio', 'file', 'date', 'time', 'datetime-local', 'month', 'week', 'color', 'range'].includes(el.type),
    category: mode === 'click' || mode === 'point' ? catOf(label) : null,
    submitCategory, details,
    editable: editable && !/^(checkbox|radio|button|submit|reset|file|image)$/.test(el.type || ''),
    // typing here usually brings up suggestions or results
    suggests: el.type === 'search' || el.hasAttribute('list') || /combobox|searchbox/.test(el.getAttribute('role') || '') || /list|both/.test(el.getAttribute('aria-autocomplete') || '') || searchy([el.name, el.id, el.placeholder, el.getAttribute('aria-label')].join(' ')),
    keyCategory: mode === 'active' ? catOf(label) : null,   // what Enter or Space on this focused button would do
  };
}

// Request with the user's login, run inside a tab on the same site (writes are approved first).
async function pageFetch(url, method, body, raw) {
  const headers = { Accept: 'application/json, text/plain, */*', 'X-Atlassian-Token': 'no-check' };
  if (body != null) headers['Content-Type'] = 'application/json';
  const r = await fetch(url, { method: method || 'GET', credentials: 'include', headers, body: body == null ? undefined : body });
  const ct = r.headers.get('content-type') || '', text = await r.text(), max = 24000;
  let out = text, short = false;
  const rich = [];   // what lost its formatting on the way (issue keys, IDs)

  // A web page or a piece of one as plain text: headings, lists, table rows and links stay recognizable
  const say = (n) => [...n.childNodes].map((c) => {
    if (c.nodeType === 3) return c.nodeValue.replace(/\s+/g, ' ');
    const g = c.nodeType === 1 ? c.tagName.toUpperCase() : 'SCRIPT';
    if (/^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|SVG|BUTTON)$/.test(g)) return '';
    if (g === 'BR') return '\n';
    if (g === 'PRE') return `\n${c.textContent.trimEnd()}\n`;
    if (g === 'IMG') { const t = c.getAttribute('alt') || c.getAttribute('data-linked-resource-default-alias'); return t ? `(picture: ${t})` : ''; }
    if (g === 'TR') return `\n${[...c.children].map((x) => say(x).trim().replace(/\s*\n\s*/g, ' / ')).join(' | ')}\n`;
    const x = say(c);
    if (g === 'A') { const to = c.getAttribute('href') || '', name = x.trim(); return name && /^(https?:|\/)/.test(to) && to.length < 200 && to !== name && !/userlink/.test(c.getAttribute('class')) ? `${x} (${to.replace(location.origin, '')})` : x; }
    if (/^H[1-6]$/.test(g)) return `\n${'#'.repeat(Number(g[1]))} ${x.trim()}\n`;
    if (g === 'LI') return `\n- ${x.trim().replace(/\n/g, '\n  ')}\n`;
    return /^(P|DIV|UL|OL|TABLE|THEAD|TBODY|SECTION|ARTICLE|BLOCKQUOTE|DL|DT|DD|FIGURE|HR)$/.test(g) ? `\n${x.trim()}\n` : x;
  }).join('');
  const html = (h) => say(new DOMParser().parseFromString(h, 'text/html').body).replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
  // Jira's rich text (a tree of blocks) as plain text
  const lists = /^(bulletList|orderedList|taskList|decisionList)$/;
  const adf = (n, kept) => {
    const a = n.attrs || {}, kids = () => (n.content || []).map((c) => adf(c, kept)).join('');
    if (!/^(doc|paragraph|text|hardBreak)$/.test(n.type) || (n.marks || []).length) kept.rich = true;
    if (lists.test(n.type)) return (n.content || []).map((c, i) => (n.type === 'orderedList' ? `${(a.order || 1) + i}. ` : n.type === 'taskList' ? (c.attrs && c.attrs.state === 'DONE' ? '[x] ' : '[ ] ') : '- ') + adf(c, kept).trim().replace(/\n/g, '\n  ') + '\n').join('');
    switch (n.type) {
      case 'text': { const l = (n.marks || []).find((m) => m.type === 'link'), to = l && l.attrs && l.attrs.href; return (n.text || '') + (to && to !== n.text ? ` (${to})` : ''); }
      case 'hardBreak': return '\n';
      case 'mention': case 'emoji': case 'status': return a.text || a.shortName || '';
      case 'date': return a.timestamp ? new Date(Number(a.timestamp)).toISOString().slice(0, 10) : '';
      case 'inlineCard': case 'blockCard': case 'embedCard': return a.url || '';
      case 'media': case 'mediaInline': return `(picture or file${a.alt ? `: ${a.alt}` : ''})`;
      case 'rule': return '---\n';
      case 'heading': return `${'#'.repeat(a.level || 2)} ${kids()}\n`;
      case 'tableRow': return `${(n.content || []).map((c) => adf(c, kept).trim().replace(/\s*\n\s*/g, ' / ')).join(' | ')}\n`;
      case 'paragraph': case 'codeBlock': case 'mediaSingle': case 'mediaGroup': return `${kids()}\n`;
      case 'expand': case 'nestedExpand': return (a.title ? `${a.title}\n` : '') + kids();
      default: return kids() || a.text || '';
    }
  };
  // Leaves out what only costs tokens: empty fields (Jira sends hundreds), icons, links to itself, descriptions of a status, seconds.
  const slim = (v, at) => {
    if (Array.isArray(v)) return v.map((x) => slim(x, at));
    if (typeof v === 'string') return v.replace(/^(\d{4}-\d\d-\d\dT\d\d:\d\d):\d\d(\.\d+)?(Z|[+-]\d\d:?\d\d)$/, '$1$3');
    if (!v || typeof v !== 'object') return v;
    if (v.type === 'doc' && Array.isArray(v.content)) { const kept = {}, t = adf(v, kept).trim(); if (kept.rich) rich.push(...at); return t; }
    if (v.key || v.id) at = [v.key, v.id].filter(Boolean).map(String);
    const o = {}, person = v.accountId && v.displayName, kind = v.name && v.id;
    for (const [k, x] of Object.entries(v)) {
      if (x === null || x === '' || /^(avatarUrls|iconUrl|avatarId|colorName|profilePicture|_expandable)$/.test(k) || (typeof x === 'string' && /^(self|expand)$/.test(k)) ||
          (person && (/^(accountType|timeZone|locale)$/.test(k) || (k === 'active' && x))) || (kind && /^(statusCategory|hierarchyLevel)$/.test(k) && typeof x !== 'object') || (kind && k === 'subtask' && !x)) continue;
      let y;
      if (k === '_links') y = Object.fromEntries(['base', 'webui', 'next', 'download'].filter((n) => typeof x[n] === 'string').map((n) => [n, x[n]]));
      else if (/^(\w+_)?view$/.test(k) && typeof x.value === 'string') y = html(x.value);   // a Confluence page as shown (the "storage" form, for changing it, stays as it is)
      else if (k === 'statusCategory' && x.name) y = x.name;
      else if (/^(issuetype|status|priority|resolution)$/.test(k) && x.name) { const { description, ...rest } = slim(x, at); y = rest; }
      else if (/^rendered/.test(k)) y = (function all(z) { return typeof z === 'string' ? (/<\w/.test(z) ? html(z) : z) : z && typeof z === 'object' ? (Array.isArray(z) ? z.map(all) : Object.fromEntries(Object.entries(slim(z, at)).map(([i, q]) => [i, all(q)]))) : z; })(x);
      else y = slim(x, at);
      if (y && typeof y === 'object' && !Object.keys(y).length) continue;
      o[k] = y;
    }
    return o;
  };
  // A list of similar things: the names of the fields once, then one line each (longer texts below it)
  const long = (t) => typeof t === 'string' && (t.length > 300 || t.includes('\n'));
  const flat = (o, at, f) => { for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, `${at + k}.`, f); else f[at + k] = Array.isArray(v) ? (v.some((x) => x && typeof x === 'object') ? JSON.stringify(v) : v.join(', ')) : v; } return f; };
  const rows = (v) => Array.isArray(v) && v.length > 1 && v.every((x) => x && typeof x === 'object' && !Array.isArray(x));
  const table = (v) => {
    const f = v.map((x) => flat(x, '', {})), cols = [...new Set(f.flatMap((x) => Object.keys(x)))];
    const same = cols.filter((c) => f.length > 2 && !long(f[0][c]) && f.every((x) => x[c] === f[0][c])), big = cols.filter((c) => f.some((x) => long(x[c]))), line = cols.filter((c) => !same.includes(c) && !big.includes(c));
    const t = `${v.length} items${same.length ? `, all with ${same.map((c) => `${c}: ${f[0][c]}`).join(', ')}` : ''}. One per line: ${line.join(' | ')}\n` +
      f.map((x) => line.map((c) => (x[c] === undefined ? '' : String(x[c]).replace(/\s+/g, ' '))).join(' | ').replace(/( \| ?)+$/, '') + big.map((c) => (x[c] === undefined ? '' : `\n${c}: ${x[c]}`)).join('')).join(big.length ? '\n\n' : '\n');
    const plain = JSON.stringify(v);
    return t.length < plain.length ? t : plain;
  };
  if (ct.includes('json')) {
    try {
      const j = JSON.parse(text);
      if (raw || !r.ok || (method && method !== 'GET')) out = j;
      else {
        const s = slim(j, []), parts = [];
        if (rows(s)) out = table(s);
        else if (s && typeof s === 'object' && !Array.isArray(s)) {
          // lists and longer texts come after the rest, not squeezed into one line of JSON
          const lift = (o, at, depth) => { const left = {}; for (const [k, v] of Object.entries(o)) {
            if (rows(v)) parts.push(`${at + k}: ${table(v)}`); else if (long(v)) parts.push(`${at + k}:\n${v}`);
            else if (depth && v && typeof v === 'object' && !Array.isArray(v)) { const y = lift(v, `${at + k}.`, depth - 1); if (Object.keys(y).length) left[k] = y; } else left[k] = v; } return left; };
          const left = lift(s, '', 4);
          out = parts.length ? [Object.keys(left).length ? JSON.stringify(left) : '', ...parts].filter(Boolean).join('\n') : s;
        } else out = s;
        short = JSON.stringify(j).length > JSON.stringify(out).length + 20;
      }
    } catch {}
  } else if (/html/.test(ct) && !raw) out = html(text);
  let note = [short ? 'shortened (raw=true: everything as sent)' : '', rich.length ? 'rich text shown as plain text: before changing it, read it with raw=true, or its formatting is lost' : ''].filter(Boolean).join('; ');
  const str = typeof out === 'string' ? out : JSON.stringify(out);
  if (str.length > max) { out = str.slice(0, Math.max(max - 2000, str.lastIndexOf('\n', max))); note = `Cut short (${str.length} characters) - ask for less: fewer fields (fields=...) or fewer results (maxResults / limit). A long page: open it and use read_page with query.`; }
  return { status: r.status, ...(note ? { note } : {}), body: out, ...(rich.length ? { rich } : {}) };
}

function pageClick(ref) {
  const el = window.__gbEl && window.__gbEl(ref);
  if (!el) return { __err: `Element ${ref} not found - run read_page again` };
  el.scrollIntoView({ block: 'center' });
  el.focus && el.focus();
  const o = { bubbles: true, cancelable: true, view: window };
  el.dispatchEvent(new PointerEvent('pointerdown', o));
  el.dispatchEvent(new MouseEvent('mousedown', o));
  el.dispatchEvent(new PointerEvent('pointerup', o));
  el.dispatchEvent(new MouseEvent('mouseup', o));
  el.click();
  return 'clicked';
}

function pageType(ref, text, submit) {
  const el = window.__gbEl && window.__gbEl(ref);
  if (!el) return { __err: `Element ${ref} not found - run read_page again` };
  el.scrollIntoView({ block: 'center' });
  el.focus();
  if (el.isContentEditable) {
    el.ownerDocument.execCommand('selectAll');
    el.ownerDocument.execCommand('insertText', false, text);
  } else {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (submit) {
    if (el.form && el.tagName === 'INPUT') el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
    else {
      const o = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent('keydown', o));
      el.dispatchEvent(new KeyboardEvent('keypress', o));
      el.dispatchEvent(new KeyboardEvent('keyup', o));
    }
  }
  return 'typed';
}

function pageSelect(ref, value) {
  const el = window.__gbEl && window.__gbEl(ref);
  if (!el || el.tagName !== 'SELECT') return { __err: `[${ref}] is not a drop-down list - click it instead` };
  const opt = [...el.options].find((o) => o.value === value || o.text.trim() === value);
  if (!opt) return { __err: `Option "${value}" not found. Options: ${[...el.options].slice(0, 40).map((o) => o.text.trim()).join(' | ')}` };
  el.value = opt.value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return `selected ${opt.text.trim()}`;
}

function pageKey(key, back) {
  let t = document.activeElement || document.body;
  while (t.contentDocument && t.contentDocument.activeElement) t = t.contentDocument.activeElement;   // the cursor can be in a page inside the page
  const o = { key, code: key, bubbles: true, cancelable: true, shiftKey: !!back };
  const go = t.dispatchEvent(new KeyboardEvent('keydown', o));
  t.dispatchEvent(new KeyboardEvent('keyup', o));
  if (key === 'Tab' && go) {   // a made-up key doesn't move the cursor by itself
    const all = [...t.ownerDocument.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[tabindex],[contenteditable=true]')]
      .filter((e) => e.tabIndex >= 0 && !e.disabled && e.getClientRects().length), x = all[all.indexOf(t) + (back ? -1 : 1)];
    if (x) { x.focus(); if (x.tagName === 'INPUT' && x.select) x.select(); }
  }
  return `pressed ${key}`;
}

// The cursor in a field, as if the user got there with Tab: what a one-line field holds is selected, so typing replaces it.
function pageFocus(ref) {
  const el = window.__gbEl && window.__gbEl(ref);
  if (!el) return;
  if (!el.matches(':focus-within')) el.focus();
  if (el.tagName === 'INPUT' && el.matches(':focus') && el.value) el.select();
}

// After clicking a field: if that left the cursor in no field at all (something lies over it), put it there.
function pageCursor(ref) {
  const el = window.__gbEl && window.__gbEl(ref);
  let a = document.activeElement;
  while (a && (a.contentDocument || (a.shadowRoot && a.shadowRoot.activeElement))) a = a.contentDocument ? a.contentDocument.activeElement : a.shadowRoot.activeElement;
  if (el && !(a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)))) el.focus();
}

function pageScroll(direction, amount) {
  const px = amount || Math.round(innerHeight * 0.8);
  window.scrollBy(0, direction === 'up' ? -px : px);
  return { scrollY: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight };
}

function pageSetFiles(ref, name, mime, b64) {
  const el = (window.__gbEl && window.__gbEl(ref)) || document.querySelector('input[type=file]');
  if (!el) return { __err: `Element ${ref} not found - run read_page again` };
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const file = new File([bytes], name, { type: mime || 'application/octet-stream' });
  const dt = new DataTransfer();
  dt.items.add(file);
  let input = el.tagName === 'INPUT' && el.type === 'file' ? el : el.querySelector('input[type=file]');
  if (!input) {
    // a button that opens a file picker usually has a hidden file input nearby
    const scope = el.closest('form') || el.parentElement || document;
    input = scope.querySelector('input[type=file]');
  }
  if (input) {
    input.files = dt.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return `attached ${name} to the file field`;
  }
  for (const type of ['dragenter', 'dragover', 'drop']) {
    el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
  }
  return `dropped ${name} onto the element`;
}

// Set one form field without real keystrokes (selects, checkboxes, dates; fallback for text).
function pageFill(ref, value) {
  const el = window.__gbEl && window.__gbEl(ref);
  if (!el) return { __err: `Element ${ref} not found - run read_page again` };
  const fire = () => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  if (el.tagName === 'SELECT') {
    const opt = [...el.options].find((o) => o.value === value || o.text.trim() === value) || [...el.options].find((o) => o.text.trim().toLowerCase().includes(value.toLowerCase()));
    if (!opt) return { __err: `[${ref}] option "${value}" not found. Options: ${[...el.options].slice(0, 40).map((o) => o.text.trim()).join(' | ')}` };
    el.value = opt.value; fire(); return `[${ref}] = ${opt.text.trim()}`;
  }
  if (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes(el.type)) {
    const want = !/^(false|no|off|0|unchecked)$/i.test(value);
    if (el.checked !== want) el.click();
    return `[${ref}] ${el.checked ? 'checked' : 'unchecked'}`;
  }
  el.focus();
  if (el.isContentEditable) { el.ownerDocument.execCommand('selectAll'); el.ownerDocument.execCommand('insertText', false, value); }
  else {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value); fire();
  }
  return `[${ref}] typed`;
}

// Simulated-input fallback for press_keys: insert text into the focused field.
function pageInsert(text, clear) {
  let el = document.activeElement;
  while (el && el.contentDocument) el = el.contentDocument.activeElement;
  if (!el || (el.tagName === 'BODY' && !el.isContentEditable)) return { __err: 'No field is focused - pass ref to click one first.' };
  const d = el.ownerDocument;
  if (clear) { d.execCommand('selectAll'); d.execCommand('delete'); }
  if (text) d.execCommand('insertText', false, text);
  return 'typed';
}


// ---------- company workflows: read a document the user points to, in their own browser ----------
// Opens the URL in a background tab (signed in as the user), reads its text - Google Docs/Slides/Sheets through their
// text export - and closes the tab. Nothing is clicked or changed.
async function readDocument(url) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Paste a full web address (starting with https://).');
  const tab = await chrome.tabs.create({ url, active: false });
  try {
    await loaded(tab.id, null, 30000);
    const t = await chrome.tabs.get(tab.id);
    if (siteRule(t.url) === 'never') throw new Error(`You blocked ${hostOf(t.url)} in Settings.`);
    const g = await googleText(t.url), r = g ? { title: t.title, text: g.text.replace(/\n{3,}/g, '\n\n').trim() } : await run(tab.id, pageDocText);
    if (!r || !r.text || r.text.length < 40) throw new Error(r && r.signin ? 'That page asks you to sign in. Sign in in this browser first, then add it again.'
      : "Couldn't read any text from that page.");
    return { url: t.url || url, title: r.title || t.title || url, text: r.text };
  } finally { chrome.tabs.remove(tab.id).catch(() => {}); }
}
function pageDocText() {
  const main = document.querySelector('main, [role=main], #main-content, .wiki-content, article') || document.body;
  const signin = !!document.querySelector('input[type=password]') || /accounts\.google\.com|login|signin|sso/i.test(location.hostname + location.pathname);
  return { title: document.title, text: (main ? main.innerText : '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 300000), signin };
}

// ---------- company sites from a bookmarks folder ----------
async function bookmarkFolders() {
  const out = [];
  const walk = (n, trail) => {
    for (const c of n.children || []) {
      if (c.url) continue;
      const name = [...trail, c.title].filter(Boolean).join(' / ');
      const count = (c.children || []).filter((x) => x.url).length;
      if (name) out.push({ id: c.id, name, count });
      walk(c, [...trail, c.title]);
    }
  };
  const tree = await chrome.bookmarks.getTree();
  walk(tree[0], []);
  return out.slice(0, 300);
}
async function bookmarksIn(folderId) {
  if (!folderId) return [];
  const items = [];
  const walk = async (id, trail) => {
    for (const c of await chrome.bookmarks.getChildren(id)) {
      if (c.url && /^https?:/i.test(c.url)) items.push({ name: c.title || '', url: c.url, folder: trail || undefined, from: 'bookmarks' });
      else if (!c.url && items.length < 300) await walk(c.id, [trail, c.title].filter(Boolean).join(' / '));
    }
  };
  await walk(folderId, '');
  return items.slice(0, 300);
}
// Keep a connected bookmarks folder in step: re-read it shortly after any bookmark change.
let bmTimer = null;
function bookmarksChanged() {
  clearTimeout(bmTimer);
  bmTimer = setTimeout(async () => {
    try {
      const r = await hostRequest({ type: 'get_sites' }, 10000);
      if (!r || !r.bookmarkFolder) return;
      const fresh = await bookmarksIn(r.bookmarkFolder.id);
      const mine = (r.sites || []).filter((x) => x.from !== 'bookmarks');
      await hostRequest({ type: 'set_sites', sites: [...mine, ...fresh] }, 10000);
    } catch {}
  }, 3000);
}
if (chrome.bookmarks) ['onCreated', 'onRemoved', 'onChanged', 'onMoved'].forEach((e) => chrome.bookmarks[e] && chrome.bookmarks[e].addListener(bookmarksChanged));
