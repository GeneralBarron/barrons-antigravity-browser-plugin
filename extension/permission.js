// One-time microphone grant for dictation in the sidebar (the side panel can't show the prompt itself).
document.getElementById('go').onclick = async () => {
  const msg = document.getElementById('msg');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    msg.textContent = 'Done - you can close this tab and click 🎤 in the sidebar again.';
    document.getElementById('go').remove();
    setTimeout(() => window.close(), 2500);
  } catch (e) {
    msg.textContent = 'The microphone was blocked (' + e.name + '). Click the icon at the right of the address bar to allow it, or use Windows key + H for voice typing.';
  }
};
