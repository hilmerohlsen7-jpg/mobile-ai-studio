// Windows version of the phone app's native bridge (AI part).
// Every method the page calls as Android.xxx(...) is a case in call().
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const { spawn } = require('child_process');
const { URL } = require('url');

const CATALOG = (() => { try { return require('./models.json'); } catch (e) { return []; } })();

function jstr(o) { return JSON.stringify(o); }

// One simple HTTP helper that follows redirects. opts: method, headers, body, timeout, onResponse(res)
function request(urlStr, opts, cb) {
  opts = opts || {};
  let hops = 0;
  const go = (u) => {
    let parsed;
    try { parsed = new URL(u); } catch (e) { cb(e); return null; }
    const lib = parsed.protocol === 'http:' ? http : https;
    const req = lib.request(parsed, { method: opts.method || 'GET', headers: opts.headers || {} }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops < 6) {
        hops++; res.resume(); go(new URL(res.headers.location, parsed).toString()); return;
      }
      cb(null, res, req);
    });
    req.setTimeout(opts.timeout || 30000, () => req.destroy(new Error('timeout')));
    req.on('error', e => cb(e));
    if (opts.body) req.write(opts.body);
    req.end();
    if (opts.track) opts.track(req);
    return req;
  };
  go(urlStr);
}

function readAll(res, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    res.on('data', c => { n += c.length; if (limit && n > limit) { res.destroy(); reject(new Error('The answer was too large.')); return; } chunks.push(c); });
    res.on('end', () => resolve(Buffer.concat(chunks)));
    res.on('error', reject);
  });
}

class Bridge {
  constructor(env) {
    this.env = env;
    this.data = env.app.getPath('userData');
    this.modelsDir = path.join(this.data, 'models');
    this.filesDir = path.join(env.app.getPath('downloads'), 'MobileAIStudio');
    fs.mkdirSync(this.modelsDir, { recursive: true });
    this.stateFile = path.join(this.data, 'state.json');
    this.dls = new Map();
    this.dlSet = { max: 2, threads: 4 };
    try { Object.assign(this.dlSet, JSON.parse(fs.readFileSync(path.join(this.data, 'dlset.json'), 'utf8'))); } catch (e) {}
    this.server = null;      // {proc, port, key, ready}
    this.cancel = false;
    this.activeReq = null;
    this.timer = null;
  }

  js(fn, arg) { this.env.send(fn, arg); }

  // ---------- llama.cpp engine ----------
  enginePaths() {
    const out = [];
    for (const d of [path.join(this.env.resources || '', 'llama'), path.join(__dirname, 'llama-x64')]) {
      for (const base of [d, path.join(d, 'compat'), path.join(d, 'compat-sse')]) {
        for (const sub of ['', 'build/bin', 'bin']) {
          const p = path.join(base, sub, 'llama-server.exe');
          if (fs.existsSync(p) && !out.includes(p)) out.push(p);
        }
      }
    }
    // the official build first, the old-Windows build second
    const rank = x => (x.includes('compat-sse') ? 2 : x.includes('compat') ? 1 : 0);
    out.sort((x, y) => rank(x) - rank(y));
    return out;
  }
  enginePath() { return this.enginePaths()[0] || ''; }
  engineOk() { return process.platform === 'win32' && process.arch === 'x64' && this.enginePaths().length > 0; }

  cpuName() { try { return (os.cpus()[0] || {}).model || ''; } catch (e) { return ''; } }

