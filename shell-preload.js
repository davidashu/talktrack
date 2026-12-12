// Lets the tab bar ask to switch companies, hear unread counts, and draw the taskbar badge.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('talktrack', {
  selectTab: (id) => ipcRenderer.send('select-tab', id),
  about: () => ipcRenderer.send('about'),
  onState: (fn) => ipcRenderer.on('state', (e, s) => fn(s)),
  onDrawBadge: (fn) => ipcRenderer.on('draw-badge', (e, n) => fn(n)),
  sendBadge: (dataUrl) => ipcRenderer.send('badge-image', dataUrl),
});
