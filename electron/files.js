// Große Dateien gehen direkt von diesem PC zum Freund. Nyx merkt sich dafür nur, WO die Datei liegt – kopiert wird nichts.
// Die Oberfläche bekommt sie über nyx://app/__shared/<Schlüssel>, und nur Dateien, die hier selbst verschickt wurden.
const { app, ipcMain, session } = require('electron');
const fs = require('fs');
const path = require('path');

const KEY = /^[a-z0-9]{24}$/;
const MAX = 400;            // so viele verschickte Dateien merkt sich Nyx höchstens
const BLOCK = 256 * 1024;
const TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', mkv: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', gif: 'image/gif', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

let map = null;             // Schlüssel → { p: Pfad, s: Größe, m: geändert am, t: verschickt am }
const store = () => path.join(app.getPath('userData'), 'shared-files.json');
function load() {
  if (map) return map;
  try { map = new Map(Object.entries(JSON.parse(fs.readFileSync(store(), 'utf8')))); } catch { map = new Map(); }
  return map;
}
function save() {
  const list = [...load()].sort((a, b) => b[1].t - a[1].t).slice(0, MAX);
  map = new Map(list);
  try { const f = store(); fs.writeFileSync(f + '.neu', JSON.stringify(Object.fromEntries(list))); fs.renameSync(f + '.neu', f); } catch (e) { console.warn('shared-files', e.message); }
}

// Liegt die Datei noch unverändert da? Wurde sie überschrieben, geht der neue Inhalt nicht versehentlich mit raus
async function find(key) {
  const f = KEY.test(key) && load().get(key);
  if (!f) return null;
  try { const st = await fs.promises.stat(f.p); return st.isFile() && st.size === f.s && Math.round(st.mtimeMs) === f.m ? f : null; } catch { return null; }
}

// Antwort für nyx://app/__shared/<Schlüssel>, auch in Stücken (zum Spulen im Video und zum Weiterschicken)
async function serveShared(req) {
  const f = await find(new URL(req.url).pathname.split('/').pop());
  if (!f) return new Response('', { status: 404 });
  const r = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('range') || '');
  const from = r ? Number(r[1]) : 0, to = r && r[2] ? Math.min(Number(r[2]), f.s - 1) : f.s - 1;
  if (from > to) return new Response('', { status: 416, headers: { 'Content-Range': `bytes */${f.s}` } });
  const fh = await fs.promises.open(f.p, 'r');
  let pos = from;
  const body = new ReadableStream({
    async pull(c) {
      try {
        const n = Math.min(BLOCK, to + 1 - pos);
        const { bytesRead, buffer } = n > 0 ? await fh.read(Buffer.allocUnsafeSlow(n), 0, n, pos) : { bytesRead: 0 };
        if (!bytesRead) { await fh.close(); c.close(); return; }
        pos += bytesRead;
        c.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
      } catch (e) { fh.close().catch(() => {}); c.error(e); }
    },
    cancel() { return fh.close().catch(() => {}); },
  });
  return new Response(body, {
    status: r ? 206 : 200,
    headers: {
      'Content-Type': TYPES[path.extname(f.p).slice(1).toLowerCase()] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(to - from + 1),
      ...(r ? { 'Content-Range': `bytes ${from}-${to}/${f.s}` } : {}),
    },
  });
}

function setupFiles() {
  // Der Pfad kommt aus dem Preload (webUtils), nicht von der Oberfläche
  ipcMain.handle('files:share', async (e, key, file) => {
    if (!KEY.test(key) || typeof file !== 'string' || !path.isAbsolute(file)) return false;
    try {
      const st = await fs.promises.stat(file);
      if (!st.isFile()) return false;
      load().set(key, { p: file, s: st.size, m: Math.round(st.mtimeMs), t: Date.now() });
      save();
      return true;
    } catch { return false; }
  });
  ipcMain.handle('files:size', async (e, key) => (await find(key))?.s || 0);
  ipcMain.on('files:unshare', (e, key) => { if (load().delete(key)) save(); });

  // Gespeicherte Dateien als „aus dem Internet“ kennzeichnen: Windows warnt dann vor unbekannten Programmen, wie bei jedem Browser
  session.defaultSession.on('will-download', (e, item) => item.once('done', (ev, state) => {
    if (state === 'completed' && process.platform === 'win32') fs.writeFile(item.getSavePath() + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n', () => {});
  }));
}

module.exports = { setupFiles, serveShared };
