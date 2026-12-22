// Sidebar UI. One sidebar page per tab; it shows the chat that owns the tab's Gemini group.
const PANEL_VERSION = self.PRODUCT.version;
const APP = self.PRODUCT.name;
const params = new URLSearchParams(location.search);
const sid = params.get('s');
const onTab = Number(params.get('on'));
const $ = (id) => document.getElementById(id);
const log = $('log'), input = $('input');
let busy = false, ended = false;
document.title = APP;
$('appname').textContent = APP;

// let the background know this tab shows the sidebar (so the icon can toggle it)
chrome.runtime.connect({ name: 'panel:' + onTab });

// ---------- helpers ----------
function send(type, extra = {}) { return chrome.runtime.sendMessage({ type, sid, ...extra }); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function fmt(s) {
  return esc(s).replace(/```([\s\S]*?)```/g, '<pre>$1</pre>').replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(https?:\/\/[^\s<)]+)/g, '<a href="$1" target="_blank">$1</a>');
}
function setStatus(t) { $('status').textContent = t || ''; }
// Follow new messages only while the user is at the bottom; if they scrolled up to read, stay put.
const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
let follow = true;
log.addEventListener('scroll', () => { follow = nearBottom(); if (follow) $('jump').hidden = true; });
function scroll(force) {
  if (force || follow) { log.scrollTop = log.scrollHeight; follow = true; $('jump').hidden = true; }
  else if (!log.hidden) $('jump').hidden = false;
}
$('jump').onclick = () => scroll(true);