  call(name, a) {
    switch (name) {
      // ----- state -----
      case 'loadState': try { return fs.readFileSync(this.stateFile, 'utf8'); } catch (e) { return ''; }
      case 'saveState': try { fs.writeFileSync(this.stateFile + '.tmp', a[0]); fs.renameSync(this.stateFile + '.tmp', this.stateFile); } catch (e) {} return '';
      case 'deviceInfo': {
        const cores = os.cpus().length || 4;
        return jstr({ ramMB: Math.round(os.totalmem() / 1048576), freeMB: Math.round(os.freemem() / 1048576), cores, bigCores: cores,
          abi: process.arch, engine: this.engineOk(), cpu: this.cpuName(), pc: true });
      }
      // ----- models -----
      case 'modelList': return this.modelList();
      case 'downloadModel': this.downloadModel(a[0]); return '';
      case 'deleteModel': this.deleteModel(a[0]); return '';
      case 'importModel': this.importModel(); return '';
      // ----- downloads -----
      case 'dlList': return jstr([...this.dls.values()].map(d => this.itemJson(d)));
      case 'dlAdd': return this.dlAdd(a[0], a[1], 'file', '', this.filesDir, null);
      case 'dlAddModel': return this.dlAddModel(a[0], a[1], a[2]);
      case 'dlPause': this.dlPause(a[0]); return '';
      case 'dlResume': this.dlResume(a[0]); return '';
      case 'dlPauseAll': for (const d of this.dls.values()) this.dlPause(d.id); return '';
      case 'dlRemove': this.dlRemove(a[0], !!a[1]); return '';
      case 'dlSetThreads': return '';
      case 'dlGetSettings': return jstr(this.dlSet);
      case 'dlSetSettings': this.dlSet = { max: a[0], threads: a[1] }; try { fs.writeFileSync(path.join(this.data, 'dlset.json'), jstr(this.dlSet)); } catch (e) {} return '';
      // ----- chat -----
      case 'chat': this.chat(a[0]); return '';
      case 'cloudChat': this.cloudChat(a[0]); return '';
      case 'stopChat': this.stopChat(); return '';
      // ----- web -----
      case 'httpGet': this.httpGet(a[0], a[1]); return '';
      case 'pageGet': this.pageGet(a[0], a[1]); return '';
      // ----- small helpers -----
      case 'copyText': try { require('electron').clipboard.writeText(String(a[0])); } catch (e) {} return '';
      case 'openBrowser': if (/^https?:\/\//i.test(String(a[0]))) this.env.shell.openExternal(String(a[0])); return '';
      case 'permStatus': return jstr({});
      case 'imageExists': return false;
      case 'isLocked': return false;
      default:
        if (/^(is|has)[A-Z]/.test(name)) return false;
        if (/List$/.test(name)) return '[]';
        return '{}';
    }
  }

  // ---------- models ----------
  fileFor(id) {
    if (String(id).startsWith('file:')) {
      const n = String(id).slice(5);
      if (/[\\/]/.test(n) || n.startsWith('.')) return null;
      return path.join(this.modelsDir, n);
    }
    const m = CATALOG.find(x => x.id === id);
    return m ? path.join(this.modelsDir, m.file) : null;
  }
  modelItem(file) { for (const d of this.dls.values()) if (d.kind === 'model' && d.file === file && d.state !== 'done') return d; return null; }
  mState(d) { return !d ? 'none' : d.state === 'paused' ? 'paused' : d.state === 'error' ? 'error' : 'downloading'; }
  modelList() {
    const arr = []; const known = new Set();
    for (const m of CATALOG) {
      known.add(m.file);
      const f = path.join(this.modelsDir, m.file); const it = this.modelItem(m.file);
      arr.push({ id: m.id, name: m.name, sizeMB: m.sizeMB, note: m.note, recommended: !!m.recommended, custom: false,
        state: fs.existsSync(f) ? 'ready' : this.mState(it), partMB: it ? Math.floor(it.done / 1048576) : 0, dlId: it ? it.id : '', vision: false });
    }
    let files = []; try { files = fs.readdirSync(this.modelsDir); } catch (e) {}
    for (const n of files) {
      if (!n.endsWith('.gguf') || n.endsWith('.mmproj.gguf') || known.has(n)) continue;
      let sz = 0; try { sz = fs.statSync(path.join(this.modelsDir, n)).size; } catch (e) {}
      arr.push({ id: 'file:' + n, name: n.replace(/\.gguf$/, ''), sizeMB: Math.floor(sz / 1048576), note: 'Added on this PC.', vision: false,
        recommended: false, custom: true, state: 'ready', partMB: 0, dlId: '' });
    }
    for (const d of this.dls.values()) {
      if (d.kind === 'model' && !known.has(d.file) && d.state !== 'done' && !fs.existsSync(path.join(this.modelsDir, d.file))) {
        arr.push({ id: 'dl:' + d.id, name: d.file.replace(/\.gguf$/, ''), sizeMB: Math.floor((d.total || 0) / 1048576), note: 'Found online.', vision: false,
          recommended: false, custom: true, state: this.mState(d), partMB: Math.floor(d.done / 1048576), dlId: d.id });
      }
    }
    return jstr(arr);
  }
  downloadModel(id) {
    const m = CATALOG.find(x => x.id === id);
    if (!m) { this.js('__onDownload', jstr({ id, state: 'error', msg: 'Unknown model.' })); return; }
    const ex = this.modelItem(m.file);
    if (ex) { this.dlResume(ex.id); return; }
    this.dlAdd(m.url, 0, 'model', m.id, this.modelsDir, m.file);
  }
  deleteModel(id) {
    const f = this.fileFor(id); if (!f) return;
    if (this.server && this.server.key.startsWith(f + '|')) this.stopServer();
    for (const d of [...this.dls.values()]) if (d.kind === 'model' && d.file === path.basename(f)) this.dlRemove(d.id, true);
    try { fs.unlinkSync(f); } catch (e) {}
    try { fs.unlinkSync(f + '.part'); } catch (e) {}
    this.js('__onModelsChanged', '');
  }
  importModel() {
    const { dialog } = require('electron');
    dialog.showOpenDialog(this.env.dialogParent(), { title: 'Choose a .gguf model', filters: [{ name: 'GGUF model', extensions: ['gguf'] }], properties: ['openFile'] })
      .then(r => {
        if (r.canceled || !r.filePaths[0]) return;
        const src = r.filePaths[0]; const name = path.basename(src).replace(/[^A-Za-z0-9._-]/g, '_');
        const fd = fs.openSync(src, 'r'); const head = Buffer.alloc(4); fs.readSync(fd, head, 0, 4, 0); fs.closeSync(fd);
        if (head.toString('latin1') !== 'GGUF') { this.js('__onToast', 'That is not a model file.'); return; }
        const dst = path.join(this.modelsDir, name); const id = 'file:' + name;
        this.js('__onDownload', jstr({ id, state: 'importing', msg: 'Copying...' }));
        const rs = fs.createReadStream(src), ws = fs.createWriteStream(dst + '.part');
        rs.pipe(ws);
        ws.on('finish', () => { fs.renameSync(dst + '.part', dst); this.js('__onDownload', jstr({ id, state: 'ready' })); this.js('__onModelsChanged', ''); });
        ws.on('error', e => this.js('__onDownload', jstr({ id, state: 'error', msg: e.message })));
      }).catch(() => {});
  }

  // ---------- download manager ----------
  itemJson(d) {
    return { id: d.id, url: d.url.replace(/\?.*$/, ''), kind: d.kind, tag: d.tag, name: d.file, state: d.state, msg: d.msg || '', total: d.total || 0,
      done: d.done || 0, threads: 1, minT: 1, maxT: 1, step: 1, speed: d.speed || 0, ftp: false };
  }
  dlAdd(url, threads, kind, tag, dir, file) {
    try {
      const u = new URL(String(url).trim());
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return jstr({ ok: false, msg: 'Only http and https addresses work on the PC for now.' });
      if (!file) file = decodeURIComponent(path.basename(u.pathname)) || 'download';
      file = file.replace(/[^A-Za-z0-9._ -]/g, '_');
      fs.mkdirSync(dir, { recursive: true });
      const id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      this.dls.set(id, { id, url: u.toString(), kind, tag, dir, file, state: 'queued', msg: '', total: 0, done: 0, speed: 0, req: null });
      this.pump();
      return jstr({ ok: true, id });
    } catch (e) { return jstr({ ok: false, msg: 'That address does not look right.' }); }
  }
  dlAddModel(url, fileName, threads) {
    const u = String(url).trim();
    if (!u.startsWith('https://huggingface.co/')) return jstr({ ok: false, msg: 'Only Hugging Face models can be added here.' });
    const name = String(fileName).split('/').pop().replace(/[^A-Za-z0-9._-]/g, '_');
    if (!name.toLowerCase().endsWith('.gguf') || name.startsWith('.')) return jstr({ ok: false, msg: 'That is not a .gguf model file.' });
    if (fs.existsSync(path.join(this.modelsDir, name))) return jstr({ ok: false, msg: 'You already have this model.' });
    const ex = this.modelItem(name);
    if (ex) { this.dlResume(ex.id); return jstr({ ok: true, id: ex.id }); }
    return this.dlAdd(u, threads, 'model', '', this.modelsDir, name);
  }
  pump() {
    let running = [...this.dls.values()].filter(d => d.state === 'downloading').length;
    for (const d of this.dls.values()) {
      if (d.state === 'queued' && running < Math.max(1, this.dlSet.max)) { running++; this.startDl(d); }
    }
    if (!this.timer && [...this.dls.values()].some(d => d.state === 'downloading' || d.state === 'queued')) {
      this.timer = setInterval(() => this.tick(), 1000);
    }
  }
  tick() {
    let active = false;
    for (const d of this.dls.values()) {
      if (d.state === 'downloading') {
        active = true;
        const now = Date.now(); const dt = (now - (d.lastT || now)) / 1000;
        if (dt > 0 && d.lastT) d.speed = Math.max(0, Math.round((d.done - d.lastDone) / dt));
        d.lastT = now; d.lastDone = d.done;
      } else d.speed = 0;
    }
    this.js('__onDownloads', jstr([...this.dls.values()].map(d => this.itemJson(d))));
    if (!active && ![...this.dls.values()].some(d => d.state === 'queued')) { clearInterval(this.timer); this.timer = null; }
  }
  startDl(d) {
    d.state = 'downloading'; d.msg = ''; d.lastT = 0;
    const part = path.join(d.dir, d.file + '.part');
    let have = 0; try { have = fs.statSync(part).size; } catch (e) {}
    const headers = { 'User-Agent': 'MobileAIStudio-PC/0.1' };
    if (have > 0) headers.Range = 'bytes=' + have + '-';
    request(d.url, { headers, timeout: 30000, track: r => { d.req = r; } }, (err, res) => {
      if (d.state !== 'downloading') { if (res) res.destroy(); return; }
      if (err) return this.dlFail(d, err.message === 'timeout' ? 'The connection timed out.' : 'No internet connection.');
      if (res.statusCode === 416) { have = 0; try { fs.unlinkSync(part); } catch (e) {} res.resume(); d.state = 'queued'; return this.pump(); }
      if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return this.dlFail(d, 'The server said ' + res.statusCode + '.'); }
      const resumed = res.statusCode === 206;
      if (!resumed) have = 0;
      const len = parseInt(res.headers['content-length'] || '0', 10);
      d.total = len ? len + have : 0; d.done = have;
      const ws = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
      d.res = res; d.ws = ws;
      res.on('data', c => { d.done += c.length; });
      res.pipe(ws);
      ws.on('finish', () => {
        if (d.state !== 'downloading') return;
        if (d.total && d.done < d.total) return this.dlFail(d, 'The download stopped early. Press Resume.', true);
        try { fs.renameSync(part, path.join(d.dir, d.file)); } catch (e) { return this.dlFail(d, e.message); }
        d.state = 'done'; d.done = d.total = d.done;
        if (d.kind === 'model') { this.js('__onDownload', jstr({ id: d.tag || ('file:' + d.file), state: 'ready' })); this.js('__onModelsChanged', ''); }
        this.pump(); this.tick();
      });
      res.on('error', () => { if (d.state === 'downloading') this.dlFail(d, 'The connection was lost. Press Resume.', true); });
      res.on('aborted', () => { if (d.state === 'downloading') this.dlFail(d, 'The connection was lost. Press Resume.', true); });
    });
  }
  dlFail(d, msg, pause) {
    d.state = pause ? 'paused' : 'error'; d.msg = msg;
    try { if (d.ws) d.ws.end(); } catch (e) {}
    this.js('__onModelsChanged', ''); this.pump(); this.tick();
  }
  dlPause(id) {
    const d = this.dls.get(id); if (!d || (d.state !== 'downloading' && d.state !== 'queued')) return;
    const was = d.state; d.state = 'paused'; d.msg = '';
    try { if (d.req) d.req.destroy(); if (d.res) d.res.destroy(); if (d.ws) d.ws.end(); } catch (e) {}
    if (was) { this.js('__onModelsChanged', ''); this.tick(); this.pump(); }
  }
  dlResume(id) { const d = this.dls.get(id); if (!d || (d.state !== 'paused' && d.state !== 'error')) return; d.state = 'queued'; d.msg = ''; this.pump(); this.js('__onModelsChanged', ''); }
  dlRemove(id, delFile) {
    const d = this.dls.get(id); if (!d) return;
    const finished = d.state === 'done';
    d.state = 'paused';
    try { if (d.req) d.req.destroy(); if (d.res) d.res.destroy(); if (d.ws) d.ws.end(); } catch (e) {}
    this.dls.delete(id);
    setTimeout(() => {
      try { fs.unlinkSync(path.join(d.dir, d.file + '.part')); } catch (e) {}
      if (delFile && finished) try { fs.unlinkSync(path.join(d.dir, d.file)); } catch (e) {}
    }, 300);
    this.js('__onModelsChanged', '');
  }

