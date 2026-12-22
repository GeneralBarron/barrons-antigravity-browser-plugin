// The one-time move of memory and skills from the plugin's own files into Antigravity's rules and skills.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { check } = require('./lib');

module.exports = async function storeTests() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-store-'));
  const data = path.join(tmp, 'data'), gem = path.join(tmp, '.gemini');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, 'memory.json'), JSON.stringify([{ id: 'm1', text: 'My Jira user is jsmith', site: 'acme.atlassian.net' }, { id: 'm2', text: 'Prefers short answers' }]));
  fs.writeFileSync(path.join(data, 'skills.json'), JSON.stringify([{ id: 'k1', site: 'netsuite.com', title: 'Find timesheet', steps: 'Open /app/time', uses: 3, state: 'learned', created: Date.now(), lastUsed: Date.now(), pinned: false }]));
  process.env.GB_GEMINI_HOME = gem;
  delete require.cache[require.resolve('../server/store')];
  const { createStore } = require('../server/store');
  const st = createStore(data, 'Test App');
  st.migrate();
  const mem = fs.readFileSync(path.join(gem, 'config', 'rules', 'abp-memory.md'), 'utf8');
  check('old memory moves into an Antigravity rule', /- \[acme\.atlassian\.net\] My Jira user is jsmith/.test(mem) && /- Prefers short answers/.test(mem));
  check('...and the old file is set aside', !fs.existsSync(path.join(data, 'memory.json')) && fs.existsSync(path.join(data, 'memory.json.moved')));
  const memFile = path.join(gem, 'config', 'rules', 'abp-memory.md');
  fs.writeFileSync(memFile, mem + '\n## My notes\nKeep this line\n');
  const added = st.addMemory('Works in Prague').item;
  st.updateMemory(added.id, 'Works in Brno'); st.deleteMemory(st.readMemory().find((m) => /short answers/.test(m.text)).id);
  const mem2 = fs.readFileSync(memFile, 'utf8');
  check('changing memory keeps notes the user wrote in that file', /## My notes\nKeep this line/.test(mem2) && /- Works in Brno/.test(mem2) && !/Prague|short answers/.test(mem2), mem2);
  st.addMemory('Prefers short answers'); st.deleteMemory(st.readMemory().find((m) => /Brno/.test(m.text)).id);
  const sk = st.listSkills();
  check('old skills move into Antigravity skill folders', sk.length === 1 && /Open \/app\/time/.test(sk[0].steps) && fs.existsSync(path.join(gem, 'config', 'skills', sk[0].dir, 'SKILL.md')));
  check('...keeping their use counts', sk[0].uses === 3 && sk[0].state === 'learned');
  st.migrate();
  check('moving twice changes nothing', st.readMemory().length === 2 && st.listSkills().length === 1);
  fs.rmSync(path.join(gem, 'config', 'skills', sk[0].dir), { recursive: true });
  check('a skill deleted in Antigravity disappears from the list too', st.listSkills().length === 0);
  delete process.env.GB_GEMINI_HOME;
};