// Chats started from the Antigravity app live there: this panel only shows what happens in this tab group
// (steps, approvals, questions, receipts). No model menus, quota or chat box - those are in the app.
// Chats started from Slack are the same, with Slack in place of the app.
const slackChat = String(sid || '').startsWith('slack-'), appChat = slackChat || String(sid || '').startsWith('app-');
const HOME = slackChat ? 'Slack' : 'the Antigravity app';
if (appChat) {
  document.body.classList.add('appchat');
  ['modelRow', 'metaRow', 'quota'].forEach((id) => { const e = $(id); if (e) e.hidden = true; });
  $('appBanner').hidden = false;
  input.disabled = true; $('send').disabled = true;
  ['attach', 'mic'].forEach((id) => { const e = $(id); if (e) e.disabled = true; });
  input.placeholder = `This chat is in ${HOME} - reply there.`;
  if (slackChat) { $('appBanner').querySelector('b').textContent = 'This chat is in Slack.'; $('openApp').hidden = true; }
  $('openApp').onclick = async () => {
    $('openApp').disabled = true;
    const r = await send('open_app').catch(() => null);
    $('openApp').disabled = false;
    if (!r || r.error) setStatus((r && r.error) || "Couldn't reach the helper to open the Antigravity app.");
  };
}
// "Connected to Slack" sign: the user should always see that messages from Slack can start work here
function setSlack(st) {
  $('slackSign').hidden = !st.on;
  $('slackSign').textContent = st.connected ? 'Connected to Slack' : 'Slack: not connected';
  $('slackSign').classList.toggle('off', !st.connected);
}
$('slackSign').onclick = () => chrome.runtime.openOptionsPage();
function el(cls, html, parent = log) {
  log.querySelector('.empty')?.remove();
  const d = document.createElement('div'); d.className = cls; d.innerHTML = html; parent.appendChild(d); scroll(); return d;
}
function emptyState() { log.innerHTML = '<div class="empty">Ask anything about this page, or tell Gemini what to do here.<br>It can only see and act on tabs in the red tab group.</div>'; }
const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`; };

// ---------- settings: model / effort ----------
let chosenModel = () => '';
let modelNames = {}, chatStarted = false;
// "Using:" shows the chosen model until a chat starts, then what Antigravity reports it is using.
function showUsing() { if (!chatStarted) $('active').textContent = modelLabel(chosenModel(), modelNames); }
async function loadPrefs() {
  const p = await chrome.storage.local.get(['model', 'models', 'modelNames', 'defaultModel']);
  fillModels(p.models || [], p.modelNames || {}, p.model || '');
  send('get_models');
}
function fillModels(list, names, selected) { modelNames = names || {}; chosenModel = modelMenus($('model'), $('effort'), list, names, selected); showUsing(); }
$('model').addEventListener('modelchange', () => { chrome.storage.local.set({ model: chosenModel(), effort: '' }); showUsing(); });
$('refreshModels').onclick = () => { setStatus('Loading models…'); send('get_models', { fresh: true }); };

// ---------- turns: user message + collapsible progress + answer ----------
const TOOL_NAMES = {
  read_page: 'Read the page', find_elements: 'Looked for buttons and fields', click: 'Clicked', click_at: 'Clicked',
  type_text: 'Typed', select_option: 'Picked an option', press_key: 'Pressed', scroll: 'Scrolled', go_back: 'Went back',
  open_url: 'Opened', new_tab: 'Opened a new tab', switch_tab: 'Switched tab', close_tab: 'Closed a tab', list_tabs: 'Checked the tabs',
  screenshot: 'Took a screenshot', read_file: 'Looked at a file', site_api: 'Read data', upload_file: 'Uploaded a file',
  list_folder: 'Opened a folder', search_files: 'Searched folders', remember: 'Saved to memory',
  fill_form: 'Filled in a form', press_keys: 'Typed', ask_user: 'Asked you', save_skill: 'Saved a skill', use_skill: 'Used a saved skill',
  find_skills: 'Looked for saved skills', slack_send: 'Wrote a Slack message',
};
function toolLabel(name, args = {}) {
  name = String(name || '').replace(/^(mcp[_ ])?auto-browser[_/ ]+/i, '');
  let t = TOOL_NAMES[name] || name.replace(/_/g, ' ');
  try {
    if (name === 'open_url' || name === 'new_tab') t += args.url ? ' ' + new URL(String(args.url), 'https://x').hostname : '';
    if (name === 'type_text' && args.text) t += ` "${String(args.text).slice(0, 30)}${String(args.text).length > 30 ? '…' : ''}"`;
    if (name === 'press_key' && args.key) t += ' ' + args.key;
    if (name === 'site_api' && args.method && args.method !== 'GET') t = { DELETE: 'Deleted data', POST: 'Sent data', PUT: 'Updated data', PATCH: 'Updated data' }[args.method] || t;
    if (name === 'site_api' && args.url) t += ' ' + String(args.url).replace(/^https?:\/\/[^/]+/, '').slice(0, 40);
    if (name === 'press_keys') {
      const what = [args.text, ...[].concat(args.keys || [])].filter(Boolean).map(String), all = what.join(', ');
      t = `${what.every((k) => /^((ctrl|shift|alt)\+.+|enter|tab|escape|backspace|delete|arrow\w+|home|end|page\w+|space|f\d+)$/i.test(k)) ? 'Pressed' : 'Typed'} ${all.slice(0, 60)}${all.length > 60 ? '…' : ''}`;
    }
    if (name === 'search_files' && args.query) t += ` "${args.query}"`;
  } catch {}
  return t;
}

let turn = null;
function newTurn(ev) {
  finishTurn(null, true);
  const box = el('turn', '');
  el('msg user', fmt(ev.text) + (ev.files && ev.files.length ? `<div class="files">📎 ${ev.files.map(esc).join(', ')}</div>` : ''), box);
  const act = el('activity live', '<div class="head"><span class="caret">▸</span><span class="st">Starting…</span><span class="tm"></span></div><ol></ol>', box);
  act.querySelector('.head').onclick = () => act.classList.toggle('open');
  turn = { box, act, list: act.querySelector('ol'), start: ev.t || Date.now(), steps: 0, texts: {}, narrated: {}, lastTool: -1,
           lastText: null, status: 'Starting…', statusAt: 0, pending: null, timer: null };
}
function addStep(text, cls = '', t) {
  if (!turn) return;
  const li = document.createElement('li');
  li.className = cls;
  li.innerHTML = esc(text) + (t ? `<span class="ts">${dur(t - turn.start)}</span>` : '');
  turn.list.appendChild(li);
  if (turn.act.classList.contains('open')) turn.list.scrollTop = turn.list.scrollHeight;
}
// The one-line status changes at most every 5 seconds.
function setTurnStatus(text, live = true) {
  if (!turn || !text) return;
  turn.pending = text;
  const apply = () => {
    if (!turn || turn.pending == null) return;
    turn.status = turn.pending; turn.pending = null; turn.statusAt = Date.now();
    turn.act.querySelector('.st').textContent = turn.status;
  };
  clearTimeout(turn.timer);
  if (!live) return apply();
  const wait = 5000 - (Date.now() - turn.statusAt);
  if (wait <= 0) apply(); else turn.timer = setTimeout(apply, wait);
}
function narrate(step) {
  const t = turn && turn.texts[step];
  if (t && !turn.narrated[step]) { turn.narrated[step] = true; addStep(t.split('\n')[0].trim(), 'say'); }
}
let lastDone = null, longShown = false;
// A chat gets "long" when it has used a lot of tokens (each message re-sends the whole chat) or had many turns.
let chatTokens = 0, chatTurns = 0;
function maybeLong() {
  if (longShown || !(chatTokens >= 400000 || chatTurns >= 15)) return;
  longShown = true;
  const n = el('notice long', 'This chat is getting long: answers get slower, each message uses more of your weekly limit, and Gemini may lose track of early details. ' +
    'You can carry on, or continue in a new chat - memory and skills come along, plus a short handoff note. ');
  const b = document.createElement('button'); b.className = 'ghost small'; b.textContent = 'Continue in new chat';
  b.title = $('continueNew').title; b.onclick = continueNew; n.appendChild(b);
}
async function continueNew() {
  if (busy) return setStatus('Wait until Gemini finishes (or press Stop) first.');
  setStatus('Writing a handoff note for the new chat…');
  await send('continue_new');
}
$('continueNew').onclick = continueNew;
function finishTurn(ev, silent) {
  if (!turn) return;
  const t = turn;
  clearTimeout(t.timer);
  // narration came before tool steps; whatever Gemini wrote after its last action is the answer
  const steps = Object.keys(t.texts).map(Number).sort((a, b) => a - b);
  const answer = steps.filter((s) => s > t.lastTool).map((s) => t.texts[s]).join('\n\n').trim();
  steps.filter((s) => s < t.lastTool).forEach(narrate);
  if (answer) el('msg bot', fmt(answer), t.box);
  const end = (ev && ev.t) || Date.now();
  t.act.classList.remove('live');
  t.act.querySelector('.tm').textContent = '';
  const n = t.steps;
  t.act.querySelector('.st').textContent = ev && ev.stopped ? `Stopped after ${dur(end - t.start)}`
    : `Worked for ${dur(end - t.start)}${n ? ` · ${n} step${n === 1 ? '' : 's'}` : ''}`;
  if (!n && !t.list.children.length) t.act.style.display = 'none';
  if (!silent && ev && ev.error) el('msg err', esc(ev.error), t.box);
  t.box.querySelectorAll('.question:not(.done)').forEach((q) => closeQuestion(q, 'Not answered'));
  lastDone = t;
  turn = null;
}
setInterval(() => { if (turn && busy) turn.act.querySelector('.tm').textContent = `Working ${dur(Date.now() - turn.start)}`; }, 1000);

function render(ev, replay) {
  switch (ev.kind) {
    case 'user': newTurn(ev); if (!replay) setBusy(true); break;
    case 'external': newTurn(ev); turn.box.querySelector('.msg.user').classList.add('external'); if (!replay) setBusy(true); break;
    case 'init': chatStarted = true; $('active').textContent = modelLabel(ev.model, modelNames); break;
    case 'text': {
      if (!turn) newTurn({ text: '…', t: ev.t });
      if (!ev.text) break;
      turn.texts[ev.step] = ev.text;
      turn.lastText = ev.step;
      setTurnStatus(ev.text.split('\n')[0].slice(0, 120), !replay);
      break;
    }
    case 'tool': {
      if (!turn || !/ACTIVE|ERROR/.test(ev.state || '')) break;
      if (ev.state === 'ACTIVE') {
        if (turn.lastText != null) narrate(turn.lastText);
        turn.lastTool = Math.max(turn.lastTool, Number(ev.step) || 0);
        turn.steps++;
        const label = toolLabel(ev.name, ev.args);
        addStep(label, '', ev.t);
        if (turn.lastText == null || turn.narrated[turn.lastText]) setTurnStatus(label + '…', !replay);
      } else addStep(`⚠ ${toolLabel(ev.name, ev.args)}: ${ev.error || 'failed'}`, 'err', ev.t);
      break;
    }
    case 'notice': if (turn) { addStep(ev.text, 'err', ev.t); setTurnStatus(ev.text, false); } else el('notice', esc(ev.text)); break;
    case 'result':
      if (ev.usage) showTokens(ev.usage, replay);
      finishTurn(ev);
      if (!replay) { setBusy(false); loadUsage(true); }
      break;
    case 'error': finishTurn({ ...ev, error: ev.text }); if (!replay) { setBusy(false); if (ev.quota) { $('quota').open = true; loadUsage(); } } break;
    case 'exit': finishTurn({ ...ev, error: `Antigravity stopped unexpectedly (code ${ev.code}).` }); if (!replay) setBusy(false); break;
    case 'stopped': finishTurn({ ...ev, stopped: true }); if (!replay) setBusy(false); break;
    case 'approval': renderApproval(ev); break;
    case 'approval_fallback': approvalFallback(ev.id); break;
    case 'approval_done': {
      const card = document.querySelector(`.approval[data-id="${ev.id}"]`);
      if (card) {
        card.classList.add('done');
        const b = card.querySelector('.btns') || card.querySelector('.outcome.wait');
        if (b) b.outerHTML = `<div class="outcome">${ev.allow ? '✓ Approved' : ev.timeout ? '✕ No answer - skipped' : ev.dismissed ? '✕ Prompt closed - not done' : '✕ Declined'}</div>`;
      }
      if (turn) setTurnStatus('Continuing…', false);
      break;
    }
    case 'memory': {
      const c = el('card memory', `<span class="t">🧠 Memory updated</span> ${ev.site ? `<i>[${esc(ev.site)}]</i> ` : ''}${esc(ev.text)}` +
        (replay ? '' : '<button class="ghost small">Undo</button>'), turn ? turn.box : log);
      c.dataset.id = ev.id;
      const b = c.querySelector('button');
      if (b) b.onclick = async () => { await send('memory_undo', { id: ev.id }); c.classList.add('undone'); b.remove(); };
      break;
    }
    case 'memory_undone': document.querySelector(`.card.memory[data-id="${ev.id}"]`)?.classList.add('undone'); break;
    case 'signin': {   // Gemini reached a sign-in page: it never signs in, the user does
      const c = el('card signin', `🔑 <b>Please sign in to ${esc(ev.host)}</b><br>Gemini doesn't sign in for you. Open the tab, sign in yourself, then tell Gemini to carry on.` +
        (replay ? '' : ' <button class="ghost">Show the tab</button>'), turn ? turn.box : log);
      const b = c.querySelector('button'); if (b) b.onclick = () => send('show_signin_tab', { tab: ev.tab });
      break;
    }
    case 'receipt': el('card receipt' + (ev.auto ? ' auto' : ''), '✓ ' + esc(ev.text), turn ? turn.box : log); break;
    case 'question': renderQuestion(ev, replay); break;
    case 'question_done': {
      const q = document.querySelector(`.question[data-id="${ev.id}"]`);
      if (q) closeQuestion(q, ev.skipped ? (ev.timeout ? 'No answer - skipped' : 'Skipped') : 'You answered: ' + ev.answer);
      if (turn) setTurnStatus('Continuing…', false);
      break;
    }
    case 'skill': el('card skill', `📘 ${ev.updated ? 'Updated' : 'Learned'} how to: <b>${esc(ev.title)}</b> <i>${esc(ev.site)}</i>`, turn ? turn.box : log); break;
    case 'cleared': break;
    case 'spent': {   // older versions reported a "% of weekly limit" per task (not exact: the limit is per account) - ignored
      break;
    }
    case 'handoff_start': if (!replay) setStatus('Writing a handoff note for the new chat…'); break;
    case 'handoff': {
      if (!replay) { log.innerHTML = ''; setStatus(''); $('tokens').textContent = ''; $('continueNew').style.display = 'none'; longShown = false; chatTokens = 0; chatTurns = 0; turn = null; lastDone = null; }
      const n = el('notice handoff', '<b>Continued from an earlier chat</b> (it\'s in History). Gemini gets this note with your next message:');
      const d = document.createElement('details'); d.innerHTML = `<summary>Handoff note</summary><div class="msg bot">${fmt(ev.text)}</div>`; n.appendChild(d);
      break;
    }
  }
}

