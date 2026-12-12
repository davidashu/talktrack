// Runs inside each TalkTrack tab of the Windows app.
// 1. Tells the app window when a call is ringing, so it can pop to the front.
// 2. Hides the browser "turn on alerts" banner and bell: browser push alerts don't exist
//    inside the Windows app (it would keep popping back), so the app shows its own
//    Windows notifications instead.
// 3. On the offline screen: "Try again" button, and retrying by itself.
const { ipcRenderer } = require('electron');

window.addEventListener('DOMContentLoaded', () => {
  if (location.protocol === 'file:') {
    const retry = () => ipcRenderer.send('retry');
    document.getElementById('retry')?.addEventListener('click', retry);
    window.addEventListener('online', retry);
    setInterval(() => { if (navigator.onLine) retry(); }, 15000);
    return;
  }

  const style = document.createElement('style');
  style.textContent = '#notifyBanner,#bellBtn,#winAppLink{display:none!important}';
  document.head.append(style);

  let ringing = false;
  const check = () => {
    const overlay = document.getElementById('callOverlay');
    const incoming = document.getElementById('incomingActions');
    const now = !!(overlay && incoming && !overlay.classList.contains('hidden') && !incoming.classList.contains('hidden'));
    if (now && !ringing) ipcRenderer.send('incoming-call');
    ringing = now;
  };
  new MutationObserver(check).observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class'] });
});
