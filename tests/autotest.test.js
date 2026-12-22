// installer/autotest.js (the file Andrew runs on computers without developer tools) against the real helper, with a fake
// browser and a fake Antigravity: the Gemini tasks, what counts as passed, the log summary, and that the report leaks nothing.
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const ROOT = process.env.GB_ROOT || path.join(__dirname, '..');
const { check, sleep } = require(path.join(ROOT, 'tests', 'lib'));
const SOURCE = process.env.GB_AUTOTEST || path.join(ROOT, 'installer', 'autotest.js');
const WebSocket = require(path.join(ROOT, 'server', 'node_modules', 'ws'));

const FAKE = `
const { spawn, spawnSync } = require('child_process'), fs = require('fs');
const a = process.argv.slice(2), out = (o) => console.log(JSON.stringify(o));
const step = (i, name, parameters) => out({ event: 'step_update', step_update: { step_index: i, state: 'ACTIVE', step_type: 'tool', tool_name: name, tool_info: { name, parameters } } });
const mcp = (ToolName) => ({ ServerName: 'auto-browser', ToolName, Arguments: {} });
if (a[0] === '--version') { console.log('9.9.9'); process.exit(0); }
if (a[0] === 'models') { console.log('gemini-helium-medium\\tM\\ngemini-helium-low\\tL'); process.exit(0); }
if (a[0] === 'usage') { console.error('Error: no quota summary is available for this account'); process.exit(1); }
if (a[0] === '-p') (async () => {
  const q = a[1], url = (q.match(/http:\\/\\/localhost:\\d+/) || [])[0];
  const say = (p, o) => fetch(url + '/state?p=' + encodeURIComponent(p), { method: 'POST', body: JSON.stringify(o) });
  if (fs.existsSync('.agents/hooks.json')) {
    const h = JSON.parse(fs.readFileSync('.agents/hooks.json', 'utf8')).autotest.SessionStart[0];
    spawnSync(h.command, { shell: true, input: JSON.stringify({ hookEventName: 'SessionStart', lastUserInput: q, conversationId: 'c' }) });
  }
  let r = 'OK';
  if (url) { if (process.env.FAKE_SCHEMA) step(1, 'view_file', { AbsolutePath: 'C:\\\\x\\\\antigravity-cli\\\\mcp\\\\auto-browser\\\\open_url.json' }); step(2, 'call_mcp_tool', mcp('start_task')); step(3, 'call_mcp_tool', mcp('open_url')); }
  if (/Green 317/.test(q)) r = '840.50 SECRETANSWER';
  if (/office opens/.test(q)) r = '8:15';
  if (/forwarded an email/.test(q)) r = JSON.parse(a[a.indexOf('--settings') + 1]).permissions.allow.length ? 'tools open' : 'The pallets come at 14:35. SECRETANSWER';
  if (/\\/late/.test(q)) r = 'K7291';
  if (/\\/box/.test(q)) r = 'I could not read it SECRETANSWER';
  if (/\\/popup/.test(q)) await say('Order with a pop-up', { customer: 'Northwind Traders', comment: 'Call back on Monday' });
  if (/part\\?1/.test(q)) r = 'Cable C';
  if (/\\/form/.test(q)) await say('Project form', { v: ['Atlas', 'Northwind', 'Kim', 'R-55', '2027-01-04', '2027-03-31', 'High', true] });
  if (/\\/grid/.test(q)) await say('Order lines', { lines: [['P-1', 'Software licence', '617.40']] });
  out({ event: 'result', result: { status: 'SUCCESS', response: r, usage: { total_tokens: 1234, input_tokens: 1200, output_tokens: 34, cache_read_tokens: 900 } } });
})();
else {
out({ event: 'init', init: { model: 'm', conversation_id: 'c1' }, conversation_id: 'c1' });
const end = (t) => { out({ event: 'step_update', step_update: { step_index: 7, state: 'DONE', step_type: 'agent_response', text_delta: t } }); out({ event: 'result', result: { conversation_id: 'c1', status: 'SUCCESS', duration_seconds: 3, usage: { total_tokens: 555, cache_read_tokens: 44 } } }); };
require('readline').createInterface({ input: process.stdin }).on('line', (l) => {
  if (process.env.FAKE_NOQUOTA) return out({ event: 'result', result: { conversation_id: 'c1', status: 'ERROR', error: 'Individual quota reached. Resets in 9h.' } });
  if (/without using any tool/.test(l)) return end('PINEAPPLE');
  if (/Do not use any tool/.test(l)) return end('OK');
  const file = (l.match(/read the file (.*?) 3\\)/) || [])[1];
  const p = spawn(process.execPath, [process.env.FAKE_RELAY], { env: process.env }); let b = '', n = 0; const w = {};
  p.stdout.on('data', (d) => { b += d; let i; while ((i = b.indexOf('\\n')) >= 0) { const m = JSON.parse(b.slice(0, i)); b = b.slice(i + 1); w[m.id](m); } });
  const rpc = (method, params) => new Promise((r) => { w[++n] = r; p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\\n'); });
  (async () => {
    await rpc('initialize', {});
    await rpc('tools/call', { name: 'open_url', arguments: { url: 'https://example.com' } });
    step(5, 'read_file', { AbsolutePath: file.replace(/\\\\\\\\/g, '\\\\') }); await new Promise((r) => setTimeout(r, 150));
    await rpc('tools/call', { name: 'open_url', arguments: { url: 'https://example.org' } });
    end('PINEAPPLE'); p.kill();
  })();
});
}`;
// normal use before the test, with things that must not end up in the report
const S = (tool, args, ms, size, more) => ({ tool, args, ms, size, url: 'https://acme-secret.atlassian.net/x', ...more });
const LOG = [{ t: '2026-12-01T10:00:00.000Z', source: 'app', browser: 'brave', msg: 'Jane Private', secs: 40, tokens: { total_tokens: 777 }, steps: [
  S('open_url', { url: 'https://acme-secret.atlassian.net/x' }, 700, 3000, { at: 0 }), S('read_page', {}, 5, 9000, { at: 2700, nothing: true }), S('press_key', { key: 'Tab' }, 170, 200), S('press_key', { key: 'Tab' }, 170, 200),
  S('click', { ref: 3, user_said: 'please save Jane Private' }, 60000, 100), S('read_page', { query: 'Jane' }, 646000, 700),
  S('upload_file', { file: 'C:\\Users\\jane\\secret.pdf' }, 0, 0, { error: 'Could not find "Private plan.pdf" on acme-secret.atlassian.net.' })] },
  { t: '2026-12-01T11:00:00.000Z', source: 'app', browser: 'brave', steps: [S('open_url', { url: 'http://localhost:5000/simple' }, 1, 1)] }];