function renderApproval(ev) {
  const d = ev.details || {};
  let body = '';
  if (d.kind === 'email') {
    body = `<div class="fields"><b>To</b><span>${esc((d.recipients || []).join(', ') || '(none found)')}</span>` +
      `<b>Subject</b><span>${esc(d.subject || '')}</span></div>` + (d.body ? `<div class="body">${esc(d.body)}</div>` : '');
  } else if (d.kind === 'slack') {
    body = `<div class="fields"><b>To</b><span>${esc(d.channel || '')}</span></div>` + (d.message ? `<div class="body">${esc(d.message)}</div>` : '');
  } else if (d.lines && d.lines.length) {
    body = `<div class="fields">${d.lines.map(([k, v]) => `<b>${esc(k)}</b><span>${esc(v)}</span>`).join('')}</div>`;
  }
  const btns = ev.chatOption
    ? `<button data-a="once">${esc(ev.button || 'Allow')}</button><button data-a="chat" class="deny">${esc(ev.chatLabel || 'Allow for this chat')}</button>`
    : `<button data-a="once">${esc(ev.button || 'Allow')}</button>`;
  // App chats are approved in the Antigravity app: here the card is read-only, unless the app can't ask (fallback).
  const buttons = `<div class="btns">${btns}<button data-a="deny" class="deny">Cancel</button></div>`;
  const c = el('approval card' + (ev.inApp ? ' inapp' : ''), `<div class="t">⚠ ${esc(ev.title)}</div>${ev.detail ? `<div class="d">${esc(ev.detail)}</div>` : ''}${body}
    ${ev.inApp ? '<div class="outcome wait">Waiting for your answer in ' + HOME + '</div>' : buttons}`, turn ? turn.box : log);
  c.dataset.id = ev.id;
  c.dataset.buttons = buttons;
  c.onclick = (e) => {
    const a = e.target.dataset && e.target.dataset.a;
    if (a && e.target.closest('.btns')) send('approval_reply', { id: ev.id, allow: a !== 'deny', forChat: a === 'chat' });
  };
  if (turn) setTurnStatus(ev.inApp ? `Waiting for your answer in ${HOME}…` : 'Waiting for your approval…', false);
}
// The Antigravity app (or Slack) couldn't show the question: answer here instead.
function approvalFallback(id) {
  const c = document.querySelector(`.approval[data-id="${id}"]:not(.done)`);
  if (!c) return;
  const w = c.querySelector('.outcome.wait');
  if (w) w.outerHTML = `<div class="d">${HOME[0].toUpperCase() + HOME.slice(1)} can't ask here, so answer below.</div>` + c.dataset.buttons;
  c.classList.remove('inapp');
  if (turn) setTurnStatus('Waiting for your approval…', false);
}

