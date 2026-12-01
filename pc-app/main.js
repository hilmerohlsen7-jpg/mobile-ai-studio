const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const Bridge = require('./bridge');

let win = null, bridge = null;
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function send(fn, arg) {
  if (win && !win.isDestroyed()) win.webContents.send('js', fn, arg == null ? '' : String(arg));
}

app.whenReady().then(() => {
  bridge = new Bridge({ app, send, shell, resources: process.resourcesPath, dialogParent: () => win });
  ipcMain.on('android', (e, name, args) => {
    let r = '';
    try { r = bridge.call(name, args); } catch (err) { r = ''; console.error(name, err); }
    e.returnValue = r === undefined || r === null ? '' : (typeof r === 'boolean' || typeof r === 'number' ? r : String(r));
  });
  win = new BrowserWindow({
    width: 540, height: 900, minWidth: 360, minHeight: 500,
    title: 'Mobile AI Studio', backgroundColor: '#111111', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: false, nodeIntegration: false, sandbox: false, spellcheck: false }
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (ev, url) => { if (!url.startsWith('file:')) { ev.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
  win.loadFile(path.join(__dirname, 'www', 'index.html'));
});
app.on('window-all-closed', () => { if (bridge) bridge.shutdown(); app.quit(); });
