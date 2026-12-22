// One store for memory, skills and company workflows, kept in Antigravity's own files so the Antigravity app,
// the CLI and the browser sidebar all see the same thing (no second copy to keep in sync):
//   memory           -> ~/.gemini/config/rules/<prefix>-memory.md     (a global "always on" rule)
//   skills           -> ~/.gemini/config/skills/<prefix>-<site>-<task>/SKILL.md
//   company workflows -> ~/.gemini/config/skills/<prefix>-workflow-<name>/SKILL.md (+ references/source.md)
// Antigravity loads rules every turn and skills on demand (by description). Bookkeeping that Antigravity doesn't
// need (use counts, expiry, pins, source URLs) stays in the helper's data folder.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PREFIX = 'abp';
const DAY = 864e5;
const geminiHome = () => process.env.GB_GEMINI_HOME || path.join(process.env.USERPROFILE || process.env.HOME || os.homedir(), '.gemini');
const rulesDir = () => path.join(geminiHome(), 'config', 'rules');
const skillsDir = () => path.join(geminiHome(), 'config', 'skills');
const memoryFile = () => path.join(rulesDir(), `${PREFIX}-memory.md`);

const slug = (s, n = 40) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, n).replace(/-+$/, '') || 'x';
const yamlStr = (s) => JSON.stringify(String(s || '').replace(/\s+/g, ' ').trim()); // JSON strings are valid YAML
const siteOf = (x) => String(x || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
const normTitle = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
function writeFileSafe(p, text) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); }
function readJson(p, dflt) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return dflt; } }

