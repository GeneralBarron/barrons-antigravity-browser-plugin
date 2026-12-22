// "Before you start" (shown once, and again only if its text changes) and the first-time walkthrough.
// Both appear over the sidebar; the walkthrough can be skipped and replayed from the ? button or Settings.
const TERMS_VERSION = 1;   // bump when the "Before you start" text changes in a way users should re-read
const INTRO_TERMS = `
<h2>Before you start</h2>
<p><b>What it does.</b> Gemini reads and uses the tabs in its own red tab group, signed in as you. It can't see your other tabs.</p>
<p><b>What it won't do.</b> It never signs in for you - when a site needs sign-in, it asks you to do it. It can't run programs or change files on your computer.</p>
<p><b>Where your data goes.</b> Your messages, the pages it reads and its screenshots go to Google Gemini through Antigravity, under your Google account (at work, your company's Google account). In Chrome, the microphone uses Google's speech service. History, memory and skills stay on this computer.</p>
<p><b>Approvals.</b> Sending, submitting and changing things asks you first - unless your own message clearly asked for exactly that ("you said it"). You can make it always ask in Settings, and choose which sites it may use.</p>
<p><b>You're in charge.</b> AI makes mistakes. Check what it did before you rely on it, especially anything sent or saved in your name.</p>
<label class="accept"><input type="checkbox" id="introAccept"> I understand</label>`;
const INTRO_TOUR = [
  ['Chats are tab groups', 'Click the icon on any tab to start a chat: that tab goes into a red group named after the chat. Each group is its own chat - have as many as you like. Drag a tab into a group to let Gemini use it.'],
  ['It works in the background', 'Gemini works in its tabs while you carry on elsewhere. Turn on <b>Show tab</b> to watch it instead.'],
  ['Approvals', 'Before sending, submitting or changing something you didn\'t ask for in so many words, a card asks you. Chats started in the Antigravity app are approved in the app.'],
  ['Questions', 'When Gemini needs a choice from you, it shows buttons. Click one, or type your own answer.'],
  ['Files and folders', 'Attach files with the paperclip or drop them on the sidebar. Folders you connect in Settings can be searched and read (never changed).'],
  ['Talk instead of typing', 'Click the microphone and speak. It turns red while listening.'],
  ['History', 'The clock button shows past chats: open, rename or pin them. When a chat gets long, <b>Continue in new chat</b> carries a short summary over.'],
  ['Memory, skills and your limit', 'Gemini remembers useful facts and the shortcuts it learned on each site (see Settings). The Quota section shows how much of your weekly limit is left.'],
];
function showIntro({ tourOnly = false } = {}) {
  let box = document.getElementById('intro');
  if (!box) { box = document.createElement('div'); box.id = 'intro'; document.body.appendChild(box); }
  let i = tourOnly ? 0 : -1;
  const close = () => { box.remove(); chrome.storage.local.set({ tourDone: true }); };
  const draw = () => {
    if (i < 0) {
      box.innerHTML = `<div class="card">${INTRO_TERMS}<div class="nav"><span></span><button id="introNext" disabled>Continue</button></div></div>`;
      const cb = box.querySelector('#introAccept'), next = box.querySelector('#introNext');
      cb.onchange = () => { next.disabled = !cb.checked; };
      next.onclick = () => { chrome.storage.local.set({ termsAccepted: TERMS_VERSION }); i = 0; draw(); };
      return;
    }
    const [h, p] = INTRO_TOUR[i];
    box.innerHTML = `<div class="card"><div class="step">${i + 1} of ${INTRO_TOUR.length}</div><h2>${h}</h2><p>${p}</p>
      <div class="nav"><button class="ghost" id="introSkip">Skip</button><span>
      ${i ? '<button class="ghost" id="introBack">Back</button>' : ''}<button id="introNext">${i === INTRO_TOUR.length - 1 ? 'Done' : 'Next'}</button></span></div></div>`;
    box.querySelector('#introSkip').onclick = close;
    if (i) box.querySelector('#introBack').onclick = () => { i--; draw(); };
    box.querySelector('#introNext').onclick = () => { if (++i >= INTRO_TOUR.length) close(); else draw(); };
  };
  draw();
}
chrome.storage.local.get(['termsAccepted', 'tourDone']).then((p) => {
  if (p.termsAccepted !== TERMS_VERSION) showIntro();           // new user, or the text changed
  else if (!p.tourDone) showIntro({ tourOnly: true });
});
