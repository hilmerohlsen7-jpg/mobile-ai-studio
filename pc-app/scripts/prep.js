// Copies the phone app page and turns the Kotlin model catalog into models.json.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..');
fs.mkdirSync(path.join(__dirname, '..', 'www'), {recursive: true});
fs.copyFileSync(path.join(root, 'app/src/main/assets/index.html'), path.join(__dirname, '..', 'www', 'index.html'));
const kt = fs.readFileSync(path.join(root, 'app/src/main/java/com/mobileaistudio/app/Models.kt'), 'utf8');
const base = (kt.match(/QWEN\s*=\s*"([^"]+)"/) || [])[1] || '';
const out = [];
for (const blk of kt.split('ModelInfo(').slice(2)) {
  const g = k => { const m = blk.match(new RegExp(k + '\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"')); return m ? m[1] : ''; };
  const url = g('url').replace('$QWEN', base);
  const size = +(blk.match(/sizeMB\s*=\s*(\d+)/) || [])[1];
  if (!g('id') || !url) continue;
  out.push({id: g('id'), name: g('name'), file: g('file'), url, sizeMB: size, note: g('note'), recommended: /recommended\s*=\s*true/.test(blk)});
}
if (!out.length) throw new Error('No models found in Models.kt');
fs.writeFileSync(path.join(__dirname, '..', 'models.json'), JSON.stringify(out, null, 1));
console.log('models:', out.length);