function createStore(dataDir, appName, log = () => {}) {
  const SKILLS_META = path.join(dataDir, 'skills.json');
  const WORKFLOWS_META = path.join(dataDir, 'workflows.json');

  // ---------- memory: a rule file the user can also edit in Antigravity ----------
  const memId = (text) => 'm' + crypto.createHash('sha1').update(text.toLowerCase()).digest('hex').slice(0, 10);
  function readMemory() {
    let t = '';
    try { t = fs.readFileSync(memoryFile(), 'utf8'); } catch { return []; }
    const body = t.replace(/^---[\s\S]*?\n---\s*\n/, '');
    const items = [];
    for (const line of body.split('\n')) {
      const m = line.match(ITEM);
      if (m) items.push({ id: memId(m[2]), text: m[2], site: m[1] || undefined });
    }
    return items;
  }
  const ITEM = /^\s*[-*]\s+(?:\[([^\]]+)\]\s+)?(.+?)\s*$/;
  const memLine = (m) => `- ${m.site ? `[${m.site}] ` : ''}${m.text.replace(/\s*\n\s*/g, ' ')}`;
  // Changes only the lines concerned: the user may have added their own headings or notes to this file in Antigravity.
  function editMemory(fn) {
    let t = '';
    try { t = fs.readFileSync(memoryFile(), 'utf8').replace(/\r\n/g, '\n'); } catch {}
    if (!t.trim()) t = [
      '---', 'trigger: always_on',
      `description: ${yamlStr(`Facts the user asked Gemini to remember (${appName}). Applies to every chat, in the Antigravity app and the browser sidebar.`)}`,
      '---', '', '# What you remember about the user', '',
      'Use these facts when they help. Edit or remove a line to change what Gemini remembers.', '', ''].join('\n');
    const head = (t.match(/^---[\s\S]*?\n---[ \t]*\n/) || [''])[0];
    const lines = t.slice(head.length).replace(/\n+$/, '').split('\n');
    writeFileSafe(memoryFile(), head + fn(lines).join('\n') + '\n');
  }
  const lineId = (l) => { const m = l.match(ITEM); return m ? memId(m[2]) : null; };
  function addMemory(text, site) {
    text = String(text || '').trim().replace(/\s*\n\s*/g, ' ').slice(0, 500);
    if (!text) throw new Error('Nothing to remember.');
    const dup = readMemory().find((m) => m.text.toLowerCase() === text.toLowerCase());
    if (dup) return { item: dup, duplicate: true };
    const item = { id: memId(text), text, site: site ? siteOf(site) : undefined };
    editMemory((lines) => {
      let over = lines.filter((l) => lineId(l)).length - 199;   // at most 200: the oldest go
      const kept = lines.filter((l) => !(over > 0 && lineId(l) && over--));
      const last = kept[kept.length - 1];
      return [...kept, ...(last && !lineId(last) ? [''] : []), memLine(item)];
    });
    return { item };
  }
  function updateMemory(id, text) {
    const it = readMemory().find((x) => x.id === id);
    text = String(text || '').trim().replace(/\s*\n\s*/g, ' ').slice(0, 500);
    if (it && text) editMemory((lines) => lines.map((l) => (lineId(l) === id ? memLine({ ...it, text }) : l)));
    return readMemory();
  }
  function deleteMemory(id) {
    if (readMemory().some((x) => x.id === id)) editMemory((lines) => lines.filter((l) => lineId(l) !== id));
    return readMemory();
  }

  // ---------- skills: Antigravity skill folders + bookkeeping (uses, expiry, pins) ----------
  let skills = readJson(SKILLS_META, []);
  const saveMeta = () => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(SKILLS_META, JSON.stringify(skills, null, 2)); };
  const skillPath = (k) => path.join(skillsDir(), k.dir, 'SKILL.md');
  function writeSkillFile(k, steps) {
    writeFileSafe(skillPath(k), [
      '---', `name: ${k.dir}`,
      `description: ${yamlStr(`How to ${k.title} on ${k.site} in the user's browser (saved route: pages, API calls, fields). Use for this task on ${k.site}.`)}`,
      '---', '', `# ${k.title} (${k.site})`, '', steps.trim(), '',
      `When you follow this, also call the auto-browser tool use_skill with id "${k.id}" so it isn't deleted as unused.`, ''].join('\n'));
  }
  function readSteps(k) {
    try {
      const t = fs.readFileSync(skillPath(k), 'utf8').replace(/^---[\s\S]*?\n---\s*\n/, '');
      return t.replace(/^#.*\n+/, '').replace(/\n*When you follow this,[\s\S]*$/, '').trim();
    } catch { return null; }
  }
  function removeSkillDir(k) { try { fs.rmSync(path.join(skillsDir(), k.dir), { recursive: true, force: true }); } catch {} }
  function skillScore(k, now = Date.now()) {
    const days = (now - (k.lastUsed || k.created || now)) / DAY;
    return (k.uses || 1) * Math.pow(0.5, days / 30) + (k.pinned ? 1000 : 0);
  }
  // trial skills never reused expire after 30 days; learned ones after 120 unused days; at most 100 kept.
  // A skill whose folder the user deleted (e.g. in Antigravity) is dropped too.
  function pruneSkills(now = Date.now()) {
    const keep = [], drop = [];
    for (const k of skills) {
      const alive = k.dir && fs.existsSync(skillPath(k));
      const fresh = k.pinned || (k.state === 'learned' ? now - k.lastUsed < 120 * DAY : now - k.lastUsed < 30 * DAY);
      (alive && fresh ? keep : drop).push(k);
    }
    keep.sort((a, b) => skillScore(b, now) - skillScore(a, now));
    drop.push(...keep.splice(100));
    if (drop.length) { drop.forEach(removeSkillDir); skills = keep; saveMeta(); }
  }
  function saveSkill(args) {
    const site = siteOf(args.site), title = String(args.title || '').trim().slice(0, 120), steps = String(args.steps || '').trim().slice(0, 6000);
    if (!site || !title || !steps) throw new Error('save_skill needs site, title and steps.');
    const now = Date.now();
    let k = (args.id && skills.find((x) => x.id === args.id)) || skills.find((x) => x.site === site && normTitle(x.title) === normTitle(title));
    if (k) { Object.assign(k, { site, title, updated: now }); writeSkillFile(k, steps); saveMeta(); return { id: k.id, updated: true }; }
    k = { id: 'k' + now.toString(36) + crypto.randomBytes(2).toString('hex'), dir: `${PREFIX}-${slug(site, 24)}-${slug(title, 30)}`,
          site, title, uses: 1, state: 'trial', created: now, lastUsed: now, pinned: false };
    while (skills.some((x) => x.dir === k.dir)) k.dir += '-2';
    writeSkillFile(k, steps);
    skills.push(k); saveMeta(); pruneSkills(now);
    return { id: k.id, saved: true };
  }
  function useSkill(id) {
    const k = skills.find((x) => x.id === id);
    if (!k) throw new Error('No skill with that id.');
    k.uses = (k.uses || 1) + 1; k.lastUsed = Date.now();
    if (k.uses >= 2) k.state = 'learned';
    saveMeta();
    return { id: k.id, uses: k.uses, state: k.state };
  }
  const withSteps = (k) => ({ ...k, steps: readSteps(k) || '' });
  function listSkills() { pruneSkills(); return skills.map(withSteps); }
  function findSkills(query) {
    const words = normTitle(query).split(' ').filter(Boolean);
    return listSkills().filter((k) => words.every((w) => normTitle(k.site + ' ' + k.title + ' ' + k.steps).includes(w)))
      .sort((a, b) => skillScore(b) - skillScore(a)).slice(0, 10)
      .map(({ id, site, title, steps, state }, i) => (i < 3 ? { id, site, title, state, steps } : { id, site, title, state }));   // steps for the best three; search again with the title for the rest
  }
  function setSkillPinned(id, pinned) { const k = skills.find((x) => x.id === id); if (k) { k.pinned = !!pinned; saveMeta(); } return listSkills(); }
  function deleteSkill(id) { const k = skills.find((x) => x.id === id); if (k) { removeSkillDir(k); skills = skills.filter((x) => x !== k); saveMeta(); } return listSkills(); }

  // ---------- company workflows: documents the user points to, saved as always-available skills ----------
  let workflows = readJson(WORKFLOWS_META, []);
  const saveWf = () => { fs.mkdirSync(dataDir, { recursive: true }); fs.writeFileSync(WORKFLOWS_META, JSON.stringify(workflows, null, 2)); };
  function saveWorkflow({ url, title, text, when, id }) {
    text = String(text || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
    if (text.length < 40) throw new Error("Couldn't read any text from that page. Make sure it opens in your browser (signed in), then try again.");
    title = String(title || '').replace(/\s*[-|–]\s*(Google (Docs|Slides|Sheets)|Confluence).*$/i, '').trim().slice(0, 100) || url;
    const now = Date.now();
    let w = (id && workflows.find((x) => x.id === id)) || workflows.find((x) => x.url === url);
    if (!w) {
      w = { id: 'w' + now.toString(36) + crypto.randomBytes(2).toString('hex'), dir: `${PREFIX}-workflow-${slug(title, 40)}`, created: now };
      while (workflows.some((x) => x.dir === w.dir)) w.dir += '-2';
      workflows.push(w);
    }
    Object.assign(w, { url, title, when: String(when || w.when || '').trim().slice(0, 300), updated: now, chars: text.length });
    const dir = path.join(skillsDir(), w.dir);
    const desc = `Company workflow: ${title}.` + (w.when ? ` Use when ${w.when.replace(/^when\s+/i, '')}` : ' Use when a task touches this process.') +
      ' Follow it over general knowledge.';
    writeFileSafe(path.join(dir, 'references', 'source.md'), `# ${title}\n\nSource: ${url}\nSaved: ${new Date(now).toISOString().slice(0, 10)}\n\n${text.slice(0, 200000)}\n`);
    writeFileSafe(path.join(dir, 'SKILL.md'), [
      '---', `name: ${w.dir}`, `description: ${yamlStr(desc)}`, '---', '',
      `# Company workflow: ${title}`, '',
      `The user's company documented this process at ${url}. Read references/source.md (the full document, saved ${new Date(now).toISOString().slice(0, 10)}) ` +
      'and follow it. It overrides general knowledge or habits. If the document seems out of date, say so and suggest the user refreshes it.', '',
      '## Start of the document', '', text.slice(0, 4000), ''].join('\n'));
    saveWf();
    return { ...w };
  }
  function listWorkflows() {
    const before = workflows.length;
    workflows = workflows.filter((w) => fs.existsSync(path.join(skillsDir(), w.dir, 'SKILL.md')));
    if (workflows.length !== before) saveWf();
    return workflows.map((w) => ({ ...w }));
  }
  function workflowText(id) {
    const w = workflows.find((x) => x.id === id);
    if (!w) return null;
    try { return fs.readFileSync(path.join(skillsDir(), w.dir, 'references', 'source.md'), 'utf8'); } catch { return null; }
  }
  function deleteWorkflow(id) {
    const w = workflows.find((x) => x.id === id);
    if (w) { try { fs.rmSync(path.join(skillsDir(), w.dir), { recursive: true, force: true }); } catch {} workflows = workflows.filter((x) => x !== w); saveWf(); }
    return listWorkflows();
  }

  // ---------- company sites: the user's main work URLs (pasted, or from a bookmarks folder) ----------
  // Written as a rule so every chat knows "Jira = https://acme.atlassian.net" without searching. Short lists are
  // always loaded; long bookmark lists are loaded only when Gemini needs to find a site (saves tokens).
  const sitesFile = () => path.join(rulesDir(), `${PREFIX}-sites.md`);
  function writeSites(sites) {
    const list = (sites || []).filter((x) => x && x.url).slice(0, 300);
    if (!list.length) { try { fs.rmSync(sitesFile(), { force: true }); } catch {} return; }
    const long = list.length > 30;
    writeFileSafe(sitesFile(), [
      '---', `trigger: ${long ? 'model_decision' : 'always_on'}`,
      `description: ${yamlStr("The user's main work websites and their addresses (Jira, Confluence, NetSuite, etc.). Use to find the right site or URL.")}`,
      '---', '', "# The user's work sites", '',
      'Use these addresses instead of searching for the site. Open them in the user\'s browser with the auto-browser tools.', '',
      ...list.map((x) => `- ${x.name ? `${x.name.replace(/\s+/g, ' ').slice(0, 80)}: ` : ''}${x.url}${x.folder ? ` (${x.folder})` : ''}`), ''].join('\n'));
  }

  // ---------- one-time move from the plugin's own files (versions before 5.4) ----------
  function migrate() {
    const oldMem = path.join(dataDir, 'memory.json');
    if (fs.existsSync(oldMem)) {
      let n = 0;
      for (const m of readJson(oldMem, [])) { try { if (!addMemory(m.text, m.site).duplicate) n++; } catch {} }
      fs.renameSync(oldMem, oldMem + '.moved');
      log(`moved ${n} memory item(s) to ${memoryFile()}`);
    }
    let moved = 0;
    for (const k of skills) {
      if (k.dir && !k.steps) continue;
      if (!k.dir) {
        k.dir = `${PREFIX}-${slug(k.site, 24)}-${slug(k.title, 30)}`;
        while (skills.some((x) => x !== k && x.dir === k.dir)) k.dir += '-2';
      }
      if (k.steps) { writeSkillFile(k, k.steps); delete k.steps; moved++; }
    }
    if (moved) { saveMeta(); log(`moved ${moved} skill(s) to ${skillsDir()}`); }
  }

  return {
    memoryFile, skillsDir, readMemory, addMemory, updateMemory, deleteMemory,
    saveSkill, useSkill, listSkills, findSkills, setSkillPinned, deleteSkill, pruneSkills,
    saveWorkflow, listWorkflows, workflowText, deleteWorkflow, writeSites, sitesFile, migrate,
  };
}

module.exports = { createStore, PREFIX, siteOf };
