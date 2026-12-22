// Tries the code in this repo in a real browser before it is installed: the autotest's browser part in a headless Brave or Chrome.
//   node tests/bench.js [rounds] [brave|chrome]
// The helper, the relay and the extension are the real ones, with their own port, browser profile, data and ~/.gemini, so the
// installed copy and the open browsers aren't touched. No Gemini. Not part of run.js: it needs a browser and measures times.
// For other experiments:  const h = await require('./bench').start();  await h.call('open_url', { url });  await h.stop();
const { spawn } = require('child_process');
const fs = require('fs'), net = require('net'), os = require('os'), path = require('path');
const ROOT = path.join(__dirname, '..'), P = require('../product.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EXE = { brave: 'BraveSoftware/Brave-Browser/Application/brave.exe', chrome: 'Google/Chrome/Application/chrome.exe' };
const findBrowser = (b) => [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, EXE[b])).find((f) => fs.existsSync(f));
const freePort = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

// answer: what the "user" says to an approval, e.g. (message) => 'Allow'
async function start({ browser = 'brave', answer = () => "Don't allow" } = {}) {
  const exe = findBrowser(browser); if (!exe) throw new Error(`${browser} is not installed here`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abp-bench-')), at = (...p) => path.join(tmp, ...p), port = await freePort();
  fs.cpSync(path.join(ROOT, 'extension'), at('ext'), { recursive: true });
  const bg = fs.readFileSync(at('ext', 'background.js'), 'utf8'); if (!bg.includes('127.0.0.1:17890')) throw new Error('the port in background.js has moved');
  fs.writeFileSync(at('ext', 'background.js'), bg.replace('127.0.0.1:17890', `127.0.0.1:${port}`));
  const conf = at('home', '.gemini', 'config'); fs.mkdirSync(at('data'));
  fs.cpSync(path.join(ROOT, 'installer', 'agy-plugin'), path.join(conf, 'plugins', P.folder), { recursive: true });
  const env = { ...process.env, HOME: at('home'), USERPROFILE: at('home'), GB_PORT: String(port), GB_DATA_DIR: at('data'), GB_AGY: path.join(__dirname, 'fake-agy.js'), GB_AGY_CONFIG_DIR: conf, GB_GEMINI_HOME: at('home', '.gemini'), GB_TEST_DIR: tmp };
  delete env.GB_SESSION;
  const kids = [], run = (cmd, args, o) => { const p = spawn(cmd, args, { env, windowsHide: true, ...o }); kids.push(p); return p; };
  let log = ''; run(process.execPath, [path.join(ROOT, 'server', 'host.js')], { stdio: ['ignore', 'ignore', 'pipe'] }).stderr.on('data', (d) => (log += d));

  // the browser, driven through a pipe
  const br = run(exe, ['--headless=new', `--user-data-dir=${at('profile')}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', '--no-first-run', '--window-size=1400,1000', 'about:blank'], { env: process.env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const lines = (stream, end, each) => { let b = ''; stream.on('data', (d) => { b += d; let i; while ((i = b.indexOf(end)) >= 0) { each(JSON.parse(b.slice(0, i))); b = b.slice(i + 1); } }); };
  const wait = {}; let n = 0;
  lines(br.stdio[4], '\0', (m) => { if (wait[m.id]) { wait[m.id](m); delete wait[m.id]; } });
  const cdp = (method, params = {}, sessionId) => new Promise((r) => { wait[++n] = r; br.stdio[3].write(JSON.stringify({ id: n, method, params, sessionId }) + '\0'); });
  const gone = new Promise((r) => br.on('exit', r));   // only then its files can go
  const stop = async () => { cdp('Browser.close'); await Promise.race([gone, sleep(6000)]); kids.forEach((p) => p.kill()); await sleep(500); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {} };
  try {
    const x = await cdp('Extensions.loadUnpacked', { path: at('ext') }); if (x.error) throw new Error(x.error.message);
    for (let i = 0; i < 100 && !/browser connected/.test(log); i++) await sleep(100);
    if (!/browser connected/.test(log)) throw new Error('the extension did not connect\n' + log);
  } catch (e) { await stop(); throw e; }

  // a relay is what one Antigravity app chat uses: its own chat, its own tab group
  const chat = async () => {
    const p = run(process.execPath, [path.join(ROOT, 'server', 'server.js')]), w = {}, asked = []; let id = 0;
    const tx = (m) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
    lines(p.stdout, '\n', (m) => {
      if (m.method === 'elicitation/create') { asked.push(m.params.message); tx({ id: m.id, result: { action: 'accept', content: { decision: answer(m.params.message) } } }); } else if (w[m.id]) { w[m.id](m); delete w[m.id]; }
    });
    const rpc = (method, params) => new Promise((r) => { w[++id] = r; tx({ id, method, params }); });
    await rpc('initialize', { capabilities: { elicitation: {} }, clientInfo: { name: 'bench', version: P.version } });
    const call = async (name, args = {}) => { const t = Date.now(), { result: r, error } = await rpc('tools/call', { name, arguments: args }); return { ms: Date.now() - t, error: !!error || !!r.isError, text: error ? error.message : r.content.map((c) => c.text || '').join('\n') }; };
    return { call, asked };
  };
  // runs code in the extension's worker, e.g. sw('JSON.stringify(sessions)')
  let sid; const sw = async (expression) => {
    if (!sid) { const t = (await cdp('Target.getTargets')).result.targetInfos.find((x) => x.type === 'service_worker' && /background\.js/.test(x.url)); sid = (await cdp('Target.attachToTarget', { targetId: t.targetId, flatten: true })).result.sessionId; }
    const { result: r } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sid);
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception || {}).description || r.exceptionDetails.text);
    return r.result.value;
  };
  return { ...await chat(), chat, sw, cdp, env, stop, at, log: () => log };
}
module.exports = { start };

if (require.main === module) (async () => {
  const browser = process.argv[3] || 'brave', h = await start({ browser }), js = h.at('autotest.js'), agy = h.at('agy.js');
  fs.writeFileSync(js, fs.readFileSync(path.join(ROOT, 'installer', 'autotest.js'), 'utf8').replace('{{VERSION}}', P.version));
  fs.writeFileSync(agy, "console.log('1.0')");
  const p = spawn(process.execPath, [js], { stdio: 'inherit', env: { ...h.env, GB_CHECK_SERVER: path.join(ROOT, 'server'), GB_DESKTOP: h.at('data'), GB_CHECK_QUIET: '1', GB_AGY: agy, GB_CHECK_REPS: process.argv[2] || '1', GB_CHECK_PARTS: browser, GB_CHECK_ANSWERS: '|n' } });
  const code = await new Promise((r) => p.on('close', r)); await h.stop(); process.exit(code);
})().catch((e) => { console.error(e.message); process.exit(1); });
