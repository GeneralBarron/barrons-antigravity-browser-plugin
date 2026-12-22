// Slack control: the user writes to their own Slack app (a private bot) and the helper passes it on to a browser chat.
// This file only talks to Slack: keys, connection, who wrote, sending. What happens with a message is in slackchat.js.
//  - The helper opens the connection itself (Slack's "Socket Mode"): no open port, no address on the internet.
//  - Only messages typed by the one linked person, in their direct chat with the bot, are passed on.
//  - Optional: emails that Slack puts in one private channel (forwarded to that channel's address). See "emails" below.
//  - Keys are encrypted for this Windows account. Keys and messages never go in the log.
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const API = (process.env.GB_SLACK_API || 'https://slack.com/api').replace(/\/$/, '');   // changed only by the tests
const STALE_MS = 5 * 60 * 1000;    // an order from when this computer was off is not carried out hours later
const CODE_MS = 10 * 60 * 1000;
const MAX_NOTE = 1500, MAIL_CHARS = 40000, MAILS_PER_HOUR = 20, MAIL_DAYS = 7;
const QUIET_MS = Number(process.env.GB_SLACK_QUIET_MS || 75000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Company networks often check encrypted traffic with a certificate of their own, which Windows knows and Node doesn't.
try {
  const tls = require('tls');
  if (process.platform === 'win32' && tls.setDefaultCACertificates) tls.setDefaultCACertificates([...tls.getCACertificates('default'), ...tls.getCACertificates('system')]);
} catch {}

// ---------- keys on disk ----------
// Windows encrypts them for this account (DPAPI). They go through standard input: a command line can be seen by other programs.
function powershell(script, input) {
  return new Promise((resolve, reject) => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toLowerCase() !== 'psmodulepath'));   // set by PowerShell 7 it breaks the built-in one
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env, windowsHide: true });
    let out = '';
    const t = setTimeout(() => p.kill(), 30000);
    p.stdout.on('data', (d) => { out += d; });
    p.stdin.on('error', () => {});
    p.on('error', (e) => { clearTimeout(t); reject(e); });
    p.on('close', (code) => { clearTimeout(t); const r = out.trim(); code === 0 && r ? resolve(r) : reject(new Error('Windows could not encrypt or read the Slack keys')); });
    p.stdin.end(input + '\n');
  });
}
const LOCK = "$ErrorActionPreference='Stop'; ConvertTo-SecureString (@($input)[0]) -AsPlainText -Force | ConvertFrom-SecureString";
const UNLOCK = "$ErrorActionPreference='Stop'; $s = ConvertTo-SecureString (@($input)[0]); (New-Object System.Management.Automation.PSCredential 'x', $s).GetNetworkCredential().Password";
const WIN = process.platform === 'win32';
const lock = async (text) => (WIN ? 'win:' + await powershell(LOCK, text) : 'dev:' + Buffer.from(text).toString('base64'));   // dev: tests on other systems only
async function unlock(v) {
  if (WIN && /^win:/.test(v || '')) return powershell(UNLOCK, v.slice(4));
  if (!WIN && /^dev:/.test(v || '')) return Buffer.from(v.slice(4), 'base64').toString();
  throw new Error('The saved Slack keys can\'t be read here');
}

