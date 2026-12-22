// Smoke test after installing an update, on the real machine: real helper, real agy, real Brave/Chrome.
// Run: node tests/smoke.js   (after the Setup .cmd). Uses a little of the weekly Gemini limit (~2 small tasks).
// Checks: the helper is the new version, each open browser reloaded the extension to it, and one read-only task
// works in each browser through the Antigravity-app path (start_task -> new red group -> read example.com).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const PRODUCT = require('../product.json');

const DATA = path.join(process.env.LOCALAPPDATA || '', PRODUCT.folder);
const LOG = path.join(DATA, 'host.log');
const AGY = path.join(process.env.LOCALAPPDATA || '', 'agy', 'bin', 'agy.exe');
let failed = 0;
const check = (name, ok, info) => { console.log(`  ${ok ? '✓' : '✗'} ${name}${ok || info == null ? '' : '  -> ' + String(info).slice(0, 300)}`); if (!ok) failed++; };

function agyRun(prompt) {
  const settings = JSON.stringify({ permissions: { allow: ['mcp(auto-browser/*)'], deny: ['command(*)', 'write_file(*)', 'execute_url(*)'] } });
  const env = { ...process.env }; delete env.GB_SESSION;   // no sidebar session: like the Antigravity app
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(AGY, ['-p', prompt, '--output-format', 'json', '--settings', settings], { env, cwd: DATA, windowsHide: true });
    let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d));
    const kill = setTimeout(() => p.kill(), 240000);
    p.on('exit', () => {
      clearTimeout(kill);
      let j = null; try { j = JSON.parse(out.slice(out.indexOf('{'))); } catch {}
      resolve({ secs: Math.round((Date.now() - t0) / 1000), status: j && j.status, answer: j ? String(j.response || '') : out.slice(0, 400), tokens: j && j.usage && j.usage.total_tokens });
    });
  });
}

(async () => {
  console.log(`Smoke test ${PRODUCT.name} ${PRODUCT.version}`);
  // browsers reconnect a few seconds after the helper restarts: wait until each one seen shows the new version (30 s max)
  const ver = (t) => { const ls = t.trim().split('\n'); const i = ls.map((l, k) => (/host v[\d.]+ listening/.test(l) ? k : -1)).filter((k) => k >= 0).pop() ?? 0; return ls.slice(i).join('\n'); };
  for (let i = 0; i < 30; i++) {
    const t = ver(fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '');
    const seen = [...new Set([...t.matchAll(/browser connected: (\w+)/g)].map((m) => m[1]))];
    if (seen.length && seen.every((b) => t.includes(`browser connected: ${b} (extension ${PRODUCT.version})`)) && i >= 3) break;
    await new Promise((r) => setTimeout(r, 1000));
  }
  const log = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8') : '';
  const lines = log.trim().split('\n');
  const start = lines.map((l, i) => (/host v[\d.]+ listening/.test(l) ? i : -1)).filter((i) => i >= 0).pop() ?? 0;
  check(`helper running version ${PRODUCT.version}`, new RegExp(`host v${PRODUCT.version.replace(/\./g, '\\.')} listening`).test(lines[start] || ''), lines[start]);
  const since = lines.slice(start).join('\n');
  const browsers = [...new Set([...since.matchAll(/browser connected: (\w+)/g)].map((m) => m[1]))];
  for (const b of browsers) check(`${b} reloaded the extension to ${PRODUCT.version}`, since.includes(`browser connected: ${b} (extension ${PRODUCT.version})`));
  if (!browsers.length) check('a browser is connected', false, 'open Brave or Chrome');
  let outOfQuota = false;
  for (const b of browsers) {
    const n = fs.readFileSync(LOG, 'utf8').length;
    if (outOfQuota) { console.log(`  - ${b}: real task skipped (out of Antigravity quota)`); continue; }
    const r = await agyRun(`Use the auto-browser tools in ${b[0].toUpperCase() + b.slice(1)}: call start_task with title "Smoke test" and browser "${b}", open https://example.com and tell me the page title only. Read only.`);
    if (/quota reached|quota exceeded|resource.?exhausted/i.test(r.answer)) { outOfQuota = true; console.log(`  - ${b}: real task skipped (out of Antigravity quota: ${r.answer.split('\n')[0].slice(0, 120)})`); continue; }
    check(`${b}: a real task works (${r.secs}s, ${r.tokens || '?'} tokens)`, r.status === 'SUCCESS' && /Example Domain/i.test(r.answer), r.answer);
    const added = fs.readFileSync(LOG, 'utf8').slice(n);
    check(`${b}: the task ran in a new group in ${b}`, new RegExp(`started from outside the sidebar .* in ${b}`).test(added), added.trim().split('\n').slice(-3).join(' | '));
    const errs = added.split('\n').filter((l) => /error|fatal|exception/i.test(l));
    check(`${b}: no errors in host.log`, !errs.length, errs.join(' | '));
  }
  console.log(failed ? `${failed} failed` : outOfQuota ? 'All passed (real tasks skipped: out of quota)' : 'All passed');
  process.exit(failed ? 1 : 0);
})();
