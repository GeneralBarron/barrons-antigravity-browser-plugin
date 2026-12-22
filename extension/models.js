// Model menus shared by the sidebar and Settings. In Antigravity the effort level is part of the model id
// ("gemini-helium-high" = Gemini Helium at High effort), so the user picks a model, then one of the effort levels
// that model offers, and we send only that one model id (never a separate --effort that could disagree).
const EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const EFFORT_LABEL = { minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', '': 'Standard' };
function splitModel(id, name) {
  const m = String(id || '').match(/^(.*)-(minimal|low|medium|high|xhigh|max)$/);
  const base = m ? m[1] : String(id || ''), level = m ? m[2] : '';
  const label = name ? String(name).replace(/\s*\((minimal|low|medium|high|xhigh|extra high|max)\)\s*$/i, '') : base;
  return { base, level, label };
}
function groupModels(list, names) {
  const groups = new Map();
  for (const id of list || []) {
    const p = splitModel(id, (names || {})[id]);
    if (!groups.has(p.base)) groups.set(p.base, { base: p.base, label: p.label, levels: {} });
    groups.get(p.base).levels[p.level] = id;
  }
  return [...groups.values()];
}
const modelEsc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const CHOICE_LABEL = "Antigravity's choice";
const CHOICE_TITLE = "Antigravity's choice: no model is sent - Antigravity picks one for you (it doesn't say which). Your organization's admin decides which models are allowed.";
// "Gemini Helium · Medium" for a model id, or "Antigravity's choice" for ''.
function modelLabel(id, names) {
  if (!id || id === 'default') return CHOICE_LABEL;
  const p = splitModel(id, (names || {})[id]);
  return p.level ? `${p.label} · ${EFFORT_LABEL[p.level]}` : p.label;
}
// Fills both menus; returns a function that gives the chosen model id ('' = Antigravity's choice).
function modelMenus(modelSel, effortSel, list, names, selectedId) {
  let groups = groupModels(list, names);
  const want = splitModel(selectedId);
  if (selectedId && !groups.some((g) => g.base === want.base)) groups.push({ base: want.base, label: want.base, levels: { [want.level]: selectedId } });
  modelSel.title = CHOICE_TITLE;
  modelSel.innerHTML = `<option value="" title="${modelEsc(CHOICE_TITLE)}">${CHOICE_LABEL}</option>` +
    groups.map((g) => `<option value="${modelEsc(g.base)}">${modelEsc(g.label)}</option>`).join('');
  modelSel.value = selectedId ? want.base : '';
  const fillEffort = (level) => {
    const g = groups.find((x) => x.base === modelSel.value);
    const levels = g ? [...EFFORT_LEVELS, ''].filter((l) => l in g.levels) : [];
    effortSel.innerHTML = levels.map((l) => `<option value="${l}">${EFFORT_LABEL[l]}</option>`).join('');
    const pick = levels.includes(level) ? level : levels.includes(effortSel.dataset.last) ? effortSel.dataset.last
      : levels.includes('medium') ? 'medium' : levels[0];
    if (pick != null) effortSel.value = pick;
    const box = effortSel.closest('label') || effortSel;
    box.style.display = levels.length > 1 ? '' : 'none';   // fixed-effort models and Antigravity's choice: no Effort menu
    box.title = 'How hard the model thinks. Higher = better on tricky tasks, but slower and uses more of your weekly limit.';
  };
  fillEffort(want.level);
  modelSel.onchange = () => { fillEffort(); modelSel.dispatchEvent(new CustomEvent('modelchange')); };
  effortSel.onchange = () => { effortSel.dataset.last = effortSel.value; modelSel.dispatchEvent(new CustomEvent('modelchange')); };
  return () => {
    const g = groups.find((x) => x.base === modelSel.value);
    return g ? (g.levels[effortSel.value] ?? Object.values(g.levels)[0]) : '';
  };
}
