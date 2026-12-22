// The product name and version live only in product.json (copied by installer/sync.py).
// This fails if they are typed anywhere else, and if the copies are out of date.
const fs = require('fs');
const path = require('path');
const { check } = require('./lib');

module.exports = async function productTests() {
  const ROOT = path.join(__dirname, '..');
  const P = JSON.parse(fs.readFileSync(path.join(ROOT, 'product.json'), 'utf8'));
  const generated = new Set(['product.json', 'extension/product.js', 'extension/manifest.json', 'server/product.json', 'server/package.json', 'server/package-lock.json']);
  const files = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!['node_modules', '.git', 'dist', 'tests'].includes(e.name)) walk(rel); }
      else if (/\.(js|html|css|ps1|py|cmd|json)$/.test(e.name) && !generated.has(rel)) files.push(rel);
    }
  };
  walk('');
  const name = P.name, plain = name.replace(/'/g, '');
  const offenders = files.filter((f) => { const t = fs.readFileSync(path.join(ROOT, f), 'utf8'); return t.includes(name) || t.includes(plain); });
  check('the product name is not typed anywhere but product.json', !offenders.length, offenders);
  const fOff = files.filter((f) => fs.readFileSync(path.join(ROOT, f), 'utf8').includes(P.folder));
  check('the install folder name is not typed anywhere but product.json', !fOff.length, fOff);
  const ver = new RegExp(`['"]${P.version.replace(/\./g, '\\.')}['"]`);
  const vOff = files.filter((f) => ver.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  check('the version is not typed anywhere but product.json', !vOff.length, vOff);
  const man = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
  check('manifest is in sync (run installer/sync.py)', man.name === name && man.version === P.version && man.author === (P.email ? `${P.author} (${P.email})` : P.author));
  check('helper copy is in sync', JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'product.json'), 'utf8')).version === P.version);
  const box = {}; new Function('self', fs.readFileSync(path.join(ROOT, 'extension', 'product.js'), 'utf8'))(box);
  check('extension copy is in sync', JSON.stringify(box.PRODUCT) === JSON.stringify(P));
  // Setup fills the steps page; build.py must not rewrite the placeholders Setup looks for.
  const built = fs.readFileSync(path.join(ROOT, 'installer', 'installer.ps1'), 'utf8')
    .replace(/\{\{NAME\}\}/g, name).replace(/\{\{VERSION\}\}/g, P.version).replace(/\{\{FOLDER\}\}/g, P.folder);
  const page = fs.readFileSync(path.join(ROOT, 'installer', 'setup-help.html'), 'utf8') +
    fs.readFileSync(path.join(ROOT, 'installer', 'agy-plugin', 'plugin.json'), 'utf8');
  const holes = [...new Set(page.match(/\[\[[A-Z]+\]\]|\{\{[A-Z]+\}\}/g) || [])];
  const missed = holes.filter((h) => !built.includes(`'${h}'`));
  check('every placeholder on the setup steps page and Antigravity plugin is filled in by the built setup', holes.length > 0 && !missed.length, missed);
  const { RULE } = require('../installer/rule');
  check('the Antigravity rule is in sync with the tools (run installer/sync.py)', fs.readFileSync(path.join(ROOT, 'installer', 'agy-plugin', 'rules', 'AGENTS.md'), 'utf8').replace(/\r\n/g, '\n') === RULE);
  const cn = require('../server/connectors');
  const few = cn.connectorNotes({ gmail: { draftOnly: true } }, ['news.example.com']);
  check('site know-how is sent only for sites in the group, the rest when opened', !few.some((l) => /calendar\/u\/0\/r\/search/.test(l)) && few.some((l) => /comes with the page/.test(l)));
  check('...but Gmail draft-only always goes along', few.some((l) => /DRAFT-ONLY IS ON/.test(l)));
  const tip = cn.tipsFor({}, 'https://acme.atlassian.net/browse/ABC-1');
  check('opening a known site brings its know-how', tip && tip.id === 'jira' && tip.lines.length > 0, tip);
  const relay = fs.readFileSync(path.join(ROOT, 'server', 'tools.js'), 'utf8');
  check('Gemini gets the new tools', ['press_keys', 'fill_form', 'ask_user', 'save_skill', 'use_skill', 'find_skills'].every((t) => relay.includes(`name: '${t}'`)));
};
