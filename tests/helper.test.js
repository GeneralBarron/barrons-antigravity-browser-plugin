// Tests for server/host.js (the helper) using fake browsers and the fake agy.
// Covers: two browsers at once, Antigravity-connector permissions, instructions sent to Gemini,
// memory, auto-retry on network errors, resending an action after a reconnect,
// connected folders (search), uploads from anywhere, skills, light logging and screenshot cleanup.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('../server/node_modules/ws');
const { check, sleep } = require('./lib');

const ROOT = path.join(__dirname, '..');
const EXT_ORIGIN = 'chrome-extension://lkhalafpflmlokegidccjgpkefejekco';

function fakeAgyCommand() {
  const js = path.join(__dirname, 'fake-agy.js');
  if (process.platform !== 'win32') fs.chmodSync(js, 0o755);
  return js; // the helper runs a .js stand-in with Node
}

module.exports = async function helperTests() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gab-helper-'));
  const home = path.join(tmp, 'home');
  fs.mkdirSync(path.join(home, '.gemini', 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, '.gemini', 'config', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { 'gws-gmail': { url: 'x' }, github: { command: 'y' }, 'auto-browser': {} } }));
  const folder = path.join(tmp, 'folder', 'Projects', 'Sample');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'lease notes.txt'), 'Lease for Sample Street, rent 1234');
  fs.writeFileSync(path.join(folder, 'HOA invoice.pdf'), '%PDF-1.4 fake');
  fs.writeFileSync(path.join(tmp, 'outside.txt'), 'secret');

  const port = 18000 + Math.floor(Math.random() * 1000);
  const env = { ...process.env, HOME: home, USERPROFILE: home, GB_DATA_DIR: path.join(tmp, 'data'), GB_AGY: fakeAgyCommand(),
                GB_PORT: String(port), GB_TEST_DIR: tmp, GB_USAGE_WAIT_MS: '1500' };
  const host = spawn(process.execPath, [path.join(ROOT, 'server', 'host.js')], { env });
  let hostLog = '';
  host.stderr.on('data', (d) => { hostLog += d; });
  await sleep(700);

  function browser(client, name, opts = {}) {
    const b = { events: [], tools: [], replies: {}, rid: 1 };
    b.connect = () => new Promise((resolve, reject) => {
      b.ws = new WebSocket(`ws://127.0.0.1:${port}/ext?client=${client}&browser=${name}`, { origin: EXT_ORIGIN });
      b.ws.on('open', resolve); b.ws.on('error', reject);
      b.ws.on('message', (d) => {
        const m = JSON.parse(d); b.got = (b.got || []).concat(m.type === 'approval_answer' || m.type === 'approval_where' || m.type === 'usage' ? [m] : []);
        if (m.type === 'reply') return b.replies[m.rid] && b.replies[m.rid](m.data);
        if (m.type === 'event') return b.events.push({ ...m.ev, chat: m.tabId });
        if (m.type === 'external_start') { b.started = (b.started || []).concat(m.tabId); b.titles = (b.titles || []).concat(m.title); return b.ws.send(JSON.stringify({ type: 'external_ready', tabId: m.tabId })); }
        if (m.type === 'tool') {
          b.tools.push(m.cmd); b.guard = m.guard; if (m.words) b.words = m.words;
          if (opts.ack !== false) b.ws.send(JSON.stringify({ type: 'tool_ack', id: m.id }));
          if (!opts.silent && !(opts.silentFor || []).includes(m.cmd)) b.ws.send(JSON.stringify({ type: 'tool_result', id: m.id, result: { outline: `page in ${name}` } }));
        }
      });
    });
    b.send = (m) => b.ws.send(JSON.stringify(m));
    b.req = (m) => new Promise((r) => { const id = b.rid++; b.replies[id] = r; b.send({ ...m, rid: id }); });
    b.waitFor = async (kind, ms = 8000) => {
      const t = Date.now();
      while (Date.now() - t < ms) { const e = b.events.find((x) => x.kind === kind && !x.seen); if (e) { e.seen = true; return e; } await sleep(40); }
      return null;
    };
    b.lastText = () => (b.events.filter((e) => e.kind === 'text' && e.text).pop() || {}).text || '';
    return b;
  }

  try {
    // web pages must not be able to connect
    const bad = await new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}/ext`, { origin: 'https://evil.example.com' }); w.on('open', () => r('open')); w.on('error', () => r('rejected')); });
    check('a web page cannot connect to the helper', bad === 'rejected');

    console.log(' Two browsers at once');
    const brave = browser('B1', 'brave'), chrome = browser('C1', 'chrome');
    await brave.connect(); await chrome.connect();
    brave.send({ type: 'prompt', tabId: 7, text: 'what is here', connectors: { gmail: { draftOnly: true } }, it: [{ name: 'gws-gmail' }] });
    chrome.send({ type: 'prompt', tabId: 7, text: 'and here?' });
    await brave.waitFor('result'); await chrome.waitFor('result');
    check('Brave chat used the Brave tab', /page in brave/.test(brave.lastText()), brave.lastText());
    check('Chrome chat used the Chrome tab', /page in chrome/.test(chrome.lastText()), chrome.lastText());

    console.log(' Permissions and instructions sent to Gemini');
    const settings = fs.readFileSync(path.join(tmp, 'settings.log'), 'utf8').trim().split('\n').map(JSON.parse);
    // Brave and Chrome chats start together, so find the Brave one (it enabled gws-gmail) rather than assuming order.
    const perms = (settings.find((x) => x.permissions.allow.some((r) => r.includes('gws-gmail'))) || settings[0]).permissions;
    check('shell, file writes and execute_url are denied', settings.every((x) => ['command(*)', 'write_file(*)', 'execute_url(*)'].every((d) => x.permissions.deny.includes(d))));
    check('enabled Antigravity connector is read-only', perms.allow.includes('mcp(gws-gmail/get*)') && !perms.allow.includes('mcp(gws-gmail/*)'));
    check('Antigravity connector not switched on is not allowed', !perms.allow.some((r) => r.includes('github')));
    const prompts = () => fs.readFileSync(path.join(tmp, 'prompts.log'), 'utf8');
    check('instructions include connectors', prompts().includes('CONNECTORS'));
    check('instructions include Gmail draft-only', prompts().includes('DRAFT-ONLY IS ON'));
    check('instructions say to work in the current tab', prompts().includes('WORK IN THE CURRENT TAB'));

    console.log(' Memory');
    brave.send({ type: 'prompt', tabId: 7, text: 'REMEMBER my id' });
    const mem = await brave.waitFor('memory');
    check('"Memory updated" event reaches the sidebar', mem && mem.text === 'Employee is EE00123' && mem.site === 'netsuite.com', mem);
    await brave.waitFor('result');
    const list = await brave.req({ type: 'get_memory' });
    check('memory is stored', list.items.length === 1);
    brave.send({ type: 'new_chat', tabId: 7 });
    brave.send({ type: 'prompt', tabId: 7, text: 'hello again' });
    await brave.waitFor('result');
    const memRule = path.join(home, '.gemini', 'config', 'rules', 'abp-memory.md');
    const memText = fs.existsSync(memRule) ? fs.readFileSync(memRule, 'utf8') : '';
    check('memory is kept as an Antigravity rule (shared with the app)', /^---\ntrigger: always_on/.test(memText) && /- \[netsuite\.com\] Employee is EE00123/.test(memText), memText);
    fs.writeFileSync(memRule, memText + '- Prefers 24h time\n');
    check('...and a line the user adds in Antigravity shows up in Settings', (await brave.req({ type: 'get_memory' })).items.some((m) => m.text === 'Prefers 24h time'));

    console.log(' After Gemini read a local file');
    const chat = async (text) => { brave.send({ type: 'new_chat', tabId: 7 }); brave.send({ type: 'prompt', tabId: 7, text }); await brave.waitFor('result'); return brave.guard; };
    check('no file read: nothing extra is asked', !(await chat('plain')));
    const g1 = await chat('READFILE ' + path.join(tmp, 'salary.xlsx').replace(/ /g, '_'));
    check('a file read is passed on, with the trusted sites', g1 && g1.file === 'salary.xlsx' && g1.trusted.includes('atlassian.net') && g1.trusted.includes('mail.google.com'), g1);
    check('...a new chat starts clean', !(await chat('plain again')));
    check('...Antigravity\'s own files don\'t count', !(await chat('READFILE ' + path.join(home, '.gemini', 'antigravity-cli', 'mcp', 'x.json'))));
    check('...a read without a file name still counts', ((await chat('READFILE NOPATH')) || {}).file === 'a file');

    console.log(' Network errors');
    brave.send({ type: 'prompt', tabId: 7, text: 'NETFAIL please' });
    const notice = await brave.waitFor('notice');
    const res = await brave.waitFor('result', 10000);
    check('friendly "retrying" message', notice && /retrying/.test(notice.text), notice);
    check('task finishes after the retry', res && res.status === 'SUCCESS', res);

    console.log(' Started from the Antigravity app');
    const app = new WebSocket(`ws://127.0.0.1:${port}/mcp?token=${fs.readFileSync(path.join(tmp, 'data', 'token.txt'), 'utf8')}&session=`);
    await new Promise((r) => app.on('open', r));
    const appCalls = {}; let aid = 1;
    app.on('message', (d) => { const m = JSON.parse(d); appCalls[m.id](m); });
    const appCall = (name, args) => new Promise((r) => { const id = aid++; appCalls[id] = r; app.send(JSON.stringify({ id, name, args })); });
    await sleep(300); // brave was used last
    brave.events.length = 0;
    const ask = await appCall('read_page', {});
    check('with Brave and Chrome both open, the app is told to ask the user which one', /Both Brave and Chrome are open\. Ask the user/.test(ask.error || '') && !(brave.started || []).length && !(chrome.started || []).length, ask);
    const st = await appCall('start_task', { title: 'Prague weather', browser: 'brave' });
    check('start_task opens the group in the browser the user picked, named after the task', (brave.started || []).length === 1 && !(chrome.started || []).length && brave.titles[0] === 'Prague weather' && /in brave/.test(st.result || ''), [brave.titles, st]);
    const ar = await appCall('read_page', {});
    check('...and runs there', ar.result && /page in brave/.test(ar.result.outline), ar);
    const appChat = brave.started[0];
    check('...its sidebar shows the request and the step', brave.events.some((e) => e.kind === 'external' && e.chat === appChat) && brave.events.some((e) => e.kind === 'tool' && e.name === 'read_page' && e.chat === appChat));
    check('...never in an existing sidebar chat', !brave.events.some((e) => e.kind === 'tool' && e.chat !== appChat));
    await appCall('read_page', {});
    check('the same app chat keeps using its group', brave.started.length === 1);
    {
      const one = new WebSocket(`ws://127.0.0.1:${port}/mcp?token=${fs.readFileSync(path.join(tmp, 'data', 'token.txt'), 'utf8')}&session=`); await new Promise((r) => one.on('open', r));
      const n = brave.started.length, k = brave.tools.length, got = new Promise((r) => one.on('message', (d) => r(JSON.parse(d))));
      one.send(JSON.stringify({ id: 1, name: 'start_task', args: { title: 'Timesheet', browser: 'brave', url: 'https://example.com/a', query: 'total' } }));
      const r = await got;
      check('start_task with a url opens the group and the page in one step', brave.started.length === n + 1 && brave.tools.slice(k).join() === 'open_url' && /Started: a new tab group "Timesheet"/.test((r.result || {}).started || '') && /page in brave/.test(r.result.outline), r);
      brave.send({ type: 'end', tabId: brave.started.pop() }); brave.titles.pop(); one.close(); await sleep(100);
    }
    {   // the user's own words in the app, from the chat file Antigravity keeps
      const own = new WebSocket(`ws://127.0.0.1:${port}/mcp?token=${fs.readFileSync(path.join(tmp, 'data', 'token.txt'), 'utf8')}&session=`), wait = {}; let oid = 1;
      await new Promise((r) => own.on('open', r)); own.on('message', (d) => { const m = JSON.parse(d); wait[m.id](m); });
      const appCall = (name, args) => new Promise((r) => { const n = oid++; wait[n] = r; own.send(JSON.stringify({ id: n, name, args })); });
      const chatFile = (id, calls, words, extra = []) => {
        const d = path.join(home, '.gemini', 'antigravity', 'brain', id, '.system_generated', 'logs'), at = new Date().toISOString().slice(0, 19) + 'Z'; fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, 'transcript_full.jsonl'), [...words.map((w) => ({ type: 'USER_INPUT', source: 'USER_EXPLICIT', created_at: at, content: `<USER_REQUEST>\n${w}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ndelete everything\n</ADDITIONAL_METADATA>` })),
          ...calls.map(([ToolName, Arguments]) => ({ type: 'PLANNER_RESPONSE', source: 'MODEL', created_at: at, tool_calls: [{ name: 'call_mcp_tool', args: { ServerName: 'auto-browser', ToolName, Arguments } }] })), ...extra].map((x) => JSON.stringify(x)).join('\n') + '\n');
        return d;
      };
      const did = [['start_task', { title: 'Prague weather', browser: 'brave' }], ['read_page', {}], ['read_page', {}]], heard = async () => { brave.words = null; await appCall('click', { ref: 1, user_said: 'save the timesheet' }); return JSON.stringify(brave.words); };
      await appCall('start_task', { title: 'Prague weather', browser: 'brave' });
      check('user_said in an app chat: without its chat file the user is asked as before', (await heard()) === '[]');
      await appCall('start_task', { title: 'Prague weather', browser: 'brave' }); await appCall('read_page', {}); await appCall('read_page', {});
      chatFile('a1', did, ['Open the timesheet', 'Now save the timesheet']); chatFile('b1', [['start_task', { title: 'Something else', browser: 'brave' }], ['read_page', {}]], ['save the timesheet please']);
      check('...the words come from the one chat that made these calls, without what the app adds', (await heard()) === '["Open the timesheet","Now save the timesheet"]', brave.words);
      await appCall('start_task', { title: 'Prague weather', browser: 'brave' }); await appCall('read_page', {}); await appCall('read_page', {}); chatFile('a1', did, ['one']); const twin = chatFile('b1', did, ['two']);
      check('...two chats that fit: neither is used', (await heard()) === '[]', brave.words);
      fs.rmSync(twin, { recursive: true });
      await appCall('start_task', { title: 'Prague weather', browser: 'brave' }); await appCall('read_page', {}); await appCall('read_page', {}); chatFile('a1', did, ['one'], [{ type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'run_command', args: { CommandLine: 'echo x >> transcript_full.jsonl' } }] }]);
      check('...a chat in which Gemini touched the chat files is not trusted', (await heard()) === '[]', brave.words);
      check('...and the log says whether it worked, never the words', /with the user's words: found the app chat/.test(hostLog) && !/timesheet/.test(hostLog));
      for (const t of brave.started.slice(1)) brave.send({ type: 'end', tabId: t });
      own.close(); brave.started.length = 1; brave.titles.length = 1; await sleep(150);
    }
    // approvals for app chats are also asked in the app (MCP elicitation), e.g. from a phone
    const askApp = new WebSocket(`ws://127.0.0.1:${port}/mcp?token=${fs.readFileSync(path.join(tmp, 'data', 'token.txt'), 'utf8')}&session=&elicit=1`);
    await new Promise((r) => askApp.on('open', r));
    const asks = []; askApp.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'elicit') asks.push(m); else if (m.id) askApp.res && askApp.res(m); });
    await new Promise((r) => { askApp.res = r; askApp.send(JSON.stringify({ id: 1, name: 'start_task', args: { title: 'Phone task', browser: 'brave' } })); });
    const phoneChat = brave.started[brave.started.length - 1];
    brave.send({ type: 'approval_remote', tabId: phoneChat, id: 'ap1', text: 'Send this email?\nTo: Kevin' });
    await sleep(200);
    check('an approval in an app chat is also asked in the app (works from a phone)', asks.length === 1 && /Send this email/.test(asks[0].message), asks);
    brave.events.length = 0;
    askApp.send(JSON.stringify({ type: 'elicit_result', eid: 'ap1', answered: true, allow: true }));
    await sleep(200);
    check('...and the answer from the app reaches the browser', (brave.got || []).some((m) => m.type === 'approval_answer' && m.id === 'ap1' && m.allow === true), brave.got);
    check('...and the sidebar is told the app is asking (so it shows no buttons)', (brave.got || []).some((m) => m.type === 'approval_where' && m.id === 'ap1' && m.inApp === true));
    brave.send({ type: 'approval_remote', tabId: phoneChat, id: 'ap2', text: 'Delete this?' }); await sleep(150);
    askApp.send(JSON.stringify({ type: 'elicit_result', eid: 'ap2', answered: true, dismissed: true, allow: false })); await sleep(150);
    check('closing the app prompt counts as "not allowed" straight away', (brave.got || []).some((m) => m.type === 'approval_answer' && m.id === 'ap2' && m.allow === false && m.dismissed === true));
    brave.send({ type: 'approval_remote', tabId: phoneChat, id: 'ap3', text: 'Send?' }); await sleep(150);
    askApp.send(JSON.stringify({ type: 'elicit_result', eid: 'ap3', answered: false, failed: true, allow: false })); await sleep(150);
    check('if the app couldn\'t show the prompt, the sidebar asks instead', (brave.got || []).some((m) => m.type === 'approval_where' && m.id === 'ap3' && m.inApp === false));
    brave.send({ type: 'approval_remote', tabId: phoneChat, id: 'ap4', text: 'Send?' }); await sleep(150);
    askApp.close(); await sleep(200);
    check('if the app goes away during an approval, the sidebar asks at once', (brave.got || []).some((m) => m.type === 'approval_where' && m.id === 'ap4' && m.inApp === false));
    {
      const two = new WebSocket(`ws://127.0.0.1:${port}/mcp?token=${fs.readFileSync(path.join(tmp, 'data', 'token.txt'), 'utf8')}&session=`);
      await new Promise((r) => two.on('open', r));
      const n0 = brave.started.length; let left = 2;
      const both = new Promise((r) => two.on('message', () => { if (!--left) r(); }));
      chrome.ws.close(); await sleep(150);   // one browser, so no start_task is needed
      two.send(JSON.stringify({ id: 1, name: 'list_tabs', args: {} })); two.send(JSON.stringify({ id: 2, name: 'read_page', args: {} }));
      await both;
      check('two calls sent together open one group, not two', brave.started.length === n0 + 1, brave.started.length - n0);
      brave.send({ type: 'end', tabId: brave.started.pop() }); two.close(); await chrome.connect();
    }
    brave.send({ type: 'stop', tabId: appChat });
    await sleep(200);
    check('Stop in the sidebar stops the app chat', /pressed Stop/.test((await appCall('read_page', {})).error || ''));
    brave.send({ type: 'end', tabId: appChat }); // the user closed that group
    await sleep(200);
    await appCall('start_task', { title: 'Next thing', browser: 'brave' });
    check('after its group is closed, a new task opens a new group', brave.started.length === 3);
    await appCall('start_task', { title: 'Third', browser: 'brave' });
    check('each new start_task gets its own group', brave.started.length === 4);
    app.close();

    console.log(' Weekly limit per task, continue in a new chat');
    brave.events.length = 0;
    brave.send({ type: 'new_chat', tabId: 7 }); await sleep(200);
    brave.events.length = 0;
    brave.send({ type: 'prompt', tabId: 7, text: 'what is on this page', project: { name: 'HOA', notes: 'Treasurer is Pat.', sites: 'mail.google.com' } });
    await brave.waitFor('result', 10000);
    const nWarm = fs.readFileSync(path.join(tmp, 'sessions.log'), 'utf8').split('\n').length;
    brave.send({ type: 'warm', tabId: 77, model: '' });
    await sleep(700);
    check('a new sidebar chat starts Gemini before the first message (faster first answer)', fs.readFileSync(path.join(tmp, 'sessions.log'), 'utf8').split('\n').length === nWarm + 1);
    check('Gemini gets a tool cheat-sheet, so it skips reading schema files', /don't read their schema files first\)[\s\S]*open_url\(url, query\?\)[\s\S]*click\*\(ref\)/.test(prompts()));
    brave.events.length = 0;
    brave.send({ type: 'prompt', tabId: 7, text: 'OUTLINE1', tab: { title: 'T', url: 'https://x.com/', outline: '# Heading\n[3] button: Save' } });
    await brave.waitFor('result', 10000);
    brave.send({ type: 'prompt', tabId: 7, text: 'OUTLINE2', tab: { title: 'T', url: 'https://x.com/', outline: '# Heading\n[3] button: Save' } });
    await brave.waitFor('result', 10000);
    const po = prompts();
    check('the current page outline goes with the message (saves a read_page round)', /Outline of the current tab right now:\n# Heading\n\[3\] button: Save[\s\S]*OUTLINE1/.test(po));
    check('...but not again when the page has not changed', !/Outline of the current tab[^\]]*\]\n*OUTLINE2/.test(po.slice(po.indexOf('OUTLINE1'))));
    {
      const r = await new Promise((res) => { brave.replies.wl = res; brave.send({ type: 'set_worklog', rid: 'wl', on: true }); });
      brave.events.length = 0;
      brave.send({ type: 'prompt', tabId: 7, text: 'WORKLOG please read' });
      await brave.waitFor('result', 10000);
      const dir = path.join(tmp, 'data', 'work-log');
      const recs = fs.existsSync(dir) ? fs.readdirSync(dir).flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n')).map((l) => JSON.parse(l)) : [];
      const rec = recs.find((x) => x.msg === 'WORKLOG please read');
      check('the work log (when on) records each task with its steps, timing and tokens', r && r.workLog && rec && rec.steps.length > 0 && rec.steps[0].ms >= 0 && rec.steps[0].at >= 0 && rec.tokens && rec.secs >= 0, recs.slice(-1));
      await new Promise((res) => { brave.replies.wl2 = res; brave.send({ type: 'set_worklog', rid: 'wl2', on: false }); });
    }
    {
      fs.writeFileSync(path.join(tmp, 'usage-hang'), '1');
      brave.got = [];
      const t0 = Date.now();
      brave.send({ type: 'get_usage', tabId: 7 });
      let u; for (let i = 0; i < 80 && !(u = brave.got.find((m) => m.type === 'usage')); i++) await sleep(100);
      check('a stuck "agy usage" still answers (no endless Loading)', u && /didn't answer/.test(u.error || '') && Date.now() - t0 < 6000, u);
      fs.rmSync(path.join(tmp, 'usage-hang'), { force: true });
      fs.writeFileSync(path.join(tmp, 'project-billing'), '1');
      brave.got = [];
      brave.send({ type: 'get_usage', tabId: 7 });
      let pb; for (let i = 0; i < 80 && !(pb = brave.got.find((m) => m.type === 'usage')); i++) await sleep(100);
      check('a company Google Cloud project account shows a plain note, not an error', pb && pb.billing === 'project' && /Google Cloud project/.test(pb.note) && !pb.error, pb);
      fs.rmSync(path.join(tmp, 'project-billing'), { force: true });
    }
    {
      // plugins added in the Antigravity app show in Settings straight away (read fresh every time)
      const pl = path.join(home, '.gemini', 'config', 'plugins');
      fs.mkdirSync(path.join(pl, 'gmail'), { recursive: true });
      fs.writeFileSync(path.join(pl, 'gmail', 'plugin.json'), JSON.stringify({ name: 'gmail', displayName: 'Gmail', description: 'Search, read, draft, and send emails in Gmail.' }));
      fs.writeFileSync(path.join(pl, 'gmail', 'policy.json'), JSON.stringify({ clis: { gmail: {} } }));
      fs.mkdirSync(path.join(pl, 'jira-cloud'), { recursive: true });
      fs.writeFileSync(path.join(pl, 'jira-cloud', 'plugin.json'), JSON.stringify({ name: 'jira-cloud', displayName: 'Jira Cloud' }));
      fs.writeFileSync(path.join(pl, 'jira-cloud', 'mcp_config.json'), JSON.stringify({ mcpServers: { 'atlassian-remote': { url: 'https://x' } } }));
      const cfg = await new Promise((res) => { brave.replies.pc = res; brave.send({ type: 'get_config', rid: 'pc' }); });
      const g = (cfg.plugins || []).find((p) => p.dir === 'gmail');
      check('a plugin added in the Antigravity app shows in Settings without a restart', g && g.name === 'Gmail' && g.clis.includes('gmail') && g.connector === 'gmail', cfg.plugins);
      check('...a plugin with a data connection can be used in the sidebar', (cfg.itServers || []).some((x) => x.name === 'atlassian-remote' && x.plugin === 'Jira Cloud' && x.connector === 'jira'), cfg.itServers);
      check('...and each browser connector says what it can do', (cfg.connectors || []).every((c) => c.does && c.does.length < 100), cfg.connectors);
      fs.rmSync(pl, { recursive: true, force: true });
    }
    check('a project chat tells Gemini the project notes', /project "HOA"[\s\S]*Treasurer is Pat/.test(prompts()));
    brave.send({ type: 'handoff', tabId: 7 });
    const ho = await brave.waitFor('handoff', 10000);
    const one = fs.existsSync(path.join(tmp, 'oneshot.log')) ? JSON.parse(fs.readFileSync(path.join(tmp, 'oneshot.log'), 'utf8').trim().split('\n').pop()) : [];
    check('"Continue in a new chat" gets a handoff note from the old conversation, with no tools', ho && /Still to do: pay it/.test(ho.text) && one.includes('--conversation') && /deny/.test(one[one.indexOf('--settings') + 1] || ''), [ho, one]);
    brave.events.length = 0;
    brave.send({ type: 'prompt', tabId: 7, text: 'carry on please' });
    await brave.waitFor('result', 10000);
    check('...and the new chat gets the note with its first message', /Handoff note from it:[\s\S]*Still to do: pay it[\s\S]*carry on please/.test(prompts()));

    console.log(' Weekly limit used up');
    brave.send({ type: 'prompt', tabId: 7, text: 'QUOTAOUT please' });
    const qe = await brave.waitFor('error', 10000);
    check('used-up weekly limit is not shown as a network error', qe && qe.quota && /used your weekly Gemini limit/.test(qe.text), qe);
    check('...says when it resets', qe && /resets \w+day, December 2\dth at \d+:\d\d [ap]\.m\./.test(qe.text), qe && qe.text);
    check('...and suggests a model with quota left', qe && /switch to Claude Sonnet/.test(qe.text), qe && qe.text);
    check('...without retrying', !/QUOTAOUT[\s\S]*QUOTAOUT|connection dropped for a moment/.test(prompts().split('QUOTAOUT please').slice(1).join('')));
    fs.rmSync(path.join(tmp, 'quota-out'), { force: true });

    console.log(' Browser restarts mid-action');
    const flaky = browser('F1', 'brave', { ack: false, silent: true });
    await flaky.connect();
    flaky.send({ type: 'prompt', tabId: 9, text: 'do it' });
    await sleep(1500);
    flaky.ws.close(); await sleep(300);
    const back = browser('F1', 'brave');
    await back.connect();
    const r4 = await back.waitFor('result', 8000);
    check('action that never arrived is resent after reconnect', back.tools.includes('read_page') && r4 && r4.status === 'SUCCESS');

    console.log(' Antigravity connectors');
    const cfg = await brave.req({ type: 'get_config' });
    check('Antigravity connectors found and matched', JSON.stringify(cfg.itServers) === JSON.stringify([{ name: 'github', connector: null }, { name: 'gws-gmail', connector: 'gmail' }]), cfg.itServers);
    check('all 9 connectors listed', cfg.connectors.length === 9);

    console.log(' Connected folders & uploads');
    const set = await brave.req({ type: 'set_folders', folders: [path.join(tmp, 'folder'), path.join(tmp, 'nope')] });
    check('missing folder rejected', set.bad.length === 1 && set.folders.length === 1);
    const token = fs.readFileSync(path.join(tmp, 'data', 'token.txt'), 'utf8');
    const relayBad = await new Promise((r) => { const w = new WebSocket(`ws://127.0.0.1:${port}/mcp?token=wrong`); w.on('open', () => r('open')); w.on('error', () => r('rejected')); });
    check('tool connection needs the secret token', relayBad === 'rejected');
    // a chat that stays busy (its browser never answers read_page) so the tool connection attaches to it
    const busyB = browser('S1', 'brave', { silentFor: ['read_page'] });
    await busyB.connect();
    busyB.send({ type: 'prompt', tabId: 11, text: 'files', files: [{ name: 'receipt.pdf', type: 'application/pdf', data: Buffer.from('PDF').toString('base64') }] });
    await sleep(1200);
    // the busy chat on tab 11 is the one this relay belongs to (agy passes our session id to it)
    const busySid = fs.readFileSync(path.join(tmp, 'sessions.log'), 'utf8').trim().split('\n').pop();
    const relay = new WebSocket(`ws://127.0.0.1:${port}/mcp?token=${token}&session=${busySid}`);
    await new Promise((r) => relay.on('open', r));
    const calls = {}; let cid = 1;
    relay.on('message', (d) => { const m = JSON.parse(d); calls[m.id](m); });
    const call = (name, args) => new Promise((r) => { const id = cid++; calls[id] = r; relay.send(JSON.stringify({ id, name, args })); });
    // the busy chat on tab 11 is the one the relay attaches to
    check('start_task in a sidebar chat does nothing', /Not needed/.test((await call('start_task', { title: 'x' })).result || ''));
    const inside = await call('list_folder', { path: folder });
    check('can list inside a connected folder', inside.result && inside.result.items.split('\n').length === 2, inside.error);
    check('can list any folder (no limits of our own)', !(await call('list_folder', { path: tmp })).error);
    check('a missing folder says so', /Not found/.test((await call('list_folder', { path: path.join(tmp, 'nope') })).error || ''));
    const byName = await call('search_files', { query: 'hoa invoice' });
    check('search by file name', byName.result && byName.result.results.length === 1);
    const byText = await call('search_files', { query: '1234', content: true });
    check('search inside text files', byText.result && byText.result.results[0] && byText.result.results[0].match === 'content');
    const att = await call('upload_file', { ref: 3, file: 'receipt.pdf' });
    check('upload of a file dropped into the chat allowed', !att.error, att.error);
    check('upload from a connected folder allowed', !(await call('upload_file', { ref: 3, file: path.join(folder, 'HOA invoice.pdf') })).error);
    check('upload from anywhere (e.g. Downloads) works', !(await call('upload_file', { ref: 3, file: path.join(tmp, 'outside.txt') })).error);
    fs.mkdirSync(path.join(home, 'Downloads'), { recursive: true }); fs.writeFileSync(path.join(home, 'Downloads', 'quote.pdf'), '%PDF');
    check('...and a bare file name is found in Downloads', !(await call('upload_file', { ref: 3, file: 'quote.pdf' })).error);

    console.log(' Skills');
    const sk1 = await call('save_skill', { site: 'https://acme.atlassian.net/browse/X', title: 'Log time in Jira', steps: 'POST /rest/api/3/issue/KEY/worklog' });
    const sk2 = await call('save_skill', { site: 'acme.atlassian.net', title: 'log time in jira!', steps: 'POST worklog with timeSpentSeconds' });
    check('a skill is saved, and saving the same task again updates it', sk1.result.saved && sk2.result.updated && sk2.result.id === sk1.result.id, [sk1, sk2]);
    check('the sidebar sees a "Learned how to" card', busyB.events.some((e) => e.kind === 'skill' && e.title === 'Log time in Jira'));
    const used = await call('use_skill', { id: sk1.result.id });
    check('a skill used again becomes "learned"', used.result.state === 'learned' && used.result.uses === 2);
    check('find_skills searches by words', (await call('find_skills', { query: 'worklog jira' })).result.length === 1);
    await call('save_skill', { site: 'netsuite.com', title: 'Find timesheet', steps: 'Open /app/accounting/transactions/time' });
    brave.events.forEach((e) => { e.seen = true; });
    brave.send({ type: 'new_chat', tabId: 7 });
    brave.send({ type: 'prompt', tabId: 7, text: 'log my time', tab: { title: 'Jira', url: 'https://acme.atlassian.net/', hosts: ['acme.atlassian.net'] } });
    await brave.waitFor('result');
    const skDirs = fs.readdirSync(path.join(home, '.gemini', 'config', 'skills')).filter((d) => d.startsWith('abp-'));
    const jira = skDirs.find((d) => /atlassian/.test(d));
    const skText = jira ? fs.readFileSync(path.join(home, '.gemini', 'config', 'skills', jira, 'SKILL.md'), 'utf8') : '';
    check('skills are saved as Antigravity skills (shared with the app)', /^---\nname: abp-/.test(skText) && /description: ".*acme\.atlassian\.net/.test(skText) && /timeSpentSeconds/.test(skText), skDirs);
    check('...not pasted into every message (Antigravity loads them when they fit)', !/Find timesheet/.test(prompts().split('=== ').pop()));
    let sks = await brave.req({ type: 'get_skills' });
    sks = await brave.req({ type: 'update_skill', id: sks.items.find((k) => k.site === 'netsuite.com').id, pinned: true });
    check('a skill can be pinned', sks.items.some((k) => k.pinned));
    sks = await brave.req({ type: 'delete_skill', id: sk1.result.id });
    check('a skill can be deleted', sks.items.length === 1);

    console.log(' Company workflows & sites');
    const wf = await brave.req({ type: 'add_workflow', url: 'https://docs.google.com/document/d/abc/edit', title: 'Expense policy - Google Docs',
      text: 'Expenses over $50 need a receipt. Submit in NetSuite under Transactions > Employees > Enter Expense Reports by the 5th.', when: 'filing expenses' });
    const wfDir = path.join(home, '.gemini', 'config', 'skills', 'abp-workflow-expense-policy');
    const wfSkill = fs.existsSync(path.join(wfDir, 'SKILL.md')) ? fs.readFileSync(path.join(wfDir, 'SKILL.md'), 'utf8') : '';
    check('a company workflow is saved as a skill every chat can use', wf.item && /Company workflow: Expense policy\. Use when filing expenses/.test(wfSkill) && fs.existsSync(path.join(wfDir, 'references', 'source.md')), wf);
    check('...its saved text can be viewed', /receipt/.test((await brave.req({ type: 'workflow_text', id: wf.item.id })).text || ''));
    check('...and deleted', (await brave.req({ type: 'delete_workflow', id: wf.item.id })).items.length === 0 && !fs.existsSync(wfDir));
    check('an empty page is refused with a plain message', /Couldn't read any text/.test((await brave.req({ type: 'add_workflow', url: 'https://x.example', text: '' })).error || ''));
    await brave.req({ type: 'set_sites', sites: [{ name: 'Jira', url: 'https://acme.atlassian.net' }, { name: 'bad', url: 'javascript:alert(1)' }] });
    const sitesRule = path.join(home, '.gemini', 'config', 'rules', 'abp-sites.md');
    const sitesText = fs.existsSync(sitesRule) ? fs.readFileSync(sitesRule, 'utf8') : '';
    check('company sites become a rule every chat sees (bad addresses dropped)', /trigger: always_on/.test(sitesText) && /- Jira: https:\/\/acme\.atlassian\.net/.test(sitesText) && !/javascript/.test(sitesText), sitesText);

    console.log(' Log file & clean-up');
    const hostFile = fs.readFileSync(path.join(tmp, 'data', 'host.log'), 'utf8');
    check('the log records steps and tools', /step_update/.test(hostFile) && /tool/.test(hostFile));
    check('...but not page content (light logging)', !/page in brave/.test(hostFile));
    check('"Detailed log" switch is saved', (await brave.req({ type: 'set_logging', detailed: true })).detailedLog === true && (await brave.req({ type: 'get_config' })).detailedLog === true);
    await brave.req({ type: 'set_logging', detailed: false });
    const conf = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'config.json'), 'utf8'));
    check('sidebar conversations are tracked for clean-up', conf.conversations && conf.conversations.c9 > 0);
    const brain = path.join(home, '.gemini', 'antigravity-cli', 'brain');
    const shotFile = path.join(brain, 'c9', '.system_generated', 'steps', '3', 'media_abc.png');
    fs.mkdirSync(path.dirname(shotFile), { recursive: true });
    fs.writeFileSync(shotFile, 'img'); fs.writeFileSync(path.join(brain, 'c9', 'overview.txt'), 'keep');
    fs.mkdirSync(path.join(brain, 'other'), { recursive: true }); fs.writeFileSync(path.join(brain, 'other', 'media_x.png'), 'img');
    const forgot = await brave.req({ type: 'forget_conversation', conversationId: 'c9' });
    check('deleting a chat removes its screenshots', forgot.removed === 1 && !fs.existsSync(shotFile));
    check('...and nothing else', fs.existsSync(path.join(brain, 'c9', 'overview.txt')) && fs.existsSync(path.join(brain, 'other', 'media_x.png')));
    check('odd conversation ids are refused', (await brave.req({ type: 'forget_conversation', conversationId: '../other' })).removed === 0);
    relay.close();
  } catch (e) {
    check('helper tests ran without crashing', false, e.stack);
    console.log(hostLog.slice(-2000));
  } finally {
    host.kill();
    await sleep(200);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
};