// ---------- question cards (Gemini's ask_user) ----------
function renderQuestion(ev, replay) {
  const opts = ev.options || [];
  const c = el('question card', `<div class="t">❓ ${esc(ev.question)}</div>
    <div class="opts">${opts.map((o, i) => ev.multi
      ? `<label class="opt"><input type="checkbox" value="${i}"> ${esc(o)}</label>`
      : `<button class="opt" data-i="${i}">${esc(o)}</button>`).join('')}</div>
    <div class="own"><input type="text" placeholder="${opts.length ? 'Or type your own answer…' : 'Type your answer…'}"><button data-a="send">${ev.multi ? 'Send' : 'OK'}</button></div>
    <div class="btns"><button data-a="skip" class="ghost small">Skip</button></div>`, turn ? turn.box : log);
  c.dataset.id = ev.id;
  const answer = (text) => { if (text) send('question_reply', { id: ev.id, answer: text }); };
  const own = c.querySelector('.own input');
  c.onclick = (e) => {
    const t = e.target;
    if (t.matches('button.opt')) return answer(opts[Number(t.dataset.i)]);
    if (t.dataset.a === 'skip') return send('question_reply', { id: ev.id, answer: null });
    if (t.dataset.a === 'send') {
      const picked = [...c.querySelectorAll('.opt input:checked')].map((x) => opts[Number(x.value)]);
      if (own.value.trim()) picked.push(own.value.trim());
      return answer(picked.join('; '));
    }
  };
  own.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); c.querySelector('[data-a=send]').click(); } };
  if (turn) setTurnStatus('Waiting for your answer…', false);
  if (!replay) { scroll(true); own.focus(); }
}
function closeQuestion(q, text) {
  q.classList.add('done');
  q.querySelectorAll('.opts,.own,.btns').forEach((x) => x.remove());
  q.insertAdjacentHTML('beforeend', `<div class="outcome">${esc(text)}</div>`);
}

// Tokens used by this chat (exact; Google doesn't say how tokens map to the weekly %, so we don't guess one).
function showTokens(u, replay) {
  const total = Number(u.total_tokens ?? ((u.input_tokens || 0) + (u.output_tokens || 0))) || 0;
  chatTokens += total; chatTurns++;
  if (!chatTokens) return;
  const tk = $('tokens');
  tk.textContent = `This chat: ${chatTokens >= 10000 ? Math.round(chatTokens / 1000) + 'k' : chatTokens.toLocaleString()} tokens`;
  tk.title = 'Exact for this chat. Watch the Quota bars to see how much of your weekly limit is left.';
  $('continueNew').style.display = '';
  if (!replay) maybeLong();
}

let busyStart = 0;
function setBusy(b) {
  busy = b; $('send').disabled = b || appChat; $('stop').disabled = !b;
  $('progress').classList.toggle('on', b);
  if (b) busyStart = Date.now();
  setStatus('');
}

