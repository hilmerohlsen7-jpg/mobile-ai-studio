// Gives the page the same "Android" object the phone app has. Calls go to bridge.js in the main process.
const { ipcRenderer } = require('electron');
const names = new Map();
window.Android = new Proxy({}, {
  get(_, name) {
    if (typeof name !== 'string' || name === 'then') return undefined;
    if (!names.has(name)) names.set(name, (...args) => ipcRenderer.sendSync('android', name, args));
    return names.get(name);
  }
});
ipcRenderer.on('js', (_e, fn, arg) => {
  try { if (typeof window[fn] === 'function') window[fn](arg); } catch (e) { console.error(e); }
});
