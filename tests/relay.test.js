// The MCP relay (server/server.js) against a stand-in helper: connections, approvals in the app, cancelled calls.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check, sleep } = require('./lib');
const ROOT = path.join(__dirname, '..');
const { WebSocketServer } = require(path.join(ROOT, 'server', 'node_modules', 'ws'));

module.exports = async function () {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abp-relay-'));
  fs.writeFileSync(path.join(tmp, 'token.txt'), 'T');
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((r) => wss.on('listening', r));
  const socks = [], got = []; let hold = false;
  wss.on('connection', (ws, req) => {
    ws.asked = req.url; socks.push(ws);
    ws.on('message', (d) => {
      const m = JSON.parse(d); got.push(m);
      if (m.name && !hold) ws.send(JSON.stringify({ id: m.id, result: { title: 'T', n: 1, outline: 'a "quoted" line\nsecond' } }));
    });
  });
  const p = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], { env: { ...process.env, GB_PORT: String(wss.address().port), GB_DATA_DIR: tmp, GB_SESSION: '' } });
  const out = []; let buf = '';
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { out.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const rpc = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const until = async (f, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { const x = f(); if (x) return x; await sleep(20); } return null; };
  const reply = (id) => until(() => out.find((m) => m.id === id && !m.method));
  try {
    rpc({ id: 1, method: 'initialize', params: { capabilities: { elicitation: {} } } });
    await reply(1);
    rpc({ id: 2, method: 'tools/call', params: { name: 'list_tabs', arguments: {} } });
    rpc({ id: 3, method: 'tools/call', params: { name: 'read_page', arguments: {} } });
    const a = await reply(2); await reply(3);
    check('two calls sent together share one connection (one tab group)', socks.length === 1, socks.length);
    check('results are compact: page text is not escaped', a && a.result.content[0].text === '{"title":"T","n":1}\noutline:\na "quoted" line\nsecond', a);
    check('tells the helper that this app can ask the user', /elicit=1/.test(socks[0].asked));

    socks[0].send(JSON.stringify({ type: 'elicit', eid: 'e1', message: 'Send this email?' }));
    const q = await until(() => out.find((m) => m.method === 'elicitation/create'));
    check('an approval is asked in the app', q && q.params.message === 'Send this email?' && q.params.requestedSchema.properties.decision.enum.length === 2, q);
    rpc({ id: q.id, result: { action: 'accept', content: { decision: "Don't allow" } } });
    const no = await until(() => got.find((m) => m.type === 'elicit_result' && m.eid === 'e1'));
    check('..."Don\'t allow" is not allowed', no && no.answered && no.allow === false, no);
    socks[0].send(JSON.stringify({ type: 'elicit', eid: 'e2', message: 'Again?' }));
    const q2 = await until(() => out.filter((m) => m.method === 'elicitation/create')[1]);
    rpc({ id: q2.id, result: { action: 'accept', content: { decision: 'Allow' } } });
    const yes = await until(() => got.find((m) => m.type === 'elicit_result' && m.eid === 'e2'));
    check('..."Allow" is allowed', yes && yes.allow === true, yes);

    // some versions of the app close the question by themselves, before anyone can see it
    hold = true;
    rpc({ id: 40, method: 'tools/call', params: { name: 'click', arguments: { ref: 7 }, _meta: { progressToken: 'tok' } } });
    const held = await until(() => got.find((m) => m.name === 'click' && m.args.ref === 7)), n0 = out.filter((m) => m.method === 'elicitation/create').length;
    socks[0].send(JSON.stringify({ type: 'elicit', eid: 'e3', message: 'Delete it?' }));
    const nth = (n) => until(() => out.filter((m) => m.method === 'elicitation/create')[n0 + n]);
    const q3 = await nth(0); rpc({ id: q3.id, result: { action: 'cancel' } });
    const q4 = await nth(1); check('a question the app closes by itself is asked once more, tied to its call', q4 && q4.params._meta.progressToken === 'tok' && !q3.params._meta, q4);
    rpc({ id: q4.id, result: { action: 'cancel' } });
    const self = await until(() => got.find((m) => m.type === 'elicit_result' && m.eid === 'e3'));
    check('...and then the sidebar takes over instead of "the user said no"', self && self.failed && self.quick && !self.dismissed && !self.allow, self);
    check('...the app is told where the question is now', out.some((m) => m.method === 'notifications/progress' && m.params.progressToken === 'tok' && /browser/.test(m.params.message)));
    socks[0].send(JSON.stringify({ type: 'elicit', eid: 'e4', message: 'Delete it?' }));
    const q5 = await nth(2); await sleep(1100); rpc({ id: q5.id, result: { action: 'cancel' } });
    const closed = await until(() => got.find((m) => m.type === 'elicit_result' && m.eid === 'e4'));
    check('a question the user closes is a no', closed && closed.dismissed && !closed.failed && !closed.allow, closed);
    socks[0].send(JSON.stringify({ id: held.id, result: 'ok' })); await reply(40);

    rpc({ id: 4, method: 'tools/call', params: { name: 'click', arguments: { ref: 1 } } });
    const sent = await until(() => got.find((m) => m.name === 'click' && m.args.ref === 1));
    rpc({ method: 'notifications/cancelled', params: { requestId: 4 } });
    check('a call the app gives up on is cancelled in the browser too', !!(await until(() => got.find((m) => m.type === 'cancel' && m.id === sent.id))));
    rpc({ id: 5, method: 'tools/call', params: { name: 'click', arguments: { ref: 2 } } });
    await until(() => got.find((m) => m.name === 'click' && m.args.ref === 2));
    socks[0].terminate();
    const gone = await reply(5);
    check('if the helper stops during an action, Gemini hears it at once', gone && gone.result.isError && /restarted in the middle/.test(gone.result.content[0].text), gone);
    hold = false;
    rpc({ id: 6, method: 'tools/call', params: { name: 'list_tabs', arguments: {} } });
    const back = await reply(6);
    check('...and the next call connects again', back && !back.result.isError && socks.length === 2, back);
  } catch (e) { check('relay tests ran without crashing', false, e.stack); }
  finally { p.kill(); wss.close(); socks.forEach((s) => s.terminate()); await sleep(100); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
};
