#!/usr/bin/env node
// MCP relay (stdio) for the browser extension. Antigravity launches this as the
// "auto-browser" MCP server. It forwards tool calls to the bridge host, which
// only lets them act on the tab whose sidebar started the session.

const WebSocket = require('ws');
const readline = require('readline');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PRODUCT = require('./product.json');
const MCP_SERVER_NAME = 'auto-browser';
const PORT = Number(process.env.GB_PORT || 17890);
const DATA_DIR = process.env.GB_DATA_DIR || path.join(process.env.LOCALAPPDATA || os.homedir(), PRODUCT.folder);
const TOKEN_FILE = path.join(DATA_DIR, 'token.txt');

let ws = null;
// Approvals for chats started in the Antigravity app (also from a phone via Remote Control): the app itself shows
// an Allow / Don't allow question (MCP "elicitation"). Only the user can answer it - Gemini never sees it.
let clientCanAsk = false, clientName = '';
const elicits = new Map();   // our request id -> resolve(answer)
const asked = new Map();     // helper's id -> our request id
let elicitN = 1;
// Some versions of the app close the question by themselves within milliseconds. Nobody can have answered that fast, so
// it doesn't count as an answer.
const BY_ITSELF_MS = 1000;
async function askInApp(sock, m) {
  const params = { message: m.message, requestedSchema: { type: 'object',
    properties: { decision: { type: 'string', title: 'Your answer', enum: ['Allow', "Don't allow"] } }, required: ['decision'] } };
  // the call that is waiting for this answer: with its token the app can tell where the question belongs
  const token = [...pending.values()].filter((p) => p.sock === sock && p.token !== undefined).map((p) => p.token).pop();
  let r, ms = 0, tries = 0, quick = false;
  for (const extra of [{}, ...(token !== undefined ? [{ _meta: { progressToken: token } }] : [])]) {
    const id = 'gb-ask-' + elicitN++, t0 = Date.now();
    asked.set(m.eid, id); tries++;
    r = await new Promise((resolve) => { elicits.set(id, resolve); send({ jsonrpc: '2.0', id, method: 'elicitation/create', params: { ...params, ...extra } }); });
    ms = Date.now() - t0;
    quick = !!r && r.action === 'cancel' && ms < BY_ITSELF_MS;
    if (!quick) break;
  }
  asked.delete(m.eid);
  // accept + Allow = allowed; accept + Don't allow, decline = not allowed; cancel = the user closed the prompt
  // (counts as not allowed); no answer, or closed by the app itself = the app couldn't show it (the sidebar takes over).
  const allow = !!(r && r.action === 'accept' && r.content && r.content.decision === 'Allow'), failed = !r || quick;
  if (failed && token !== undefined) send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: 1, message: 'Waiting for your OK in the browser: click the plugin icon in the red tab group.' } });
  try { sock.send(JSON.stringify({ type: 'elicit_result', eid: m.eid, answered: !failed, dismissed: !failed && r.action === 'cancel', failed, quick, ms, tries, allow })); } catch {}
}
function cancelAsk(eid, reason) {
  const our = asked.get(eid);
  if (!our) return;
  asked.delete(eid); elicits.delete(our);
  send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: our, reason } });
}
let nextId = 1;
const pending = new Map();   // our call id -> { resolve, reject, sock, rpcId }

let connecting = null;   // calls sent together share one connection (each connection is its own chat and tab group)
function connect() {
  if (ws && ws.readyState === 1) return Promise.resolve(ws);
  if (!connecting) connecting = open().finally(() => { connecting = null; });
  return connecting;
}
function open() {
  return new Promise((resolve, reject) => {
    let token;
    try { token = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); }
    catch { return reject(new Error(`The helper is not running. Start it from the Start menu ("Start ${PRODUCT.name}") or sign out and back in.`)); }
    const url = `ws://127.0.0.1:${PORT}/mcp?token=${token}&session=${encodeURIComponent(process.env.GB_SESSION || '')}${clientCanAsk ? '&elicit=1' : ''}&app=${encodeURIComponent(clientName)}`;
    const sock = new WebSocket(url);
    sock.on('open', () => { ws = sock; resolve(sock); });
    sock.on('error', () => reject(new Error(`The helper is not running. Start it from the Start menu ("Start ${PRODUCT.name}").`)));
    sock.on('close', () => {
      if (ws === sock) ws = null;
      // the helper stopped or restarted: calls in progress will never get an answer, and prompts in the app have no use
      for (const [id, p] of pending) if (p.sock === sock) { pending.delete(id); p.reject(new Error('The helper restarted in the middle of this action. Check the page with read_page before trying again.')); }
      for (const eid of [...asked.keys()]) cancelAsk(eid, 'The browser helper stopped');
    });
    sock.on('message', (d) => {
      let m; try { m = JSON.parse(d); } catch { return; }
      if (m.type === 'elicit') return askInApp(sock, m);
      if (m.type === 'elicit_cancel') return cancelAsk(m.eid, 'Answered in the browser');
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      m.error ? p.reject(new Error(m.error)) : p.resolve(m.result);
    });
  });
}