// ---------- quota chart ----------
function extractQuotas(data) {
  const rows = [];
  const walk = (o, keyName) => {
    if (Array.isArray(o)) return o.forEach((x) => walk(x, keyName));
    if (!o || typeof o !== 'object') return;
    const keys = Object.keys(o);
    const num = (re) => { const k = keys.find((k) => re.test(k) && (typeof o[k] === 'number' || /^\s*[\d.]+\s*%?\s*$/.test(String(o[k])))); return k ? { k, v: parseFloat(o[k]) } : null; };
    const label = o.model_group || o.modelGroup || o.group || o.display_name || o.displayName || o.name || o.model || o.label || o.limit_name || o.bucket || keyName;
    const reset = keys.find((k) => /reset/i.test(k));
    const remPct = num(/(remain|left|avail).*(percent|pct|fraction|ratio)|(percent|pct|fraction|ratio).*(remain|left|avail)/i);
    const usedPct = num(/(used|consum).*(percent|pct|fraction|ratio)|(percent|pct|fraction|ratio).*(used|consum)/i);
    const genericPct = num(/^(percent|percentage|pct|fraction|ratio)$/i);
    const remaining = num(/^(remaining|left|available)(_?(count|amount|requests|tokens))?$/i);
    const used = num(/^(used|consumed|usage)(_?(count|amount|requests|tokens))?$/i);
    const limit = num(/^(limit|total|max|quota)(_?(count|amount|requests|tokens))?$/i);
    const toPct = (v) => (v <= 1 && !Number.isInteger(v) ? v * 100 : v);
    let usedP = null;
    if (usedPct) usedP = toPct(usedPct.v);
    else if (remPct) usedP = 100 - toPct(remPct.v);
    else if (limit && limit.v > 0 && remaining) usedP = ((limit.v - remaining.v) / limit.v) * 100;
    else if (limit && limit.v > 0 && used) usedP = (used.v / limit.v) * 100;
    else if (genericPct) usedP = 100 - toPct(genericPct.v);
    if (usedP != null && label) { rows.push({ label: String(label), used: Math.max(0, Math.min(100, usedP)), reset: reset ? String(o[reset]) : '' }); return; }
    keys.forEach((k) => walk(o[k], k));
  };
  walk(data, '');
  return rows;
}
function quotasFromText(raw) {
  const rows = [];
  for (const line of String(raw).split(/\r?\n/)) {
    const m = line.match(/(\d+(?:\.\d+)?)\s*%/);
    if (!m) continue;
    const label = line.slice(0, m.index).replace(/[│|:·\-–]+\s*$/, '').trim() || 'Quota';
    const v = parseFloat(m[1]);
    rows.push({ label, used: /used/i.test(line) ? v : 100 - v, reset: (line.match(/reset[s]?\s*(?:in|at)?\s*(.+)$/i) || [])[1] || '' });
  }
  return rows;
}
function fmtReset(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  const d = /^\d{10,13}$/.test(s) ? new Date(Number(s) * (s.length === 10 ? 1000 : 1)) : new Date(s);
  if (isNaN(d)) return s;
  const day = d.getDate();
  const ord = (day % 100 >= 11 && day % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[day % 10] || 'th');
  let h = d.getHours(); const ap = h >= 12 ? 'p.m.' : 'a.m.'; h = h % 12 || 12;
  return `${d.toLocaleDateString(undefined, { weekday: 'long' })}, ${d.toLocaleDateString(undefined, { month: 'long' })} ${day}${ord} at ${h}:${String(d.getMinutes()).padStart(2, '0')} ${ap}`;
}
let lastQuota = []; // rows from the last usage check, for the warning before sending
let usageWait = null;
function drawUsage(m) {
  const box = $('bars');
  let rows = [];
  try { rows = m.data ? extractQuotas(m.data) : []; } catch {}
  if (!rows.length && m.raw) rows = quotasFromText(m.raw);
  lastQuota = rows;
  clearTimeout(usageWait);
  if (m.billing === 'project') { box.innerHTML = `<div class="muted">${esc(m.note)}</div>`; $('quota').querySelector('summary').firstChild.textContent = 'Usage '; return; }
  if (m.error && !rows.length) { box.innerHTML = `<div class="muted">${esc(m.error)}</div>`; return; }
  if (!rows.length) { box.innerHTML = m.raw ? `<pre class="raw">${esc(m.raw)}</pre>` : '<div class="muted">No quota info returned.</div>'; return; }
  box.innerHTML = rows.map((r) => {
    const u = Math.round(r.used);
    const cls = u >= 85 ? 'high' : u >= 60 ? 'mid' : '';
    // Antigravity calls the bucket "Weekly Limit Remaining" but the bar fills as it's used
    const used = /remaining/i.test(r.label);
    const label = used ? r.label.replace(/\s*remaining\s*/i, ' ').trim().replace(/^(.)(.*)$/, (x, a, b) => a.toUpperCase() + b.toLowerCase()) + ' used' : r.label;
    return `<div class="bar"><div class="lbl"><span>${esc(label)}</span><span>${u}%${used ? '' : ' used'}</span></div>
      <div class="track"><div class="fill ${cls}" style="width:${u}%"></div></div>
      ${r.reset ? `<div class="reset">Resets ${esc(fmtReset(r.reset))}</div>` : ''}</div>`;
  }).join('');
}
function loadUsage(quiet) {
  if (!quiet || !$('bars').querySelector('.bar')) $('bars').innerHTML = '<div class="muted">Loading…</div>';
  send('get_usage');
  clearTimeout(usageWait);   // never sit on "Loading…" forever
  usageWait = setTimeout(() => { if (!$('bars').querySelector('.bar')) $('bars').innerHTML = '<div class="muted">No answer from Antigravity about your quota. If you\'re out of quota or signed out, check the Antigravity app. <a href="#" id="retryUsage">Try again</a></div>'; const a = $('retryUsage'); if (a) a.onclick = (e) => { e.preventDefault(); loadUsage(); }; }, 60000);
}
$('refreshUsage').onclick = (e) => { e.preventDefault(); $('quota').open = true; loadUsage(); };
setInterval(() => { if (busy && Date.now() - busyStart > 25000) loadUsage(true); }, 30000);