  // ---------- web ----------
  httpGet(reqId, url) {
    const done = o => this.js('__onHttp', jstr(Object.assign({ id: reqId }, o)));
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' || !['huggingface.co', 'en.wikipedia.org', 'html.duckduckgo.com', 'api.open-meteo.com', 'geocoding-api.open-meteo.com'].includes(u.host)) throw new Error('Not allowed.');
      request(url, { headers: { 'User-Agent': 'MobileAIStudio/0.2', Accept: u.host === 'html.duckduckgo.com' ? 'text/html' : 'application/json' }, timeout: 20000 }, async (err, res) => {
        if (err) return done({ ok: false, status: 0, body: '', msg: 'Network problem.' });
        try { const b = await readAll(res, 6000000); done({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: b.toString('utf8') }); }
        catch (e) { done({ ok: false, status: 0, body: '', msg: e.message }); }
      });
    } catch (e) { done({ ok: false, status: 0, body: '', msg: e.message || 'Not allowed.' }); }
  }
  pageGet(reqId, url) {
    const done = o => this.js('__onHttp', jstr(Object.assign({ id: reqId }, o)));
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:') throw new Error('Only https links can be read.');
      if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(u.hostname)) throw new Error('That address is not allowed.');
      request(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) MobileAIStudio/0.2', Accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.1' }, timeout: 20000 }, async (err, res) => {
        if (err) return done({ ok: false, status: 0, body: '', msg: 'Network problem.' });
        const type = String(res.headers['content-type'] || '').toLowerCase();
        if (res.statusCode < 300 && type && !(type.startsWith('text/') || type.includes('json') || type.includes('xml'))) { res.destroy(); return done({ ok: false, status: res.statusCode, body: '', msg: 'That link is not a web page (' + type + ').' }); }
        try { const b = await readAll(res, 3000000); done({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: b.toString('utf8') }); }
        catch (e) { done({ ok: false, status: 0, body: '', msg: e.message }); }
      });
    } catch (e) { done({ ok: false, status: 0, body: '', msg: e.message || 'Not allowed.' }); }
  }

  // ---------- chat ----------
  chatError(msg) { this.js('__onChatError', msg); }
  stopChat() {
    this.cancel = true;
    try { if (this.activeReq) this.activeReq.destroy(); } catch (e) {}
  }

  cloudChat(requestJson) {
    this.cancel = false; const t0 = Date.now();
    let req;
    try { req = JSON.parse(requestJson); } catch (e) { return this.chatError('Bad request.'); }
    const provider = String(req.provider || ''), key = String(req.key || '').trim(), model = String(req.model || '').trim();
    if (!key) return this.chatError('There is no key for this service. Open Settings, Online AI, and paste it.');
    if (!/^[A-Za-z0-9._:/-]{1,80}$/.test(model)) return this.chatError('That model name does not look right. Check it in Settings, Online AI.');
    const maxTok = Math.min(8192, Math.max(64, req.max_tokens || 2048));
    const temp = req.temperature == null ? 0.7 : req.temperature;
    let system = ''; const roles = [], texts = [];
    for (const m of req.messages || []) {
      if (m.role === 'system') { system = m.content; continue; }
      if (roles.length && roles[roles.length - 1] === m.role) texts[texts.length - 1] += '\n\n' + m.content;
      else { roles.push(m.role); texts.push(m.content); }
    }
    if (!roles.length || roles[0] !== 'user') return this.chatError('Nothing to send.');
    let url; const body = {}; const headers = { 'Content-Type': 'application/json' };
    if (provider === 'gemini') {
      url = 'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent';
      headers['x-goog-api-key'] = key;
      if (system) body.systemInstruction = { parts: [{ text: system }] };
      body.contents = roles.map((r, i) => ({ role: r === 'assistant' ? 'model' : 'user', parts: [{ text: texts[i] }] }));
      body.generationConfig = { maxOutputTokens: maxTok, temperature: temp };
    } else if (provider === 'claude') {
      url = 'https://api.anthropic.com/v1/messages';
      headers['x-api-key'] = key; headers['anthropic-version'] = '2023-06-01';
      Object.assign(body, { model, max_tokens: maxTok, temperature: Math.min(temp, 1) });
      if (system) body.system = system;
      body.messages = roles.map((r, i) => ({ role: r, content: [{ type: 'text', text: texts[i] }] }));
    } else if (['grok', 'openai', 'groq', 'mistral', 'openrouter'].includes(provider)) {
      url = { openai: 'https://api.openai.com/v1/chat/completions', groq: 'https://api.groq.com/openai/v1/chat/completions', mistral: 'https://api.mistral.ai/v1/chat/completions',
        openrouter: 'https://openrouter.ai/api/v1/chat/completions', grok: 'https://api.x.ai/v1/chat/completions' }[provider];
      headers.Authorization = 'Bearer ' + key;
      if (provider === 'openai') Object.assign(body, { model, max_completion_tokens: maxTok }); else Object.assign(body, { model, max_tokens: maxTok, temperature: temp });
      body.messages = (system ? [{ role: 'system', content: system }] : []).concat(roles.map((r, i) => ({ role: r, content: texts[i] })));
    } else return this.chatError('Unknown online service.');

    this.js('__onStatus', 'Asking the online AI...');
    const who = { gemini: 'Google', claude: 'Anthropic', openai: 'OpenAI', groq: 'Groq', mistral: 'Mistral', openrouter: 'OpenRouter' }[provider] || 'xAI';
    request(url, { method: 'POST', headers, body: JSON.stringify(body), timeout: 120000, track: r => { this.activeReq = r; } }, async (err, res) => {
      this.activeReq = null;
      if (this.cancel) return this.js('__onChatDone', jstr({ stopped: true }));
      if (err) return this.chatError(err.message === 'timeout' || /ENOTFOUND|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN/.test(err.message) ? 'No internet connection, or the online AI did not answer in time.' : 'Online AI problem: ' + err.message);
      let text = '';
      try { text = (await readAll(res, 20000000)).toString('utf8'); } catch (e) { if (this.cancel) return this.js('__onChatDone', jstr({ stopped: true })); return this.chatError('Online AI problem: ' + e.message); }
      const code = res.statusCode;
      let j = null; try { j = JSON.parse(text); } catch (e) {}
      if (code < 200 || code > 299) {
        let msg = ''; if (j) { const e = j.error; msg = e && typeof e === 'object' ? (e.message || '') : (e ? String(e) : (j.message || '')); }
        return this.chatError(code === 400 ? who + ' did not accept the request: ' + msg.slice(0, 200)
          : code === 401 || code === 403 ? who + ' refused the key. Check it in Settings, Online AI. ' + msg.slice(0, 120)
          : code === 404 ? who + ' does not know that model name. Check it in Settings, Online AI.'
          : code === 429 ? who + ' says the limit is reached (too many requests or the free quota is used up). Try again later.'
          : who + ' error ' + code + ': ' + msg.slice(0, 200));
      }
      if (!j) return this.chatError('The online AI sent something unreadable.');
      let reply = '';
      if (provider === 'gemini') {
        const cand = (j.candidates || [])[0]; const parts = cand && cand.content && cand.content.parts || [];
        for (const p of parts) if (!p.thought) reply += p.text || '';
        if (!reply) { const why = (j.promptFeedback && j.promptFeedback.blockReason) || (cand && cand.finishReason) || ''; return this.chatError('Google gave no answer' + (why ? ' (' + why + ').' : '.')); }
      } else if (provider === 'claude') {
        for (const b of j.content || []) if (b.type === 'text') reply += b.text || '';
      } else {
        const c = (j.choices || [])[0]; reply = (c && c.message && c.message.content) || '';
      }
      reply = reply.trim();
      if (!reply) return this.chatError('The online AI sent an empty answer.');
      this.js('__onToken', reply);
      this.js('__onChatDone', jstr({ stopped: false, cloud: true, ms: Date.now() - t0 }));
    });
  }

  // ----- local AI through llama-server.exe -----
  stopServer() { if (this.server) { try { this.server.proc.kill(); } catch (e) {} this.server = null; } }
  shutdown() { this.stopServer(); for (const d of this.dls.values()) { try { if (d.req) d.req.destroy(); } catch (e) {} } }

  freePort() {
    return new Promise((resolve, reject) => {
      const s = require('net').createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject);
    });
  }
  getJson(port, p) {
    return new Promise(resolve => {
      const r = http.get({ host: '127.0.0.1', port, path: p, timeout: 3000 }, res => { res.resume(); resolve(res.statusCode); });
      r.on('error', () => resolve(0)); r.on('timeout', () => { r.destroy(); resolve(0); });
    });
  }

  async ensureServer(file, nctx, threads) {
    const key = file + '|' + nctx + '|' + threads;
    if (this.server && this.server.key === key && !this.server.dead) return this.server.port;
    this.stopServer();
    const exes = this.enginePaths();
    if (!exes.length || process.arch !== 'x64') throw new Error('This PC version has no local AI engine. Use Settings, Online AI, or run the 64-bit version.');
    if (this.goodExe) exes.sort((x, y) => (x === this.goodExe ? -1 : 0) - (y === this.goodExe ? -1 : 0));
    const fails = [];
    for (const exe of exes) {
      const port = await this.freePort();
      const args = ['-m', file, '--host', '127.0.0.1', '--port', String(port), '-c', String(nctx)];
      if (threads > 0) args.push('-t', String(threads));
      const proc = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true });
      const srv = { proc, port, key, dead: false, log: '', code: null };
      const keep = c => { srv.log = (srv.log + c.toString()).slice(-4000); };
      proc.stdout.on('data', keep); proc.stderr.on('data', keep);
      proc.on('exit', c => { srv.dead = true; srv.code = c; });
      proc.on('error', e => { srv.dead = true; srv.log += e.message; });
      this.server = srv;
      let ok = false;
      for (let i = 0; i < 600; i++) {
        if (srv.dead) break;
        if (this.cancel) { this.stopServer(); throw new Error('__stopped'); }
        if (await this.getJson(port, '/health') === 200) { ok = true; break; }
        await new Promise(r => setTimeout(r, 500));
      }
      if (ok) { this.goodExe = exe; return port; }
      const lines = srv.log.split('\n').map(x => x.trim()).filter(Boolean);
      const hex = srv.code == null ? '' : ' (code 0x' + (srv.code >>> 0).toString(16).toUpperCase() + ')';
      fails.push((exe.includes('compat-sse') ? 'Basic engine' : exe.includes('compat') ? 'Old-Windows engine' : 'Main engine') + hex + (lines.length ? ': ' + lines.slice(-2).join(' | ').slice(0, 300) : ''));
      this.stopServer();
      if (!srv.dead) break;
    }
    throw new Error('The local AI engine could not start on this PC. ' + fails.join(' -- '));
  }

  async chat(requestJson) {
    this.cancel = false;
    let req; try { req = JSON.parse(requestJson); } catch (e) { return this.chatError('Bad request.'); }
    const file = this.fileFor(req.model);
    if (!file || !fs.existsSync(file)) return this.chatError('That model is not on this PC yet. Open Models and download it.');
    const nctx = Math.min(32768, Math.max(512, req.n_ctx || 2048));
    let port;
    try {
      this.js('__onStatus', 'Loading the model...');
      port = await this.ensureServer(file, nctx, req.threads || 0);
    } catch (e) {
      if (e.message === '__stopped') return this.js('__onChatDone', jstr({ stopped: true }));
      return this.chatError(e.message);
    }
    if (this.cancel) return this.js('__onChatDone', jstr({ stopped: true }));
    this.js('__onStatus', 'Thinking...');
    const body = JSON.stringify({ messages: (req.messages || []).map(m => ({ role: m.role, content: m.content })), stream: true,
      max_tokens: req.max_tokens || 512, temperature: req.temperature == null ? 0.7 : req.temperature });
    const t0 = Date.now(); let tFirst = 0, n = 0, buf = '', stopped = false;
    const r = http.request({ host: '127.0.0.1', port, path: '/v1/chat/completions', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
      if (res.statusCode !== 200) { let t = ''; res.on('data', c => t += c); res.on('end', () => this.chatError('The local AI said: ' + t.slice(0, 200))); return; }
      res.setEncoding('utf8');
      res.on('data', chunk => {
        buf += chunk; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const d = line.slice(5).trim(); if (d === '[DONE]') continue;
          try { const j = JSON.parse(d); const t = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content; if (t) { if (!tFirst) tFirst = Date.now(); n++; this.js('__onToken', t); } } catch (e) {}
        }
      });
      res.on('end', () => { const now = Date.now(); this.activeReq = null;
        this.js('__onChatDone', jstr({ tokens: n, ms: now - t0, pTok: 0, pMs: tFirst ? tFirst - t0 : 0, gTok: n, gMs: tFirst ? now - tFirst : 0, stopped: this.cancel })); });
    });
    this.activeReq = r;
    r.on('error', e => { this.activeReq = null; if (this.cancel) this.js('__onChatDone', jstr({ stopped: true, tokens: n, ms: Date.now() - t0 })); else this.chatError('The local AI stopped: ' + e.message); });
    r.write(body); r.end();
  }
}

module.exports = Bridge;
