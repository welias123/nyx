// Bilder, Videos und Dateien in allen Chats (Direktnachrichten, Gruppen, Server-Kanäle).
//
// Ohne eigenen Server und ohne neue Firebase-Regeln:
//  • bis 8 MB → in Firestore, in Stücken unter 1 MB. Die Stücke liegen neben den Nachrichten, haben aber kein "createdAt".
//    Dadurch tauchen sie in keiner Nachrichten-Abfrage auf, auch nicht in älteren Nyx-Versionen.
//  • größer   → direkt von PC zu PC (WebRTC), ohne Obergrenze. In der Nachricht steht nur, wie die Datei heißt und wer sie hat.
// Was einmal geladen ist, bleibt auf diesem PC (IndexedDB) und wird nicht nochmal übertragen. Ab 600 MB schreibt Nyx die Datei
// gleich dorthin auf die Festplatte, wo der Nutzer sie haben will (electron/files.js). Bricht es ab, geht es dort weiter.
import {
  app, auth, db, rtdb, emulator, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, arrayUnion, arrayRemove, getCountFromServer,
  ref, onValue, set, remove, onDisconnect,
} from './firebase.js';
import { iceServers } from './firebase-config.js';
import { direct } from './direct.js';
import { say, newPour, newTake } from './pipe.js';
import { wayOf } from './ping.js';
import { state, on, myUid } from './state.js';
import { settings } from './settings-store.js';
import { desktop } from './desktop.js';
import { el, esc, icon, toast, presenceOf } from './ui.js';

const MB = 1e6;
const CLOUD_MAX = 8 * MB;          // bis hierhin liegt die Datei in Firestore, darüber geht sie direkt
const MAX_FILES = 10;
const PART = 960_000;              // ein Firestore-Dokument darf höchstens 1 MiB haben
const PART_SLOW = 100_000;         // kleine Häppchen, solange ein Stream läuft
const CHUNK = 16 * 1024;           // Häppchen von PC zu PC bei Freunden mit alter Version
const CACHE_MAX = 1500 * MB, CACHE_ONE = 600 * MB;
const MAX_PX = 4.2e6;              // größere Bilder werden verkleinert (4,2 Megapixel ≈ 2700 × 1550)

const KEY = /^[a-z0-9]{24}$/;
const PLACE = /^(chats\/[\w-]+|groups\/[\w-]+|servers\/[\w-]+\/channels\/[\w-]+)\/messages$/;
const TINY = /^data:image\/webp;base64,[A-Za-z0-9+/=]{1,3000}$/;
const IMG = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/bmp']);