async function call(name, args, rpcId, token) {
  const sock = await connect();
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject, sock, rpcId, token });
    sock.send(JSON.stringify({ id, name, args }));
  });
}

const { TOOLS } = require('./tools');

// Results as compact text: small fields as JSON on one line, page text and lists as they are (JSON would escape every
// quote and line break, and indenting it costs up to half as many tokens again).
function asText(r) {
  if (typeof r === 'string') return r;
  if (r === undefined || r === null) return 'done';
  if (typeof r !== 'object') return String(r);
  if (Array.isArray(r)) return r.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') || '(none)';
  const small = {}, big = [];
  for (const [k, v] of Object.entries(r)) {
    if (v === undefined || v === null) continue;
    if (typeof v === 'string' && (v.includes('\n') || v.length > 300)) big.push(`${k}:\n${v}`);
    else if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) big.push(`${k}:\n${v.join('\n')}`);
    else if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === 'object')) big.push(`${k}:\n${v.map((x) => JSON.stringify(x)).join('\n')}`);
    else small[k] = v;
  }
  return [...(Object.keys(small).length ? [JSON.stringify(small)] : []), ...big].join('\n');
}

const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');

async function onMessage(msg) {
  const { id, method, params } = msg;
  if (id === undefined) {
    // agy or the app gave up on a call (it timed out, or the user pressed Stop): an approval still on screen must not act any more
    if (method === 'notifications/cancelled' && params) for (const [cid, p] of pending) if (p.rpcId === params.requestId) { try { p.sock.send(JSON.stringify({ type: 'cancel', id: cid })); } catch {} }
    return;
  }
  if (!method && elicits.has(id)) { const r = elicits.get(id); elicits.delete(id); return r(msg.error ? null : msg.result); }
  if (method === 'initialize') {
    const ask = params && params.capabilities && params.capabilities.elicitation, who = (params && params.clientInfo) || {};
    clientCanAsk = !!ask && !(ask.url && !ask.form);   // url only = it can open a page, not show a question
    clientName = `${who.name || 'unknown'} ${who.version || ''}, MCP ${(params && params.protocolVersion) || '?'}`;
    return send({ jsonrpc: '2.0', id, result: {
      protocolVersion: (params && params.protocolVersion) || '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: MCP_SERVER_NAME, version: PRODUCT.version },
      // Antigravity doesn't show this to Gemini (the plugin's rule does that job); it's for other apps that use MCP.
      instructions: `${PRODUCT.name}: works in the user's own web browser (Brave or Chrome), signed in as them, only on tabs in its own red tab group. ` +
        'Call start_task first for each new task, then open_url. Sending, submitting, buying, deleting and changing things asks the user for approval.',
    } });
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    const name = params && params.name;
    if (!TOOLS.find((t) => t.name === name) && name !== 'press_key') return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool ${name}` } });
    try {
      const r = await call(name, (params && params.arguments) || {}, id, params._meta && params._meta.progressToken);
      const content = r && r.image
        ? [{ type: 'image', data: r.image, mimeType: r.mimeType || 'image/png' },
           ...(r.width ? [{ type: 'text', text: `Screenshot is ${r.width}x${r.height} pixels. click_at uses these coordinates.` }] : [])]
        : [{ type: 'text', text: asText(r) }];
      return send({ jsonrpc: '2.0', id, result: { content } });
    } catch (e) {
      return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: e.message }] } });
    }
  }
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg; try { msg = JSON.parse(line); } catch { return; }
  onMessage(msg);
});
rl.on('close', () => process.exit(0));