// ---------- incoming ----------
chrome.runtime.onMessage.addListener((m) => {
  if (m.to !== 'panel' || !(m.sid === sid || m.onTab === onTab)) return;
  if (m.type === 'reload') return location.reload();
  if (m.type === 'session_ready') return updateTabInfo();
  if (m.type === 'ended') return endedState();
  if (m.type === 'event') render(m.ev);
  else if (m.type === 'slack') setSlack(m);
  else if (m.type === 'host') { setHost(m.up); if (m.up) { send('get_models'); loadUsage(true); } }
  else if (m.type === 'models') {
    setStatus(m.error ? `Models: ${m.error}` : '');
    if (m.list && m.list.length) {
      let sel = chosenModel();
      if (sel && !m.list.includes(sel)) {   // not offered on this account (any more) - fall back instead of failing
        setStatus(`${modelLabel(sel, m.names)} isn't available on your account - using Antigravity's choice.`);
        setTimeout(() => setStatus(''), 10000);
        sel = ''; chrome.storage.local.set({ model: '', effort: '' });
      }
      chrome.storage.local.set({ models: m.list, modelNames: m.names || {}, defaultModel: m.def || '' });
      fillModels(m.list, m.names || {}, sel);
    }
    showUsing();
  } else if (m.type === 'usage') drawUsage(m);
});
function setHost(up) {
  $('dot').className = 'dot ' + (up ? 'up' : 'down');
  $('dot').title = up ? 'Connected to the helper' : `Helper not running - start "${APP}" from the Start menu`;
}
function endedState() {
  if (ended) return;
  ended = true;
  finishTurn(null, true); setBusy(false);
  el('notice', 'This chat ended because its tab group was closed. It is saved in History (🕘). Click the extension icon on a tab to start a new chat.');
  $('send').disabled = true; input.disabled = true;
}

// ---------- attachments ----------
const MAX_FILE = 20 * 1024 * 1024;
let pending = [];
function drawChips() {
  $('attachments').innerHTML = pending.map((f, i) => `<span class="chip">📎 ${esc(f.name)} <b data-i="${i}" title="Remove">✕</b></span>`).join('');
}
$('attachments').onclick = (e) => { const i = e.target.dataset && e.target.dataset.i; if (i != null) { pending.splice(Number(i), 1); drawChips(); } };
function addFiles(list) {
  for (const f of list) {
    if (f.size > MAX_FILE) { el('msg err', `${esc(f.name)} is over 20 MB - skipped.`); continue; }
    if (pending.length >= 10) { el('msg err', 'Up to 10 files per message.'); break; }
    pending.push(f);
  }
  drawChips();
}
const toB64 = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = rej; r.readAsDataURL(f); });
$('attach').onclick = () => $('filepick').click();
$('filepick').onchange = (e) => { addFiles(e.target.files); e.target.value = ''; };
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragDepth++; document.body.classList.add('dragging'); e.preventDefault(); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('drop', (e) => { e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging'); if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); input.focus(); });
input.addEventListener('paste', (e) => { const fs = [...(e.clipboardData && e.clipboardData.files || [])]; if (fs.length) { e.preventDefault(); addFiles(fs); } });

// ---------- actions ----------
let quotaWarned = false;
async function submit() {
  let text = input.value.trim();
  if ((!text && !pending.length) || busy) return;
  // Warn once when the weekly limit is (nearly) used up; pressing Send again sends anyway.
  const full = lastQuota.find((r) => r.used >= 98);
  if (full && !quotaWarned) {
    quotaWarned = true;
    $('quota').open = true;
    el('notice', esc(`You've used ${Math.round(full.used)}% of your weekly limit${full.reset ? ` (resets ${fmtReset(full.reset)})` : ''}. ` +
      'This will probably fail - pick another model, or press Send again to try anyway.'));
    scroll(true);
    return;
  }
  quotaWarned = false;
  if (!text) text = 'Please read the attached file(s).';
  input.value = '';
  showHistory(false);
  setStatus('Attaching files…');
  const files = [];
  for (const f of pending) files.push({ name: f.name, type: f.type, data: await toB64(f) });
  pending = []; drawChips();
  const r = await send('prompt', { text, files, model: chosenModel(), effort: '' });
  scroll(true);
  (r && r.events || []).forEach((ev) => render(ev));
}
$('send').onclick = submit;
input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
$('stop').onclick = () => send('stop');
$('newchat').onclick = async () => { await send('new_chat'); showHistory(false); turn = null; lastDone = null; longShown = false; chatTokens = 0; chatTurns = 0; emptyState(); $('tokens').textContent = ''; $('continueNew').style.display = 'none'; setBusy(false); };
$('settings').onclick = () => chrome.runtime.openOptionsPage();
$('help').onclick = () => showIntro({ tourOnly: true });
$('front').onchange = () => send('set_front', { on: $('front').checked });

// ---------- dictation ----------
// Chrome: live speech-to-text (Chrome sends the audio to Google's speech service). Brave has no
// speech service, so there we point to Windows voice typing (Win+H), which works in any text box.
let rec = null;
$('mic').onclick = async () => {
  if (rec) { rec.stop(); return; }
  const SR = self.SpeechRecognition || self.webkitSpeechRecognition;
  if (navigator.brave || !SR) {
    input.focus();
    setStatus('Dictation: click in the box and press Windows key + H to use Windows voice typing.');
    setTimeout(() => setStatus(''), 8000);
    return;
  }
  const perm = await navigator.permissions.query({ name: 'microphone' }).catch(() => null);
  if (perm && perm.state !== 'granted') { chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') }); return; }
  rec = new SR();
  rec.lang = navigator.language || 'en-US';
  rec.interimResults = true; rec.continuous = true;
  const base = input.value ? input.value.replace(/\s*$/, ' ') : '';
  let finalText = '';
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) finalText += e.results[i][0].transcript; else interim += e.results[i][0].transcript;
    }
    input.value = base + finalText + interim;
  };
  rec.onerror = (e) => {
    if (e.error === 'not-allowed') chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
    else if (e.error !== 'no-speech' && e.error !== 'aborted') setStatus(`Dictation error: ${e.error}. Windows key + H also works.`);
  };
  rec.onend = () => { rec = null; $('mic').classList.remove('on'); input.focus(); };
  rec.start();
  $('mic').classList.add('on');
  setStatus('Listening… click 🎤 again to stop.');
};

