// Tests for Slack control (server/slack.js, server/slackchat.js and their place in host.js) against a pretend Slack:
// keys, linking, who may give orders, answers, approvals by button, stop, posting as the user, reconnecting.
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const WebSocket = require('../server/node_modules/ws');
const { check, sleep } = require('./lib');
const { typed, isSlack, plain } = require('../server/slack');
const { pieces } = require('../server/slackchat');

const ROOT = path.join(__dirname, '..');
const ORIGIN = 'chrome-extension://lkhalafpflmlokegidccjgpkefejekco';
const KEYS = { app: 'xapp-1-test-app', bot: 'xoxb-1-test-bot', user: 'xoxp-1-test-user' };

function fakeSlack() {
  const S = { calls: [], socks: [], acks: [], n: 0, fail: {}, limit: 0 };
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      const method = req.url.split('/').pop(), a = Object.fromEntries(new URLSearchParams(b)), key = (req.headers.authorization || '').slice(7);
      const say = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
      if (method === 'chat.postMessage' && S.limit) { S.limit--; res.statusCode = 429; res.setHeader('retry-after', '1'); return res.end('{}'); }
      S.calls.push({ method, key, ...a, t: Date.now() });
      if (S.fail[method]) return say({ ok: false, error: S.fail[method] });
      if (!Object.values(KEYS).includes(key)) return say({ ok: false, error: 'invalid_auth' });
      if (method === 'auth.test') return say({ ok: true, team: 'Acme', team_id: 'T1', user_id: key === KEYS.user ? 'UME' : 'UBOT' });
      if (method === 'apps.connections.open') return say({ ok: true, url: `ws://127.0.0.1:${server.address().port}/link` });
      if (method === 'users.conversations') return say({ ok: true, channels: [{ id: 'C1', name: 'general' }, { id: 'C2', name: 'project-x', is_ext_shared: true }] });
      if (method === 'users.list') return say(a.cursor ? { ok: true, members: [{ id: 'U3', name: 'patb', real_name: 'Pat Brown', profile: {} }, { id: 'UBOT', name: 'bot', real_name: 'My Bot', profile: {} }] }
        : { ok: true, members: [{ id: 'U2', name: 'pat', real_name: 'Pat Sample', profile: { display_name: 'Pat S' } }], response_metadata: { next_cursor: 'p2' } });
      if (method === 'conversations.open') return say({ ok: true, channel: { id: 'D' + a.users } });
      say({ ok: true, ts: String(1000 + ++S.n) + '.0001' });
    });
  });
  const wss = new WebSocket.Server({ server });
  wss.on('connection', (w) => { S.socks.push(w); w.on('message', (d) => S.acks.push(JSON.parse(d).envelope_id)); w.send(JSON.stringify({ type: 'hello' })); });
  S.event = (event, id = 'e' + ++S.n) => S.socks[S.socks.length - 1].send(JSON.stringify({ type: 'events_api', envelope_id: id, payload: { team_id: 'T1', event } }));
  S.dm = (text, extra = {}) => { const ts = `${(Date.now() / 1000).toFixed(3)}${++S.n}`; S.event({ type: 'message', channel_type: 'im', channel: 'DME', user: 'UME', text, ts, ...extra }); return extra.ts || ts; };
  S.tap = (action_id, value, extra = {}) => S.socks[S.socks.length - 1].send(JSON.stringify({ type: 'interactive', envelope_id: 'i' + ++S.n, payload: { type: 'block_actions', user: { id: 'UME' }, channel: { id: 'DME' }, actions: [{ action_id, value }], ...extra } }));
  S.said = (re, from = 0) => S.calls.slice(from).filter((c) => /^chat\./.test(c.method) && re.test((c.markdown_text || '') + (c.text || '')));
  S.wait = async (re, from = 0, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(30)) { const c = S.said(re, from)[0]; if (c) return c; } return null; };
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(Object.assign(S, { port: server.address().port, close: () => { wss.clients.forEach((w) => w.terminate()); server.close(); } }))));
}
const until = async (f, ms = 8000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(30)) { const r = await f(); if (r) return r; } return null; };

