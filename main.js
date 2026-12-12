// TalkTrack for Windows: both companies open side by side as tabs, each signed in and
// connected at the same time, with a tray icon, start with Windows, and the window
// popping up on the right tab when a call comes in.
const { app, BrowserWindow, WebContentsView, Tray, Menu, nativeImage, session, shell, ipcMain, Notification, powerMonitor, clipboard, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { autoUpdater } = require('electron-updater');

const COMPANIES = [
  { id: 'gr', name: 'GR Insurance', url: 'https://ringline-xq187.sevalla.app' },
  { id: 'awtw', name: 'AW & TW', url: 'https://ringline-awtw-2s0g8.sevalla.app' },
];
const ICON = path.join(__dirname, 'assets', 'icon.png');
const TAB_BAR = 44;

// Ringtones must play even if nobody has clicked the window yet.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setAppUserModelId('com.talktrack.desktop');

let cfg = {};
let win = null;
let tray = null;
let quitting = false;
const views = {}; // company id -> WebContentsView
const counts = {}; // company id -> unread count
let active = COMPANIES[0].id;
let updateReady = ''; // version downloaded and waiting for a restart
let updateStatus = 'Not checked yet'; // shown in About
let manualCheck = false; // the person pressed "Check for updates": tell them the result
let pendingLink = ''; // a tel: or talktrack: link that arrived before the app was ready
const failed = {}; // company id -> true while its tab shows the offline screen
// Notifications without glitches: a tab's unread number jumps around while it loads (saved list first,
// then fresh from the server), so ignore changes for a few seconds after each load, wait for the number
// to settle, and replace that company's last notification instead of stacking new ones.
const quietUntil = {}; // company id -> time before which count changes are only recorded
const notified = {}; // company id -> unread number at the last check
const settleTimers = {};
const lastNote = {};
let badgeTimer = null;

const cfgPath = () => path.join(app.getPath('userData'), 'settings.json');
function loadCfg() { try { return JSON.parse(fs.readFileSync(cfgPath(), 'utf8')); } catch { return {}; } }
function saveCfg() { try { fs.writeFileSync(cfgPath(), JSON.stringify(cfg, null, 2)); } catch {} }
const ours = (url) => COMPANIES.some((c) => String(url || '').startsWith(c.url));
const total = () => Object.values(counts).reduce((a, b) => a + b, 0);

function showWin() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function layout() {
  if (!win) return;
  const { width, height } = win.getContentBounds();
  for (const c of COMPANIES) {
    const v = views[c.id];
    v.setBounds({ x: 0, y: TAB_BAR, width, height: Math.max(0, height - TAB_BAR) });
    v.setVisible(c.id === active);
  }
}

function sendState() {
  if (!win) return;
  win.webContents.send('state', { active, version: app.getVersion(), updateReady, tabs: COMPANIES.map((c) => ({ id: c.id, name: c.name, count: counts[c.id] || 0 })) });
  const n = total();
  if (tray) tray.setToolTip(n ? `TalkTrack: ${n} new` : 'TalkTrack');
}

// Unread number on the taskbar icon: the tab bar draws the red badge and sends it back as an image.
function updateBadge() {
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => {
    if (!win) return;
    const n = total();
    if (!n) { win.setOverlayIcon(null, ''); return; }
    win.webContents.send('draw-badge', n);
  }, 800); // wait for both tabs to settle so the number doesn't flicker
}

function selectTab(id) {
  if (!views[id]) return;
  active = id;
  cfg.active = id;
  saveCfg();
  layout();
  views[id].webContents.focus();
  sendState();
}

function applyAutostart() {
  if (process.platform === 'win32' && app.isPackaged) {
    app.setLoginItemSettings({ openAtLogin: cfg.autostart !== false, args: ['--hidden'] });
  }
}

function buildMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open TalkTrack', click: showWin },
    { type: 'separator' },
    ...COMPANIES.map((c) => ({ label: `Show ${c.name}`, click: () => { selectTab(c.id); showWin(); } })),
    { type: 'separator' },
    { label: 'Start with Windows', type: 'checkbox', checked: cfg.autostart !== false, click: (item) => { cfg.autostart = item.checked; saveCfg(); applyAutostart(); } },
    { label: 'Reload both', click: () => COMPANIES.forEach((c) => views[c.id].webContents.reload()) },
    { label: 'Check for updates', click: () => checkNow() },
    { label: `About TalkTrack (version ${app.getVersion()})`, click: () => showAbout() },
    ...(updateReady ? [{ label: `Restart to update (${updateReady})`, click: () => { quitting = true; autoUpdater.quitAndInstall(true, true); } }] : []),
    { type: 'separator' },
    { label: 'Quit TalkTrack', click: () => { quitting = true; app.quit(); } },
  ]);
}