// ---------- chat history: open, rename, pin, delete ----------
function showHistory(show) { $('historyPane').hidden = !show; log.hidden = show; }
$('historyClose').onclick = () => showHistory(false);
let projects = [];
async function drawHistory() {
  const r = await send('history_list');
  const items = (r && r.items) || [];
  projects = (r && r.projects) || [];
  const known = new Set(projects.map((p) => p.id));
  const sorted = [...projects].sort((a, b) => (b.pinned - a.pinned) || a.name.localeCompare(b.name));
  const sections = sorted.map((p) => {
    const mine = items.filter((h) => h.project === p.id);
    return `<div class="proj${p.id === r.currentProject ? ' current' : ''}" data-pid="${esc(p.id)}">
      <span class="pin${p.pinned ? ' on' : ''}" data-pact="pin" title="${p.pinned ? 'Unpin' : 'Pin to top'}">📌</span>
      <b class="pn" title="${esc(p.notes || 'No notes yet')}">📁 ${esc(p.name)}</b>
      <button class="ghost small" data-pact="newchat" title="Start a new chat in this project, in this tab group">New chat here</button>
      <span class="ren" data-pact="edit" title="Edit name, notes and sites">✎</span></div>` +
      (mine.length ? mine.map((h) => itemHtml(h, r)).join('') : '<div class="muted pempty">No chats yet.</div>');
  });
  const loose = items.filter((h) => !h.project || !known.has(h.project));
  $('historyList').innerHTML = (sections.join('') + (loose.length ? (projects.length ? '<div class="proj loose"><b>Other chats</b></div>' : '') + loose.map((h) => itemHtml(h, r)).join('') : ''))
    || '<div class="muted">No saved chats yet.</div>';
  $('historyList').querySelectorAll('.pin:not(.on)').forEach((p) => { p.style.opacity = '.35'; });
}
function itemHtml(h, r) {
  return `<div class="hitem${h.id === r.current ? ' current' : ''}" data-id="${esc(h.id)}">
      <span class="pin${h.pinned ? ' on' : ''}" data-act="pin" title="${h.pinned ? 'Unpin' : 'Pin to top'}">📌</span>
      <div class="ht"><div class="tt">${esc(h.title)}</div>
      <div class="hd">${esc(new Date(h.updated).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</div></div>
      ${projects.length ? '<span class="mv" data-act="move" title="Move to a project">⇄</span>' : ''}<span class="ren" data-act="rename" title="Rename">✎</span><b data-act="del" title="Delete">✕</b></div>`;
}
function editProject(p, anchor) {
  const f = document.createElement('div'); f.className = 'pedit';
  f.innerHTML = `<input class="pname" placeholder="Project name" value="${esc(p.name || '')}">
    <textarea class="pnotes" rows="4" placeholder="Notes for every chat in this project, e.g. who's involved, ticket numbers, how you like things done">${esc(p.notes || '')}</textarea>
    <input class="psites" placeholder="Preferred sites, e.g. acme.atlassian.net, mail.google.com" value="${esc(p.sites || '')}">
    <div class="row">${p.id ? '<button class="ghost small pdel">Delete project</button>' : ''}<span style="flex:1"></span>
    <button class="ghost small pcancel">Cancel</button><button class="small psave">Save</button></div>`;
  anchor.after(f); f.querySelector('.pname').focus();
  f.querySelector('.pcancel').onclick = () => f.remove();
  f.querySelector('.psave').onclick = async () => {
    await send('project_save', { project: { ...p, name: f.querySelector('.pname').value, notes: f.querySelector('.pnotes').value, sites: f.querySelector('.psites').value } });
    drawHistory();
  };
  const del = f.querySelector('.pdel');
  if (del) del.onclick = async () => { if (confirm(`Delete the project "${p.name}"? Its chats stay in History.`)) { await send('project_delete', { id: p.id }); drawHistory(); } };
}
$('newProject').onclick = () => {
  if ($('historyList').querySelector('.pedit.new')) return;
  const a = document.createElement('div'); $('historyList').prepend(a);
  editProject({}, a); a.nextElementSibling.classList.add('new'); a.remove();
};
$('history').onclick = async () => { if (!$('historyPane').hidden) return showHistory(false); await drawHistory(); showHistory(true); };
$('historyList').onclick = async (e) => {
  const proj = e.target.closest('.proj');
  if (proj && proj.dataset.pid) {
    const p = projects.find((x) => x.id === proj.dataset.pid), pact = e.target.dataset && e.target.dataset.pact;
    if (!p) return;
    if (pact === 'pin') { await send('project_save', { project: { ...p, pinned: !p.pinned } }); return drawHistory(); }
    if (pact === 'edit') { if (!(proj.nextElementSibling && proj.nextElementSibling.classList.contains('pedit'))) editProject(p, proj); return; }
    if (pact === 'newchat') {
      if (busy) { setStatus('Stop the current task first.'); return; }
      await send('project_new_chat', { id: p.id });
      showHistory(false); turn = null; lastDone = null; longShown = false; chatTokens = 0; chatTurns = 0; emptyState(); $('tokens').textContent = ''; $('continueNew').style.display = 'none';
      el('notice', `New chat in the project <b>${esc(p.name)}</b>. Its notes go along with your first message.`);
    }
    return;
  }
  const item = e.target.closest('.hitem');
  if (!item) return;
  if (e.target.tagName === 'SELECT') return;
  const id = item.dataset.id, act = e.target.dataset && e.target.dataset.act;
  if (act === 'pin') { await send('history_update', { id, pinned: !e.target.classList.contains('on') }); return drawHistory(); }
  if (act === 'del') { await send('history_delete', { id }); item.remove(); return; }
  if (act === 'move') {
    const sel = document.createElement('select');
    sel.innerHTML = '<option value="">(no project)</option>' + projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    e.target.replaceWith(sel); sel.focus();
    sel.onchange = async () => { await send('history_update', { id, project: sel.value || null }); drawHistory(); };
    sel.onblur = () => drawHistory();
    return;
  }
  if (act === 'rename') {
    const tt = item.querySelector('.tt');
    const inp = document.createElement('input');
    inp.value = tt.textContent;
    tt.replaceWith(inp); inp.focus(); inp.select();
    const done = async (save) => { if (save && inp.value.trim()) await send('history_update', { id, title: inp.value.trim() }); drawHistory(); };
    inp.onkeydown = (k) => { if (k.key === 'Enter') done(true); if (k.key === 'Escape') done(false); };
    inp.onblur = () => done(true);
    inp.onclick = (k) => k.stopPropagation();
    return;
  }
  if (e.target.tagName === 'INPUT') return;
  if (busy) { setStatus('Stop the current task first.'); return; }
  const r = await send('history_open', { id });
  if (!r || r.error) return;
  showHistory(false);
  log.innerHTML = ''; turn = null;
  (r.events || []).forEach((ev) => render(ev, true));
  finishTurn(null, true);
  setBusy(false);
  el('notice', 'Continuing this chat - Gemini remembers the earlier conversation.');
};