// ---------- plain words for Slack's error codes ----------
const PLAIN = {
  invalid_auth: 'Slack doesn\'t accept this key. Copy it again.', not_authed: 'Slack doesn\'t accept this key. Copy it again.',
  account_inactive: 'The app was removed from this Slack workspace.', token_revoked: 'This key was withdrawn. Install the app again and copy the new keys.', token_expired: 'This key has expired. Install the app again and copy the new keys.',
  missing_scope: 'The Slack app lacks a permission. Use the app text from Settings and install the app again.', not_allowed_token_type: 'This is the wrong kind of key for this box.',
  access_denied: 'Your Slack administrator hasn\'t approved this app.', team_access_not_granted: 'Your Slack administrator hasn\'t approved this app for the workspace.', app_not_approved: 'Your Slack administrator hasn\'t approved this app.',
  no_permission: 'Your Slack workspace doesn\'t allow this.', ekm_access_denied: 'Your Slack administrator blocked this.', enterprise_is_restricted: 'Your Slack administrator doesn\'t allow this here.', org_login_required: 'Your Slack organization needs you to sign in again.',
  link_disabled: 'Socket Mode is switched off in the Slack app\'s settings.', socket_mode_not_enabled: 'Socket Mode is switched off in the Slack app\'s settings.', forbidden_team: 'This Slack workspace doesn\'t allow the app.',
  not_in_channel: 'You\'re not a member of that channel.', channel_not_found: 'Slack can\'t find that channel or person.', is_archived: 'That channel is archived.', restricted_action: 'Your Slack workspace doesn\'t allow posting there.', msg_too_long: 'The message is too long for Slack.',
};
const FINAL = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'missing_scope', 'not_allowed_token_type', 'access_denied', 'team_access_not_granted', 'app_not_approved',
  'no_permission', 'ekm_access_denied', 'enterprise_is_restricted', 'org_login_required', 'link_disabled', 'socket_mode_not_enabled', 'forbidden_team']);