// ---------- phone links and talktrack:// links ----------
// tel:+15551234567 opens the keypad of the company tab in front, number filled in.
// talktrack://gr/sms=+15551234567 opens that company's tab on that page (calls, voicemail, sms=..., chat=...).
function handleLink(link) {
  if (!link) return;
  if (!win || !views[active]) { pendingLink = link; return; }
  const raw = String(link);
  if (/^tel:/i.test(raw)) {
    const num = decodeURIComponent(raw.replace(/^tel:(\/\/)?/i, '')).replace(/[^\d+]/g, '');
    if (!num) return;
    showWin();
    views[active].webContents.executeJavaScript(`(() => {
      if (typeof showTab === 'function') showTab('keypad');
      setTimeout(() => { const i = document.querySelector('.dial-input'); if (i) { i.value = ${JSON.stringify(num)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.focus(); } }, 80);
    })()`).catch(() => {});
    return;
  }
  const m = /^talktrack:\/\/([a-z]+)\/?(.*)$/i.exec(raw);
  if (m) {
    const c = COMPANIES.find((x) => x.id === m[1].toLowerCase());
    if (!c) { showWin(); return; }
    selectTab(c.id);
    showWin();
    const hash = m[2] ? '#' + m[2].replace(/^#/, '') : '';
    if (hash) views[c.id].webContents.executeJavaScript(`typeof route === 'function' && route(location.origin + '/' + ${JSON.stringify(hash)})`).catch(() => {});
  }
}
const linkFromArgs = (argv) => (argv || []).find((a) => /^(tel|talktrack):/i.test(a));

// ---------- right-click menu with spelling suggestions ----------
function contextMenu(wc, p) {
  const items = [];
  if (p.misspelledWord) {
    for (const s of p.dictionarySuggestions.slice(0, 5)) items.push({ label: s, click: () => wc.replaceMisspelling(s) });
    items.push({ label: 'Add to dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
    items.push({ type: 'separator' });
  }
  if (p.linkURL && !p.linkURL.startsWith('javascript:')) {
    items.push({ label: 'Copy link', click: () => clipboard.writeText(p.linkURL) });
    items.push({ type: 'separator' });
  }
  if (p.isEditable) {
    items.push({ role: 'undo', enabled: p.editFlags.canUndo }, { role: 'redo', enabled: p.editFlags.canRedo }, { type: 'separator' });
    items.push({ role: 'cut', enabled: p.editFlags.canCut }, { role: 'copy', enabled: p.editFlags.canCopy }, { role: 'paste', enabled: p.editFlags.canPaste }, { role: 'selectAll' });
  } else if (p.selectionText && p.selectionText.trim()) {
    items.push({ role: 'copy' });
  }
  if (!items.length) items.push({ label: 'Reload', click: () => wc.reload() });
  Menu.buildFromTemplate(items).popup({ window: win });
}

// ---------- offline / error screen ----------
function showOffline(c, why) {
  failed[c.id] = true;
  const page = path.join(__dirname, 'offline.html');
  views[c.id].webContents.loadFile(page, { query: { name: c.name, why: why || '' } }).catch(() => {});
}
function retry(c) {
  failed[c.id] = false;
  views[c.id].webContents.loadURL(c.url).catch(() => {});
}

// Runs once a tab's unread number has stayed the same for 1.5 s.
function settled(c) {
  const n = counts[c.id] || 0;
  const before = notified[c.id] ?? n;
  notified[c.id] = n;
  if (Date.now() < (quietUntil[c.id] || 0)) return; // still loading: take the number as the starting point
  if (n <= before || win.isFocused()) return;
  win.flashFrame(true);
  if (!Notification.isSupported()) return;
  try { lastNote[c.id]?.close(); } catch {}
  const note = new Notification({ title: `TalkTrack · ${c.name}`, body: n === 1 ? '1 new item waiting' : `${n} new items waiting`, icon: ICON });
  note.on('click', () => { selectTab(c.id); showWin(); });
  note.show();
  lastNote[c.id] = note;
}

function makeView(c) {
  const v = new WebContentsView({
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, backgroundThrottling: false },
  });
  v.setBackgroundColor('#f5f6f8'); // no white flash while a tab loads
  const wc = v.webContents;
  wc.loadURL(c.url).catch(() => {});
  // No internet or the server is down: show a friendly screen that retries by itself.
  wc.on('did-fail-load', (e, code, desc, url, isMain) => {
    if (!isMain || code === -3 || !ours(url)) return; // -3 = load was replaced, not an error
    showOffline(c, desc);
  });
  wc.on('render-process-gone', () => setTimeout(() => retry(c), 1500));
  wc.on('context-menu', (e, p) => contextMenu(wc, p));
  // Links to other sites (FMCSA, etc.) open in the normal browser.
  // Pictures and attachments people text you (TalkTrack's own /m/ links) open in a small TalkTrack window.
  wc.setWindowOpenHandler(({ url }) => {
    if (!ours(url)) { shell.openExternal(url); return { action: 'deny' }; }
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { width: 900, height: 720, title: 'TalkTrack', icon: ICON, autoHideMenuBar: true, backgroundColor: '#111827', webPreferences: { contextIsolation: true } },
    };
  });
  wc.on('will-navigate', (e, url) => {
    if (!ours(url) && !url.startsWith('file:')) { e.preventDefault(); shell.openExternal(url); }
  });
  // "(3) TalkTrack" in the page title = 3 unread: show it on the tab, the taskbar badge and as a notification.
  wc.on('did-start-loading', () => { quietUntil[c.id] = Date.now() + 15000; });
  wc.on('page-title-updated', (e, title) => {
    const m = /^\((\d+)\)/.exec(title);
    counts[c.id] = m ? Number(m[1]) : 0;
    sendState();
    updateBadge();
    clearTimeout(settleTimers[c.id]);
    settleTimers[c.id] = setTimeout(() => settled(c), 1500);
  });
  views[c.id] = v;
  win.contentView.addChildView(v);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'TalkTrack',
    icon: ICON,
    backgroundColor: '#f5f6f8',
    autoHideMenuBar: true,
    show: !process.argv.includes('--hidden'),
    webPreferences: { preload: path.join(__dirname, 'shell-preload.js'), contextIsolation: true },
  });
  win.loadFile(path.join(__dirname, 'shell.html'));
  win.webContents.on('did-finish-load', sendState);
  COMPANIES.forEach(makeView);
  active = views[cfg.active] ? cfg.active : COMPANIES[0].id;
  layout();
  win.on('resize', layout);

  // Closing the window keeps TalkTrack running in the tray, so calls still ring.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  win.on('focus', () => win.flashFrame(false));
}

