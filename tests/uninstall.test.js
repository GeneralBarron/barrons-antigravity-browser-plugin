// Runs the real uninstaller script against a throwaway profile: a made-up user folder, Start menu, agy and product name.
// Nothing on this computer is touched. Windows only.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check } = require('./lib');

module.exports = async function () {
  if (process.platform !== 'win32') return console.log('  - skipped (Windows only)');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'abp-uninst-'));
  const p = (...x) => path.join(tmp, ...x);
  const put = (f, text = 'x') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
  const F = 'AbpUninstallTest', N = 'Abp Uninstall Test';
  try {
    put(p('local', F, 'config.json'), JSON.stringify({ conversations: { 'aaa-1': 1 } }));
    put(p('local', F, 'extension', 'manifest.json')); put(p('local', F, 'server', 'host.js'));
    put(p('local', 'SomethingElse', 'keep.txt'));
    const agy = (...x) => p('home', '.gemini', 'antigravity-cli', ...x), conf = (...x) => p('home', '.gemini', 'config', ...x);
    for (const id of ['aaa-1', 'bbb-2']) { put(agy('conversations', `${id}.db`)); put(agy('conversations', `${id}.db-wal`)); put(agy('brain', id, 'x.png')); }
    put(conf('plugins', F, 'plugin.json')); put(conf('plugins', 'other', 'plugin.json'));
    put(conf('rules', 'abp-memory.md')); put(conf('rules', 'mine.md')); put(conf('skills', 'abp-x', 'SKILL.md')); put(conf('skills', 'mine', 'SKILL.md'));
    put(p('startup', `${N}.lnk`)); put(p('programs', N, 'Start.lnk')); put(p('programs', 'Other.lnk'));
    put(p('bin', 'agy.cmd'), `@echo %*>>"${p('agy.log')}"\r\n`);
    let s = fs.readFileSync(path.join(__dirname, '..', 'installer', 'uninstall.cmd'), 'utf8').replace(/\r\n/g, '\n');
    s = s.slice(s.indexOf('#PS-START##')).replace(/\{\{NAME\}\}/g, N).replace(/\{\{FOLDER\}\}/g, F)
      .replace("[Environment]::GetFolderPath('Startup')", `'${p('startup')}'`).replace("[Environment]::GetFolderPath('Programs')", `'${p('programs')}'`)
      .replace('Clear-Host', '').replace(/\(Read-Host "\$q \[(.)\/(.)\]"\)/g, "(NextAnswer)");
    if (/GetFolderPath|Read-Host/.test(s)) throw new Error('the script changed: this test would touch the real computer');
    const run = (answers) => {
      const file = put(p('u.ps1'), `$script:ans = @(${answers.map((a) => `'${a}'`).join(',')}); $script:i = 0\nfunction NextAnswer { $script:ans[$script:i++] }\n` + s);
      const sys = process.env.SystemRoot || 'C:\\Windows';
      return spawnSync(path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file], { encoding: 'utf8', timeout: 60000,
        env: { SystemRoot: sys, TEMP: tmp, TMP: tmp, PATHEXT: '.COM;.EXE;.BAT;.CMD', PATH: `${p('bin')};${path.join(sys, 'System32')}`, USERPROFILE: p('home'), LOCALAPPDATA: p('local'), APPDATA: p('roaming'), ProgramFiles: p('pf'), GB_SELF: p('u.cmd') } });
    };
    const has = (f) => fs.existsSync(f);
    run(['n']);
    check('answering No changes nothing', has(p('local', F, 'config.json')) && !has(p('agy.log')));
    const r = run(['y', 'n', 'n', 'n']);   // continue; keep agy, saved memory and chats
    const all = `${r.stdout}\n${r.stderr}`;
    check('removes its files, shortcuts and Antigravity plugin', !has(p('local', F)) && !has(p('startup', `${N}.lnk`)) && !has(p('programs', N)) && !has(conf('plugins', F)), all);
    check('...and the auto-browser connection', /mcp remove auto-browser/.test(has(p('agy.log')) ? fs.readFileSync(p('agy.log'), 'utf8') : ''), all);
    check('...keeps memory, skills and chats unless asked', has(conf('rules', 'abp-memory.md')) && has(conf('skills', 'abp-x')) && has(agy('conversations', 'aaa-1.db')));
    put(p('local', F, 'config.json'), JSON.stringify({ conversations: { 'aaa-1': 1 } }));
    const r2 = run(['y', 'n', 'y', 'y']);
    check('when asked, deletes saved memory and skills', !has(conf('rules', 'abp-memory.md')) && !has(conf('skills', 'abp-x')), `${r2.stdout}\n${r2.stderr}`);
    check('...and the sidebar chats', !has(agy('conversations', 'aaa-1.db')) && !has(agy('conversations', 'aaa-1.db-wal')) && !has(agy('brain', 'aaa-1')));
    check('...but nothing that isn\'t its own', has(conf('rules', 'mine.md')) && has(conf('skills', 'mine')) && has(conf('plugins', 'other')) && has(agy('conversations', 'bbb-2.db')) && has(agy('brain', 'bbb-2')) && has(p('programs', 'Other.lnk')) && has(p('local', 'SomethingElse', 'keep.txt')));
  } catch (e) { check('uninstaller test ran without crashing', false, e.stack); }
  finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
};