class SlackError extends Error {
  constructor(code, needed) { super((PLAIN[code] || `Slack said: ${String(code).replace(/_/g, ' ')}.`) + (needed ? ` (${needed})` : '')); this.code = code; }
}
function network(e) {
  const c = (e && e.cause && e.cause.code) || (e && e.code) || (e && e.name) || '';
  const err = new Error(/CERT|SELF_SIGNED|ISSUER/i.test(c) ? 'This network uses its own security certificate, which the helper doesn\'t trust, so Slack can\'t be reached.' : 'Slack can\'t be reached from this computer (network or firewall).');
  err.code = String(c).slice(0, 40) || 'network';
  return err;
}
// Lists only take form fields, so everything is sent that way
async function call(method, key, args = {}) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(args)) if (v !== undefined && v !== null) body.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  for (let i = 0; ; i++) {
    let r, j;
    try {
      r = await fetch(`${API}/${method}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body, signal: AbortSignal.timeout(20000), redirect: 'error' });
      if (r.status === 429 && i < 3) { await sleep(Math.min(30, Number(r.headers.get('retry-after')) || 1) * 1000); continue; }
      j = await r.json();
    } catch (e) { throw network(e); }
    if (!j.ok) throw new SlackError(j.error || 'unknown_error', j.error === 'missing_scope' ? j.needed : '');
    return j;
  }
}
const plain = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');   // no hidden links or "notify everyone"
const typed = (t) => String(t ?? '').replace(/<(https?:[^|>]+)(?:\|[^>]*)?>/g, '$1').replace(/<mailto:([^|>]+)(?:\|[^>]*)?>/g, '$1').replace(/<[#@!][^|>]*\|([^>]+)>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();   // what the user typed, without Slack's markup

// ---------- a forwarded email ----------
const addresses = (t) => [...new Set(String(t || '').toLowerCase().split(/[\s,;]+/).filter(Boolean))];
const mailFile = (e) => ((e.bot_id || e.user === 'USLACKBOT') && (e.files || []).find((f) => f && f.mode === 'email')) || null;   // put there by Slack, not a file someone uploaded
// What stands above the forwarded part is probably the user's own note, without their signature. No forwarded part found:
// they may have written the whole email themselves. It is always shown to them before anything is done with it.
const FORWARDED = /^\s*(-{4,}.*\S.*-{4,}|_{10,}|begin forwarded message:|(from|von|de|van|da)\s?:\s.*@.*)\s*$/i;
function splitNote(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n'), i = lines.findIndex((l) => FORWARDED.test(l.replace(/^[>*\s]+|\*/g, '')));
  const mine = (i < 0 ? lines : lines.slice(0, i)), sig = mine.findIndex((l) => /^--\s*$/.test(l)), note = mine.slice(0, sig < 0 ? undefined : sig).join('\n').trim();
  return note.length > MAX_NOTE ? '' : note;
}

// dir = data folder; onMessage({ text, ts, thread, channel, files }), onMail({ ts, channel, subject, text, note, files, cut }),
// onButton({ action, value, channel }), onState()
function createSlack({ dir, log, onMessage, onMail, onButton, onState }) {
  const FILE = path.join(dir, 'slack.json');
  let cfg = { on: false, secret: '', user: null, team: '', bot: '', channel: '', threads: {}, mail: { from: [], channel: '', last: 0 } };
  try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch {}
  let keys = null, ws = null, connected = false, error = '', run = 0, wait = 2000, code = null, asUser = !!cfg.canPost;
  let mailError = '', mailTimes = [], mailTold = 0;
  const seen = [], told = new Set();
  const save = () => { fs.writeFileSync(FILE + '.new', JSON.stringify(cfg, null, 1), { mode: 0o600 }); fs.renameSync(FILE + '.new', FILE); };
  const changed = () => { try { onState(); } catch {} };
  const setError = (t) => { if (error !== t) { error = t; if (t) log(`slack: ${t}`); changed(); } };
  function newCode() { code = { text: String(crypto.randomInt(100000, 1000000)), until: Date.now() + CODE_MS, wrong: 0 }; return code; }

  // ---------- connection ----------
  function stop() { run++; connected = false; const w = ws; ws = null; if (w) { try { w.terminate(); } catch {} } }
  async function start() {
    stop();
    const mine = run;
    if (!cfg.on || !cfg.secret) return changed();
    try { keys = keys || JSON.parse(await unlock(cfg.secret)); }
    catch { return setError('The saved Slack keys can\'t be read any more. Paste them again.'); }
    if (mine === run) dial(mine);
  }
  // old = the connection this one takes over from: Slack renews them every few hours and says so shortly before
  async function dial(mine, old) {
    let url;
    try { ({ url } = await call('apps.connections.open', keys.app)); }
    catch (e) { if (mine === run) failed(mine, e); return; }
    if (mine !== run) return;
    const w = new WebSocket(url, { handshakeTimeout: 20000 });
    let heard = Date.now(), over = false;
    const beat = setInterval(() => { if (Date.now() - heard > QUIET_MS) return w.terminate(); try { w.ping(); } catch {} }, QUIET_MS / 3);   // notices a dead line, e.g. after sleep
    w.on('ping', () => { heard = Date.now(); }); w.on('pong', () => { heard = Date.now(); });
    w.on('message', (d) => {
      heard = Date.now();
      let m; try { m = JSON.parse(d); } catch { return; }
      if (m.envelope_id) { try { w.send(JSON.stringify({ envelope_id: m.envelope_id })); } catch {} }   // at once: Slack repeats what isn't confirmed in 3 seconds
      if (mine !== run) return;
      if (m.type === 'hello') { ws = w; connected = true; wait = 2000; error = ''; log('slack: connected'); changed(); catchUp(); if (old) setTimeout(() => { try { old.close(); } catch {} }, 2000); return; }
      if (m.type === 'disconnect') {
        if (m.reason === 'link_disabled') { stop(); return setError(PLAIN.link_disabled); }
        if (!over) { over = true; dial(mine, w); }
        return;
      }
      try {
        if (m.type === 'events_api') heardEvent(m.payload || {});
        else if (m.type === 'interactive') heardButton(m.payload || {});
      } catch (e) { log('slack: ' + e.message); }
    });
    w.on('error', (e) => { w.why = e; });
    w.on('close', () => { clearInterval(beat); if (mine === run && !over && (ws === w || !connected)) { ws = null; failed(mine, w.why ? network(w.why) : null); } });
  }
  function failed(mine, e) {
    connected = false;
    if (e && FINAL.has(e.code)) { run++; return setError(e.message); }   // trying again won't help
    if (e) setError(e.message); else changed();
    const ms = wait; wait = Math.min(wait * 2, 60000);
    setTimeout(() => { if (mine === run) dial(mine); }, ms);
  }

  // ---------- what comes in ----------
  const once = (id) => { if (!id || seen.includes(id)) return false; seen.push(id); if (seen.length > 500) seen.shift(); return true; };
  function heardEvent(p) {
    const e = p.event || {};
    if (e.type !== 'message') return;
    if (mailFile(e)) return void heardMail(e).catch((x) => log('slack: an email could not be read: ' + x.message));
    if (e.channel_type === 'group') return heardChannel(e);
    if (e.type !== 'message' || e.channel_type !== 'im' || !e.user || (e.subtype && e.subtype !== 'file_share')) return;
    if (e.bot_id || e.app_id || e.bot_profile) return;   // written by a program, even if in the user's name
    if (!once(e.channel + e.ts)) return;
    if (!cfg.user) return pair(e);
    if (e.user !== cfg.user.id) {
      log('slack: a message from someone else was ignored');
      if (!told.has(e.user)) { told.add(e.user); post(e.channel, 'This bot only works for the person who set it up.').catch(() => {}); }
      return;
    }
    if (cfg.channel !== e.channel) { cfg.channel = e.channel; save(); }
    if (tooOld(e)) return;
    onMessage({ text: typed(e.text), ts: e.ts, thread: e.thread_ts && e.thread_ts !== e.ts ? e.thread_ts : null, channel: e.channel, files: (e.files || []).length });
  }
  // ---------- emails: Slack puts what is sent to the private channel's address there ----------
  // Anyone who knows that address can write to it, and a From line can be faked. So only the user's own addresses count, and
  // even then the email is only summarized (slackchat.js); what goes further needs the user's tap or reply.
  const mailOn = () => !!(cfg.on && cfg.user && cfg.mail.from.length && cfg.mail.channel);
  async function heardMail(e) {
    if (!mailOn() || (e.channel !== cfg.mail.channel && e.channel !== cfg.channel) || !once(e.channel + e.ts)) return;
    if (e.channel === cfg.mail.channel && Number(e.ts) > cfg.mail.last) { cfg.mail.last = Number(e.ts); save(); }
    let f = mailFile(e);
    if (f.plain_text === undefined || !f.from) f = { ...f, ...(await call('files.info', keys.bot, { file: f.id })).file };
    const from = (f.from || []).map((x) => String((x && x.address) || '').toLowerCase());
    if (from.length !== 1 || !cfg.mail.from.includes(from[0])) return log('slack: an email from another sender was ignored');
    const now = Date.now(); mailTimes = mailTimes.filter((t) => now - t < 3600e3);
    if (mailTimes.length >= MAILS_PER_HOUR) {
      if (now - mailTold > 3600e3) { mailTold = now; post(e.channel, `More than ${MAILS_PER_HOUR} emails came in within an hour, so I skip the rest for now. If you didn't send them, make a new address for this channel in Slack.`).catch(() => {}); }
      return log('slack: too many emails, one skipped');
    }
    mailTimes.push(now);
    const text = String(f.plain_text || '').trim();
    onMail({ ts: e.ts, channel: e.channel, subject: String(f.subject || f.title || '').trim().slice(0, 200), text: text.slice(0, MAIL_CHARS), cut: text.length > MAIL_CHARS, note: splitNote(text),
      files: (f.attachments || []).map((a) => String((a && (a.filename || a.name)) || 'attachment').slice(0, 100)).slice(0, 20) });
  }
  // Emails that came while this computer was off
  async function catchUp() {
    if (!mailOn()) return;
    const since = Math.max(cfg.mail.last, Date.now() / 1000 - MAIL_DAYS * 86400);
    try {
      const r = await call('conversations.history', keys.bot, { channel: cfg.mail.channel, oldest: since.toFixed(6), limit: 100 });
      if (mailError) { mailError = ''; changed(); }
      for (const m of (r.messages || []).reverse()) if (mailFile(m)) await heardMail({ ...m, channel: cfg.mail.channel }).catch((x) => log('slack: an email could not be read: ' + x.message));
    } catch (e) { mailError = e.message; log('slack: the email channel can\'t be read: ' + e.message); changed(); }
  }
  // In a private channel the bot was added to: "email" makes it the one for emails, and replies under an email count. Nothing else does.
  function heardChannel(e) {
    if (!cfg.user || e.user !== cfg.user.id || e.subtype || e.bot_id || e.app_id || e.bot_profile || !once(e.channel + e.ts)) return;
    const text = typed(e.text), thread = e.thread_ts && e.thread_ts !== e.ts ? e.thread_ts : null;
    if (!thread) return void (/^e-?mails?\s*[.!]*$/i.test(text) && linkMail(e).catch((x) => log('slack: ' + x.message)));
    if (e.channel !== cfg.mail.channel || !(cfg.threads[thread] || {}).mail) return;
    if (tooOld(e)) return;
    onMessage({ text, ts: e.ts, thread, channel: e.channel, files: (e.files || []).length });
  }
  async function linkMail(e) {
    if (!cfg.mail.from.length) return post(e.channel, 'First enter your email address in the plugin\'s Settings on your PC, under Slack. Then write "email" here again.');
    try { await call('conversations.history', keys.bot, { channel: e.channel, limit: 1 }); }
    catch (x) { mailError = x.message; changed(); return post(e.channel, `I can't read this channel: ${x.message}`); }
    cfg.mail = { ...cfg.mail, channel: e.channel, last: Number(e.ts) }; mailError = ''; save(); changed();
    log('slack: email channel linked');
    return post(e.channel, 'Emails you forward to this channel\'s address now get a summary here, and I ask before I do anything else.\n\nTo get the address: click the channel\'s name at the top, then "Send emails to this channel". Keep that address and this channel to yourself.');
  }
  function setMail(from) {
    const list = addresses(from), bad = list.find((a) => !/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(a));
    if (bad) throw new Error(`"${bad}" isn't an email address.`);
    if (list.length > 10) throw new Error('At most 10 addresses.');
    if (!cfg.secret) throw new Error('Connect the Slack bot first.');
    cfg.mail = { ...cfg.mail, from: list, ...(list.length ? {} : { channel: '', last: 0 }) }; mailError = ''; save();
    return state();
  }
  function tooOld(e) {
    if (Date.now() - Number(e.ts) * 1000 <= STALE_MS) return false;
    post(e.channel, 'Your PC was offline when you sent this, so I didn\'t do it. Send it again if you still want it.', { thread: e.thread_ts || e.ts }).catch(() => {});
    return true;
  }

  // The person proves it's them with the number from the Settings page on their own computer
  async function pair(e) {
    const got = String(e.text || '').replace(/\D/g, '');
    const good = code && Date.now() < code.until && got === code.text && (!keys || !keys.userId || keys.userId === e.user);
    if (!good) {
      if (code && got.length === 6 && ++code.wrong >= 5) { newCode(); changed(); }
      return void post(e.channel, 'Not linked yet. Send me the 6-digit number shown under Slack in the plugin\'s Settings on your PC.').catch(() => {});
    }
    code = null; cfg.user = { id: e.user }; cfg.channel = e.channel; save();
    log('slack: linked'); changed();
    post(e.channel, 'Linked. Tell me what to do in your browser, for example "What\'s on my calendar tomorrow?"\n\nEach new message starts a new chat. Reply in its thread to carry on, or write "stop" to end it.').catch(() => {});
  }
  function heardButton(p) {
    if (p.type !== 'block_actions' || !cfg.user || !p.user || p.user.id !== cfg.user.id) return;
    const channel = (p.channel && p.channel.id) || (p.container && p.container.channel_id);
    if (channel !== cfg.channel && !(mailOn() && channel === cfg.mail.channel)) return;
    for (const a of p.actions || []) onButton({ action: String(a.action_id || ''), value: String(a.value || ''), channel });
  }

  // ---------- sending ----------
  const quiet = { unfurl_links: false, unfurl_media: false };   // Slack must not open links from an answer by itself
  // markdown: Gemini's own formatting; otherwise plain text. Returns the message's id.
  async function post(channel, text, { thread, blocks, markdown } = {}) {
    const to = { channel, thread_ts: thread || undefined, ...quiet };
    if (markdown) {
      try { return (await call('chat.postMessage', keys.bot, { ...to, markdown_text: text })).ts; }
      catch (e) { if (!(e instanceof SlackError) || FINAL.has(e.code)) throw e; }   // it didn't like the formatting: as plain text
    }
    return (await call('chat.postMessage', keys.bot, { ...to, text: plain(text), ...(blocks ? { blocks } : {}) })).ts;
  }
  const update = (channel, ts, text) => call('chat.update', keys.bot, { channel, ts, text: plain(text), blocks: [] });

  // ---------- posting as the user (only with the optional third key) ----------
  let book = null;
  async function pages(method, key, args, pick) {
    const out = []; let cursor;
    for (let i = 0; i < 30; i++) {
      const r = await call(method, key, { ...args, limit: 999, cursor });
      out.push(...pick(r)); cursor = r.response_metadata && r.response_metadata.next_cursor;
      if (!cursor) break;
    }
    return out;
  }
  async function people() {
    if (book && Date.now() - book.at < 3600e3) return book;
    const channels = (await pages('users.conversations', keys.user, { types: 'public_channel,private_channel', exclude_archived: true }, (r) => r.channels || []))
      .map((c) => ({ id: c.id, name: '#' + c.name, words: [c.name], outside: !!(c.is_ext_shared || c.is_shared && !c.is_org_shared) }));
    const users = (await pages('users.list', keys.user, {}, (r) => r.members || [])).filter((u) => !u.deleted && !u.is_bot && u.id !== 'USLACKBOT' && u.id !== cfg.bot)
      .map((u) => { const p = u.profile || {}; return { id: u.id, person: true, user: u.name, name: p.real_name || u.real_name || u.name, words: [p.display_name, p.real_name, u.real_name, u.name].filter(Boolean), outside: !!u.is_stranger }; });
    return (book = { at: Date.now(), channels, users });
  }
  // One channel or person, or an error that says what to ask the user
  async function find(to) {
    if (!keys || !keys.user) throw new Error('Posting in Slack as the user isn\'t set up (Settings > Slack, the optional third key). Tell the user.');
    const q = String(to || '').trim(), want = q.replace(/^[#@]/, '').toLowerCase().replace(/\s+/g, ' ');
    if (!want) throw new Error('slack_send needs "to": a #channel or a person\'s name.');
    const b = await people(), all = q[0] === '#' ? b.channels : q[0] === '@' ? b.users : [...b.channels, ...b.users];
    const is = (f) => all.filter((x) => x.words.some((w) => f(w.toLowerCase())));
    let hits = q[0] === '@' ? all.filter((x) => x.user === want) : [];   // a user name belongs to one person
    if (!hits.length) hits = is((w) => w === want);
    // "Pat" can be someone's whole display name and still mean another Pat
    if (q[0] !== '@' && hits.some((x) => x.person)) hits = [...new Set([...hits, ...is((w) => w.split(/[\s._-]+/).includes(want)).filter((x) => x.person)])];
    if (!hits.length) hits = is((w) => want.split(' ').every((p) => w.split(/[\s._-]+/).some((y) => y.startsWith(p))));
    if (!hits.length) throw new Error(`No channel you're in and no person called "${q}" in Slack. Ask the user for the exact name.`);
    if (hits.length > 1) throw new Error(`"${q}" fits more than one: ${hits.slice(0, 8).map((h) => (h.person ? `${h.name} (@${h.user})` : h.name)).join(', ')}${hits.length > 8 ? '…' : ''}. Ask the user which one.`);
    return hits[0];
  }
  async function sendAs(target, text) {
    const channel = target.person ? (await call('conversations.open', keys.user, { users: target.id })).channel.id : target.id;
    if (channel === cfg.channel || channel === cfg.mail.channel || target.id === cfg.bot) throw new Error('That is the chat with this bot itself. Gemini can\'t write there.');   // it would be giving itself orders
    await call('chat.postMessage', keys.user, { channel, text: plain(text), ...quiet });
  }

  // ---------- settings ----------
  async function setKeys(k) {
    const got = { app: String(k.app || '').trim(), bot: String(k.bot || '').trim(), user: String(k.user || '').trim() };
    if (!/^xapp-[\w-]+$/.test(got.app)) throw new Error('The app-level key should start with xapp-');
    if (!/^xoxb-[\w-]+$/.test(got.bot)) throw new Error('The bot key should start with xoxb-');
    if (got.user && !/^xoxp-[\w-]+$/.test(got.user)) throw new Error('The key for posting as you should start with xoxp-');
    const named = (what, p) => p.catch((e) => { throw new Error(`${what}: ${e.message}`); });
    const me = await named('Bot key', call('auth.test', got.bot));
    await named('App-level key', call('apps.connections.open', got.app));
    if (got.user) {
      const u = await named('Key for posting as you', call('auth.test', got.user));
      if (u.team_id !== me.team_id) throw new Error('The key for posting as you belongs to another workspace.');
      got.userId = u.user_id;
    }
    stop();
    const same = cfg.bot === me.user_id && cfg.user && (!got.userId || got.userId === cfg.user.id);   // new keys for the same bot: still linked
    cfg = { ...cfg, on: true, secret: await lock(JSON.stringify(got)), team: me.team || '', bot: me.user_id, canPost: !!got.user, ...(same ? {} : { user: null, channel: '', threads: {}, mail: { ...cfg.mail, channel: '', last: 0 } }) };
    keys = got; asUser = !!got.user; book = null; error = '';
    save();
    if (!cfg.user) newCode();
    start();
    return state();
  }
  function setOn(on) {
    cfg.on = !!on && !!cfg.secret; save();
    if (cfg.on) { error = ''; if (!cfg.user) newCode(); start(); } else { stop(); error = ''; changed(); }
    return state();
  }
  function forget() {
    stop(); keys = null; code = null; error = ''; book = null; asUser = false;
    cfg = { on: false, secret: '', user: null, team: '', bot: '', channel: '', threads: {}, mail: { from: [], channel: '', last: 0 } }; mailError = '';
    try { fs.rmSync(FILE, { force: true }); } catch {}
    changed();
    return state();
  }
  function state(fresh) {
    if (cfg.on && !cfg.user && (!code || Date.now() > code.until) && fresh) newCode();
    return { on: !!cfg.on, keys: !!cfg.secret, connected, error, team: cfg.team, linked: !!cfg.user, canPost: asUser, code: cfg.on && !cfg.user && code ? code.text : '',
      mail: { from: cfg.mail.from.join(', '), linked: !!cfg.mail.channel, error: mailError } };
  }
  // Which conversation belongs to a thread, so it can go on after a restart
  function thread(ts, value) {
    if (value) {
      cfg.threads = { ...cfg.threads, [ts]: { ...(cfg.threads || {})[ts], ...value, t: Date.now() } };
      for (const [k, v] of Object.entries(cfg.threads)) if (Date.now() - v.t > 30 * 864e5) delete cfg.threads[k];
      save();
    }
    return (cfg.threads || {})[ts] || {};
  }
  return { start, stop, state, setKeys, setOn, setMail, forget, post, update, find, sendAs, thread, on: () => !!cfg.on, canPost: () => !!cfg.on && asUser };
}
const isSlack = (url) => { try { const h = new URL(/^[a-z][\w+.-]*:/i.test(url) ? url : 'https://' + url); return h.protocol === 'slack:' || /(^|\.)slack(-gov)?\.com$/i.test(h.hostname); } catch { return false; } };
module.exports = { createSlack, isSlack, splitNote, lock, unlock, typed, plain };