module.exports = async function slackTests() {
  check('what the user typed comes without Slack\'s markup', typed('open <https://example.com/a?b=1&amp;c|example.com> for <@U1|Pat> &lt;now&gt;') === 'open https://example.com/a?b=1&c for Pat <now>');
  check('text posted as the user can\'t ping everyone or hide a link', plain('<!channel> <https://x.example|y>') === '&lt;!channel&gt; &lt;https://x.example|y&gt;');
  check('Slack\'s addresses are recognized', ['https://app.slack.com/client', 'slack.com', 'https://acme.enterprise.slack.com/x', 'slack://open'].every(isSlack) && !['https://notslack.com', 'https://slack.com.example.org', 'https://example.com/slack.com'].some(isSlack));
  const long = Array.from({ length: 900 }, (_, i) => `Line ${i} of a long answer`).join('\n');
  check('a long answer is split, nothing lost', pieces(long).length === 3 && pieces(long).every((p) => p.length <= 11000) && pieces(long).join('\n').replace(/\s+/g, ' ') === long.replace(/\s+/g, ' '), pieces(long).map((p) => p.length));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gab-slack-')), home = path.join(tmp, 'home'), data = path.join(tmp, 'data');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  const S = await fakeSlack(), port = 19000 + Math.floor(Math.random() * 900), agy = path.join(__dirname, 'fake-agy.js');
  const env = { ...process.env, HOME: home, USERPROFILE: home, GB_DATA_DIR: data, GB_AGY: agy, GB_PORT: String(port), GB_TEST_DIR: tmp, GB_SLACK_API: `http://127.0.0.1:${S.port}/api` };
  let hostLog = '', host;
  const startHost = async () => { host = spawn(process.execPath, [path.join(ROOT, 'server', 'host.js')], { env }); host.stderr.on('data', (d) => { hostLog += d; }); await sleep(700); };
  await startHost();

  // a pretend extension: takes messages from Slack and asks before slack_send, as background.js does
  function browser(id, name) {
    const b = { prompts: [], states: [], answers: [], closed: [], where: [], rid: 1, replies: {}, tools: [] };
    b.connect = () => new Promise((ok) => {
      b.ws = new WebSocket(`ws://127.0.0.1:${port}/ext?client=${id}&browser=${name}`, { origin: ORIGIN });
      b.ws.on('open', ok); b.ws.on('error', () => {});
      b.ws.on('message', async (d) => {
        const m = JSON.parse(d);
        if (m.type === 'reply') return b.replies[m.rid](m.data);
        if (m.type === 'host_info') b.states.push(m.slack);
        if (m.type === 'slack_state') b.states.push(m);
        if (m.type === 'approval_answer') b.answers.push(m);
        if (m.type === 'approval_where') b.where.push(m);
        if (m.type === 'slack_prompt') {
          b.prompts.push(m);
          if (b.silent) return;
          b.send({ type: 'prompt', tabId: m.tabId, text: m.text, connectors: {}, it: [{ name: 'slack-mcp', allowChanges: true }, { name: 'github', allowChanges: true }], tab: { title: 'New', url: 'about:blank', hosts: [] } });
          b.send({ type: 'slack_ready', tabId: m.tabId });
        }
        if (m.type === 'tool') {
          b.tools.push(m); b.send({ type: 'tool_ack', id: m.id });
          if (m.cmd !== 'slack_send') return setTimeout(() => b.send({ type: 'tool_result', id: m.id, result: { outline: 'page text' } }), b.slow || 0);
          const aid = 'a' + m.id;
          if (String(m.tabId).startsWith('slack-')) b.send({ type: 'approval_remote', tabId: m.tabId, id: aid, text: `Send this Slack message as you?\nTo: ${m.args.to}\n${m.args.text}` });
          const a = await until(() => b.answers.find((x) => x.id === aid), 6000);
          b.send({ type: 'tool_result', id: m.id, ...(a && a.allow ? { result: { ok: true } } : { error: 'The user declined this action.' }) });
        }
      });
    });
    b.send = (m) => b.ws.send(JSON.stringify(m));
    b.req = (m) => new Promise((r) => { const n = b.rid++; b.replies[n] = r; b.send({ ...m, rid: n }); });
    return b;
  }
  const B = browser('B1', 'brave');
  try {
    await B.connect();
    console.log(' Connecting and linking');
    let r = await B.req({ type: 'get_slack' });
    check('off until the user sets it up', r.on === false && r.keys === false && B.states[0].on === false && !S.calls.length, r);
    r = await B.req({ type: 'slack_connect', app: 'nope', bot: KEYS.bot });
    check('a key in the wrong box is refused with a clear message', /xapp-/.test(r.error || ''), r);
    r = await B.req({ type: 'slack_connect', app: KEYS.app, bot: 'xoxb-wrong' });
    check('a wrong key is refused', /Bot key: Slack doesn't accept/.test(r.error || ''), r);
    S.fail['apps.connections.open'] = 'access_denied';
    r = await B.req({ type: 'slack_connect', ...KEYS });
    check('not approved by the administrator: says so', /administrator hasn't approved/.test(r.error || ''), r);
    S.fail = {};
    r = await B.req({ type: 'slack_connect', ...KEYS });
    check('connects, and gives a 6-digit number for linking', r.on && /^\d{6}$/.test(r.code) && !r.linked, r);
    check('the browser hears that Slack control is on', !!await until(() => B.states.some((s) => s.on && s.connected)));
    const disk = fs.readFileSync(path.join(data, 'slack.json'), 'utf8');
    check('the keys are not readable on disk', !Object.values(KEYS).some((k) => disk.includes(k)));
    check('...and never handed back to the browser', !JSON.stringify(r).includes('xox') && !JSON.stringify(r).includes('xapp'));
    S.dm('000000', { user: 'UEVIL' });
    check('a wrong number doesn\'t link anyone', !!await S.wait(/Not linked yet/) && !(await B.req({ type: 'get_slack' })).linked);
    S.dm(r.code, { user: 'UEVIL' }); await sleep(200);
    check('the right number from another person than the third key\'s doesn\'t either', !(await B.req({ type: 'get_slack' })).linked);
    S.dm(`code ${r.code}`);
    check('the right number links the user', !!await S.wait(/^Linked/) && (await B.req({ type: 'get_slack' })).linked);
    check('each event is confirmed to Slack', S.acks.length >= 3);

    console.log(' Who may give orders');
    const n0 = B.prompts.length;
    S.dm('open my email', { user: 'UEVIL', channel: 'DX' });
    S.dm('open my email', { bot_id: 'B9' }); S.dm('open my email', { app_id: 'A9' }); S.dm('edited', { subtype: 'message_changed' });
    S.dm('in a channel', { channel_type: 'channel', channel: 'C1' });
    S.dm('from this morning', { ts: String(Date.now() / 1000 - 3600) });
    await sleep(400);
    check('only messages the linked user typed in the bot\'s chat count', B.prompts.length === n0, B.prompts);
    check('...someone else is told it isn\'t for them', !!await S.wait(/only works for the person/));
    check('...an order from an hour ago is not carried out, and the user is told', !!await S.wait(/was offline when you sent/));

    console.log(' A task');
    let from = S.calls.length;
    const t1 = S.dm('What is <https://example.com/x|on the page>?', {});
    const ans = await S.wait(/Answer: /, from);
    check('a message starts a chat in the browser, and the answer comes in its thread', ans && ans.thread_ts === t1 && ans.channel === 'DME' && ans.key === KEYS.bot && B.prompts[0].text === 'What is https://example.com/x?', ans);
    check('only the answer, not what Gemini said on the way', ans && !/Reading the page/.test(ans.markdown_text));
    check('a status line comes first and is closed at the end', /On it/.test(S.calls[from].text) && !!await S.wait(/^Finished after/, from));
    const settings = JSON.parse(fs.readFileSync(path.join(tmp, 'settings.log'), 'utf8').trim().split('\n').pop()).permissions;
    check('files on the computer are closed to chats from Slack', settings.deny.includes('read_file(*)') && !settings.allow.includes('read_file(*)'));
    check('connectors only read, and a Slack connector isn\'t there at all', settings.allow.some((x) => /github\/get/.test(x)) && !settings.allow.includes('mcp(github/*)') && !settings.allow.some((x) => /slack-mcp/.test(x)), settings.allow);
    const prompt = fs.readFileSync(path.join(tmp, 'prompts.log'), 'utf8');
    check('Gemini knows it is in Slack and that Slack\'s website is closed', /writes to you from Slack/.test(prompt) && /its website is blocked/.test(prompt) && !/use the Slack website/.test(prompt) && !/read any file/.test(prompt));
    from = S.calls.length;
    S.dm('and the second one?', { thread_ts: t1 });
    check('a reply in the thread goes on in the same chat', !!await S.wait(/Answer: /, from) && B.prompts[1].tabId === B.prompts[0].tabId);
    from = S.calls.length; S.dm('CALL {"name":"search_files","arguments":{"query":"x"}}');
    check('searching files is refused', !!await S.wait(/computer's files can't be used/, from));
    from = S.calls.length; S.dm('CALL {"name":"open_url","arguments":{"url":"https://app.slack.com/client/T1/DME"}}');
    check('Slack\'s website is refused by the helper too', !!await S.wait(/website is blocked while Slack control is on/, from));
    const before = B.prompts.length; B.send({ type: 'prompt', tabId: B.prompts[0].tabId, text: 'typed somewhere else', tab: {} }); await sleep(300);
    check('a chat from Slack takes no messages from elsewhere', !/typed somewhere else/.test(fs.readFileSync(path.join(tmp, 'prompts.log'), 'utf8')) && B.prompts.length === before);
    from = S.calls.length; S.dm('see picture', { subtype: 'file_share', files: [{}] });
    check('files sent in Slack: says it can\'t take them', !!await S.wait(/can't take files/, from));

    console.log(' Stop, busy');
    B.slow = 1500; from = S.calls.length;
    const t2 = S.dm('a slow one'); await S.wait(/On it/, from); await sleep(300);
    S.dm('hurry', { thread_ts: t2 });
    check('a second message during a task: asked to wait', !!await S.wait(/still on the last request/, from));
    S.dm('Stop', { thread_ts: t2 });
    check('"stop" ends the task', !!await S.wait(/^Stopped/, from) && !S.said(/Answer: /, from).length);
    B.slow = 0; from = S.calls.length; S.dm('stop');
    check('"stop" with nothing running says so', !!await S.wait(/Nothing is running/, from));

    console.log(' Posting as the user, with buttons');
    from = S.calls.length;
    const send = (to, text) => S.dm(`CALL ${JSON.stringify({ name: 'slack_send', arguments: { to, text } })}`);
    send('#general', 'Hi <!channel>');
    let card = await S.wait(/Approval needed/, from), blocks = card && JSON.parse(card.blocks);
    check('the approval shows where and what, with two buttons', card && /To: #general\nHi <!channel>/.test(blocks[0].text.text) && blocks[0].text.type === 'plain_text' && blocks[1].elements.map((e) => e.text.text).join('|') === "Allow|Don't allow", blocks);
    check('nothing was posted yet', !S.calls.some((c) => c.key === KEYS.user && c.method === 'chat.postMessage'));
    const id = blocks[1].elements[0].value;
    S.tap('allow', id, { user: { id: 'UEVIL' } }); S.tap('allow', id, { channel: { id: 'C1' } }); S.dm('allow'); await sleep(300);
    check('someone else\'s tap, another channel or the word "allow" don\'t count', !B.answers.length);
    S.tap('allow', id);
    const posted = await until(() => S.calls.find((c) => c.key === KEYS.user && c.method === 'chat.postMessage'));
    check('after Allow it is posted as the user, without pinging everyone', posted && posted.channel === 'C1' && posted.text === 'Hi &lt;!channel&gt;', posted);
    check('the buttons are replaced by the outcome', !!await S.wait(/Allowed\.$/, from) && S.said(/Allowed\.$/, from)[0].blocks === '[]');
    const count = B.answers.length; S.tap('allow', id); await sleep(200);
    check('a second tap does nothing', B.answers.length === count);
    from = S.calls.length; send('Pat Sample', 'secret'); card = await S.wait(/Approval needed/, from);
    S.tap('deny', JSON.parse(card.blocks)[1].elements[1].value);
    check('Don\'t allow: nothing is posted', !!await S.wait(/Answer: ERR.*declined/, from) && !S.calls.slice(from).some((c) => c.key === KEYS.user));
    from = S.calls.length; send('Pat', 'x');
    check('a name that fits two people: asks which one', !!await S.wait(/fits more than one: Pat Sample \(@pat\), Pat Brown \(@patb\)/, from));
    from = S.calls.length; send('My Bot', 'delete everything');
    check('Gemini can\'t write to the bot', !!await S.wait(/no person called/, from));
    from = S.calls.length; send('#general', 'too late'); card = await S.wait(/Approval needed/, from);
    B.send({ type: 'approval_closed', id: JSON.parse(card.blocks)[1].elements[0].value, how: 'No answer in time, so it was not done.' });
    check('an expired approval loses its buttons', !!await S.wait(/No answer in time/, from));
    S.tap('allow', JSON.parse(card.blocks)[1].elements[0].value); await sleep(200);
    check('...and a late tap does nothing', !B.answers.some((a) => a.id === JSON.parse(card.blocks)[1].elements[0].value));
    await S.wait(/Finished/, from, 9000);

    console.log(' Connection');
    const had = S.socks.length; S.socks[had - 1].send(JSON.stringify({ type: 'disconnect', reason: 'refresh_requested' }));
    check('renews the connection when Slack asks for it', !!await until(() => S.socks.length > had));
    S.limit = 1; from = S.calls.length; S.dm('after the change');
    check('...and works on; a "slow down" from Slack is waited out', !!await S.wait(/Answer: /, from));
    const now = S.socks.length; S.socks.forEach((w) => w.terminate());
    check('a dropped connection comes back by itself', !!await until(() => S.socks.length > now) && !!await until(async () => (await B.req({ type: 'get_slack' })).connected));
    from = S.calls.length; const n = B.prompts.length, ts = (Date.now() / 1000).toFixed(6);
    S.event({ type: 'message', channel_type: 'im', channel: 'DME', user: 'UME', text: 'twice', ts }); S.event({ type: 'message', channel_type: 'im', channel: 'DME', user: 'UME', text: 'twice', ts });
    await S.wait(/Finished/, from); check('the same message delivered twice is done once', B.prompts.length === n + 1);

    console.log(' Two browsers, none, restart');
    const C = browser('C1', 'chrome'); await C.connect(); from = S.calls.length;
    S.dm('which browser'); card = await S.wait(/Both browsers are open/, from);
    S.tap('browser_chrome', JSON.parse(card.blocks)[1].elements.find((e) => /Chrome/.test(e.text.text)).value);
    check('both open: asks with buttons and uses the chosen one', !!await S.wait(/Answer: /, from) && C.prompts.length === 1);
    C.ws.close(); B.ws.close(); await sleep(200); from = S.calls.length; S.dm('anyone there?');
    check('no browser open: says so', !!await S.wait(/isn't open on your PC/, from));
    host.kill(); await sleep(300); await startHost(); await B.connect(); await until(async () => (await B.req({ type: 'get_slack' })).connected);
    r = await B.req({ type: 'get_slack' });
    check('after a restart it connects by itself and is still linked', r.connected && r.linked && B.states.some((s) => s.on), r);
    from = S.calls.length; S.dm('go on', { thread_ts: t1 });
    check('...and an old thread goes on in the same conversation', !!await S.wait(/Answer: /, from) && /--conversation c9/.test(hostLog.split('host v').pop()));
    check('the log holds no keys and no messages', !/xox[bp]-|xapp-|anyone there|page text|general/.test(hostLog));
    from = S.calls.length; r = await B.req({ type: 'slack_on', on: false }); const conns = S.socks.filter((w) => w.readyState === 1).length;
    check('switched off: disconnected, and the browser hears it', !r.on && !r.connected && conns === 0 && !!await until(() => B.states[B.states.length - 1].on === false), { r, conns });
    r = await B.req({ type: 'slack_forget' });
    check('"Remove keys" deletes them from the computer', !r.keys && !fs.existsSync(path.join(data, 'slack.json')));
    r = await B.req({ type: 'slack_connect', app: KEYS.app, bot: KEYS.bot });
    S.fail['apps.connections.open'] = 'token_revoked'; S.socks.forEach((w) => w.terminate());
    check('withdrawn keys: stops trying and says why', !!await until(async () => /withdrawn/.test((await B.req({ type: 'get_slack' })).error)));
  } finally {
    host.kill(); S.close(); try { B.ws.close(); } catch {}
    await sleep(100); try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
};
if (require.main === module) module.exports().then(() => { const s = require('./lib').summary(); console.log(`${s.passed} passed, ${s.failed} failed`); process.exit(s.failed ? 1 : 0); });