// Updates: check when TalkTrack starts and every 4 hours, download in the background,
// and install the next time TalkTrack restarts (or right away from the tray menu or About).
function setupUpdates() {
  if (!app.isPackaged) { updateStatus = 'Updates only run in the installed app'; return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => { updateStatus = 'Checking for updates…'; });
  autoUpdater.on('update-not-available', () => {
    updateStatus = `Up to date (checked ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})`;
    if (manualCheck) { manualCheck = false; info('You have the newest version', `TalkTrack ${app.getVersion()} is the newest version.`); }
  });
  autoUpdater.on('update-available', (i) => {
    updateStatus = `Downloading version ${i.version}…`;
    if (manualCheck) { manualCheck = false; info('Update found', `Version ${i.version} is downloading now. TalkTrack tells you when it's ready to install.`); }
  });
  autoUpdater.on('download-progress', (p) => { updateStatus = `Downloading update… ${Math.round(p.percent || 0)}%`; });
  autoUpdater.on('update-downloaded', (i) => {
    updateReady = i.version;
    updateStatus = `Version ${i.version} is ready: restart TalkTrack to install it`;
    tray.setContextMenu(buildMenu());
    sendState();
    tray.displayBalloon({ title: 'TalkTrack update ready', content: `Version ${i.version} installs the next time TalkTrack restarts. Or pick "Restart to update" here.` });
  });
  autoUpdater.on('error', () => {
    updateStatus = "Couldn't check for updates (no internet?). Trying again later.";
    if (manualCheck) { manualCheck = false; info("Couldn't check for updates", 'Check the internet connection and try again.'); }
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 4 * 60 * 60 * 1000);
}

// Dialogs sit on top of the TalkTrack window when it's open, or on their own when it's in the tray.
const withWin = (opts) => (win && win.isVisible() ? [win, opts] : [opts]);

function info(message, detail) {
  dialog.showMessageBox(...withWin({ type: 'info', title: 'TalkTrack', message, detail, buttons: ['OK'], icon: nativeImage.createFromPath(ICON) })).catch(() => {});
}

function checkNow() {
  if (!app.isPackaged) { info('Updates', 'Updates only run in the installed app.'); return; }
  if (updateReady) { showAbout(); return; }
  manualCheck = true;
  autoUpdater.checkForUpdates().catch(() => {});
}

// About TalkTrack: version, update status, and buttons to check or install.
async function showAbout() {
  const buttons = updateReady ? ['Restart and update', 'Close'] : ['Check for updates', 'Close'];
  const { response } = await dialog.showMessageBox(...withWin({
    type: 'info',
    title: 'About TalkTrack',
    message: `TalkTrack for Windows\nVersion ${app.getVersion()}`,
    detail: [
      `Updates: ${updateStatus}`,
      `Companies: ${COMPANIES.map((c) => c.name).join(', ')}`,
      `Built on Electron ${process.versions.electron} (Chrome ${process.versions.chrome})`,
      `Settings and sign-ins are kept in ${app.getPath('userData')}`,
    ].join('\n'),
    buttons,
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    icon: nativeImage.createFromPath(ICON),
  }));
  if (response !== 0) return;
  if (updateReady) { quitting = true; autoUpdater.quitAndInstall(true, true); } else checkNow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (e, argv) => { showWin(); handleLink(linkFromArgs(argv)); });
  app.on('open-url', (e, url) => { e.preventDefault(); handleLink(url); });
  pendingLink = linkFromArgs(process.argv) || '';

  app.whenReady().then(() => {
    cfg = loadCfg();
    if (cfg.autostart === undefined) { cfg.autostart = true; saveCfg(); }

    // Microphone, notifications and clipboard: allowed for the TalkTrack sites only.
    const okPerms = new Set(['media', 'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'speaker-selection', 'fullscreen']);
    session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => cb(okPerms.has(perm) && ours(details.requestingUrl || wc.getURL())));
    session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => okPerms.has(perm) && ours(origin));

    applyAutostart();
    createWindow();

    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
    tray.setToolTip('TalkTrack');
    tray.setContextMenu(buildMenu());
    tray.on('click', showWin);
    setupUpdates();

    // Phone links (tel:) and talktrack:// links open in TalkTrack.
    if (app.isPackaged) {
      app.setAsDefaultProtocolClient('talktrack');
      app.setAsDefaultProtocolClient('tel');
    }
    if (pendingLink) setTimeout(() => { const l = pendingLink; pendingLink = ''; handleLink(l); }, 3000);

    // Computer woke up or was unlocked: reconnect calling right away (and reload a tab that shows the offline screen).
    const wake = () => {
      for (const c of COMPANIES) {
        if (failed[c.id]) { retry(c); continue; }
        views[c.id].webContents.executeJavaScript("window.dispatchEvent(new Event('online'))").catch(() => {});
      }
    };
    powerMonitor.on('resume', () => setTimeout(wake, 2000));
    powerMonitor.on('unlock-screen', wake);

    ipcMain.on('badge-image', (e, dataUrl) => {
      const n = total();
      if (win && n) win.setOverlayIcon(nativeImage.createFromDataURL(dataUrl), `${n} new`);
    });
    ipcMain.on('retry', (e) => {
      const c = COMPANIES.find((x) => views[x.id].webContents === e.sender);
      if (c) retry(c);
    });

    // Downloads (Excel lists, files people text you) go straight to the Downloads folder.
    session.defaultSession.on('will-download', (e, item) => {
      const dir = app.getPath('downloads');
      const base = item.getFilename();
      const ext = path.extname(base);
      let name = base;
      for (let i = 1; fs.existsSync(path.join(dir, name)); i++) name = `${path.basename(base, ext)} (${i})${ext}`;
      const full = path.join(dir, name);
      item.setSavePath(full);
      item.once('done', (ev, state) => {
        if (state !== 'completed' || !Notification.isSupported()) return;
        const note = new Notification({ title: 'Download finished', body: name, icon: ICON });
        note.on('click', () => shell.showItemInFolder(full));
        note.show();
      });
    });

    ipcMain.on('select-tab', (e, id) => selectTab(id));
    ipcMain.on('about', () => showAbout());
    // Incoming call on either company: bring the window up on that company's tab.
    ipcMain.on('incoming-call', (e) => {
      const c = COMPANIES.find((x) => views[x.id].webContents === e.sender);
      if (c) selectTab(c.id);
      showWin();
      win.flashFrame(true);
      win.setAlwaysOnTop(true);
      setTimeout(() => win && win.setAlwaysOnTop(false), 4000);
    });
  });

  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => {}); // keep running in the tray
}
