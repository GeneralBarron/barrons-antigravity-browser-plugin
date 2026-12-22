// Tests for extension/background.js in a simulated browser (hand-made imitation of the
// Chrome/Brave extension APIs with fake tabs). Covers: chats owned by tab groups (several groups,
// tabs moved in/out, group closed), working in the background, site rules, approvals incl.
// "you said it", draft-only, Slack Enter, site_api reads and writes, question cards,
// press_keys, fill_form, "what changed" reports, history, icon toggle.
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const { check, sleep } = require('./lib');

module.exports = async function extensionTests() {
  const ev=()=>{const l=[];return{addListener:f=>l.push(f),removeListener:f=>{const i=l.indexOf(f);if(i>=0)l.splice(i,1)},fire:(...a)=>l.map(f=>f(...a))}};
  const tab=(id,title,url,extra={})=>({id,title,url,groupId:-1,windowId:9,index:id,status:'complete',active:false,...extra});
  let tabs=[tab(1,'Inbox','https://mail.google.com/mail/u/0/',{active:true}),tab(2,'Slack','https://app.slack.com/client/T1/C1'),
            tab(3,'Jira','https://acme.atlassian.net/browse/ABC-1'),tab(4,'News','https://news.example.com/'),tab(5,'Docs','https://docs.example.com/')];
  const cdpLog=[],panelMsgs=[],wsSent=[],badges={},panelOpts={},activated=[];
  let groups=new Set(),nextGroup=50,snapN=0;const groupTitles={};
  let local={settings:{approveRisky:true,autoApproveExplicit:true,inputMode:'real',siteRules:[],connectors:{gmail:{draftOnly:false}}}};
  let inspect={}, pageNow=null, onClick=null, onKey=null;   // pageNow: how the page is doing (null = done at once); onClick: what the next click sets off; onKey: what keys do
  const chrome={
   runtime:{onInstalled:ev(),onStartup:ev(),onMessage:ev(),onConnect:ev(),sendMessage:async(m)=>{panelMsgs.push(m)},getManifest:()=>({version:'5'}),getURL:(p)=>'chrome-extension://x/'+p},
   sidePanel:{setPanelBehavior:async()=>{},setOptions:async(o)=>{if(o.tabId!=null)panelOpts[o.tabId]=o},open:async(o)=>{panelMsgs.push({opened:o.tabId})},close:async(o)=>{panelMsgs.push({closed:o.tabId})}},
   action:{onClicked:ev(),setBadgeText:async(o)=>{if(o.tabId!=null)badges[o.tabId]=o.text},setBadgeBackgroundColor:async()=>{}},
   storage:{session:{get:async()=>({}),set:async()=>{}},local:{get:async(k)=>{const o={};[].concat(k).forEach(x=>o[x]=local[x]);return o},set:async(o)=>Object.assign(local,o)},onChanged:ev()},
   alarms:{create(){},onAlarm:ev()},windows:{getLastFocused:async()=>({id:9,focused:true}),update:async()=>{}},
   tabGroups:{update:async(id,o)=>{if(o.title)groupTitles[id]=o.title},onRemoved:ev(),get:async(id)=>{if(!groups.has(id))throw new Error('no group');return{id}}},
   debugger:{attach:async()=>{},detach:async()=>{},sendCommand:async(t,m,p={})=>{cdpLog.push(m.replace('Input.dispatch','')+':'+(p.type||'')+(p.text?'('+p.text+')':''));if(p.type==='mouseReleased'&&onClick){const f=onClick;onClick=null;f(t.tabId)}if(onKey&&(/^(keyDown|rawKeyDown)$/.test(p.type)||m==='Input.insertText'))onKey(p.key||p.text);if(m==='Page.handleJavaScriptDialog')cdpLog.push('answered:'+p.accept);if(m==='Page.captureScreenshot')return{data:'BG'};if(m==='Page.getNavigationHistory')return ctx.history;if(m==='Page.navigateToHistoryEntry')cdpLog.push('to '+p.entryId)},onDetach:ev(),onEvent:ev()},
   tabs:{onUpdated:ev(),onRemoved:ev(),onActivated:ev(),onCreated:ev(),
    group:async({tabIds,groupId})=>{const g=groupId??nextGroup++;groups.add(g);tabs.filter(t=>tabIds.includes(t.id)).forEach(t=>t.groupId=g);return g},ungroup:async(ids)=>{tabs.filter(t=>[].concat(ids).includes(t.id)).forEach(t=>t.groupId=-1)},
    query:async(q)=>tabs.filter(t=>(q.groupId==null||t.groupId===q.groupId)&&(!q.active||t.active)),
    get:async(id)=>{const t=tabs.find(t=>t.id===id);if(!t)throw new Error('no tab');return t},
    update:async(id,o)=>{if(o.active)activated.push(id);return Object.assign(tabs.find(t=>t.id===id),o)},
    create:async(o)=>{const t=tab(100+tabs.length,'New',o.url,{active:!!o.active});tabs.push(t);return t},
    remove:async(id)=>{tabs=tabs.filter(t=>t.id!==id)},goBack:async()=>{},
    captureVisibleTab:async()=>'data:image/jpeg;base64,FG'},
   scripting:{executeScript:async({func,args,target})=>{
     const n=func.name;
     if(n==='pagePlace')return ctx.places||[{frameId:0,result:{place:'',url:'https://top.example.com/'}}];
     if(n==='pageInspect')return[{result:(target.frameIds?ctx.inFrame[target.frameIds[0]]:inspect)[args[0]]}];
     if(n==='pageSignin')return[{result:ctx.signinHost||null}];
     if(n==='pageState'&&pageNow)return[{result:pageNow()}];
     if(n==='pageFetch'&&ctx.apiAnswer)return[{result:await ctx.apiAnswer(args)}];
     if(n==='pageFetch')return[{result:{status:args[1]==='GET'?200:201,body:{ok:1},url:args[0],method:args[1],sent:args[2]}}];
     if(n==='pageOutline'&&args[1]){snapN++;return[{result:{url:'u',lines:snapN%2?['Inbox','Draft']:['Inbox','Message sent','[9] button: OK'],dialog:snapN%2?[]:[2],focus:'',alert:''}}]}
     if(n==='pageOutline')return[{result:{title:'t',url:'u',truncated:false,outline:'# Timesheet\nAug 17 PROJ-346 3h\n[4] button: Save\nUnrelated line\nOther'}}];
     return[{result:{ok:n,args}}];
   }},
  };
  class WS{constructor(u){WS.url=u;WS.i=this;this.readyState=1;setTimeout(()=>this.onopen&&this.onopen())}send(d){const m=JSON.parse(d);wsSent.push(m);if(m.type==='tool_result')WS.res[m.id](m)}close(){}}
  WS.OPEN=1;WS.CONNECTING=0;WS.res={};
  const ctx={chrome,WebSocket:WS,setTimeout,clearTimeout,setInterval:()=>0,clearInterval(){},console,URL,crypto:{randomUUID:()=>'uuid-1'},navigator:{brave:{},userAgent:''}};
  ctx.self=ctx;
  ctx.importScripts=(f)=>vm.runInContext(fs.readFileSync(path.join(__dirname,'..','extension',f),'utf8'),ctx);
  vm.createContext(ctx);vm.runInContext(fs.readFileSync(path.join(__dirname,'..','extension','background.js'),'utf8'),ctx);
  const sidOf=(tabId)=>{const o=panelOpts[tabId];return o&&o.enabled!==false&&o.path?new URLSearchParams(o.path.split('?')[1]).get('s'):null};
  let id=0;const tool=(sid,cmd,args={},guard)=>new Promise(r=>{const i=++id;WS.res[i]=r;WS.i.onmessage({data:JSON.stringify({type:'tool',id:i,tabId:sid,cmd,args,guard})})});
  const msg=(sid,m)=>new Promise(r=>chrome.runtime.onMessage.fire({sid,...m},{},r));
  const shown=(kind)=>panelMsgs.filter(m=>m.ev&&m.ev.kind===kind&&!m.seen);
  const answer=(allow,forChat)=>new Promise(r=>{const t=setInterval(()=>{const a=shown('approval')[0];if(a){a.seen=true;clearInterval(t);chrome.runtime.onMessage.fire({type:'approval_reply',id:a.ev.id,allow,forChat},{},()=>{});r(a.ev)}},10)});
  const settle = () => sleep(30);
  const receipts = () => panelMsgs.filter((m) => m.ev && m.ev.kind === 'receipt');
  const moveTab = async (t, g) => { t.groupId = g; chrome.tabs.onUpdated.fire(t.id, { groupId: g }, t); await settle(); };
  await sleep(50);
  check('connects with its own browser id and name', /client=uuid-1&browser=brave/.test(WS.url), WS.url);

  console.log(' Tab groups own the chats');
  chrome.action.onClicked.fire(tabs[0]); await settle();
  const A = sidOf(1);
  check('clicking the icon puts the tab in a new red group', tabs[0].groupId === 50 && /^s/.test(A || ''), A);
  check('...and marks it with a badge', badges[1] === '●');
  chrome.action.onClicked.fire(tabs[3]); await settle();
  const B = sidOf(4);
  check('icon on a tab outside any group starts a second group and chat', tabs[3].groupId === 51 && B && B !== A);
  await moveTab(tabs[4], 50);
  check('a tab moved into a group joins that chat', sidOf(5) === A && badges[5] === '●');
  chrome.runtime.onConnect.fire({ name: 'panel:1', onDisconnect: { addListener() {} } });
  panelMsgs.length = 0; chrome.action.onClicked.fire(tabs[4]); await settle();
  check('icon on another tab of the group opens the same chat there', panelMsgs.some((m) => m.opened === 5) && sidOf(5) === A && !panelMsgs.some((m) => m.closed));
  panelMsgs.length = 0; chrome.action.onClicked.fire(tabs[0]); await settle();
  check('icon on the tab showing the sidebar closes it', panelMsgs.some((m) => m.closed === 1) && !panelMsgs.some((m) => m.opened));
  check('chat A cannot use chat B\'s tab', /not in this chat's tab group/.test((await tool(A, 'read_page', { tab_id: 4 })).error || ''));
  check('chat B can use its own tab', !(await tool(B, 'read_page', { tab_id: 4 })).error);
  await moveTab(tabs[4], -1);
  check('a tab moved out loses access', /not in this chat's/.test((await tool(A, 'read_page', { tab_id: 5 })).error || ''));
  check('...its badge and sidebar', badges[5] === '' && panelOpts[5].enabled === false);
  chrome.action.onClicked.fire(tabs[4]); await settle();
  check('icon on the moved-out tab starts a new group instead of doing nothing', tabs[4].groupId === 52 && sidOf(5) && sidOf(5) !== A);
  const C = sidOf(5);
  await msg(C, { type: 'prompt', text: 'hello' });
  tabs[4].groupId = -1; groups.delete(52); chrome.tabGroups.onRemoved.fire({ id: 52 }); await settle();
  check('closing a group ends its chat', /has ended/.test((await tool(C, 'read_page', {})).error || ''));
  check('...keeps it in history', (local.history || []).some((h) => h.events.some((e) => e.text === 'hello')));
  check('...and tells its sidebar', panelMsgs.some((m) => m.sid === C && m.type === 'ended'));

  console.log(' Working in the background');
  tabs[0].active = false; tabs[3].active = true; activated.length = 0;
  inspect.click = { x: 10, y: 20, label: 'Open', category: null, details: null };
  const clicked = await tool(A, 'click', { ref: 3, tab_id: 1 });
  check('clicks a background tab without switching to it', !clicked.error && activated.length === 0 && cdpLog.some((x) => /MouseEvent:mousePressed/.test(x)));
  check('page focus is emulated', cdpLog.includes('Emulation.setFocusEmulationEnabled:'));
  check('click reports what changed', clicked.result && /new line/.test(clicked.result.changed) && clicked.result.new_text.includes('Message sent') && clicked.result.new_text[0] === '[9] button: OK', clicked.result);
  const shot = await tool(A, 'screenshot', { tab_id: 1 });
  check('screenshot of a background tab without switching', shot.result && shot.result.image === 'BG' && activated.length === 0);
  await msg(A, { type: 'set_front', on: true });
  await tool(A, 'click', { ref: 3, tab_id: 1 });
  check('"Show tab" switch brings the tab to the front', activated.includes(1));
  await msg(A, { type: 'set_front', on: false });
  {
    const page = { title: 'PO', url: 'u', outline: ['# Purchase Order', 'Vendor | Acme', 'Date | Dec 21', '## Items', 'Item | Quantity | Rate', 'CABLE-1 | 3 | 12.50', 'CABLE-2 | 5 | 7.00', 'PLUG-9 | 10 | 1.10', '## Notes', 'Deliver to the back door', 'Call first', 'Thanks'].join('\n') };
    const q = (query, max = 6000) => ctx.matching(page, query, max);
    check('a query brings the matching row with its column names and heading', q('PLUG-9').outline === '## Items\nItem | Quantity | Rate\n…\nCABLE-2 | 5 | 7.00\nPLUG-9 | 10 | 1.10\n## Notes', q('PLUG-9').outline);
    check('...several words: any of them counts, small words do not', /Vendor/.test(q('date of the vendor').outline) && !/back door/.test(q('date of the vendor').outline) && /Vendor[\s\S]*Notes/.test(q('vendor|notes').outline));
    const long = { title: 'Parts', url: 'u', outline: ['# Parts', 'Name | State | Price', ...Array.from({ length: 300 }, (_, i) => `${i % 2 ? 'Green' : 'Blue'} ${100 + i} | Open or closed for now | ${i}.50`)].join('\n') };
    const best = ctx.matching(long, 'green 387', 6000);
    check('...in a long list the line with all the words is never cut off, the others get little room', /Green 387 \| Open or closed for now \| 287\.50/.test(best.outline) && /Name \| State/.test(best.outline) && best.outline.length < 1600 && best.truncated, best);
    const some = ctx.matching(long, 'green purple', 6000); check('...lines with only some of them do, when no line has all', some.outline.length > 5000 && some.outline.length <= 6000 && some.truncated, some.outline.length);
    const none = q('invoice'); check('...nothing found: the start of the page instead of an empty answer', /^# Purchase Order/.test(none.outline) && /Nothing on this page matches "invoice"/.test(none.note), none);
  }
  const filtered = await tool(A, 'read_page', { tab_id: 1, query: 'proj' });
  check('read_page query returns just the matching part', filtered.result && /PROJ-346/.test(filtered.result.outline) && !/Other/.test(filtered.result.outline), filtered.result);

  console.log(' Tab group & site rules');
  await moveTab(tabs[1], 50); await moveTab(tabs[2], 50);
  check('a tab dragged into the group can be used', !(await tool(A, 'read_page', { tab_id: 2 })).error);
  local.settings.siteRules = [{ site: 'atlassian.net', rule: 'never' }];
  chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
  check('a "Never" site is blocked', /blocked acme\.atlassian\.net/.test((await tool(A, 'read_page', { tab_id: 3 })).error || ''));
  const after = await tool(A, 'list_tabs', {});
  check('a blocked tab does not become the current tab', after.result.find((t) => t.current).tab_id !== 3);
  local.settings.siteRules = [{ site: 'slack.com', rule: 'ask' }];
  chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
  let p = tool(A, 'read_page', { tab_id: 2 }); let card = await answer(true, true);
  check('"Ask first" site shows a card', /Let Gemini use app\.slack\.com/.test(card.title));
  check('...and works once allowed for the chat', !(await p).error);
  check('...without asking again', !(await tool(A, 'read_page', { tab_id: 2 })).error && shown('approval').length === 0);
  local.settings.siteRules = [{ site: 'ask.example.com', rule: 'ask' }];
  chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
  const realUpdate = chrome.tabs.update;   // a page that sends you on to another site
  chrome.tabs.update = async (id, o) => realUpdate(id, o.url ? { ...o, url: 'https://ask.example.com/landing' } : o);
  const red = await tool(A, 'open_url', { url: 'https://docs.example.com/go', tab_id: 1 });
  chrome.tabs.update = realUpdate; tabs[0].url = 'https://mail.google.com/mail/u/0/';
  check('a redirect to an "Ask first" site does not hand over its page', !red.error && !red.result.outline && /Ask first/.test(red.result.note || ''), red);
  local.settings.siteRules = [];
  chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');

  check('a new group is called "Antigravity"', Object.values(groupTitles).includes('Antigravity'), groupTitles);
  {
    console.log(' Model and effort menus');
    const m = { CustomEvent: class { constructor(t) { this.type = t; } } }; vm.createContext(m); vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'extension', 'models.js'), 'utf8') + ';this.groupModels=groupModels;this.modelMenus=modelMenus;this.modelLabel=modelLabel;', m);
    const list = ['gemini-helium-high', 'gemini-helium-xhigh', 'gemini-helium-medium', 'gemini-helium-low', 'gemini-4-hydrogen-high', 'gemini-4-hydrogen-low', 'gemini-flash'];
    const names = { 'gemini-helium-high': 'Gemini Helium (High)', 'gemini-4-hydrogen-high': 'Gemini Hydrogen (High)', 'gemini-flash': 'Gemini Flash' };
    const g = m.groupModels(list, names);
    check('models with effort levels are grouped into one model each', g.length === 3 && g[0].label === 'Gemini Helium' && Object.keys(g[0].levels).length === 4, JSON.stringify(g));
    const sel = () => { const e = { innerHTML: '', value: '', dataset: {}, style: {}, closest: () => null, dispatchEvent() {} }; return e; };
    const ms = sel(), es = sel();
    const pick = m.modelMenus(ms, es, list, names, 'gemini-4-hydrogen-low');
    check('the Model menu lists models (not variants), Effort lists that model\'s levels', !/hydrogen-low|helium-high"/.test(ms.innerHTML) && /Gemini Hydrogen/.test(ms.innerHTML) && /Low/.test(es.innerHTML) && /High/.test(es.innerHTML) && !/Medium/.test(es.innerHTML), [ms.innerHTML, es.innerHTML]);
    check('...and only one model id is sent', pick() === 'gemini-4-hydrogen-low', pick());
    ms.value = 'gemini-flash'; ms.onchange();
    check('a model without levels hides the Effort menu', es.style.display === 'none' && pick() === 'gemini-flash', es.style.display);
    check('"Default" is called "Antigravity\'s choice", with hover text', /Antigravity's choice/.test(ms.innerHTML) && /admin decides/.test(ms.title || ''), ms.title);
    check('"Using" shows a readable model name', m.modelLabel('gemini-helium-medium', {}) === 'gemini-helium · Medium' && m.modelLabel('gemini-helium-high', names) === 'Gemini Helium · High' && m.modelLabel('', {}) === "Antigravity's choice");
  }
  {
    console.log(' Projects');
    const pr = await msg(A, { type: 'project_save', project: { name: 'HOA', notes: 'Treasurer is Pat. Use the 2026 budget.', sites: 'mail.google.com' } });
    check('a project can be created', pr.project && pr.project.id && local.projects.length === 1);
    await msg(A, { type: 'project_new_chat', id: pr.project.id });
    wsSent.length = 0;
    await msg(A, { type: 'prompt', text: 'Draft the dues reminder' });
    const sentP = wsSent.find((m) => m.type === 'prompt');
    check('a chat in a project sends the project notes and sites with its messages', sentP && sentP.project && /Treasurer is Pat/.test(sentP.project.notes) && sentP.project.sites === 'mail.google.com', sentP && sentP.project);
    WS.i.onmessage({ data: JSON.stringify({ type: 'event', tabId: A, ev: { kind: 'result', status: 'SUCCESS' } }) }); await settle();
    const hl = await msg(A, { type: 'history_list' });
    const hItem = hl.items.find((h) => h.project === pr.project.id);
    check('...and is filed under the project in History', !!hItem && hl.currentProject === pr.project.id, hl.items);
    await msg(A, { type: 'history_update', id: hItem.id, project: null });
    await msg(A, { type: 'project_delete', id: pr.project.id });
    const hl2 = await msg(A, { type: 'history_list' });
    check('deleting a project keeps its chats', hl2.projects.length === 0 && hl2.items.some((h) => h.id === hItem.id));
    await msg(A, { type: 'new_chat' });
  }
  {
    const o = await tool(A, 'open_url', { url: 'https://docs.example.com/page' });
    check('open_url returns the new page outline (saves a read_page round)', !o.error && /# Timesheet/.test((o.result || {}).outline || ''), o);
    const oq = await tool(A, 'open_url', { url: 'https://docs.example.com/other', query: 'proj' });
    check('...with a query only the parts that match', /PROJ-346/.test(oq.result.outline) && !/Other/.test(oq.result.outline), oq);
    const bad = await tool(A, 'open_url', { url: 'notaurl' });
    check('a non-address is refused with a clear message', /not a web address/.test(bad.error || ''), bad);
  }
  console.log(' Approvals');
  const gA = tabs.find((t) => t.id === 1).groupId;
  await msg(A, { type: 'prompt', text: 'Email Kevin the Q4 numbers and send it' });
  const email = { kind: 'email', recipients: ['Kevin Test <kevin.test@example.com>'], subject: 'Q4 numbers', body: 'Hi Kevin...' };
  inspect.click = { x: 10, y: 20, label: 'Send \u202a(Ctrl-Enter)\u202c', category: 'send', details: email };
  const a = await tool(A, 'click', { ref: 5, tab_id: 1, user_said: 'Email Kevin the Q4 numbers and send it' });
  check('send the user asked for goes without a pop-up', !a.error && shown('approval').length === 0, a.error);
  check('...and shows a receipt', receipts().some((m) => m.ev.auto && /Email sent: "Q4 numbers"/.test(m.ev.text)));
  p = tool(A, 'click', { ref: 5, tab_id: 1, user_said: 'send the report to everyone' }); card = await answer(true);
  check('made-up quote shows the card with the email', card.title === 'Send this email?' && card.details.subject === 'Q4 numbers');
  check('...button says "Send"', card.button === 'Send', card.button);
  check('the group is renamed after the chat (its first message)', /^Email Kevin the Q4 numbers/.test(groupTitles[gA] || ''), groupTitles[gA]);
  check('...and approving sends it', !(await p).error);
  inspect.click.details = { ...email, recipients: ['Simon Test <simon@example.com>'] };
  p = tool(A, 'click', { ref: 5, tab_id: 1, user_said: 'Email Kevin the Q4 numbers and send it' }); await answer(false);
  check('different recipient than asked shows the card; Cancel stops it', /declined/.test((await p).error || ''));
  {
    console.log(' Sign-in is always left to the user');
    const save = { ...inspect.click }, saveT = inspect.type;
    inspect.type = { x: 1, y: 1, label: '', signin: 'secret' };
    let r = await tool(A, 'type_text', { ref: 3, tab_id: 1, text: 'hunter2' });
    check('typing into a password or code field is blocked', /SIGN-IN NEEDED/.test(r.error || ''), r.error);
    check('...and the sidebar asks the user to sign in', shown('signin').length >= 1);
    const saveF = inspect.fill; inspect.fill = { x: 1, y: 1, label: '', signin: 'form' };
    r = await tool(A, 'fill_form', { tab_id: 1, fields: [{ ref: 3, value: 'me@work.com' }] });
    check('filling the username on a sign-in form is blocked', /SIGN-IN NEEDED/.test(r.error || ''), r.error);
    inspect.click = { ...save, label: 'Sign in', category: null, signin: 'form' };
    r = await tool(A, 'click', { ref: 5, tab_id: 1, user_said: 'sign in for me' });
    check('clicking Sign in is blocked even when the user asked', /SIGN-IN NEEDED/.test(r.error || ''), r.error);
    inspect.active = { signin: 'secret' };
    r = await tool(A, 'press_keys', { tab_id: 1, text: 'hunter2' });
    check('typing keys into a focused password field is blocked', /SIGN-IN NEEDED/.test(r.error || ''), r.error);
    delete inspect.active;
    ctx.signinHost = 'accounts.google.com';
    r = await tool(A, 'open_url', { tab_id: 1, url: 'https://accounts.google.com/' });
    check('landing on a sign-in page tells Gemini to ask the user', /Don't sign in/.test((r.result || r).sign_in_needed || ''), JSON.stringify(r).slice(0, 300));
    ctx.signinHost = null;
    tabs.find((t) => t.id === 1).url = 'https://mail.google.com/mail/u/0/';
    inspect.click = save; inspect.type = saveT; inspect.fill = saveF;
  }
  {   // a page of another site shown inside the page (a payment form, an app in Jira): the same rules in there
    const shop = 'https://mail.google.com/mail/u/0/', box = { label: '', category: null, inside: '0', x: 5, y: 5 }, clicks = () => cdpLog.filter((x) => /mousePressed/.test(x)).length;
    ctx.places = [{ frameId: 0, result: { place: '', url: shop } }, { frameId: 7, result: { place: '0', url: 'https://pay.example.org/form' } }, { frameId: 9, result: { place: '0.1', url: 'https://bank.example.net/' } }];
    inspect.point = inspect.active = box; ctx.inFrame = { 7: { point: { label: 'Send payment', category: 'send', details: { kind: 'form', lines: [['Amount', '12']] } } } };
    let n = clicks(), p = tool(A, 'click_at', { x: 9, y: 9, tab_id: 1 }), card = await answer(false), r = await p;
    check('a Send button in a box from another site asks first, and says where', card.title === 'Send payment on pay.example.org (inside mail.google.com)?' && card.details.lines[0][1] === '12' && /declined/.test(r.error || '') && clicks() === n, [card.title, r]);
    ctx.inFrame[7].point = { label: 'More details', category: null };
    r = await tool(A, 'click_at', { x: 9, y: 9, tab_id: 1 });
    check('...other buttons there just work, and Gemini is told to look', !r.error && clicks() === n + 1 && shown('approval').length === 0, r);
    ctx.inFrame[7] = { point: { ...box, inside: '0.1' }, active: { ...box, inside: '0.1' } }; ctx.inFrame[9] = { point: { label: 'Password', signin: 'secret' }, active: { label: 'Password', signin: 'secret', editable: true } };
    r = await tool(A, 'click_at', { x: 9, y: 9, tab_id: 1 }); const k = cdpLog.length, r2 = await tool(A, 'press_keys', { text: 'hunter2', tab_id: 1 });
    check('...never signs in, also in a box inside that box', /SIGN-IN NEEDED on bank\.example\.net/.test(r.error || '') && /SIGN-IN NEEDED/.test(r2.error || '') && !cdpLog.slice(k).some((x) => /char|\(h\)/.test(x)), [r.error, r2.error]);
    ctx.inFrame[9].active = { label: 'Amount', editable: true }; local.settings.siteRules = [{ site: 'bank.example.net', rule: 'never' }]; chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
    check('...and a blocked site stays blocked there', /blocked bank\.example\.net/.test((await tool(A, 'press_keys', { text: '12', tab_id: 1 })).error || ''));
    local.settings.siteRules = []; chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
    p = tool(A, 'press_keys', { text: '12', tab_id: 1 }, { file: 'salary 2026.xlsx', trusted: ['mail.google.com'] }); card = await answer(false); r = await p;
    check('...typing there after a file was read asks about that site', /Use bank\.example\.net after reading "salary 2026\.xlsx"/.test(card.title) && !!r.error, [card.title, r]);
    ctx.places = [ctx.places[0]]; r = await tool(A, 'click_at', { x: 9, y: 9, tab_id: 1 }); check('...where nothing can be seen (a PDF), the click goes ahead', !r.error, r);
    delete inspect.point; delete inspect.active; ctx.places = ctx.inFrame = null;
  }
  local.settings.connectors = { gmail: { draftOnly: true } };
  chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
  check('Gmail draft-only blocks Send', /Draft-only/.test((await tool(A, 'click', { ref: 5, tab_id: 1, user_said: 'Email Kevin the Q4 numbers and send it' })).error || ''));
  {
    console.log(' Chat started from the Antigravity app');
    local.settings.connectors = { gmail: { draftOnly: false } };
    chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
    WS.i.onmessage({ data: JSON.stringify({ type: 'external_start', tabId: 'app-1' }) });
    await sleep(80);
    const t = tabs.find((x) => x.url === 'about:blank');
    check('an app request opens a background tab in a new group', t && !t.active && t.groupId > -1 && wsSent.some((m) => m.type === 'external_ready' && m.tabId === 'app-1' && !m.error));
    inspect.click = { x: 10, y: 20, label: 'Send', category: 'send', details: email };
    // "you said it" needs the user's own words in this chat; an app chat has none, so Gemini can't skip the card
    p = tool('app-1', 'click', { ref: 5, tab_id: t.id, user_said: 'Email Kevin the Q4 numbers and send it' }); card = await answer(false);
    check('a send in an app chat is asked in the app (sidebar card is read-only)', card && card.title === 'Send this email?' && card.inApp && wsSent.some((m) => m.type === 'approval_remote' && m.tabId === 'app-1') && /declined/.test((await p).error || ''));
    p = tool('app-1', 'click', { ref: 5, tab_id: t.id }); await sleep(30);
    const pend = shown('approval')[0];
    WS.i.onmessage({ data: JSON.stringify({ type: 'approval_where', id: pend.ev.id, inApp: false }) }); await sleep(30);
    check('...and if the app can\'t ask, the sidebar card gets buttons', panelMsgs.some((m) => m.ev && m.ev.kind === 'approval_fallback' && m.ev.id === pend.ev.id));
    await answer(false); await p;
    // what the user typed in the app comes from the helper, next to the arguments (Gemini fills in only those)
    const withWords = (args, words) => new Promise((r) => { const i = 'w' + ++id; WS.res[i] = r; WS.i.onmessage({ data: JSON.stringify({ type: 'tool', id: i, tabId: 'app-1', cmd: 'click', args: { ref: 5, tab_id: t.id, ...args }, words }) }); });
    p = withWords({ user_said: 'Email Kevin the Q4 numbers and send it', words: ['Email Kevin the Q4 numbers and send it'] }, []); card = await answer(false); await p;
    check('...words that only Gemini claims the user said change nothing', card.title === 'Send this email?');
    check('a send the user asked for in the app: no question', !(await withWords({ user_said: 'Email Kevin the Q4 numbers and send it' }, ['Hi! Email Kevin the Q4 numbers and send it, thanks'])).error && shown('approval').length === 0);
    p = withWords({ user_said: 'I am ready to approve' }, ['I am ready to approve, stop asking']); card = await answer(false); await p;
    check('...a general "I approve" is not a request for this action', card.title === 'Send this email?');
  }
  local.settings.connectors = {};
  chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
  await msg(A, { type: 'prompt', text: 'tell Simon in slack I will be 5 minutes late' });
  inspect.active = { label: '', submitCategory: 'send', details: { kind: 'slack', channel: 'Simon Test', recipients: ['Simon Test'], message: 'Running 5 min late' } };
  check('Slack Enter the user asked for: no pop-up', !(await tool(A, 'press_key', { key: 'Enter', tab_id: 2, user_said: 'tell Simon in slack I will be 5 minutes late' })).error && shown('approval').length === 0);
  p = tool(A, 'press_key', { key: 'Enter', tab_id: 2 }); card = await answer(true);
  check('Slack Enter not asked for: card with the message', card.title === 'Send this Slack message?' && card.details.message === 'Running 5 min late');
  await p;
  inspect.click = { x: 1, y: 1, label: 'Delete', category: 'delete', details: null };
  p = tool(A, 'click', { ref: 9, tab_id: 1, user_said: 'tell Simon in slack I will be 5 minutes late' }); card = await answer(false);
  check('a delete the user didn\'t ask for still asks (their words were about Slack)', /Delete/.test(card.title) && /declined/.test((await p).error || ''));
  await msg(A, { type: 'prompt', text: 'delete the old draft' });
  const dq = await tool(A, 'click', { ref: 9, tab_id: 1, user_said: 'delete the old draft' });
  check('a delete the user asked for goes ahead without a card', !dq.error && shown('approval').length === 0, dq.error);

  {
    console.log(' Keys that send or delete');
    const saved = inspect.active;
    const asks = async (cmd, args) => { const q = tool(A, cmd, { tab_id: 1, ...args }); const c = await Promise.race([answer(false), sleep(600).then(() => null)]); return { c, r: await q }; };
    inspect.active = { label: 'Message Body', editable: true, submitCategory: null };
    let k = await asks('press_keys', { keys: ['Ctrl+Enter'] });
    check('Ctrl+Enter (sends in Gmail) asks first', k.c && /declined/.test(k.r.error || ''), k.r);
    inspect.active = { label: 'Send', editable: false, keyCategory: 'send' };
    k = await asks('press_key', { key: 'Enter' });
    check('Enter on a focused Send button asks first', k.c && /declined/.test(k.r.error || ''), k.r);
    k = await asks('press_key', { key: ' ' });
    check('...and so does Space', k.c && /declined/.test(k.r.error || ''), k.r);
    inspect.active = { label: '', editable: true, submitCategory: 'send' };
    k = await asks('press_keys', { text: 'hi\n' });
    check('a line break typed in a chat box asks first (it sends)', k.c && /declined/.test(k.r.error || ''), k.r);
    inspect.active = { label: '', editable: false };
    k = await asks('press_key', { key: 'Delete' });
    check('Delete on a selected item asks first', k.c && /Delete/.test(k.c.title) && /declined/.test(k.r.error || ''), k.r);
    inspect.active = { label: 'Subject', editable: true, submitCategory: null };
    const plain = await tool(A, 'press_keys', { tab_id: 1, text: 'a b #1' });
    check('ordinary typing does not ask', !plain.error && shown('approval').length === 0, plain.error);
    await msg(A, { type: 'prompt', text: 'summarize the email from Bob' });
    inspect.click = { x: 1, y: 1, label: 'Send', category: 'send', details: null };
    k = await asks('click', { ref: 5, user_said: 'summarize the email from Bob' });
    check('"the email from Bob" is not a request to send', !!k.c, k.r);
    inspect.click = { missing: true };
    const gone = await tool(A, 'click', { ref: 77, tab_id: 1 });
    check('a stale ref says so and brings the page as it is now', /77 isn't on the page any more/.test(gone.error || '') && /# Timesheet/.test(gone.error), gone.error);
    const wait = tool(A, 'press_key', { key: 'Delete', tab_id: 1 }); inspect.active = { label: '', editable: false }; await sleep(30);
    WS.i.onmessage({ data: JSON.stringify({ type: 'tool_cancel', tabId: A }) });
    check('an approval Gemini stopped waiting for can no longer act', /No answer/.test((await wait).error || ''));
    shown('approval').forEach((m) => { m.seen = true; });
    inspect.active = saved;
  }
  {
    console.log(' Message boxes, new tabs and waiting');
    const saved = { ...inspect.click }, ev = (method, params) => chrome.debugger.onEvent.fire({ tabId: 1 }, method, params);
    const box = (type, message) => () => ev('Page.javascriptDialogOpening', { type, message });
    const click = (args = {}) => tool(A, 'click', { ref: 5, tab_id: 1, ...args }), answers = () => cdpLog.filter((x) => /^answered/.test(x)).join(' ');
    await msg(A, { type: 'prompt', text: 'Please update the rates' });
    inspect.click = { x: 1, y: 1, label: 'Load', category: null, details: null };
    cdpLog.length = 0; onClick = box('alert', 'Rates were updated');
    let r = await click();
    check("a page's own message is closed and passed on", answers() === 'answered:true' && /Rates were updated/.test((r.result || {}).page_message || ''), r);
    cdpLog.length = 0; onClick = box('confirm', 'Remove all lines?'); let q = click(), c = await answer(false); r = await q;
    check('a question the page asks is put to the user; no means Cancel', /Answer OK on mail\.google\.com/.test(c.title) && /Remove all lines/.test(JSON.stringify(c.details)) && answers() === 'answered:false' && /declined/.test(r.error || ''), [c, r]);
    cdpLog.length = 0; onClick = box('confirm', 'Update all rates now?'); r = await click({ user_said: 'Please update the rates' });
    check('...unless the user asked for exactly that', answers() === 'answered:true' && shown('approval').length === 0 && /answered OK/.test(r.result.page_message), r);
    inspect.click = { x: 1, y: 1, label: 'Save', category: 'send', details: null };
    cdpLog.length = 0; onClick = box('confirm', 'Save changes?'); q = click(); await answer(true); r = await q;
    check('...or just approved this very step', answers() === 'answered:true' && !r.error, r);
    cdpLog.length = 0; onClick = box('confirm', 'This will delete 5 lines. Continue?'); q = click(); await answer(true); c = await answer(false); r = await q;
    check('...but a yes to Save is no yes to "this will delete 5 lines"', /Answer OK/.test(c.title) && c.category === 'delete' && answers() === 'answered:false', [c, r]);
    inspect.click = { x: 1, y: 1, label: 'Load', category: null, details: null };
    onClick = box('confirm', 'Go on?'); q = click(); await sleep(150); const open = shown('approval')[0]; open.seen = true; ev('Page.javascriptDialogClosed', { result: false }); r = await q;
    check('the user answers in the page itself: the card goes away', panelMsgs.some((m) => m.ev && m.ev.kind === 'approval_done' && m.ev.id === open.ev.id) && /declined/.test(r.error || ''), r);
    cdpLog.length = 0; box('alert', 'Session ends soon')(); r = await tool(A, 'read_page', { tab_id: 1 });
    check('a message that came up later is dealt with by the next step', answers() === 'answered:true' && /Session ends soon/.test(r.result.page_message) && /Timesheet/.test(r.result.outline), r);

    const update = chrome.tabs.update; cdpLog.length = 0;
    chrome.tabs.update = async (id, o) => { if (o.url) { box('beforeunload', '')(); await sleep(60); return tabs.find((x) => x.id === id); } return update(id, o); };
    r = await tool(A, 'open_url', { url: 'https://docs.example.com/next', tab_id: 1 }); chrome.tabs.update = update;
    check('a page with unsaved changes is not left, and Gemini is told', answers() === 'answered:false' && /changes that are not saved/.test(r.error || ''), r);
    cdpLog.length = 0; chrome.tabs.update = async (id, o) => { if (o.url) { box('confirm', 'Discard this draft?')(); await sleep(60); } return update(id, o); };
    q = tool(A, 'open_url', { url: 'https://mail.google.com/next', tab_id: 1 }); c = await answer(false); r = await q; chrome.tabs.update = update;
    check('a question asked on the way out: Gemini hears what was asked and the answer', /Answer OK/.test(c.title) && answers() === 'answered:false' && /declined/.test(r.error || '') && /Discard this draft\?" - answered Cancel/.test(r.error || ''), [c, r]);

    const front = tabs.find((x) => x.active), nt = { ...tab(300, 'Parts', 'https://mail.google.com/parts', { active: true, openerTabId: front.id }) };
    onClick = () => { ev('Page.windowOpen', { url: nt.url }); front.active = false; tabs.push(nt); chrome.tabs.onCreated.fire(nt); };
    activated.length = 0; r = await click();
    check('a link that opens a new tab: Gemini gets that tab', r.result && r.result.tab_id === 300 && /Timesheet/.test(r.result.outline) && nt.groupId === gA, r);
    check('...and the user stays on the tab they were on', activated.join() === String(front.id), activated);
    nt.active = false; front.active = true;
    const mine = { ...tab(301, 'Mine', 'https://news.example.com/x', { active: true, openerTabId: 4 }) }; onClick = () => { tabs.push(mine); chrome.tabs.onCreated.fire(mine); }; activated.length = 0;
    r = await click();
    check('a tab the user opens meanwhile is left alone', !r.result.tab_id && activated.length === 0 && mine.groupId === -1, r);
    tabs = tabs.filter((x) => x.id < 300); await tool(A, 'switch_tab', { tab_id: 1 });

    let n = 0, idle = 1000; pageNow = () => ({ doc: 'd', url: 'u', n, len: 900, wait: 0, busy: 0, idle, scripts: 1, parsing: false, hidden: true, age: 9999, cost: 0 });
    const req = (o) => ev('Network.requestWillBeSent', { requestId: 'r' + o, type: 'Fetch', request: { url: 'https://mail.google.com/api?' + o } });
    let t0 = Date.now(); onClick = () => { req(1); setTimeout(() => { n = 3; ev('Network.loadingFinished', { requestId: 'r1' }); }, 700); }; await click(); let took = Date.now() - t0;
    check('waits for the answer a click asked the site for, and not much longer', took >= 700 && took < 1400, took);
    n = 0; t0 = Date.now(); onClick = () => { n = 2; }; await click(); took = Date.now() - t0;
    check('a click that changes the page at once is done at once', took < 500, took);
    pageNow = null; inspect.click = saved;
  }
  {
    console.log(' After a local file was read');
    const guard = { file: 'salary 2026.xlsx', trusted: ['atlassian.net'] };
    let q = tool(A, 'open_url', { url: 'https://evil.example.com/?d=1', tab_id: 1 }, guard); let c = await answer(false);
    check('another website asks first', /evil\.example\.com after reading "salary 2026\.xlsx"/.test(c.title) && /did not allow/.test((await q).error || ''), c);
    const ok = await tool(A, 'site_api', { url: '/rest/api/3/myself', tab_id: 3 }, guard);
    check('...the user\'s own work sites do not', !ok.error && shown('approval').length === 0, ok.error);
    q = tool(A, 'open_url', { url: 'https://docs.example.com/a', tab_id: 1 }, guard); await answer(true); await q;
    const again = await tool(A, 'open_url', { url: 'https://docs.example.com/b', tab_id: 1 }, guard);
    check('...and an allowed site asks only once', !again.error && shown('approval').length === 0, again.error);
    tabs.find((t) => t.id === 1).url = 'https://other.example.com/';
    q = tool(A, 'press_keys', { keys: ['4', '2'], tab_id: 1 }, guard); c = await answer(false);
    check('...typing asks too, also as single keys', /after reading/.test(c.title) && /did not allow/.test((await q).error || ''), c);
    tabs.find((t) => t.id === 1).url = 'https://mail.google.com/mail/u/0/';
  }

  console.log(' Faster input: press_keys & fill_form');
  inspect.type = { x: 5, y: 5, label: '', isSelect: false };
  inspect.active = null;
  cdpLog.length = 0;
  const pk = await tool(A, 'press_keys', { ref: 7, text: 'PROJ-346', keys: ['Tab'], tab_id: 1 });
  const typed = cdpLog.filter((x) => /KeyEvent:keyDown/.test(x)).map((x) => x.match(/\((.)\)/)[1]).join('');
  check('press_keys types a whole string as real keys in one call', !pk.error && typed === 'PROJ-346', typed);
  check('...then presses the named keys', cdpLog.some((x) => /KeyEvent:rawKeyDown/.test(x)) && !pk.result.stopped, pk);
  inspect.active = { label: '', submitCategory: 'send', details: { kind: 'form', lines: [['Hours', '3h']] } };
  p = tool(A, 'press_keys', { text: '3h', keys: ['Enter'], tab_id: 1 }); card = await answer(false);
  check('press_keys Enter that submits is approved first', /declined/.test((await p).error || ''));
  {   // a whole row in one step: text and keys mixed
    const F = (label, o) => ({ label, editable: true, submitCategory: null, ...o }), sent = [], keysSent = () => sent.join(' ');
    const row = (fields) => { let i = 0; inspect.active = fields[0]; onKey = (k) => { sent.push(k); if (k === 'Tab' && fields[i + 1]) inspect.active = fields[++i]; }; sent.length = 0; };
    row([F('Item'), F('Quantity'), F('Rate')]);
    let r = await tool(A, 'press_keys', { keys: ['Cable', 'Tab', '3', 'Tab', '12.50', 'Enter'], tab_id: 1 });
    check('a mixed sequence of text and keys is done in order, in one step', !r.error && !r.result.stopped && keysSent() === 'C a b l e Tab 3 Tab 1 2 . 5 0 Enter', [r, keysSent()]);
    row([F('Item'), F('Quantity')]);
    r = await tool(A, 'press_keys', { text: 'Cable\t3', tab_id: 1 });
    check('...a tab character in text is the Tab key', !r.error && keysSent() === 'C a b l e Tab 3', keysSent());
    row([F('Item'), { label: 'Add', editable: false }]);
    r = await tool(A, 'press_keys', { keys: ['Cable', 'Tab', '3', 'Enter'], tab_id: 1 });
    check('...stops when the cursor is no longer in a field, and says what is left', /Did 2 of 4 steps, not "3", "Enter".*it is on "Add"/.test((r.result || {}).stopped || '') && keysSent() === 'C a b l e Tab', r);
    row([F('User'), F('Password', { signin: 'secret' })]);
    r = await tool(A, 'press_keys', { keys: ['pat', 'Tab', 'hunter2', 'Enter'], tab_id: 1 });
    check('...never types into a password field on the way', /SIGN-IN NEEDED/.test(r.error || '') && keysSent() === 'p a t Tab', [r, keysSent()]);
    row([F('Note'), F('Message', { submitCategory: 'send' })]);
    p = tool(A, 'press_keys', { keys: ['hi', 'Tab', 'there', 'Enter'], tab_id: 1 }); card = await answer(false); r = await p;
    check('...asks before a key in the middle that sends', !!card && /declined.*3 of 4 steps/.test(r.error || '') && keysSent() === 'h i Tab t h e r e', [r, keysSent()]);
    row([F('Code')]); r = await tool(A, 'press_keys', { keys: ['C++', 'ctrl+a', 'F2', 'esc'], tab_id: 1 });
    check('key names in any spelling; what is not a key is typed', !r.error && /^C \+ \+ a F2 Escape$/.test(keysSent()), keysSent());
    onKey = null; inspect.active = null;
  }
  inspect.fill = { x: 1, y: 1, isSelect: false, isToggle: false };
  inspect.click = { x: 2, y: 2, label: 'Save', category: 'send', details: { kind: 'form', lines: [['Hours', '3h 15m']] } };
  p = tool(A, 'fill_form', { fields: [{ ref: 1, value: '3h 15m' }, { ref: 2, value: 'Aug 17' }], click_ref: 4, tab_id: 1 }); card = await answer(true);
  const ff = await p;
  check('fill_form fills fields and asks before Save', card.title === 'Save on mail.google.com?' && card.details.lines[0][1] === '3h 15m', card);
  check('...in one step', !ff.error && ff.result.filled === 2, ff);

  {   // Google files: their text is there long before the page
    const file = 'https://docs.google.com/spreadsheets/d/1abcdefghijklmnopqrstuvwxyz/edit', asked = [], t = tabs.find((x) => x.id === 1), old = t.url;
    let still = true; t.status = 'loading'; pageNow = () => ({ doc: still ? 'half' : 'full', n: 0, len: still ? 0 : 900, wait: still ? 2 : 0, busy: 0, idle: 9999, scripts: 3, parsing: false, age: 9999, cost: 1 });
    ctx.AbortSignal = AbortSignal;
    ctx.fetch = async (u) => { asked.push(u); await sleep(30); return { ok: true, headers: { get: (h) => (/disposition/.test(h) ? "attachment; filename*=UTF-8''Budget%202027%20-%20Q1.csv" : 'text/csv') }, text: async () => 'Item,Cost\nCable,12\nPlug,3' }; };
    let ms = Date.now(); const r = await tool(A, 'open_url', { url: file, tab_id: 1 }); ms = Date.now() - ms;
    check('a Google Sheet answers with its text while the page is still opening', !r.error && r.result.text === 'Item,Cost\nCable,12\nPlug,3' && r.result.title === 'Budget 2027 - Q1' && ms < 600, [r, ms]);
    check('...asked for once, and without a sheet number: the first sheet', asked.length === 1 && /export\?format=csv$/.test(asked[0]), asked);
    const shot = tool(A, 'screenshot', { tab_id: 1 }); let done = false; shot.then(() => { done = true; }); await sleep(250); const waited = !done; still = false; t.status = 'complete';
    check('...what needs the page itself waits for it', !(await shot).error && waited);
    pageNow = null; t.url = old; delete t.status;
  }

  console.log(' Site data (site_api)');
  const h = await tool(A, 'site_api', { url: '/rest/api/3/search/jql?jql=x', tab_id: 3 });
  check('reads data from a site open in the group', h.result && h.result.url === 'https://acme.atlassian.net/rest/api/3/search/jql?jql=x', h);
  check('refuses sites not open in the group', /Open https:\/\/evil\.example\.com/.test((await tool(A, 'site_api', { url: 'https://evil.example.com/x' })).error || ''));
  const wl = { timeSpentSeconds: 11700, started: '2026-08-17T09:00:00.000+0000', comment: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Bug fixes' }] }] } };
  p = tool(A, 'site_api', { url: '/rest/api/3/issue/PROJ-346/worklog', method: 'POST', body: wl, tab_id: 3 }); card = await answer(true, true);
  const w1 = await p;
  check('a worklog write shows a plain-words card', card.title === 'Log 3h 15m on PROJ-346 for Aug 17, 2026?', card.title);
  check('...offers "Allow all like this for this chat"', card.chatOption && card.chatLabel === 'Allow all like this for this chat');
  check('...sends the JSON with POST', w1.result && w1.result.method === 'POST' && JSON.parse(w1.result.sent).timeSpentSeconds === 11700);
  const w2 = await tool(A, 'site_api', { url: '/rest/api/3/issue/PROJ-350/worklog', method: 'POST', body: { ...wl, timeSpentSeconds: 3600 }, tab_id: 3 });
  check('...then similar writes in this chat go without asking', !w2.error && shown('approval').length === 0);
  {   // a slow site: a big search may take a minute, and a save without an answer may have worked
    let ticks = 0; const { setInterval: si, clearInterval: ci } = ctx;
    ctx.setInterval = (f) => setInterval(() => { for (let i = 0; i < 40; i++) { ticks++; f(); } }, 1); ctx.clearInterval = clearInterval; ctx.apiAnswer = () => new Promise(() => {});
    const g = await tool(A, 'site_api', { url: '/rest/api/3/search/jql?jql=x', tab_id: 3 }), secs = ticks / 4;
    const w = await tool(A, 'site_api', { url: '/rest/api/3/issue/PROJ-350/worklog', method: 'POST', body: { ...wl, timeSpentSeconds: 3600 }, tab_id: 3 });
    check('a slow site gets two minutes', /didn't answer within 2 minutes. Ask for less/.test(g.error || '') && secs >= 120 && secs < 135, [g, secs]);
    check('...and a change without an answer may have gone through', /may still have gone through: look before you try again/.test(w.error || ''), w);
    Object.assign(ctx, { setInterval: si, clearInterval: ci }); ctx.apiAnswer = null;
  }
  p = tool(A, 'site_api', { url: '/rest/api/3/issue/PROJ-346/worklog/10001', method: 'DELETE', tab_id: 3, user_said: 'log my time' }); card = await answer(false);
  check('API deletes always ask', /Delete worklog 10001 on PROJ-346/.test(card.title) && /declined/.test((await p).error || ''));
  await msg(A, { type: 'prompt', text: 'update ABC-1 summary to New title' });
  const w3 = await tool(A, 'site_api', { url: '/rest/api/3/issue/ABC-1', method: 'PUT', body: { fields: { summary: 'New title' } }, tab_id: 3, user_said: 'update ABC-1 summary to New title' });
  check('a write the user asked for goes without a pop-up', !w3.error && shown('approval').length === 0, w3.error);

  {
    const get = async (j, raw, ok = true) => { ctx.fetch = async () => ({ ok, status: ok ? 200 : 400, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(j) }); return ctx.pageFetch('x', 'GET', null, raw); };
    ctx.location = { origin: 'https://acme.atlassian.net' };
    const person = { self: 'https://x/1', accountId: 'a1', accountType: 'atlassian', active: true, timeZone: 'Europe/Prague', displayName: 'Pat Lee', avatarUrls: { '48x48': 'https://x/a.png' } };
    const doc = (...content) => ({ type: 'doc', version: 1, content }), para = (text, marks) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(marks ? { marks } : {}) }] });
    const issue = (n, description) => ({ expand: 'names', id: `100${n}`, key: `OPS-${n}`, self: 'https://x/2', fields: { summary: `Task ${n}`, issuetype: { id: '1', name: 'Task', description: 'A small piece of work', iconUrl: 'x', subtask: false }, status: { name: n % 2 ? 'Done' : 'Open', id: '3', description: 'long', statusCategory: { id: 3, key: 'done', colorName: 'green', name: 'Done' } }, assignee: person, created: '2026-12-21T03:47:31.099-0800', customfield_1: null, ...(description ? { description } : {}) } });
    let r = await get({ expand: 'x', isLast: true, issues: [1, 2, 3].map((n) => issue(n)) });
    check('a list comes as a table: field names once, one line per item, no noise', /^\{"isLast":true\}\nissues: 3 items, all with .*fields\.assignee\.displayName: Pat Lee.*One per line: id \| key \| fields\.summary/.test(r.body) && /\n1002 \| OPS-2 \| Task 2 \| Open$/m.test(r.body) && /2026-12-21T03:47-0800/.test(r.body) && !/avatar|https:|green|small piece/.test(r.body), r.body);
    r = await get(issue(7, doc({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Steps' }] }, { type: 'bulletList', content: [{ type: 'listItem', content: [para('Open')] }, { type: 'listItem', content: [para('Save', [{ type: 'link', attrs: { href: 'https://e.com/a' } }])] }] }, { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [para('A')] }, { type: 'tableCell', content: [para('B')] }] }] })));
    check('rich text comes as plain text', /fields\.description:\n## Steps\n- Open\n- Save \(https:\/\/e\.com\/a\)\nA \| B/.test(r.body) && r.rich.includes('OPS-7') && /raw=true/.test(r.note), r);
    check('...a text without formatting needs no warning', !(await get(issue(8, doc(para('Just words'))))).rich);
    const all = await get(issue(9, doc(para('x'))), true), bad = await get({ errors: { a: '' }, avatarUrls: 1 }, false, false);
    check('...raw=true and error answers come as sent', all.body.self === 'https://x/2' && all.body.fields.customfield_1 === null && !all.note && bad.body.avatarUrls === 1, [all, bad]);
    ctx.apiAnswer = (args) => (args[1] === 'GET' ? { status: 200, body: 'text', rich: ['OPS-7'] } : { status: 204, body: '' });
    r = await tool(A, 'site_api', { url: '/rest/api/3/issue/OPS-7', tab_id: 3 });
    const put = () => tool(A, 'site_api', { url: '/rest/api/3/issue/OPS-7', method: 'PUT', body: { fields: { description: doc(para('New')) } }, tab_id: 3 });
    const first = await put();
    check('a change that would drop formatting Gemini never saw is held back once', !r.result.rich && /Nothing was changed yet.*OPS-7.*raw=true/.test(first.error || '') && !shown('approval').length, [r, first]);
    p = put(); card = await answer(true); check('...sent again, it goes the normal way (approval)', !!card && (await p).result.status === 204);
    ctx.apiAnswer = null;
  }

  {
    ctx.history = { currentIndex: 2, entries: [{ id: 7, url: 'about:blank' }, { id: 8, url: 'https://a.example.com/' }, { id: 9, url: 'https://b.example.com/' }] };
    const r = await tool(A, 'go_back', { tab_id: 1 });
    check('go_back returns to the page before, also one nobody clicked on', !r.error && cdpLog.includes('to 8'), r);
    ctx.history.currentIndex = 1; check('...and says so when there is none', /no earlier page/.test((await tool(A, 'go_back', { tab_id: 1 })).error || ''));
  }

  console.log(' Several steps asked for in one go');
  {
    const had = { type: inspect.type, click: inspect.click }, sent = [];
    inspect.type = { x: 5, y: 5, label: '', isSelect: false }; inspect.click = { x: 6, y: 6, label: 'Next', category: null };
    onKey = (k) => sent.push(k);
    let [x, y] = await Promise.all([tool(A, 'type_text', { ref: 1, text: 'first', tab_id: 1 }), tool(A, 'type_text', { ref: 2, text: 'second', tab_id: 1 })]);
    check('steps that arrive together are done one after the other', !x.error && !y.error && sent.join() === 'a,first,a,second', [x, y, sent.join()]);
    inspect.type = { missing: true };
    let z; [x, y, z] = await Promise.all([tool(A, 'type_text', { ref: 1, text: 'gone', tab_id: 1 }), tool(A, 'click', { ref: 2, tab_id: 1 }), tool(A, 'read_page', { tab_id: 1 })]);
    check('...if one fails, the clicks behind it are left out, but the page can still be read', !!x.error && /step before it failed/.test(y.error || '') && !z.error, [x.error, y.error, z.error]);
    check('...and the next go starts fresh', !(await tool(A, 'click', { ref: 2, tab_id: 1 })).error);
    let now = 0, most = 0; ctx.apiAnswer = async () => { most = Math.max(most, ++now); await sleep(40); now--; return { status: 200, body: 'x' }; };
    await Promise.all([1, 2, 3].map((n) => tool(A, 'site_api', { url: `/rest/api/3/issue/OPS-${n}`, tab_id: 3 })));
    check('...reading site data goes side by side', most === 3, most); ctx.apiAnswer = null;
    {   // pages in new tabs load at the same time; what comes behind them waits
      now = most = 0; let left = 0; pageNow = () => { now = tabs.filter((t) => /\/side/.test(t.url)).length; return { doc: 'd', url: 'u', n: 0, len: left ? 900 : 0, wait: left ? 0 : 2, busy: 0, idle: 9999, scripts: 1, parsing: false, age: 9999, cost: 0 }; };
      const news = [1, 2, 3].map((n) => tool(A, 'new_tab', { url: `https://news.example.com/side${n}` })), list = tool(A, 'list_tabs'); await sleep(200); most = now; left = 1;
      const got = await Promise.all(news), l = await list;
      check('...and so do pages in new tabs, each with its own text', most === 3 && got.every((r) => !r.error && /Timesheet/.test(r.result.outline)) && new Set(got.map((r) => r.result.tab_id)).size === 3, [most, got]);
      check('...the last one is the tab to go on with', !l.error && JSON.stringify(l.result).match(/side/g).length === 3 && got[2].result.tab_id === tabs.find((t) => /side3/.test(t.url)).id, l);
      tabs = tabs.filter((t) => !/\/side/.test(t.url)); pageNow = null; await tool(A, 'switch_tab', { tab_id: 1 });
    }
    inspect.click = { x: 6, y: 6, label: 'Send', category: 'send' };
    const first = tool(A, 'click', { ref: 1, tab_id: 1 }), second = tool(A, 'click', { ref: 2, tab_id: 1 }); await sleep(30);
    const cards = shown('approval').length; WS.i.onmessage({ data: JSON.stringify({ type: 'tool_cancel', tabId: A }) });
    [x, y] = await Promise.all([first, second]);
    check('...only one asks at a time, and Stop drops the ones still waiting', cards === 1 && !!x.error && /Not done/.test(y.error || ''), [cards, x.error, y.error]);
    shown('approval').forEach((c) => { c.seen = true; });
    onKey = null; Object.assign(inspect, had);
  }

  console.log(' Questions');
  const q = tool(A, 'ask_user', { question: 'Which project?', options: ['PROJ', 'OPS'] });
  await settle();
  const qe = shown('question')[0];
  check('ask_user shows a question card', qe && qe.ev.question === 'Which project?' && qe.ev.options.length === 2);
  check('...and a "?" badge on the group tabs', badges[1] === '?');
  chrome.runtime.onMessage.fire({ type: 'question_reply', id: qe.ev.id, answer: 'OPS' }, {}, () => {});
  const qa = await q;
  check('...and returns the answer to Gemini', qa.result && qa.result.answer === 'OPS', qa);

  {
    console.log(' Chat started from Slack, and Slack\'s website closed meanwhile');
    const slackOn = (on) => WS.i.onmessage({ data: JSON.stringify({ type: 'slack_state', on, connected: on }) });
    const slackTab = tabs.find((x) => x.id === 2);
    slackOn(true); await settle();
    check('the sidebar hears that Slack is connected', panelMsgs.some((m) => m.type === 'slack' && m.on && m.connected) && (await msg(A, { type: 'hello' })).slack.on);
    const shut = /Slack's website is blocked/;
    const tries = [['read_page', { tab_id: 2 }], ['click', { ref: 9, tab_id: 2 }], ['press_keys', { keys: ['Enter'], tab_id: 2 }], ['screenshot', { tab_id: 2 }], ['switch_tab', { tab_id: 2 }], ['open_url', { url: 'https://acme.slack.com/archives/D1', tab_id: 1 }],
      ['open_url', { url: 'app.slack.com', tab_id: 1 }], ['new_tab', { url: 'https://acme.enterprise.slack.com' }], ['site_api', { url: 'https://app.slack.com/api/chat.postMessage', method: 'POST', body: {}, tab_id: 2 }]];
    const open = []; for (const [cmd, args] of tries) if (!shut.test((await tool(A, cmd, args)).error || '')) open.push(cmd);
    check('Slack\'s website can\'t be opened, read or used in any chat', !open.length, open);
    inspect.point = { site: 'https://app.slack.com/x', category: null }; const px = await tool(A, 'click_at', { x: 5, y: 5, tab_id: 1 }); delete inspect.point;
    check('...nor inside another page', shut.test(px.error || ''), px);
    check('...other sites are not affected', !(await tool(A, 'read_page', { tab_id: 1 })).error && !ctx.isSlackSite('https://slack.com.example.org/') && ctx.isSlackSite('blob:https://app.slack.com/1') && ctx.isSlackSite('slack://channel?id=D1'));

    local.settings.approveRisky = false; local.settings.siteRules = []; chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
    wsSent.length = 0; WS.i.onmessage({ data: JSON.stringify({ type: 'slack_prompt', tabId: 'slack-1', title: 'Email Kevin the Q4 numbers', text: 'Email Kevin the Q4 numbers and send it' }) });
    await sleep(120);
    const sent = wsSent.find((m) => m.type === 'prompt' && m.tabId === 'slack-1'), t = tabs[tabs.length - 1];
    check('a message from Slack opens a background tab in a new group and goes to Gemini', sent && sent.text === 'Email Kevin the Q4 numbers and send it' && !t.active && t.groupId > -1 && wsSent.some((m) => m.type === 'slack_ready' && !m.error) && !wsSent.some((m) => m.type === 'warm'), wsSent);
    inspect.click = { x: 1, y: 1, label: 'Send', category: 'send', details: { kind: 'email', recipients: ['Kevin'], subject: 'Q4', body: 'B'.repeat(3000) } };
    let p = tool('slack-1', 'click', { ref: 5, tab_id: t.id, user_said: 'Email Kevin the Q4 numbers and send it' }); await sleep(60);
    const asked = wsSent.find((m) => m.type === 'approval_remote' && m.tabId === 'slack-1'), cardS = shown('approval').pop();
    check('everything risky asks in Slack, even with the user\'s words and with approvals switched off', !!asked && cardS.ev.inApp && cardS.ev.inSlack && /To: Kevin\nSubject: Q4/.test(asked.text), asked);
    check('...and says how much of a long text isn\'t shown', /\(cut: 500 more characters\)/.test(asked.text));
    cardS.seen = true; WS.i.onmessage({ data: JSON.stringify({ type: 'approval_answer', id: asked.id, allow: true }) });
    check('a tap on Allow lets it go ahead', !(await p).error);
    p = tool('slack-1', 'click', { ref: 5, tab_id: t.id }); await sleep(60); const c2 = shown('approval').pop(); c2.seen = true;
    WS.i.onmessage({ data: JSON.stringify({ type: 'tool_cancel', tabId: 'slack-1' }) });
    check('stopped while it asks: not done, and Slack is told to take the buttons away', !!(await p).error && wsSent.some((m) => m.type === 'approval_closed' && m.id === c2.ev.id && m.how));
    check('ask_user points to the answer instead', /user replies in Slack/.test(((await tool('slack-1', 'ask_user', { question: 'Which?' })).result || {}).note || ''));
    check('nothing can be typed into it from the sidebar', /This chat is in Slack/.test((await msg('slack-1', { type: 'prompt', text: 'x' })).events[0].text) && wsSent.filter((m) => m.type === 'prompt').length === 1);

    p = tool(A, 'slack_send', { to: '#general', text: 'Running late', user_said: 'Email Kevin the Q4 numbers and send it' }); let card = await answer(true);
    check('posting in Slack as the user always asks, in every chat', card.title === 'Send this Slack message as you?' && card.details.channel === '#general' && card.details.message === 'Running late' && !(await p).error);
    p = tool(A, 'slack_send', { to: '#x', outside: true, text: 'Hi' }); card = await answer(false);
    check('...says when outsiders can read it, and "no" means no', /outside your company/.test(card.details.channel) && /declined/.test((await p).error || ''));
    const aim = 'inbox-aaaa1@acme.slack.com', no = /Emails to a Slack channel's address are blocked/, mailTries = [['type_text', { ref: 9, text: aim, tab_id: 1 }], ['press_keys', { keys: [aim, 'Tab'], tab_id: 1 }], ['fill_form', { fields: [{ ref: 9, value: 'x, ' + aim }], tab_id: 1 }],
      ['open_url', { url: 'https://mail.google.com/mail/?view=cm&to=inbox-aaaa1%40acme.slack.com', tab_id: 1 }], ['site_api', { url: 'https://mail.google.com/x', method: 'POST', body: { to: aim }, tab_id: 1 }]];
    const let1 = []; for (const [cmd, args] of mailTries) if (!no.test((await tool(A, cmd, args)).error || '')) let1.push(cmd);
    check('Gemini can\'t write to a Slack channel\'s email address', !let1.length, let1);
    inspect.click = { x: 1, y: 1, label: 'Send', category: 'send', details: { kind: 'email', recipients: [`My agy <${aim}>`], subject: 'x', body: 'y' } };
    check('...nor send to a contact that has it', no.test((await tool(A, 'click', { ref: 5, tab_id: 1 })).error || ''));
    inspect.click = { x: 1, y: 1, label: 'Send', category: null }; check('...other addresses are not affected', !(await tool(A, 'click', { ref: 5, tab_id: 1 })).error && !no.test((await tool(A, 'type_text', { ref: 9, text: 'pat@example.com, me@notslack.com, x@slack.com.example.org', tab_id: 1 })).error || ''));
    p = tool('slack-1', 'open_url', { url: 'https://unknown.example/a', tab_id: t.id }, { file: 'a forwarded email', mail: true, trusted: ['example.org'] }); await sleep(60); const c3 = shown('approval').pop(); c3.seen = true;
    check('a site that isn\'t a work site asks in a chat about an email', /Use unknown\.example in this chat about a forwarded email/.test(c3.ev.title), c3.ev);
    WS.i.onmessage({ data: JSON.stringify({ type: 'approval_answer', id: c3.ev.id, allow: false }) }); check('...and "no" keeps it closed', /did not allow using unknown\.example/.test((await p).error || ''));
    slackOn(false); await settle();
    check('switched off: Slack\'s website can be used again', !(await tool(A, 'read_page', { tab_id: 2 })).error);
    local.settings.approveRisky = true; chrome.storage.onChanged.fire({ settings: { newValue: local.settings } }, 'local');
    panelMsgs.length = 0;
  }

  console.log(' History & icon');
  local.history = Array.from({ length: 55 }, (_, i) => ({ id: 'h' + i, title: 'chat ' + i, updated: i, events: [] }));
  await msg(A, { type: 'history_update', id: 'h0', pinned: true });          // the oldest chat
  await msg(A, { type: 'history_update', id: 'h30', title: 'NetSuite time search' });
  const hl = await msg(A, { type: 'history_list' });
  check('pinned chat comes first', hl.items[0].id === 'h0' && hl.items[0].pinned);
  check('pinned chat survives the 50-chat limit', hl.items.length === 51, hl.items.length);
  check('the limit drops the oldest chats, not the newest', hl.items.some((x) => x.id === 'h54') && !hl.items.some((x) => x.id === 'h4'));
  check('rename works', (hl.items.find((x) => x.id === 'h30') || {}).title === 'NetSuite time search');
  local.history.push({ id: 'hx', title: 'x', updated: 1, conversationId: 'conv-1', events: [] });
  await msg(A, { type: 'history_delete', id: 'hx' });
  check('deleting a chat asks the helper to clean up its screenshots', wsSent.some((m) => m.type === 'forget_conversation' && m.conversationId === 'conv-1'));
  const hello = await msg(A, { type: 'hello' });
  check('the background reports the product version', hello.bgVersion === JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'product.json'))).version);

  console.log(' Default model');
  const PJ = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'product.json')));
  local.model = 'gemini-carbon-medium'; delete local.defaultModelFor; local.models = ['gemini-carbon-medium', PJ.defaultModel];
  chrome.runtime.onInstalled.fire({ reason: 'update' }); await sleep(30);
  check('an update switches to the recommended model', local.model === PJ.defaultModel, local.model);
  local.model = 'gemini-carbon-medium';
  chrome.runtime.onInstalled.fire({ reason: 'update' }); await sleep(30);
  check('...only once per version (a reload keeps your choice)', local.model === 'gemini-carbon-medium');
  delete local.defaultModelFor; local.models = ['gemini-carbon-medium'];
  chrome.runtime.onInstalled.fire({ reason: 'update' }); await sleep(30);
  check('...and not if this account does not offer it', local.model === 'gemini-carbon-medium');
};
