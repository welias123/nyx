// Große Dateien gehen direkt von diesem PC zum Freund. Nyx merkt sich dafür nur, WO die Datei liegt – kopiert wird nichts.
// Die Oberfläche bekommt sie über nyx://app/__shared/<Schlüssel>, und nur Dateien, die hier selbst verschickt oder gespeichert wurden.
// Der Empfänger schreibt sie Stück für Stück auf die Festplatte (unten). Darum gibt es keine Obergrenze.
const { app, ipcMain, session, dialog, shell, powerSaveBlocker, BrowserWindow } = require('electron');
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

// ---------- Empfangen: gleich auf die Festplatte ----------
// Wohin, fragt Windows beim ersten Mal. Bis alles da ist, heißt die Datei „Name.<Anfang vom Schlüssel>.nyxteil“.
// Bricht es ab, geht es dort weiter, auch nach einem Neustart von Nyx oder vom PC.
const partOf = (to, key) => `${to}.${key.slice(0, 5)}.nyxteil`; // eigener Name pro Datei, auch wenn zwei gleich heißen
const REDO = 8e6;           // beim Weitermachen die letzten 8 MB neu holen: Nach einem Absturz können sie kaputt sein
const SPARE = 5e8;          // so viel Platz muss auf dem Laufwerk übrig bleiben, sonst kommt Windows ins Straucheln
const loading = new Map();  // Schlüssel → { fh, got, size, to, over }
let parts = null;           // Schlüssel → { to: Ziel, s: Größe, t: angefangen am, o: gab es schon, Überschreiben ist erlaubt }
const partStore = () => path.join(app.getPath('userData'), 'partial-files.json');
function partList() {
  if (!parts) try { parts = new Map(Object.entries(JSON.parse(fs.readFileSync(partStore(), 'utf8')))); } catch { parts = new Map(); }
  return parts;
}
function savePart(key, v) {
  if (v) partList().set(key, v); else partList().delete(key);
  parts = new Map([...parts].sort((a, b) => b[1].t - a[1].t).slice(0, 50));
  try { const f = partStore(); fs.writeFileSync(f + '.neu', JSON.stringify(Object.fromEntries(parts))); fs.renameSync(f + '.neu', f); } catch (e) { console.warn('partial-files', e.message); }
}
const sizeOf = f => fs.promises.stat(f).then(s => (s.isFile() ? s.size : -1), () => -1);
const winName = n => (String(n || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(-120) || 'Datei');
const whyNot = e => ({ ENOSPC: 'Auf dem Laufwerk ist kein Platz mehr.', EFBIG: 'Dieses Laufwerk kann keine so großen Dateien speichern (FAT32).', EACCES: 'In diesem Ordner darf Nyx nicht speichern.', EPERM: 'In diesem Ordner darf Nyx nicht speichern.', ENOENT: 'Das Laufwerk oder der Ordner ist nicht mehr da.' }[e?.code] || `Speichern geht nicht (${e?.code || e?.message}).`);

let lastDir = '';
async function begin(wc, key, name, size) {
  if (!KEY.test(key) || !Number.isSafeInteger(size) || size < 1) return { e: 'Die Angaben zur Datei stimmen nicht.' };
  await stop(key);
  const was = partList().get(key);
  let to = was?.s === size ? was.to : '', over = !!was?.o, got = to ? await sizeOf(partOf(to, key)) : -1;
  if (got < 0) {
    const file = path.join(lastDir || app.getPath('downloads'), winName(name));
    // NYX_SAVE_TO gibt es nur beim Entwickeln: Ein Test kann das Windows-Fenster nicht anklicken
    const r = !app.isPackaged && process.env.NYX_SAVE_TO ? { filePath: path.join(process.env.NYX_SAVE_TO, winName(name)) } : await dialog.showSaveDialog(BrowserWindow.fromWebContents(wc), { title: 'Wohin speichern?', defaultPath: file, buttonLabel: 'Hier speichern' });
    if (r.canceled || !r.filePath) return { no: true };
    to = r.filePath; lastDir = path.dirname(to); got = 0;
    over = await sizeOf(to) >= 0; // dann hat Windows gerade gefragt, ob sie ersetzt werden soll
  }
  got = got > size ? 0 : Math.max(0, got - REDO);
  try {
    const d = await fs.promises.statfs(path.dirname(to)), free = d.bavail * d.bsize + Math.max(0, await sizeOf(partOf(to, key)));
    if (free - size < SPARE) return { free: Math.max(0, free - SPARE) };
    const fh = await fs.promises.open(partOf(to, key), got ? 'r+' : 'w');
    await fh.truncate(got);
    loading.set(key, { fh, got, size, to, over });
  } catch (e) { return { e: whyNot(e) }; }
  savePart(key, { to, s: size, t: Date.now(), o: over ? 1 : 0 });
  return { got };
}
async function write(key, data) {
  const l = loading.get(key);
  if (!l) return { e: 'Das Speichern wurde beendet.' };
  const b = Buffer.from(data.buffer || data, data.byteOffset || 0, data.byteLength);
  if (l.got + b.length > l.size) return { e: 'Es kam mehr an, als die Datei groß ist.' };
  try {
    for (let i = 0; i < b.length;) { const { bytesWritten } = await l.fh.write(b, i, b.length - i, l.got); i += bytesWritten; l.got += bytesWritten; }
    return { got: l.got };
  } catch (e) { return { e: whyNot(e) }; }
}
async function stop(key) {
  const l = loading.get(key);
  loading.delete(key);
  await l?.fh.close().catch(() => {});
}
// Alles da: richtiger Name, Kennzeichen „aus dem Internet“, und ab jetzt läuft die Datei in Nyx direkt von dort
async function finish(key) {
  const l = loading.get(key);
  if (!l || l.got !== l.size) return { e: 'Die Datei ist unvollständig.' };
  await l.fh.sync().catch(() => {});
  await stop(key);
  const x = path.parse(l.to);
  for (let i = 1, to = l.to; ; i++, to = path.join(x.dir, `${x.name} (${i})${x.ext}`)) {
    if ((i > 1 || !l.over) && await sizeOf(to) >= 0) continue; // nur ersetzen, was der Nutzer ersetzen wollte
    try { await fs.promises.rename(partOf(l.to, key), to); l.to = to; break; } catch (e) { if (i > 20 || e.code === 'ENOENT') return { e: whyNot(e) }; }
  }
  savePart(key, null);
  await markWeb(l.to);
  const st = await fs.promises.stat(l.to);
  load().set(key, { p: l.to, s: st.size, m: Math.round(st.mtimeMs), t: Date.now() });
  save();
  return { name: path.basename(l.to) };
}
// Windows warnt dann vor unbekannten Programmen, wie bei jedem Browser
const markWeb = f => (process.platform === 'win32' ? fs.promises.writeFile(f + ':Zone.Identifier', '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => {}) : null);

// Solange etwas läuft, geht der PC nicht von selbst in den Standby
let awake = null;
function keepAwake(on) {
  if (on && awake === null) awake = powerSaveBlocker.start('prevent-app-suspension');
  else if (!on && awake !== null) { powerSaveBlocker.stop(awake); awake = null; }
}

function setupFiles() {
  ipcMain.handle('files:begin', (e, key, name, size) => begin(e.sender, key, name, size));
  ipcMain.handle('files:write', (e, key, data) => write(key, data));
  ipcMain.handle('files:finish', (e, key) => finish(key));
  ipcMain.handle('files:stop', (e, key) => stop(key));
  ipcMain.handle('files:parts', async () => { const o = {}; for (const [k, v] of partList()) { const n = await sizeOf(partOf(v.to, k)); if (n > 0) o[k] = Math.max(0, n - REDO); } return o; });
  ipcMain.handle('files:show', async (e, key) => { const f = await find(key); if (f) shell.showItemInFolder(f.p); return !!f; });
  ipcMain.on('files:awake', (e, on) => keepAwake(on));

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

  session.defaultSession.on('will-download', (e, item) => item.once('done', (ev, state) => { if (state === 'completed') markWeb(item.getSavePath()); }));
}

module.exports = { setupFiles, serveShared };
