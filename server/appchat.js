// What the user typed in an Antigravity app chat, so that "you asked for it" works there as it does in the sidebar.
// The app doesn't say which chat a request comes from, but it keeps every chat in a file on this computer. The right one is
// the only one that shows the calls this connection just made: same tools, same arguments, same moment, in the same order.
// No such chat, or more than one: no words, and the user is asked as always. Nothing read here is stored or logged.
const fs = require('fs');
const path = require('path');

const FRESH = 10 * 60 * 1000;   // the chat is in use, so its file just changed
const value = (x) => { if (typeof x !== 'string') return x; try { return JSON.parse(x); } catch { return x; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b) || String(a) === String(b);

function openChats(home, now) {
  const out = [];
  for (const app of ['antigravity', 'antigravity-cli']) {
    const brain = path.join(home, app, 'brain');
    let ids = []; try { ids = fs.readdirSync(brain); } catch {}
    for (const id of ids) for (const name of ['transcript_full.jsonl', 'transcript.jsonl']) {   // the short one cuts long messages
      const file = path.join(brain, id, '.system_generated', 'logs', name);
      try { const st = fs.statSync(file); if (now - st.mtimeMs < FRESH && st.size < 50e6) out.push(file); break; } catch {}
    }
  }
  return out;
}
// A call to this plugin as the chat file has it, in either of the two ways Antigravity writes it
function ourCall(t, at) {
  const a = t.args || {}, m = /^mcp_auto-browser_(\w+)$/.exec(t.name || '');
  if (m) return { name: m[1], args: a, t: at };
  return t.name === 'call_mcp_tool' && value(a.ServerName) === 'auto-browser' ? { name: value(a.ToolName), args: value(a.Arguments) || {}, t: at } : null;
}
function readChat(file) {
  const calls = [], words = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!/"USER_INPUT"|"tool_calls"/.test(line)) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.type === 'USER_INPUT' && e.source === 'USER_EXPLICIT') {   // only what the user typed, not what the app adds around it
      for (const m of String(e.content || '').matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/g)) words.push(m[1].trim());
    }
    for (const t of e.tool_calls || []) {
      const c = ourCall(t, Date.parse(e.created_at));
      if (c) calls.push(c);
      else if (!/^(read|view|list|grep|search)/.test(t.name || '') && /system_generated|transcript/.test(JSON.stringify(t.args || {}))) return { calls: [], words: [] };   // something may have written to this file
    }
  }
  return { calls: calls.slice(-12), words: words.slice(-10) };
}
// calls = the latest ones this connection got before this one, oldest first: [{ name, args, t }]
function userWords(home, calls, now = Date.now()) {
  if (!calls.length) return { words: [], chats: 0 };
  const hits = [];
  for (const file of openChats(home, now)) {
    let c; try { c = readChat(file); } catch { continue; }
    let i = 0;
    for (const x of c.calls) {
      const want = calls[i];
      // the file has the moment Gemini started its answer, so a little before the call arrived here
      if (want && x.name === want.name && want.t - x.t > -5000 && want.t - x.t < 180000 && Object.entries(want.args || {}).every(([k, v]) => same(v, value((x.args || {})[k])) || same(v, (x.args || {})[k]))) i++;
    }
    if (i === calls.length) hits.push(c);
  }
  return { words: hits.length === 1 ? hits[0].words : [], chats: hits.length };
}
module.exports = { userWords };