// ---------- header: tab count + "Connect this Drive folder" ----------
async function updateTabInfo() {
  try {
    const r = await send('current_tab');
    $('tabname').textContent = `${r.count || 1} tab${(r.count || 1) === 1 ? "" : "s"} in group${r.title ? ' · ' + r.title : ''}`;
    const isFolder = /^https:\/\/drive\.google\.com\/drive\/(u\/\d+\/)?folders\//.test(r.url || '');
    $('driveFolder').hidden = !isFolder;
    $('driveFolder').dataset.url = r.url || ''; $('driveFolder').dataset.name = r.title || '';
  } catch {}
}
$('driveFolder').onclick = async () => {
  const b = $('driveFolder');
  const r = await send('add_drive_folder', { url: b.dataset.url, name: b.dataset.name });
  b.textContent = r && !r.error ? '✓ Drive folder connected (see Settings)' : `Couldn't connect: ${(r && r.error) || 'helper not running'}`;
  setTimeout(() => { b.textContent = '📁 Connect this Drive folder'; }, 4000);
};
chrome.tabs.onUpdated.addListener((id, info) => { if (info.url || info.title || 'groupId' in info) updateTabInfo(); });
chrome.tabs.onActivated.addListener(updateTabInfo);
chrome.tabs.onRemoved.addListener(updateTabInfo);

// ---------- start ----------
(async () => {
  emptyState();
  updateTabInfo();
  await loadPrefs();
  const r = await send('hello');
  loadUsage();
  setHost(r && r.host);
  if (!r || r.bgVersion !== PANEL_VERSION) {
    el('msg err', `The extension's background is out of date (${esc(r && r.bgVersion || 'old')} vs ${PANEL_VERSION}). ` +
      `Go to brave://extensions (or chrome://extensions) and click the reload arrow on ${esc(APP)}, then reopen this sidebar.`);
  }
  $('front').checked = !!(r && r.bringToFront);
  setSlack((r && r.slack) || {});
  const events = (r && r.events) || [];
  events.forEach((ev) => render(ev, true));
  const last = events[events.length - 1];
  const running = !!last && !['result', 'error', 'exit', 'stopped', 'cleared'].includes(last.kind) && events.some((e) => e.kind === 'user');
  if (running) { if (turn) turn.act.classList.add('live'); setBusy(true); } else finishTurn(null, true);
  document.querySelectorAll('.approval:not(.done)').forEach((c) => {
    if (!(r.pending || []).includes(c.dataset.id)) { c.classList.add('done'); const b = c.querySelector('.btns'); if (b) b.outerHTML = '<div class="outcome">Expired</div>'; }
  });
  document.querySelectorAll('.question:not(.done)').forEach((c) => { if (!(r.pending || []).includes(c.dataset.id)) closeQuestion(c, 'Expired'); });
  scroll(true);
  input.focus();
})();