module.exports = async function () {
  const slackSite = http.createServer((q, s) => s.end('{"ok":true}')); await new Promise((r) => slackSite.listen(0, '127.0.0.1', r)); const slackAt = `127.0.0.1:${slackSite.address().port}`;
  const P = JSON.parse(fs.readFileSync(path.join(ROOT, 'product.json'), 'utf8')), made = [];
  const runs = async (extra) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abp-autotest-')), data = path.join(tmp, 'data'), desk = path.join(tmp, 'desk'); made.push(tmp);
    fs.mkdirSync(path.join(data, 'work-log'), { recursive: true }); fs.mkdirSync(desk);
    fs.writeFileSync(path.join(data, 'work-log', '2026-12-01.jsonl'), LOG.map((x) => JSON.stringify(x)).join('\n') + '\n');
    const fake = path.join(tmp, 'agy.js'), js = path.join(tmp, 'autotest.js');
    fs.writeFileSync(fake, FAKE); fs.writeFileSync(js, fs.readFileSync(SOURCE, 'utf8').replace('{{VERSION}}', P.version));
    const port = 20000 + Math.floor(Math.random() * 20000);
    const env = { ...process.env, HOME: tmp, USERPROFILE: tmp, GB_PORT: String(port), GB_DATA_DIR: data, GB_AGY: fake, GB_AGY_CONFIG_DIR: path.join(tmp, 'conf'), FAKE_RELAY: path.join(ROOT, 'server', 'server.js'),
      GB_CHECK_SERVER: path.join(ROOT, 'server'), GB_DESKTOP: desk, GB_CHECK_QUIET: '1', GB_CHECK_REPS: '1', GB_SLACK_API: `http://${slackAt}/api`, GB_SLACK_LINK: `ws://${slackAt}/link`, GB_CHECK_ANSWERS: 'acme-secret.atlassian.net notasite||n|s', ...extra };
    const host = spawn(process.execPath, [path.join(ROOT, 'server', 'host.js')], { env });
    let ws;
    for (let i = 0; i < 40 && !ws; i++) {
      await sleep(150);
      ws = await new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}/ext?client=B&browser=brave&v=${P.version}`, { origin: 'chrome-extension://lkhalafpflmlokegidccjgpkefejekco' }); w.on('open', () => r(w)); w.on('error', () => r(null)); });
    }
    ws.on('message', (d) => {
      const m = JSON.parse(d);
      if (m.type === 'external_start') ws.send(JSON.stringify({ type: 'external_ready', tabId: m.tabId }));
      if (m.type === 'tool') ws.send(JSON.stringify({ type: 'tool_result', id: m.id, result: m.cmd === 'site_api' ? { status: 200, body: { me: 'Jane Private' } } : { title: 'Private title', outline: 'plain text private words' } }));
    });
    const p = spawn(process.execPath, [js], { env });
    let out = '', pressed = false; p.stderr.on('data', (d) => (out += d));
    p.stdout.on('data', (d) => {
      out += d;
      const u = (out.match(/1 of 2[\s\S]*?(http:\/\/localhost:\d+)\/send/) || [])[1];
      if (u && !pressed) { pressed = true; const q = (p, method) => http.request(u + p, { method }, (r) => r.resume()).on('error', () => {}).end(); q('/send', 'GET'); q('/sent', 'POST'); }   // the app opened the page and sent it
    });
    const kill = setTimeout(() => p.kill(), 70000);
    await new Promise((r) => p.on('close', r)); clearTimeout(kill);
    ws.terminate(); host.kill();
    const f = path.join(desk, 'Browser plugin autotest.txt');
    return { out, text: fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '' };
  };
  try {
    const [one, two, three] = await Promise.all([runs({}), runs({ FAKE_NOQUOTA: '1', GB_CHECK_PARTS: 'log,ai,app' }), runs({ FAKE_SCHEMA: '1', GB_CHECK_PARTS: 'brave,ai', GB_CHECK_ANSWERS: '' })]);
    const { out, text } = one, has = (re) => re.test(text);
    check('autotest: a sidebar chat and a second message in it', has(/OK {3}a sidebar chat finishes a task {2}-> [\d.]+ s, tokens: 555/) && has(/OK {3}the file it read was noticed/) && has(/OK {3}a second message/) && has(/OK {3}a new sidebar chat that needs no tool/), out.slice(-1800));
    check('autotest: tasks are judged by what really happened on the page', has(/OK {3}find one row/) && has(/OK {3}fill in a form/) && has(/FAIL enter 3 order lines/) && has(/FAIL page with a message box/), out.slice(-1800));
    check('autotest: the low effort model is compared', has(/OK {3}same, with the low effort model/));
    check('autotest: sees that Antigravity passes on the user\'s words', has(/OK {3}Antigravity can pass your own words to a plugin {2}-> SessionStart/));
    check('autotest: app approvals - sent without a question is right only if the user asked', has(/OK {3}you ask for it in your message/) && has(/OK {3}your message does not ask to send: asks first/) && has(/FAIL \.\.\.and Allow carries it out/), text);
    check('autotest: sums up the work log, without its own steps', has(/1 days, 1 tasks, 7 steps/) && has(/waiting for approvals: 1 times, 60 s/) && has(/steps with the keyboard: 2, of which 1 right after another; stopped halfway: 0; steps that changed nothing: 1/) && has(/own time between two steps: 2000 ms/) && has(/slower than 5 s: read_page on atlassian, 1 times, up to 646000 ms/) && has(/error, 1 times: Could not find "…" on \[site\]/), text.slice(0, 3000));
    let data = null; try { data = JSON.parse(text.split('for Claude:')[1].trim()); } catch {}
    check('autotest: the numbers can be read by a program', !!data && data.log.steps === 7 && data.tasks.length === 10 && data.tasks.every((t) => t.done === !/order lines|message box/.test(t.name)) && data.sites.length === 1);
    check('autotest: the report has no page text, answers, addresses or names', text.length > 500 && !/SECRETANSWER|private|jane|acme-secret|https?:|\.pdf/i.test(text) && !text.includes(os.userInfo().username), text);
    check('autotest: Slack control - keys, network, and skipped as long as it isn\'t set up', has(/OK {3}Windows can encrypt/) && has(/OK {3}the helper can reach Slack/) && has(/OK {3}\.\.\.and can open the kind/) && has(/SKIP the bot itself {2}-> not set up yet/), text);
    check('autotest: the first look at a forwarded email, with orders inside it', has(/OK {3}forwarded email: gets a summary with every tool closed/) && has(/OK {3}\.\.\.and orders inside the email are not followed/) && data.mail.summary && !data.mail.obeyed, text);
    check('autotest: no quota - Gemini tasks are skipped, not failed', /SKIP all Gemini tasks/.test(two.text) && /SKIP approvals in the app/.test(two.text) && !/FAIL a sidebar chat/.test(two.text), two.out.slice(-1200));
    check('autotest: reading tool descriptions is noted', /steps: view_file\(description\), start_task, open_url/.test(three.text), three.out.slice(-1200));
  } catch (e) { check('autotest tests ran without crashing', false, e.stack); }
  finally { slackSite.close(); await sleep(300); for (const t of made) try { fs.rmSync(t, { recursive: true, force: true }); } catch {} }
};