const sleep = ms => new Promise(r => setTimeout(r, ms));
const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), b => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
const de = (n, d = 1) => n.toLocaleString('de-DE', { maximumFractionDigits: d });
export const fmtSize = n => (n >= 1e12 ? `${de(n / 1e12, 2)} TB` : n >= 1e9 ? `${de(n / 1e9)} GB` : n >= 1e6 ? `${de(n / 1e6)} MB` : n >= 1000 ? `${de(n / 1000, 0)} KB` : `${n} Bytes`);
const fmtDur = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`; };
// Namen ohne Zeichen, die Windows nicht mag oder die eine andere Dateiendung vortäuschen
const safeName = n => (String(n || '').replace(/[\\/:*?"<>|\u0000-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '').slice(-120) || 'Datei');
const err = (msg, more = {}) => Object.assign(new Error(msg), more);
const stopped = () => err('Abgebrochen', { stopped: true });

// ---------- Rücksicht auf Anruf und Stream ----------
let callMod = null, voiceMod = null, playMod = null;
const streaming = () => Date.now() - (state.streamAt || 0) < 5000 || !!playMod?.playBusy();
const calling = () => !!(callMod?.inCall() || voiceMod?.inVoice());
// Von PC zu PC regelt pipe.js das Tempo selbst: 0 = frei, 1 = Anruf, 2 = daneben läuft ein Stream in dieselbe Richtung (dann sehr vorsichtig)
const mode = at => (Date.now() - (at || 0) < 5000 || playMod?.playBusy() ? 2 : calling() ? 1 : 0);
// Fester Deckel für Firestore und für Freunde mit alter Version. Bytes pro Sekunde, 0 = volle Leitung
const rate = () => (streaming() ? 150_000 : calling() ? 750_000 : 0);
const oldRate = () => rate() || 1_500_000; // ganz ohne Deckel läuft bei der alten Art der Router über, und dann geht fast nichts mehr
let nextAt = 0;
async function pace(bytes, limit = rate()) {
  if (!limit) return;
  const now = performance.now(), wait = nextAt - now;
  nextAt = Math.max(nextAt, now) + bytes / limit * 1000;
  if (wait > 0) await sleep(Math.min(wait, 5000));
}

// ---------- Vorbereiten: verkleinern, Vorschau bauen ----------
async function draw(src, w, h, quality) {
  const c = new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h))), g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, c.width, c.height);
  return c.convertToBlob({ type: 'image/webp', quality });
}
const tiny = async (src, w, h) => { const s = 24 / Math.max(w, h); return `data:image/webp;base64,${new Uint8Array(await (await draw(src, w * s, h * s, 0.4)).arrayBuffer()).toBase64()}`; };

// Animierte Bilder bleiben, wie sie sind – beim Verkleinern ginge die Bewegung verloren
async function isMoving(file) {
  if (file.type === 'image/gif') return true;
  const t = new TextDecoder('latin1').decode(await file.slice(0, 65536).arrayBuffer());
  if (file.type === 'image/png') { const a = t.indexOf('acTL'), d = t.indexOf('IDAT'); return a > 0 && (d < 0 || a < d); }
  if (file.type === 'image/webp') return t.slice(12, 16) === 'VP8X' && !!(t.charCodeAt(20) & 2);
  return file.type === 'image/avif' && t.slice(8, 12) === 'avis';
}

async function prepImage(file, name) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, Math.sqrt(MAX_PX / (bmp.width * bmp.height)), 16000 / Math.max(bmp.width, bmp.height));
  let blob = file, w = bmp.width, h = bmp.height;
  // Fotos immer neu speichern: Dabei fliegen auch Standort und andere versteckte Angaben raus
  if (!await isMoving(file) && (s < 1 || file.size > 900_000 || file.type === 'image/jpeg' || !IMG.has(file.type))) {
    w = Math.round(w * s); h = Math.round(h * s);
    blob = await draw(bmp, w, h, 0.86);
    if (blob.size > 2.5 * MB) blob = await draw(bmp, w, h, 0.72);
    name = `${name.replace(/\.[^.]*$/, '') || 'Bild'}.webp`;
  }
  const t = Math.min(1, 160 / Math.max(w, h));
  const out = { kind: 'img', name, blob, w, h, ph: await tiny(bmp, w, h), thumb: URL.createObjectURL(await draw(bmp, w * t, h * t, 0.7)) };
  bmp.close();
  return out;
}

async function prepVideo(file, name) {
  const v = document.createElement('video'), u = URL.createObjectURL(file);
  const ev = (type, ms) => new Promise((ok, no) => {
    const t = setTimeout(() => no(err(`${type}: zu langsam`)), ms);
    v.addEventListener(type, () => { clearTimeout(t); ok(); }, { once: true });
    v.addEventListener('error', () => { clearTimeout(t); no(v.error || err('Video')); }, { once: true });
  });
  v.muted = true; v.preload = 'auto';
  try {
    const loaded = ev('loadeddata', 8000);
    v.src = u;
    await loaded;
    const dur = isFinite(v.duration) ? Math.round(v.duration) : 0;
    if (!v.videoWidth) return { kind: 'aud', name, blob: file, dur };
    if (dur > 1) { const s = ev('seeked', 5000); v.currentTime = Math.min(1, dur / 3); await s; }
    const w = v.videoWidth, h = v.videoHeight, s = Math.min(1, 720 / Math.max(w, h)), bmp = await createImageBitmap(v);
    const poster = await draw(bmp, w * s, h * s, 0.72);
    const out = { kind: 'vid', name, blob: file, w, h, dur, poster, ph: await tiny(bmp, w, h), thumb: URL.createObjectURL(poster) };
    bmp.close();
    return out;
  } finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(u); }
}

async function prepare(file) {
  const name = safeName(file.name);
  try {
    if (file.type.startsWith('image/') && file.size < 200 * MB) return await prepImage(file, name); // größer passt nicht in den Speicher
    if (file.type.startsWith('video/') || /\.(mkv|mov|m4v)$/i.test(name)) return await prepVideo(file, name);
    if (file.type.startsWith('audio/')) return { kind: 'aud', name, blob: file };
  } catch (e) { console.warn('Keine Vorschau für', file.type, e?.message); }
  return { kind: 'file', name, blob: file }; // kann Nyx nicht anzeigen → normale Datei
}

// ---------- Schon Geladenes auf diesem PC ----------
let dbOpen = null;
const idb = () => (dbOpen ||= new Promise((ok, no) => {
  const r = indexedDB.open('nyx-files', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('data'); r.result.createObjectStore('info', { keyPath: 'k' }); };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => { dbOpen = null; no(r.error); };
}));
const done = t => new Promise((ok, no) => { t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error); });
const asked = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });

async function cacheGet(k) {
  try {
    const t = (await idb()).transaction(['data', 'info'], 'readwrite');
    const b = await asked(t.objectStore('data').get(k));
    if (b) t.objectStore('info').put({ k, s: b.size, t: Date.now() });
    return b || null;
  } catch { return null; }
}
async function cachePut(k, blob) {
  if (blob.size > CACHE_ONE) return false;
  try {
    const d = await idb();
    let t = d.transaction(['data', 'info'], 'readwrite');
    t.objectStore('data').put(blob, k); t.objectStore('info').put({ k, s: blob.size, t: Date.now() });
    await done(t);
    // Zu voll? Dann fliegt raus, was am längsten nicht angesehen wurde
    t = d.transaction(['data', 'info'], 'readwrite');
    const all = (await asked(t.objectStore('info').getAll())).sort((a, b) => a.t - b.t);
    let sum = all.reduce((n, x) => n + x.s, 0);
    for (const x of all) { if (sum <= CACHE_MAX) break; if (x.k === k) continue; t.objectStore('data').delete(x.k); t.objectStore('info').delete(x.k); sum -= x.s; }
    return true;
  } catch (e) { console.warn('Datei nicht zwischengespeichert:', e?.message); return false; }
}

// ---------- Firestore (direkt über die Web-Schnittstelle: mit Fortschritt, abbrechbar, und Nachrichten müssen nicht warten) ----------
const API = app ? `${emulator ? 'http://127.0.0.1:8080' : 'https://firestore.googleapis.com'}/v1/projects/${app.options.projectId}/databases/(default)/documents` : '';
const token = () => auth.currentUser.getIdToken();
const httpErr = s => (s === 429 ? err('Der kostenlose Speicher ist für heute voll.', { full: true })
  : s === 401 || s === 403 ? err('Du darfst hier keine Dateien schicken oder ansehen.')
  : err(`Der Speicher antwortet nicht (${s}).`, { again: s >= 500 }));

async function putPart(at, id, blob, job) {
  const json = JSON.stringify({ fields: { from: { stringValue: myUid() }, text: { stringValue: '📎' }, data: { bytesValue: new Uint8Array(await blob.arrayBuffer()).toBase64() } } });
  let seen = 0;
  const progress = n => { job.got += n - seen; seen = n; job.tick?.(); };
  for (let round = 1; ; round++) {
    const tok = await token();
    try {
      await new Promise((ok, no) => {
        if (job.ac.signal.aborted) return no(stopped());
        const x = new XMLHttpRequest();
        // mask: Sonst schickt Firestore die ganzen Daten zur Bestätigung wieder zurück
        x.open('POST', `${API}/${at}?documentId=${id}&mask.fieldPaths=from`);
        x.setRequestHeader('Authorization', `Bearer ${tok}`);
        x.setRequestHeader('Content-Type', 'application/json');
        x.timeout = 120_000;
        x.upload.onprogress = e => progress(blob.size * e.loaded / (e.total || 1));
        x.onload = () => (x.status < 300 || x.status === 409 ? ok() : no(httpErr(x.status))); // 409 = kam beim letzten Versuch doch an
        x.onerror = x.ontimeout = () => no(err('Keine Verbindung zum Internet.', { again: true }));
        x.onabort = () => no(stopped());
        job.ac.signal.addEventListener('abort', () => x.abort(), { once: true });
        x.send(json);
      });
      progress(blob.size);
      return;
    } catch (e) {
      progress(0);
      if (!e.again || round >= 4) throw e;
      await sleep(round * 1500);
    }
  }
}
async function putAll(at, parts, job) {
  let i = 0, dead = false;
  const work = async () => {
    while (!dead && i < parts.length) {
      const [id, blob] = parts[i++];
      await pace(blob.size * 1.4);
      try { await putPart(at, id, blob, job); } catch (e) { dead = true; throw e; }
    }
  };
  // alle zu Ende laufen lassen, auch wenn einer scheitert – sonst käme nach dem Aufräumen noch ein Stück an
  const bad = (await Promise.allSettled(Array.from({ length: streaming() ? 1 : 3 }, work))).find(r => r.status === 'rejected');
  if (bad) throw bad.reason;
}
async function getPart(path, signal) {
  for (let round = 1; ; round++) {
    try {
      const r = await fetch(`${API}/${path}`, { headers: { Authorization: `Bearer ${await token()}` }, signal }).catch(e => { throw signal?.aborted ? stopped() : err('Keine Verbindung zum Internet.', { again: true }); });
      if (r.status === 404) throw err('Die Datei ist nicht mehr gespeichert.', { gone: true });
      if (!r.ok) throw httpErr(r.status);
      const b64 = (await r.json()).fields.data.bytesValue;
      cloudUse(b64.length);
      return Uint8Array.fromBase64(b64);
    } catch (e) {
      if (!e.again || round >= 3) throw e;
      await sleep(round * 1000);
    }
  }
}
async function fromCloud(f, j) {
  const parts = new Array(f.n);
  let i = 0;
  const work = async () => { while (i < f.n) { const n = i++; parts[n] = await getPart(`${f.at}/${f.k}_${n}`, j.ac.signal); j.got += parts[n].byteLength; tick(f.k, j); } };
  await Promise.all(Array.from({ length: Math.min(streaming() ? 1 : 4, f.n) }, work));
  const blob = new Blob(parts);
  if (blob.size !== f.size) throw err('Die Datei ist unvollständig.');
  return blob;
}

// ---------- Platz im kostenlosen Speicher ----------
// Firestore hat gratis 1 GB für alle zusammen. Ist das voll, ginge in Nyx gar nichts mehr. Deshalb hat jeder seinen Anteil,
// und wenn der voll ist, verschwindet zuerst, was groß ist und lange liegt. (Wer es schon geladen hatte, behält es.)
const myDoc = () => doc(db, 'userServers', myUid());
const line = (at, k, n, pv, bytes) => [at, k, n, pv ? 1 : 0, bytes, Date.now()].join('|');
const unline = raw => { const [at, k, n, pv, s, t] = String(raw).split('|'); return KEY.test(k) && PLACE.test(at) ? { raw, at, k, n: +n || 0, pv: pv === '1', s: +s || 0, t: +t || 0 } : null; };
const partIds = x => [...Array.from({ length: Math.min(x.n, 100) }, (_, i) => `${x.k}_${i}`), ...(x.pv ? [`${x.k}_p`] : [])];
const dropParts = x => Promise.allSettled(partIds(x).map(id => deleteDoc(doc(db, x.at, id))));

const stored = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
async function users() {
  let c = stored('nyx.userCount');
  if (!c || Date.now() - c.t > 864e5) {
    try { c = { n: (await getCountFromServer(collection(db, 'users'))).data().count, t: Date.now() }; localStorage.setItem('nyx.userCount', JSON.stringify(c)); }
    catch { c = { n: 10 }; }
  }
  return Math.max(1, c.n);
}
const budget = async () => Math.max(20 * MB, Math.min(120 * MB, 700 * MB / await users()));
// Herunterladen: gratis sind 10 GB im Monat für alle zusammen. Jeder zählt seinen Anteil mit; ist er weg, kommen Dateien direkt vom PC des Absenders
function cloudUse(add = 0) {
  const m = new Date().toISOString().slice(0, 7), u = stored('nyx.cloudUse'), n = (u?.m === m ? u.n : 0) + add;
  if (add) localStorage.setItem('nyx.cloudUse', JSON.stringify({ m, n }));
  return n;
}
const cloudFree = async () => cloudUse() < 7500 * MB / await users();
async function makeRoom(lines) {
  if (!lines.length) return;
  const list = ((await getDoc(myDoc())).data()?.up || []).map(unline).filter(Boolean), max = await budget(), now = Date.now();
  let sum = [...list, ...lines.map(unline)].reduce((n, x) => n + x.s, 0);
  list.sort((a, b) => b.s * (now - b.t) - a.s * (now - a.t));
  const out = [];
  // höchstens 3000 Einträge: Die Liste selbst muss auch in ein Dokument passen
  while ((sum > max || list.length + lines.length > 3000) && list.length) { const x = list.shift(); out.push(x); sum -= x.s; }
  await setDoc(myDoc(), { up: arrayUnion(...lines) }, { merge: true });
  if (out.length) (async () => { for (const x of out) await dropParts(x); await updateDoc(myDoc(), { up: arrayRemove(...out.map(x => x.raw)) }); })().catch(e => console.warn('Aufräumen', e));
}
async function forget(keys) {
  const list = (await getDoc(myDoc())).data()?.up || [], out = list.filter(l => keys.some(k => l.includes(`|${k}|`)));
  if (out.length) await updateDoc(myDoc(), { up: arrayRemove(...out) });
}
// Nachricht gelöscht → auch die Dateien dazu
export async function dropFiles(m, at) {
  const fs = filesOf(m).filter(f => f.at === at);
  if (!fs.length) return;
  for (const f of fs) { desktop?.files?.unshare(f.k); await dropParts(f); }
  if (m.from === myUid()) await forget(fs.map(f => f.k)).catch(() => {});
}

// ---------- Senden ----------
const label = fs => {
  if (fs.length > 1) return fs.every(f => f.kind === 'img') ? `📷 ${fs.length} Bilder` : `📎 ${fs.length} Dateien`;
  const f = fs[0];
  return f.kind === 'img' ? (f.type === 'image/gif' ? '🎞️ GIF' : '📷 Bild') : f.kind === 'vid' ? '🎬 Video' : f.kind === 'aud' ? `🎵 ${f.name}` : `📎 ${f.name}`;
};

let told = false;
async function sendAll(job, items, { at, cap, reply, send }) {
  await Promise.all(items.map(i => i.ready));
  const ups = items.map(it => {
    const { p, k } = it, size = streaming() ? PART_SLOW : PART;
    const f = { k, at, kind: p.kind, name: p.name, type: p.blob.type || '', size: p.blob.size, n: p.blob.size <= CLOUD_MAX ? Math.ceil(p.blob.size / size) : 0 };
    if (p.w) { f.w = p.w; f.h = p.h; f.ph = p.ph; }
    if (p.dur) f.dur = p.dur;
    if (p.poster) f.pv = 1;
    const parts = Array.from({ length: f.n }, (_, i) => [`${k}_${i}`, p.blob.slice(i * size, (i + 1) * size)]);
    if (p.poster) parts.unshift([`${k}_p`, p.poster]);
    return { f, p, it, parts, bytes: parts.reduce((n, x) => n + x[1].size, 0) };
  });
  job.total = Math.max(1, ups.reduce((n, u) => n + u.bytes, 0));
  let direct = false;
  try {
    await makeRoom(ups.filter(u => u.bytes).map(u => line(at, u.f.k, u.f.n, u.f.pv, u.bytes)));
    for (const { f, p, it, parts } of ups) {
      try { await putAll(at, parts, job); }
      catch (e) { if (!e.full) throw e; f.n = 0; delete f.pv; } // Speicher für heute voll → dann eben direkt von diesem PC
      const blob = new Blob([p.blob], { type: playType(f) });
      if (f.n) { cachePut(f.k, blob); url(f.k, blob); }
      else {
        direct = true;
        const onDisk = p.blob === it.file && await desktop?.files?.share(f.k, it.file);
        if (!onDisk && !await cachePut(f.k, blob)) throw err(`„${f.name}“ liegt nicht als Datei auf deinem PC. Speichere sie erst ab, dann klappt es.`);
      }
      if (p.poster) { cachePut(`${f.k}_p`, p.poster); url(`${f.k}_p`, p.poster); }
      if (job.ac.signal.aborted) throw stopped();
    }
    const files = ups.map(u => u.f);
    await send(cap || label(files), { files, ...(cap ? { cap: true } : {}), ...(reply ? { replyTo: reply } : {}) });
  } catch (e) {
    for (const u of ups) { dropParts(u.f); desktop?.files?.unshare(u.f.k); u.it.k = newKey(); }
    forget(ups.map(u => u.f.k)).catch(() => {});
    throw e;
  }
  if (direct && !told) { told = true; toast('Große Dateien gehen direkt von deinem PC. Lass Nyx offen, bis deine Freunde sie geladen haben.', 'info', 7000); }
}

const running = new Map();   // Chat → laufende Übertragungen (laufen weiter, wenn man den Chat wechselt)
const redraw = new Map();    // Chat → Anzeige im Schreibfeld neu zeichnen
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');

// form: das Schreibfeld; at: Ort der Nachrichten in Firestore; send(text, extra) schickt die Nachricht im jeweiligen Chat
export function attachFiles(form, { at, send, gate = () => true, tidy = t => t }) {
  if (!form || form.querySelector('.att-btn')) return;
  const input = form.querySelector('textarea'), col = form.closest('.chat-col');
  const btn = el(`<button type="button" class="icon-btn att-btn" title="Bild, Video oder Datei senden (auch mit Strg+V oder Reinziehen)">${icon('plus')}</button>`);
  const pick = el('<input type="file" multiple hidden>'), tray = el('<div class="att-tray" hidden></div>');
  form.prepend(tray, btn, pick);
  let items = [];

  const chip = it => {
    const p = it.p, big = p && p.blob.size > CLOUD_MAX;
    return `<div class="att-chip" title="${esc(p?.name || it.file.name)}"><span class="att-th">${p?.thumb ? `<img src="${p.thumb}" alt="">` : p ? icon(ICON[p.kind]) : '<i class="att-spin"></i>'}</span>
      <span class="att-ct"><b>${esc(p?.name || safeName(it.file.name))}</b><small>${p ? `${fmtSize(p.blob.size)}${big ? ' · direkt vom PC' : ''}` : 'Wird vorbereitet…'}</small></span>
      <button type="button" class="icon-btn sm" data-rm="${it.k}" title="Entfernen">${icon('x')}</button></div>`;
  };
  const show = () => {
    const jobs = [...(running.get(at) || [])];
    tray.innerHTML = jobs.map(j => `<div class="att-chip sending" data-job="${j.id}" style="--p:${j.part()}"><span class="att-th">${icon('upload')}</span>
      <span class="att-ct"><b>Wird gesendet…</b><small>${j.text()}</small></span><button type="button" class="icon-btn sm" data-stop="${j.id}" title="Abbrechen">${icon('x')}</button></div>`).join('') + items.map(chip).join('');
    tray.hidden = !tray.childElementCount;
    form.classList.toggle('has-att', !tray.hidden);
  };
  redraw.set(at, show);

  function add(list) {
    for (const file of list) {
      if (items.length >= MAX_FILES) { toast(`Höchstens ${MAX_FILES} Dateien auf einmal.`, 'warn'); break; }
      if (!file.size) { toast(`„${file.name}“ ist leer oder ein Ordner. Ordner bitte als ZIP schicken.`, 'warn', 5000); continue; }
      const it = { k: newKey(), file, p: null };
      it.ready = prepare(file).then(p => { it.p = p; show(); });
      items.push(it);
    }
    show();
    input.focus();
  }

  async function fire() {
    if (!gate()) return;
    const mine = items, cap = tidy(input.value.trim()), reply = form._reply;
    items = [];
    input.value = ''; input.dispatchEvent(new Event('input'));
    form.querySelector('.reply-bar')?.remove(); form._reply = null;
    const job = { id: newKey(), ac: new AbortController(), got: 0, total: 0, last: 0, part: () => (job.total ? Math.min(1, job.got / job.total).toFixed(3) : 0), text: () => (job.total ? `${Math.round(Math.min(1, job.got / job.total) * 100)} % von ${fmtSize(job.total)}` : 'Wird vorbereitet…') };
    job.tick = () => {
      if (performance.now() - job.last < 120) return;
      job.last = performance.now();
      const b = document.querySelector(`[data-job="${job.id}"]`);
      if (b) { b.style.setProperty('--p', job.part()); b.querySelector('small').textContent = job.text(); }
    };
    if (!running.has(at)) running.set(at, new Set());
    running.get(at).add(job);
    show();
    try {
      await sendAll(job, mine, { at, cap, reply, send });
      mine.forEach(i => { if (i.p?.thumb) URL.revokeObjectURL(i.p.thumb); });
    } catch (e) {
      if (!e.stopped) toast(`Senden fehlgeschlagen: ${e.message}`, 'error', 6000);
      if (form.isConnected) { items = [...mine, ...items].slice(0, MAX_FILES); if (!input.value) { input.value = cap; input.dispatchEvent(new Event('input')); } } // nichts geht verloren
    } finally {
      running.get(at)?.delete(job);
      redraw.get(at)?.();
    }
  }

  btn.addEventListener('click', () => pick.click());
  pick.addEventListener('change', () => { add([...pick.files]); pick.value = ''; });
  form.addEventListener('submit', e => { if (!items.length) return; e.preventDefault(); e.stopImmediatePropagation(); fire(); }, true);
  tray.addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]')?.dataset.rm, st = e.target.closest('[data-stop]')?.dataset.stop;
    if (rm) { const it = items.find(i => i.k === rm); if (it?.p?.thumb) URL.revokeObjectURL(it.p.thumb); items = items.filter(i => i !== it); show(); }
    if (st) [...(running.get(at) || [])].find(j => j.id === st)?.ac.abort();
  });

  // Strg+V: Screenshots und kopierte Dateien. Kopierter Text (z. B. aus Word) bleibt Text
  const onPaste = e => {
    if (!form.isConnected) return document.removeEventListener('paste', onPaste);
    const t = e.target, other = t !== input && t.closest?.('input, textarea, [contenteditable="true"], .modal');
    const fs = [...(e.clipboardData?.files || [])];
    if (other || !fs.length || e.clipboardData.getData('text/plain').trim()) return;
    e.preventDefault();
    add(fs.map(f => (/^image\.\w+$/i.test(f.name) ? new File([f], `Bild ${new Date().toLocaleString('sv-SE').slice(0, 16).replace(':', '.')}.${f.name.split('.').pop()}`, { type: f.type }) : f)));
  };
  document.addEventListener('paste', onPaste);

  // Reinziehen
  let over = null, depth = 0, idle = 0;
  const leave = () => { clearTimeout(idle); depth = 0; over?.remove(); over = null; };
  col.addEventListener('dragenter', e => {
    if (!hasFiles(e)) return;
    e.preventDefault(); depth++;
    if (over) return;
    const r = col.getBoundingClientRect();
    over = el(`<div class="att-drop" style="left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px"><div>${icon('upload')}<b>Loslassen zum Senden</b><small>Bilder, Videos und Dateien</small></div></div>`);
    document.body.append(over);
  });
  col.addEventListener('dragover', e => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; clearTimeout(idle); idle = setTimeout(leave, 600); });
  col.addEventListener('dragleave', e => { if (hasFiles(e) && --depth <= 0) leave(); });
  col.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault(); leave();
    const dirs = new Set([...e.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(x => x?.isDirectory).map(x => x.name));
    if (dirs.size) toast('Ordner gehen nicht. Pack sie als ZIP, dann klappt es.', 'warn', 5000);
    add([...e.dataTransfer.files].filter(f => !dirs.has(f.name)));
  });
  show();
}

// ---------- Anzeigen ----------
const ICON = { img: 'image', vid: 'film', aud: 'music', file: 'file' };
const known = new Map();    // Schlüssel → { f, from, name } (aus den angezeigten Nachrichten)
const urls = new Map();     // Schlüssel → Adresse der geladenen Datei
const loads = new Map();    // Schlüssel → laufender Download
const failed = new Map();   // Schlüssel → was schiefging
const halves = new Map();   // Schlüssel → schon auf der Festplatte (Bytes), der Rest fehlt noch
const big = f => !f.n && f.size > CACHE_ONE && !!desktop?.files; // geht gleich auf die Festplatte statt in den Speicher
const local = k => !!urls.get(k)?.startsWith('/__shared/');      // liegt als Datei auf diesem PC
const percent = (f, got) => (f.size > 5e9 ? de(Math.min(99.9, Math.floor(got / f.size * 1000) / 10)) : Math.min(99, Math.floor(got / f.size * 100)));
const fmtLeft = s => (s > 5400 ? `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min` : s > 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);

// Angaben aus der Nachricht stammen vom Absender → nur übernehmen, was wirklich passt
function clean(f) {
  if (!f || !KEY.test(f.k) || !PLACE.test(f.at) || !Number.isSafeInteger(f.size) || f.size < 1) return null;
  const n = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v)) || 0));
  return {
    k: f.k, at: f.at, kind: ['img', 'vid', 'aud'].includes(f.kind) ? f.kind : 'file', name: safeName(f.name), type: String(f.type || ''),
    size: Number(f.size), n: n(f.n, 100), pv: !!f.pv, w: n(f.w, 20000), h: n(f.h, 20000), dur: n(f.dur, 1e6), ph: TINY.test(f.ph) ? f.ph : '',
  };
}
const filesOf = m => (Array.isArray(m.files) ? m.files : []).slice(0, MAX_FILES).map(clean).filter(Boolean);
// Nur harmlose Arten bekommen ihren echten Typ, alles andere kann der Browser nur speichern
function playType(f) {
  if (f.kind === 'img') return IMG.has(f.type) ? f.type : 'image/webp';
  if (f.kind === 'vid') return /webm|matroska/.test(f.type) || /\.(webm|mkv)$/i.test(f.name) ? 'video/webm' : 'video/mp4';
  if (f.kind === 'aud') return /^audio\/[\w.+-]+$/.test(f.type) ? f.type : 'audio/mpeg';
  return 'application/octet-stream';
}
const boxes = k => document.querySelectorAll(`[data-att="${k}"]`);
const picOf = f => urls.get(f.kind === 'img' ? f.k : `${f.k}_p`);
function url(k, blob) {
  if (urls.has(k)) return urls.get(k);
  const u = URL.createObjectURL(blob);
  urls.set(k, u);
  // Nicht endlos sammeln: alte Adressen freigeben, die gerade niemand sieht
  if (urls.size > 200) for (const [o, x] of urls) { if (urls.size <= 160) break; const b = o.slice(0, 24); if (!boxes(b).length && viewing !== b) { if (x.startsWith('blob:')) URL.revokeObjectURL(x); urls.delete(o); } }
  return u;
}

function info(e) {
  const { f, from, name } = e, j = loads.get(f.k);
  if (j?.show) {
    if (j.ask) return 'Wo soll die Datei hin?';
    if (j.away) return `${percent(f, j.got)} % · wartet auf ${name}, geht dann von selbst weiter`;
    if (j.wait) return `Verbinde mit ${name}…`;
    const left = j.speed > 0 ? (f.size - j.got) / j.speed : 0;
    return `${percent(f, j.got)} %${j.speed ? ` · ${de(j.speed / 1e6)} MB/s` : ''}${left > 5 ? ` · noch ${fmtLeft(left)}` : ''}${j.slow ? ' · langsam wegen Stream' : j.vpn ? ' · langsam wegen VPN' : ''}`;
  }
  if (halves.get(f.k) > 0) return `${percent(f, halves.get(f.k))} % von ${fmtSize(f.size)} geladen – klicken zum Weitermachen`;
  if (failed.has(f.k)) return 'Nicht geladen – nochmal klicken';
  return `${f.dur ? `${fmtDur(f.dur)} · ` : ''}${fmtSize(f.size)}${!f.n && from !== myUid() && !urls.has(f.k) ? ` · direkt von ${name}` : ''}`;
}
const partOf = k => { const j = loads.get(k), f = known.get(k)?.f; return j?.show && f ? Math.min(1, j.got / f.size).toFixed(3) : 0; };
const cls = k => `${loads.get(k)?.show ? 'busy' : ''} ${failed.has(k) ? 'bad' : ''}`;
const saveLook = k => (loads.get(k)?.show ? ['x', known.has(k) && big(known.get(k).f) ? 'Anhalten' : 'Abbrechen'] : local(k) ? ['folder', 'Im Ordner zeigen'] : ['download', halves.has(k) ? 'Weiterladen' : 'Speichern']);
const saveBtn = k => { const [i, t] = saveLook(k); return `title="${t}">${icon(i)}`; };
const midIcon = e => icon(loads.get(e.f.k)?.show ? 'x' : e.f.n || e.from === myUid() || urls.has(e.f.k) ? 'play' : 'download');

function tileHTML(e, grid) {
  const f = e.f, w = f.w || 16, h = f.h || 9, s = Math.min(1, 420 / w, 320 / h), u = picOf(f);
  const W = Math.max(90, Math.min(420, Math.round(w * s))), H = Math.max(60, Math.min(320, Math.round(h * s)));
  return `<button type="button" class="att-tile k-${f.kind} ${u ? 'has' : ''} ${!f.n && f.kind === 'img' ? 'far' : ''} ${cls(f.k)}" data-att="${f.k}" data-att-open="${f.k}" title="${esc(f.name)}" style="--p:${partOf(f.k)};${grid ? '' : `width:${W}px;aspect-ratio:${W}/${H}`}">
    ${f.ph ? `<img class="att-ph" src="${f.ph}" alt="">` : ''}<img class="att-pic" alt="" ${u ? `src="${u}"` : ''} decoding="sync">
    <span class="att-mid">${midIcon(e)}</span><span class="att-s">${esc(info(e))}</span></button>`;
}
const cardHTML = e => `<div class="att-card ${cls(e.f.k)}" data-att="${e.f.k}" style="--p:${partOf(e.f.k)}"><span class="att-ic">${icon(ICON[e.f.kind])}</span>
  <span class="att-ct"><b title="${esc(e.f.name)}">${esc(e.f.name)}</b><small class="att-s">${esc(info(e))}</small></span>
  ${e.f.kind === 'aud' ? `<button type="button" class="icon-btn" data-att-open="${e.f.k}" title="Abspielen">${icon('play')}</button>` : ''}
  <button type="button" class="icon-btn" data-att-save="${e.f.k}" ${saveBtn(e.f.k)}</button></div>`;

export function filesHTML(m, name = 'deinem Freund') {
  const all = filesOf(m).map(f => { const e = { f, from: m.from, name }; known.set(f.k, e); return e; });
  if (!all.length) return '';
  const see = all.filter(e => e.f.kind === 'img' || e.f.kind === 'vid'), rest = all.filter(e => !see.includes(e));
  return `${see.length ? `<div class="att-see ${see.length > 1 ? 'grid' : ''}">${see.map(e => tileHTML(e, see.length > 1)).join('')}</div>` : ''}${rest.map(cardHTML).join('')}`;
}

function paint(k) {
  const e = known.get(k);
  if (!e) return;
  const u = picOf(e.f), busy = !!loads.get(k)?.show;
  boxes(k).forEach(b => {
    const pic = b.querySelector('.att-pic'), mid = b.querySelector('.att-mid'), save = b.querySelector('[data-att-save]');
    if (pic && u && pic.getAttribute('src') !== u) { pic.src = u; b.classList.add('has'); }
    // nur beim Wechsel neu zeichnen, sonst träfe ein Klick mitten im Neuzeichnen ins Leere
    if (b.classList.contains('busy') !== busy || !busy) { if (mid) mid.innerHTML = midIcon(e); if (save) { const [i, t] = saveLook(k); save.innerHTML = icon(i); save.title = t; } }
    b.classList.toggle('busy', busy);
    b.classList.toggle('bad', failed.has(k));
    b.style.setProperty('--p', partOf(k));
    b.querySelector('.att-s').textContent = info(e);
  });
}
function tick(k, j) {
  const now = performance.now();
  if (now - (j.t || 0) < 400) return;
  if (j.t) { const v = (j.got - j.had) / (now - j.t) * 1000; j.speed = j.speed ? j.speed * 0.7 + v * 0.3 : v; }
  j.t = now; j.had = j.got;
  if (j.show) paint(k);
}

// Lädt eine Datei: erst von diesem PC, dann aus Firestore, sonst direkt vom PC des Absenders
function load(k, wanted) {
  let j = loads.get(k);
  if (j) { if (wanted && !j.show) { j.show = true; paint(k); } return j.p; }
  const { f, from, name } = known.get(k);
  j = { ac: new AbortController(), show: wanted, got: 0, speed: 0 };
  loads.set(k, j); failed.delete(k);
  j.p = (async () => {
    let b = await cacheGet(k);
    if (!b && f.n && (from === myUid() || await cloudFree())) { try { b = await fromCloud(f, j); } catch (e) { if (!e.gone || !j.show || from === myUid()) throw e; j.got = 0; } }
    if (!b && from === myUid()) throw err('Die Datei liegt nicht mehr dort, wo sie beim Senden war.');
    if (!b && !j.show) throw err('Zum Laden anklicken');
    if (!b && big(f)) { await toDisk(f, from, name, j); return null; }
    if (!b) b = await fromPC(f, from, name, j);
    b = new Blob([b], { type: playType(f) });
    cachePut(k, b);
    return b;
  })().finally(() => loads.delete(k));
  paint(k);
  return j.p;
}
async function ready(k, wanted) {
  if (urls.has(k)) return urls.get(k);
  try {
    if (await fromDisk(k)) return urls.get(k);
    const b = await load(k, wanted);
    if (b) return url(k, b);
    return await fromDisk(k) ? urls.get(k) : null;
  } catch (x) {
    if (!x.stopped) { failed.set(k, x.message); if (wanted) toast(x.message, 'warn', 6000); }
    return null;
  } finally { paint(k); }
}

// Eigene große Dateien und alles, was schon als Datei gespeichert ist: läuft direkt von der Festplatte
async function fromDisk(k) {
  const { f, from } = known.get(k);
  if (f.n || !(from === myUid() || big(f)) || !await desktop?.files?.size(k)) return false;
  urls.set(k, `/__shared/${k}`);
  return true;
}

// Bilder laden von selbst, sobald man sie sieht (höchstens 4 gleichzeitig). Videos und Dateien erst auf Klick
const queue = []; let active = 0;
function pump() {
  while (active < (streaming() ? 1 : 4) && queue.length) {
    const k = queue.shift(), e = known.get(k);
    if (!e || picOf(e.f) || failed.has(k)) continue;
    active++;
    (e.f.kind === 'img' ? ready(k, false) : poster(e.f)).catch(() => {}).finally(() => { active--; pump(); });
  }
}
async function poster(f) {
  const id = `${f.k}_p`;
  let b = await cacheGet(id);
  if (!b) { b = new Blob([await getPart(`${f.at}/${id}`)], { type: 'image/webp' }); cachePut(id, b); }
  url(id, b); paint(f.k);
}
const eyes = new IntersectionObserver(list => {
  for (const x of list) if (x.isIntersecting) { eyes.unobserve(x.target); queue.push(x.target.dataset.att); }
  pump();
}, { rootMargin: '400px' });
function hydrate(list) {
  eyes.disconnect(); queue.length = 0;
  list.querySelectorAll('.att-tile:not(.has)').forEach(b => {
    const e = known.get(b.dataset.att);
    if (e && (e.f.kind === 'img' ? e.f.n || e.from === myUid() : e.f.pv)) eyes.observe(b);
  });
  // Große Dateien, die schon hier liegen, zeigen gleich den Ordner-Knopf
  list.querySelectorAll('.att-card').forEach(b => {
    const k = b.dataset.att, f = known.get(k)?.f;
    if (f && !f.n && !urls.has(k)) fromDisk(k).then(yes => yes && paint(k)).catch(() => {});
  });
}

async function open(k) {
  const e = known.get(k);
  if (!e) return;
  if (loads.get(k)?.show) { loads.get(k).ac.abort(); return; } // nochmal klicken = abbrechen
  const t = Date.now(), u = await ready(k, true);
  if (!u) return;
  if (Date.now() - t < 15_000 && boxes(k).length && !(big(e.f) && Date.now() - t > 3000)) view(k);
  else toast(`„${e.f.name}“ ist geladen.`, 'success', 5000); // hat gedauert → nicht einfach ins Bild springen
}
async function save(k) {
  const e = known.get(k);
  if (!e) return;
  if (loads.get(k)?.show) { loads.get(k).ac.abort(); return; }
  const t = Date.now(), u = await ready(k, true);
  if (!u) return;
  if (local(k)) { // liegt schon als Datei da → nicht nochmal kopieren, sondern zeigen
    if (Date.now() - t > 3000) return toast(`„${e.f.name}“ ist gespeichert.`, 'success', 6000);
    if (await desktop.files.show(k)) return;
    urls.delete(k); paint(k); // inzwischen verschoben oder gelöscht
    return e.from === myUid() ? toast('Die Datei liegt nicht mehr dort, wo sie beim Senden war.', 'warn', 6000) : save(k);
  }
  const a = el('<a hidden></a>');
  a.href = u; a.download = e.f.name;
  document.body.append(a); a.click(); a.remove();
}

// ---------- Groß ansehen ----------
let viewing = null, closeView = () => {};
function view(k) {
  closeView();
  const e = known.get(k), f = e.f, u = urls.get(k);
  const keys = f.kind === 'img' ? [...new Set([...document.querySelectorAll('#msg-list .att-tile.k-img.has')].map(b => b.dataset.att))] : []; // blättern nur durch geladene Bilder
  const at = keys.indexOf(k);
  const w = el(`<div class="vw" tabindex="-1" role="dialog" aria-label="${esc(f.name)}">
    <div class="vw-bar"><div class="vw-n"><b>${esc(f.name)}</b><small>${esc(e.name)} · ${fmtSize(f.size)}</small></div>
      ${f.kind === 'img' ? `<button class="icon-btn" data-vw="copy" title="Bild kopieren">${icon('copy')}</button>` : ''}
      <button class="icon-btn" data-vw="save" title="Speichern">${icon('download')}</button><button class="icon-btn" data-vw="close" title="Schließen (Esc)">${icon('x')}</button></div>
    ${at > 0 ? '<button class="vw-go prev" data-vw="prev" title="Vorheriges">‹</button>' : ''}${at >= 0 && at < keys.length - 1 ? '<button class="vw-go next" data-vw="next" title="Nächstes">›</button>' : ''}
    <div class="vw-box">${f.kind === 'img' ? `<img src="${u}" alt="" title="Klick: Originalgröße">` : f.kind === 'vid' ? `<video src="${u}" controls autoplay controlslist="nodownload"></video>` : `<audio src="${u}" controls autoplay></audio>`}</div></div>`);
  const media = w.querySelector('video, audio'), box = w.querySelector('.vw-box');
  if (media) {
    media.volume = Math.min(1, (settings.outputVolume ?? 100) / 100);
    if (media.setSinkId && settings.outputDevice && settings.outputDevice !== 'default') media.setSinkId(settings.outputDevice).catch(() => {});
    media.addEventListener('error', () => { box.innerHTML = `<div class="vw-no">${icon('film')}<b>Nyx kann dieses Format nicht abspielen</b><small>Speichere die Datei und öffne sie mit einem anderen Programm.</small><button class="btn primary" data-vw="save">${icon('download')} Speichern</button></div>`; });
  }
  const go = async d => { const n = keys[at + d]; if (n && await ready(n, true) && w.isConnected) view(n); };
  const onKey = ev => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeView(); }
    else if (f.kind === 'img' && (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight')) { ev.preventDefault(); ev.stopPropagation(); go(ev.key === 'ArrowLeft' ? -1 : 1); }
  };
  closeView = () => { removeEventListener('keydown', onKey, true); media?.pause(); w.remove(); viewing = null; closeView = () => {}; };
  w.addEventListener('click', ev => {
    const a = ev.target.closest('[data-vw]')?.dataset.vw;
    if (a === 'save') save(k);
    else if (a === 'copy') copyPic(box.querySelector('img'));
    else if (a === 'prev' || a === 'next') go(a === 'prev' ? -1 : 1);
    else if (ev.target.matches('.vw-box img')) box.classList.toggle('full');
    else if (a === 'close' || ev.target === w || ev.target === box) closeView();
  });
  addEventListener('keydown', onKey, true);
  document.body.append(w);
  viewing = k;
  w.focus();
}
async function copyPic(img) {
  try {
    const c = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
    c.getContext('2d').drawImage(img, 0, 0);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await c.convertToBlob({ type: 'image/png' }) })]);
    toast('Bild kopiert', 'success');
  } catch (e) { toast(`Kopieren fehlgeschlagen: ${e.message}`, 'error'); }
}

document.addEventListener('click', e => {
  const o = e.target.closest?.('[data-att-open]'), s = e.target.closest?.('[data-att-save]');
  if (o) open(o.dataset.attOpen); else if (s) save(s.dataset.attSave);
});
// Datei neben den Chat fallen gelassen → nichts tun (sonst würde Windows sie öffnen wollen)
document.addEventListener('dragover', e => { if (hasFiles(e) && !e.defaultPrevented) { e.preventDefault(); e.dataTransfer.dropEffect = 'none'; } });
document.addEventListener('drop', e => { if (hasFiles(e)) e.preventDefault(); });

// ---------- Direkt von PC zu PC ----------
// Anklopfen läuft über rtc/<an>/<von>/f/<Anfrage> in der Echtzeit-Datenbank. Den Schlüssel der Datei kennt nur, wer die Nachricht lesen darf.
const partial = new Map(); // Schlüssel → schon geladener Anfang; bricht die Verbindung ab, geht es dort weiter
const sig = (to, from, id) => ref(rtdb, `rtc/${to}/${from}/f/${id}`);
const within = (p, ms, msg, more) => { let t; return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(err(msg, more)), ms); })]).finally(() => clearTimeout(t)); };
const gathered = pc => (pc.iceGatheringState === 'complete' ? null : Promise.race([new Promise(ok => pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && ok())), sleep(2500)]));
const isOpen = dc => (dc.readyState === 'open' ? null : new Promise((ok, no) => { dc.addEventListener('open', () => ok(), { once: true }); dc.addEventListener('close', () => no(err('Verbindung getrennt')), { once: true }); }));

async function fromPC(f, owner, name, j) {
  let have = partial.get(f.k);
  if (!have) partial.set(f.k, have = {
    got: 0, blobs: [], buf: [], n: 0,
    put(b) { have.buf.push(b); have.n += b.byteLength; if (have.n > 8 * MB) { have.blobs.push(new Blob(have.buf)); have.buf = []; have.n = 0; } }, // nicht alles im Arbeitsspeicher halten
  });
  await pullAll(f, owner, name, j, have);
  partial.delete(f.k);
  return new Blob([...have.blobs, ...have.buf]);
}

// Große Datei: gleich auf die Festplatte, dann ist egal, wie groß sie ist
let saving = 0;
const stayAwake = () => desktop?.files?.awake(serving + saving > 0);
async function toDisk(f, owner, name, j) {
  j.ask = true; paint(f.k);
  const r = await desktop.files.begin(f.k, f.name, f.size); // Windows fragt beim ersten Mal, wohin
  j.ask = false;
  if (r.no) throw stopped();
  if (r.free != null) throw err(`Dort ist zu wenig Platz: Die Datei hat ${fmtSize(f.size)}, frei sind ${fmtSize(r.free)}. Nimm ein anderes Laufwerk oder mach Platz.`);
  if (r.e) throw err(r.e);
  const have = {
    got: r.got, disk: true, buf: [], n: 0, open: 0, q: Promise.resolve(), dead: null, fail: () => {}, flow: () => {},
    put(b) {
      have.buf.push(b); have.n += b.byteLength;
      if (have.n < 2 * MB && have.got < f.size) return;
      const part = new Uint8Array(have.n);
      let at = 0;
      for (const x of have.buf) { part.set(new Uint8Array(x), at); at += x.byteLength; }
      have.buf = []; have.n = 0; have.open += at;
      have.q = have.q.then(async () => {
        if (have.dead) return;
        const w = await desktop.files.write(f.k, part).catch(e => ({ e: e.message }));
        have.open -= at;
        if (w.e) { have.dead = err(w.e, { final: true }); have.fail(have.dead); } else { halves.set(f.k, w.got); have.flow(); }
      });
    },
  };
  halves.set(f.k, have.got);
  saving++; stayAwake();
  try {
    if (j.ac.signal.aborted) throw stopped();
    await pullAll(f, owner, name, j, have);
    await have.q;
    if (have.dead) throw have.dead;
    const end = await desktop.files.finish(f.k);
    if (end.e) throw err(end.e);
    halves.delete(f.k);
  } catch (e) {
    await have.q; await desktop.files.stop(f.k); // was auf der Festplatte liegt, bleibt fürs Weitermachen
    throw e;
  } finally { saving--; stayAwake(); }
}

async function pullAll(f, owner, name, j, have) {
  const start = have.got;
  for (let round = 1; have.got < f.size; round++) {
    const before = have.got;
    j.got = have.got; j.wait = true; paint(f.k);
    try { await pull(f, owner, name, j, have); }
    catch (e) {
      if (j.ac.signal.aborted && !e.final) throw stopped();
      if (have.got > before) round = 0; // es ging voran → weiter probieren
      // Große Dateien dauern Stunden: Ist der andere weg, wartet Nyx auf ihn
      if (have.disk && !have.dead && !e.stopped && (e.later || (round >= 2 && have.got > start))) { await untilBack(owner, j, f.k); round = 0; continue; }
      if (e.stopped || e.final) throw e;
      if (round >= 2) throw e;
      await sleep(1200);
    }
  }
}
async function untilBack(owner, j, k) {
  j.away = true; paint(k);
  // Wer unsichtbar ist, sieht offline aus. Darum fragt Nyx jede Minute auch so mal nach
  try { for (let s = 0; s < 60 && !(s >= 10 && presenceOf(owner) !== 'offline'); s += 2) { await sleep(2000); if (j.ac.signal.aborted) throw stopped(); } }
  finally { j.away = false; }
}
async function pull(f, owner, name, j, have) {
  const id = newKey(), ask = sig(owner, myUid(), id), reply = sig(myUid(), owner, id);
  const pc = new RTCPeerConnection({ iceServers }), dc = pc.createDataChannel('file');
  dc.binaryType = 'arraybuffer';
  let off = null, beat = 0, beats = 0, held = false, take = null, fail;
  const broken = new Promise((_, no) => { fail = no; });
  broken.catch(() => {});
  const onStop = () => fail(stopped());
  j.ac.signal.addEventListener('abort', onStop, { once: true });
  const offline = `${name} ist gerade nicht erreichbar. Große Dateien kommen direkt von PC zu PC, dafür muss Nyx bei ${name} offen sein.`;
  try {
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    const answer = new Promise((ok, no) => {
      off = onValue(reply, s => {
        const v = s.val();
        if (v?.a) ok(v.a);
        else if (v?.e) no(err(v.e === 'busy' ? `${name} verschickt gerade schon viel. Versuch es gleich nochmal.` : `${name} hat die Datei nicht mehr.`, { final: true, later: v.e === 'busy' }));
      }, () => no(err('Keine Berechtigung')));
    });
    onDisconnect(ask).remove().catch(() => {});
    await set(ask, { k: f.k, o: direct(pc.localDescription.sdp) });
    const quick = state.friends.has(owner) && presenceOf(owner) === 'offline'; // sieht offline aus (oder ist unsichtbar) → kurz probieren
    const sdp = await Promise.race([within(answer, quick ? 6000 : 12_000, offline, { final: true, later: true }), broken]);
    await pc.setRemoteDescription(direct({ type: 'answer', sdp }));
    await Promise.race([within(Promise.resolve(isOpen(dc)), 15_000, `Keine direkte Verbindung zu ${name} möglich.`), broken]);
    j.wait = false;
    let last = Date.now();
    // Kommt die Festplatte nicht hinterher, macht der andere kurz Pause (ab 1.8.3)
    have.fail = fail;
    have.flow = () => {
      if (!have.disk || held === (held ? have.open > 16 * MB : have.open > 64 * MB) || dc.readyState !== 'open') return;
      held = !held; last = Date.now();
      dc.send(JSON.stringify({ hold: held }));
    };
    const all = new Promise(ok => {
      const put = b => {
        if (have.dead) return;
        if (have.got + b.byteLength > f.size) return fail(err('Es kam mehr an, als die Datei groß ist.', { final: true }));
        last = Date.now();
        have.got += b.byteLength; j.got = have.got;
        have.put(b); have.flow?.();
        tick(f.k, j);
        if (have.got >= f.size) ok();
      };
      dc.onmessage = e => {
        if (typeof e.data === 'string') {
          const m = JSON.parse(e.data);
          if (m.p != null || m.l) return take?.msg(m);
          last = Date.now();
          if (m.v >= 2) take ||= newTake(dc, { at: have.got, ice: iceServers, fix: direct, put }); // schnelle Art (ab 1.8.4)
          if (m.size && m.size !== f.size) fail(err('Die Datei wurde inzwischen geändert.', { final: true }));
          if ('slow' in m) j.slow = !!m.slow;
          return;
        }
        if (take) take.data(e.data); else put(e.data);
      };
    });
    dc.onclose = () => fail(err(`Die Verbindung zu ${name} ist abgebrochen.`));
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') fail(err(`Die Verbindung zu ${name} ist abgebrochen.`)); };
    beat = setInterval(() => {
      if (!held && Date.now() - last > 25_000) fail(err(`${name} schickt nichts mehr.`));
      say(dc, { max: oldRate(), mode: mode(state.watchAt) });
      if (beats++ % 3 === 0) wayOf(pc).then(w => { j.vpn = w === 'VPN'; desktop?.callAlive?.(`Datei laden ${((j.speed || 0) / 1e6).toFixed(2)} MB/s art=${take ? 'neu' : 'alt'} weg=${w}`); }).catch(() => {}); // hält auch das WLAN ruhig
    }, 3000);
    say(dc, { from: have.got, max: oldRate(), mode: mode(state.watchAt), v: 2 });
    await Promise.race([all, broken]);
  } finally {
    clearInterval(beat); off?.(); take?.close();
    j.ac.signal.removeEventListener('abort', onStop);
    dc.onclose = null; pc.close(); have.fail = have.flow = () => {};
    remove(ask).catch(() => {}); remove(reply).catch(() => {});
    onDisconnect(ask).cancel().catch(() => {});
  }
}

// Der andere PC fragt nach einer Datei, die von hier verschickt wurde
async function source(k) {
  const b = await cacheGet(k);
  if (b) return { size: b.size, read: (a, z) => b.slice(a, z).arrayBuffer() };
  const size = await desktop?.files?.size(k);
  if (!size) return null;
  return { size, read: async (a, z) => { const r = await fetch(`/__shared/${k}`, { headers: { Range: `bytes=${a}-${z - 1}` } }); if (r.status !== 206) throw err('Datei weg'); return r.arrayBuffer(); } };
}
let serving = 0;
async function serve(from, id, q) {
  const back = sig(from, myUid(), id);
  let pc = null, pour = null, notes = 0;
  serving++; stayAwake();
  try {
    if (serving > 8) return await set(back, { e: 'busy' });
    const src = KEY.test(q.k) ? await source(q.k) : null;
    if (!src) return await set(back, { e: 'gone' });
    pc = new RTCPeerConnection({ iceServers });
    const got = new Promise(ok => { pc.ondatachannel = e => ok(e.channel); });
    await pc.setRemoteDescription(direct({ type: 'offer', sdp: String(q.o) }));
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    await set(back, { a: direct(pc.localDescription.sdp) });
    const dc = await within(got, 20_000, 'Keine Verbindung');
    dc.binaryType = 'arraybuffer'; dc.bufferedAmountLowThreshold = 512 * 1024;
    let max = 0, theirs = 0, v = 1, hold = false, start;
    const begin = new Promise(ok => { start = ok; });
    dc.onmessage = e => {
      try {
        const m = JSON.parse(e.data);
        if (m.r || m.l) return pour?.msg(m);
        if ('max' in m) max = Math.max(0, Number(m.max) || 0);
        if ('mode' in m) theirs = [0, 1, 2].includes(m.mode) ? m.mode : 1;
        if ('hold' in m) hold = !!m.hold;
        if ('from' in m) { v = m.v || 1; start(Math.max(0, Math.floor(Number(m.from)) || 0)); }
      } catch {}
    };
    const gone = new Promise(ok => { dc.onclose = ok; pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) ok(); }; });
    let pos = await within(begin, 20_000, 'Keine Anfrage'), slow = null;
    if (v >= 2) { // schnelle Art: pipe.js
      let over = false;
      gone.then(() => { over = true; });
      const both = () => { const m = Math.max(mode(state.sendAt), theirs); if ((m === 2) !== slow) { slow = m === 2; say(dc, { slow }); } return m; };
      say(dc, { size: src.size, v: 2 });
      pour = newPour(dc, { src, pos, ice: iceServers, fix: direct, mode: both, hold: () => hold, alive: () => !over && dc.readyState === 'open' });
      notes = setInterval(() => wayOf(pc).then(w => desktop?.callAlive?.(`Datei senden ${pour.note()} art=${both()} weg=${w}`)).catch(() => {}), 10_000);
      await pour.run();
      return await Promise.race([gone, sleep(60_000)]);
    }
    say(dc, { size: src.size });
    while (pos < src.size && dc.readyState === 'open') {
      const block = await src.read(pos, Math.min(pos + 1024 * 1024, src.size));
      for (let i = 0, n = 0; i < block.byteLength && dc.readyState === 'open'; i += n) {
        const limit = Math.min(oldRate(), max || Infinity), low = limit < 500_000;
        n = Math.min(CHUNK, block.byteLength - i);
        if (low !== slow) { slow = low; dc.send(JSON.stringify({ slow })); }
        await pace(n, limit);
        while (hold && dc.readyState === 'open') await sleep(50);
        if (dc.bufferedAmount > 2 * MB) await Promise.race([new Promise(ok => dc.addEventListener('bufferedamountlow', ok, { once: true })), gone]);
        if (dc.readyState === 'open') dc.send(new Uint8Array(block, i, n));
      }
      pos += block.byteLength;
    }
    await Promise.race([gone, sleep(60_000)]); // der Empfänger trennt, sobald alles da ist
  } catch (e) { console.warn('Datei verschicken', e?.message); }
  finally {
    serving--; stayAwake(); clearInterval(notes);
    pour?.close(); pc?.close();
    remove(back).catch(() => {});
    remove(sig(myUid(), from, id)).catch(() => {});
  }
}

let offs = [];
export function startFiles() {
  stopFiles();
  import('./call.js').then(m => { callMod = m; }); import('./voice.js').then(m => { voiceMod = m; }); import('./play.js').then(m => { playMod = m; });
  offs.push(on('msgs-rendered', hydrate), on('nav', () => closeView()));
  desktop?.files?.parts().then(p => { for (const [k, n] of Object.entries(p)) { halves.set(k, n); if (known.has(k)) paint(k); } }).catch(() => {});
  if (!rtdb) return;
  const seen = new Set();
  let first = true;
  offs.push(onValue(ref(rtdb, `rtc/${myUid()}`), s => {
    for (const [from, v] of Object.entries(s.val() || {})) for (const [id, q] of Object.entries(v?.f || {})) {
      if (!q?.o || seen.has(id)) continue;
      seen.add(id);
      if (first) remove(sig(myUid(), from, id)).catch(() => {}); // Reste von vorher
      else serve(from, id, q);
    }
    first = false;
  }, () => {}));
}
export function stopFiles() {
  offs.forEach(f => { try { f(); } catch {} }); offs = [];
  closeView();
  for (const j of loads.values()) j.ac.abort();
  for (const set_ of running.values()) for (const j of set_) j.ac.abort();
  queue.length = 0;
}
