// Nyx Music – eigener Musik-Player
// • Songs: Audius (riesiger freier Musik-Katalog, ganze Songs, gratis, ohne Werbung, ohne Konto)
// • Songtexte: LRCLIB (frei, viele Texte zeitgenau zum Mitlesen)
// • Zusammen hören: Wer einlädt, steuert – alle anderen hören synchron mit (über status/<uid>/listen in der Realtime-DB)
import { rtdb, ref, onValue, set, remove, onDisconnect, emulator } from './firebase.js';
import { state, emit, on, runCleanup, setCleanup } from './state.js';
import { settings, onSetting } from './settings-store.js';
import { $, el, esc, icon, toast, avatarHTML, openModal, presenceOf } from './ui.js';

const API = 'https://api.audius.co/v1', APP = 'NyxMusic';
// Songs, zu denen es bei LRCLIB einen zeitgenauen Text gibt (geprüft: gleicher Titel, Künstler und Länge)
const LYRIC_SONGS = [
  'y8NWZ n1zqQ LKWVl n0404 qEJgB zKgQq PkrZN WY76o 7d1qA nQ5vW x5RrY wVBGK w7yl5 XjMBR',
  'j4vgG o676v 4baRa wyE3r N6Z78 GY4Bl jEQy4 wYm5pj1 amOWA Ak6Rm QWNJw PV00R aNZExgA YaWap',
  '6kJdG JbQN0 xNZ5j P6l1k o943d pGXgB 8Z7mW ZkRm4 K5xNr QVo7v oWa1J dVyWM agq9aAz LWyN9',
  'xjJJ7 YaGMv VPwqQ2r 1OJyy Zb8oJ jVmQZ AMBkk qzXNY r7XoBBG zyX55 dY6vP ZEaB4 5xG3M qGPyz',
  '4z6Nb xjqpxyj K9KV2 wpREp B576A BZ7vWV1 mBqdry xvAgY 437ab gb762 J7Rg6 oaGo5za 2Pr5ENZ 8PPrvXO',
  'jmQoa',
].join(' ').split(' ');
const GENRES = [['', 'Trending'], ['lyrics', '🎤 Mit Songtext'], ['Hip-Hop/Rap', 'Hip-Hop'], ['Electronic', 'Electronic'], ['Pop', 'Pop'], ['Trap', 'Trap'], ['House', 'House'],
  ['Drum & Bass', 'Drum & Bass'], ['Dubstep', 'Dubstep'], ['Lo-Fi', 'Lo-Fi'], ['R&B/Soul', 'R&B'], ['Techno', 'Techno'], ['Rock', 'Rock'],
  ['Latin', 'Latin'], ['Ambient', 'Chill'], ['Jazz', 'Jazz']];

const me = () => state.user?.uid;
const fmt = s => { s = Math.max(0, Math.floor(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// ---------- Player ----------
const P = {
  queue: [], i: -1, shuffle: false, repeat: localStorage.getItem('nyx.music.repeat') || 'off',
  vol: Math.min(100, Math.max(0, Number(localStorage.getItem('nyx.music.vol') ?? 70))),
  list: [], listTitle: 'Trending', genre: '', query: '', loading: false,
  lyrics: null, lyricsKey: null, showLyrics: localStorage.getItem('nyx.music.lyrics') !== '0',
};
const audio = new Audio();
audio.crossOrigin = 'anonymous';
audio.preload = 'auto';
let ctx = null, gain = null, analyser = null, freq = null;

export const current = () => P.queue[P.i] || null;
export const isPlaying = () => !!current() && !audio.paused;

function initAudio() {
  if (ctx) return;
  try {
    ctx = new AudioContext();
    const src = ctx.createMediaElementSource(audio);
    analyser = ctx.createAnalyser(); analyser.fftSize = 256; analyser.smoothingTimeConstant = 0.78;
    gain = ctx.createGain();
    src.connect(analyser); analyser.connect(gain); gain.connect(ctx.destination);
    freq = new Uint8Array(analyser.frequencyBinCount);
    applyVol(); applySink();
  } catch (e) { console.warn('music audio', e); ctx = null; }
}
function applyVol() {
  const v = (P.vol / 100) ** 1.6; // fühlt sich natürlicher an als linear
  if (gain) gain.gain.value = v; else audio.volume = v;
}
function applySink() {
  const id = settings.outputDevice && settings.outputDevice !== 'default' ? settings.outputDevice : '';
  if (ctx?.setSinkId) ctx.setSinkId(id).catch(() => {});
  else if (audio.setSinkId) audio.setSinkId(id).catch(() => {});
}
onSetting(k => { if (k === 'outputDevice') applySink(); });

// Cover liegen auf mehreren Servern: Lädt eins nicht (oder hängt), kommt es vom nächsten
const artBad = new Set(), hostBad = new Map(), artTracks = new Map();
const hostOf = u => { try { return new URL(u).host; } catch { return ''; } };
const pickArt = urls => urls.find(u => !artBad.has(u) && (hostBad.get(hostOf(u)) || 0) < 2) || urls.find(u => !artBad.has(u)) || null;
const artUrls = a => { const u = a?.['480x480'] || a?.['150x150']; return u ? [u, ...(a.mirrors || []).map(m => m + new URL(u).pathname)] : []; };
const artImg = (t, lazy = false) => (t.art ? `<img src="${esc(t.art)}" alt="" ${lazy ? 'loading="lazy" ' : ''}data-art="${esc(t.id)}">` : '');
function artFail(img) {
  const bad = img.getAttribute('src');
  if (!artBad.has(bad)) { artBad.add(bad); hostBad.set(hostOf(bad), (hostBad.get(hostOf(bad)) || 0) + 1); }
  const u = artTracks.get(img.dataset.art)?.art;
  if (u) img.src = u; else img.remove();
  if (u && view && current()?.id === img.dataset.art) view.querySelector('.mv-bg-img').style.backgroundImage = `url("${u}")`;
}
function watchArts() {
  const now = performance.now();
  view?.querySelectorAll('img[data-art]').forEach(i => {
    const r = i.complete ? null : i.getBoundingClientRect();
    if (!r?.width || r.bottom < 0 || r.top > innerHeight) return;
    i._since ||= now;
    if (now - i._since > 4000) { i._since = 0; artFail(i); }
  });
}
document.addEventListener('error', e => { if (e.target?.tagName === 'IMG' && e.target.dataset.art) artFail(e.target); }, true);
addEventListener('online', () => { artBad.clear(); hostBad.clear(); });

function mapTrack(t) {
  const urls = [...artUrls(t.artwork), ...artUrls(t.user?.profile_picture)];
  const o = { id: t.id, title: t.title || 'Unbekannt', artist: t.user?.name || '', dur: t.duration || 0, genre: t.genre || '', get art() { return pickArt(urls); } };
  artTracks.set(o.id, o);
  return o;
}
async function api(path) {
  const r = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}app_name=${APP}`);
  if (!r.ok) throw new Error(`Audius ${r.status}`);
  return (await r.json()).data || [];
}
const streamUrl = id => `${API}/tracks/${encodeURIComponent(id)}/stream?app_name=${APP}`;

function load(t, { at = 0, play = true } = {}) {
  initAudio();
  audio.src = streamUrl(t.id);
  if (at > 0) audio.addEventListener('loadedmetadata', () => { try { audio.currentTime = at; } catch {} }, { once: true });
  if (play) audio.play().catch(e => { if (e.name !== 'AbortError') toast('Song konnte nicht abgespielt werden.', 'error'); });
  mediaSession(t);
  loadLyrics(t);
  changed();
}

export function playList(list, idx) {
  if (guestBlocked()) return;
  P.queue = list.slice(); P.i = idx;
  load(P.queue[P.i]);
  hostPublish();
}
export function togglePlay() {
  if (guestBlocked()) return;
  if (!current()) { if (P.list.length) playList(P.list, 0); return; }
  if (ctx?.state === 'suspended') ctx.resume();
  if (audio.paused) audio.play().catch(() => {}); else audio.pause();
}
export function next(auto = false) {
  if (guestBlocked()) return;
  if (!P.queue.length) return;
  if (auto && P.repeat === 'one') { audio.currentTime = 0; audio.play().catch(() => {}); hostPublish(); return; }
  let n = P.shuffle ? Math.floor(Math.random() * P.queue.length) : P.i + 1;
  if (P.shuffle && P.queue.length > 1 && n === P.i) n = (n + 1) % P.queue.length;
  if (n >= P.queue.length) { if (P.repeat === 'all' || !auto) n = 0; else { audio.pause(); hostPublish(); return; } }
  P.i = n; load(P.queue[P.i]); hostPublish();
}
export function prev() {
  if (guestBlocked()) return;
  if (!P.queue.length) return;
  if (audio.currentTime > 4) { audio.currentTime = 0; hostPublish(); return; }
  P.i = (P.i - 1 + P.queue.length) % P.queue.length; load(P.queue[P.i]); hostPublish();
}
function seek(frac) {
  if (guestBlocked()) return;
  const d = audio.duration || current()?.dur;
  if (!d) return;
  audio.currentTime = Math.max(0, Math.min(d - 0.5, frac * d));
  hostPublish();
}
function setVol(v) { P.vol = Math.max(0, Math.min(100, Math.round(v))); localStorage.setItem('nyx.music.vol', P.vol); applyVol(); paintTime(); }
function addToQueue(t) {
  if (guestBlocked()) return;
  if (!current()) { playList([t], 0); return; }
  P.queue.splice(P.i + 1, 0, t);
  toast(`„${t.title}“ spielt als Nächstes`, 'success');
  renderQueue();
}

audio.addEventListener('ended', () => { if (L.role !== 'guest') next(true); });
audio.addEventListener('play', () => { changed(); hostPublish(); });
audio.addEventListener('pause', () => { changed(); hostPublish(); });
audio.addEventListener('playing', () => hostPublish()); // erst jetzt läuft der Ton wirklich (nach dem Laden)
audio.addEventListener('seeked', () => hostPublish());
audio.addEventListener('error', () => { if (audio.src && current()) { toast('Song nicht verfügbar – nächster Song.', 'warn'); if (L.role !== 'guest') setTimeout(() => next(true), 600); } });

function mediaSession(t) {
  if (!('mediaSession' in navigator)) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: 'Nyx Music', artwork: t.art ? [{ src: t.art, sizes: '480x480' }] : [] });
  navigator.mediaSession.setActionHandler('play', togglePlay);
  navigator.mediaSession.setActionHandler('pause', togglePlay);
  navigator.mediaSession.setActionHandler('nexttrack', () => next());
  navigator.mediaSession.setActionHandler('previoustrack', prev);
}

// Alles, was vom Player abhängt, neu zeichnen + „Hört gerade“ melden
let activityTimer = 0;
function changed() {
  renderMini(); renderNow(); renderList();
  clearTimeout(activityTimer);
  activityTimer = setTimeout(async () => {
    const t = current();
    const { setNyxMusic } = await import('./activity.js');
    setNyxMusic(t && !audio.paused ? { title: t.title, artist: t.artist, cover: t.art } : null);
  }, audio.paused ? 4000 : 300);
  emit('music');
}

// ---------- Songtexte (LRCLIB) ----------
const LY_NONE = 'Für diesen Song gibt es noch keinen Songtext.';
const lyCache = new Map(); // Song-ID -> Songtext
const norm = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const bare = s => String(s || '').replace(/\s*[([][^)\]]*[)\]]/g, ' ').replace(/\s+(feat|ft)\.?\s.*$/i, '').trim();
const alike = (a, b) => !!a && (a === b || (a.length > 3 && b.length > 3 && (a.includes(b) || b.includes(a))));
// „Künstler - Titel“ steckt oft im Songtitel, sonst zählt der Name des Kanals
function lyricNames(t) {
  const m = t.title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  return [...(m ? [{ artist: bare(m[1]), title: bare(m[2]) }] : []), { artist: bare(t.artist), title: bare(t.title) }].filter(n => n.title && n.artist);
}
const pause = ms => new Promise(ok => setTimeout(ok, ms));
async function lrclib(q) {
  for (let i = 0; ; i++) {
    const r = await fetch(`https://lrclib.net/api/search?${new URLSearchParams(q)}`, { signal: AbortSignal.timeout(9000) }).catch(() => null);
    if (r?.ok) return r.json();
    if (r?.status === 404) return [];
    if (i >= 2) throw new Error(`LRCLIB ${r?.status || 'nicht erreichbar'}`);
    await pause(1500 * (i + 1)); // gerade überlastet → gleich nochmal
  }
}
function parseLrc(s) {
  const out = [];
  for (const line of String(s || '').split('\n')) {
    const tags = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const text = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const tg of tags) out.push({ t: Number(tg[1]) * 60 + Number(tg[2]), text });
  }
  return out.sort((a, b) => a.t - b.t);
}
async function findLyrics(t) {
  let plain = null;
  for (const n of lyricNames(t)) {
    // Nur Texte vom richtigen Song: Titel und Künstler müssen passen
    const hits = (await lrclib({ track_name: n.title, artist_name: n.artist })).filter(x => alike(norm(bare(x.trackName)), norm(n.title)) && alike(norm(x.artistName), norm(n.artist)));
    const near = hits.filter(x => Math.abs(x.duration - t.dur) <= 3); // nur bei gleicher Länge läuft der Text im Takt mit
    const synced = near.find(x => x.syncedLyrics);
    if (synced) return { synced: parseLrc(synced.syncedLyrics) };
    if (near.length && near.every(x => x.instrumental)) return { none: 'Instrumental – kein Text 🎶' };
    plain ||= (near.find(x => x.plainLyrics) || hits.find(x => x.plainLyrics))?.plainLyrics;
  }
  return plain ? { plain: plain.split('\n') } : { none: LY_NONE };
}
async function loadLyrics(t) {
  P.lyricsKey = t.id; P.lyrics = lyCache.get(t.id) || { loading: true };
  renderLyrics();
  if (!P.lyrics.loading) return;
  await pause(350); // beim schnellen Weiterklicken nicht für jeden Song fragen
  if (P.lyricsKey !== t.id) return;
  let ly;
  try { ly = await findLyrics(t); lyCache.set(t.id, ly); }
  catch (e) { console.warn('lyrics', e); ly = { none: 'Der Songtext konnte gerade nicht geladen werden.', retry: true }; }
  if (P.lyricsKey !== t.id) return; // inzwischen läuft ein anderer Song
  P.lyrics = ly;
  renderLyrics();
}

// ---------- Zusammen hören ----------
// Gastgeber schreibt status/<uid>/listen = { t: Song, pos, at (Serverzeit ms), playing }; Gäste rechnen daraus die Stelle aus.
const L = { role: null, host: null, unsub: null, offset: 0, cur: null, syncT: 0, selfUnsub: null };
if (emulator) window.__nyxMusic = { audio, P, L, get bass() { return view?.style.getPropertyValue('--bass'); } }; // nur im lokalen Testmodus
if (rtdb) onValue(ref(rtdb, '.info/serverTimeOffset'), s => { L.offset = s.val() || 0; }, () => {});
const sNow = () => Date.now() + L.offset;
const pick = t => ({ id: t.id, title: t.title, artist: t.artist, art: t.art || null, dur: t.dur || 0 });
const listeners = () => [...(state.listenWith || new Map())].filter(([, h]) => h === me()).map(([uid]) => uid);
export const hostingFor = uid => state.listenOf?.get(uid) || null;
export const listenRole = () => L.role;

function guestBlocked() {
  if (L.role !== 'guest') return false;
  toast(`${nameOf(L.host)} steuert die Musik. Du hörst gerade mit.`, 'info');
  return true;
}
const nameOf = uid => state.friends.get(uid)?.displayName || state.profiles?.get(uid)?.displayName || 'Dein Freund';

let pubT = 0;
function hostPublish() {
  if (L.role !== 'host' || !rtdb || !me()) return;
  clearTimeout(pubT);
  pubT = setTimeout(() => {
    const t = current();
    L.pub = { pos: Math.round(audio.currentTime * 100) / 100, at: sNow(), playing: !audio.paused && !!t };
    set(ref(rtdb, `status/${me()}/listen`), { t: t ? pick(t) : null, ...L.pub }).catch(e => console.warn('listen', e));
  }, 120);
}
export function startHosting() {
  if (!rtdb || L.role === 'host') return;
  if (L.role === 'guest') leaveListening(true);
  L.role = 'host';
  hostPublish();
  // Falls ein altes Nyx uns kurz „offline“ setzt (das löscht die Sitzung): sofort neu melden
  L.selfUnsub = onValue(ref(rtdb, `status/${me()}/listen`), s => { if (L.role === 'host' && !s.exists()) hostPublish(); }, () => {});
  // Gastgeber merkt Abweichungen (z. B. Puffern) und meldet die echte Stelle neu
  L.syncT = setInterval(() => {
    const v = L.pub; if (!v || !v.playing || audio.paused || audio.seeking) return;
    if (Math.abs(audio.currentTime - (v.pos + (sNow() - v.at) / 1000)) > 0.12) hostPublish();
  }, 3000);
  changed();
}
export function stopHosting() {
  if (L.role !== 'host') return;
  L.role = null; clearInterval(L.syncT); L.selfUnsub?.(); L.selfUnsub = null;
  if (rtdb && me()) remove(ref(rtdb, `status/${me()}/listen`)).catch(() => {});
  changed();
}

export async function joinListening(host) {
  if (!rtdb || !host || host === me()) return;
  if (L.role === 'host') stopHosting();
  if (L.role === 'guest') leaveListening(true);
  L.role = 'guest'; L.host = host; L.cur = null;
  set(ref(rtdb, `status/${me()}/with`), host).catch(() => {});
  onDisconnect(ref(rtdb, `status/${me()}/with`)).remove().catch(() => {});
  initAudio();
  if (ctx?.state === 'suspended') ctx.resume();
  L.unsub = onValue(ref(rtdb, `status/${host}/listen`), s => {
    const v = s.val();
    if (L.role !== 'guest' || L.host !== host) return;
    if (!v) { toast(`${nameOf(host)} hat das Zusammen-Hören beendet.`, 'info'); leaveListening(true); return; }
    L.cur = v; applyRemote(true);
  }, () => { toast('Zusammen-Hören nicht möglich.', 'error'); leaveListening(true); });
  L.syncT = setInterval(() => applyRemote(false), 1000);
  toast(`🎧 Du hörst jetzt mit ${nameOf(host)} zusammen!`, 'success');
  showMusic();
  changed();
}
function applyRemote(fresh) {
  const v = L.cur;
  if (!v) return;
  if (!v.t) { if (!audio.paused) audio.pause(); return; }
  const target = v.pos + (v.playing ? (sNow() - v.at) / 1000 : 0);
  if (current()?.id !== v.t.id) {
    P.queue = [v.t]; P.i = 0;
    load(v.t, { at: Math.max(0, target + 0.4), play: v.playing });
    return;
  }
  if (audio.readyState >= 1 && !audio.seeking) {
    // Große Abweichung: hinspringen. Kleine: ein paar Sekunden unhörbar schneller/langsamer spielen statt zu springen
    const diff = target - audio.currentTime, jump = v.playing ? (fresh ? 0.5 : 0.8) : 0.05;
    if (Math.abs(diff) > jump) { try { audio.currentTime = Math.max(0, target); } catch {} }
    audio.playbackRate = v.playing && Math.abs(diff) > 0.03 && Math.abs(diff) <= jump ? 1 + Math.max(-0.06, Math.min(0.06, diff / 3)) : 1;
  }
  if (v.playing && audio.paused) audio.play().catch(() => {});
  if (!v.playing && !audio.paused) audio.pause();
}
export function leaveListening(silent = false) {
  if (L.role !== 'guest') return;
  L.unsub?.(); L.unsub = null; clearInterval(L.syncT);
  if (rtdb && me()) { remove(ref(rtdb, `status/${me()}/with`)).catch(() => {}); onDisconnect(ref(rtdb, `status/${me()}/with`)).cancel().catch(() => {}); }
  L.role = null; L.host = null; L.cur = null;
  audio.playbackRate = 1;
  audio.pause();
  if (!silent) toast('Zusammen-Hören verlassen.', 'info');
  changed();
}

// Einladung als Chat-Nachricht
async function inviteDialog() {
  const t = current();
  if (!t) { toast('Starte zuerst einen Song.', 'info'); return; }
  const friends = [...state.friends.values()].sort((a, b) => (presenceOf(a.uid) === 'offline') - (presenceOf(b.uid) === 'offline') || (a.displayName || '').localeCompare(b.displayName || ''));
  if (!friends.length) { toast('Füge zuerst Freunde hinzu.', 'info'); return; }
  const { el: m, close } = openModal(`
    <div class="modal-head"><h3>${icon('headphones')} Zusammen hören</h3><button class="icon-btn sm" data-close>${icon('x')}</button></div>
    <div class="modal-body">
      <p class="muted small">Deine Freunde bekommen eine Einladung als Nachricht und hören dann <b>synchron</b> mit dir – du steuerst die Musik.</p>
      <div class="mu-pick">${friends.map(f => `<label class="mu-pick-row"><input type="checkbox" value="${esc(f.uid)}">${avatarHTML(f, 32, { status: true })}<span><b>${esc(f.displayName)}</b><small>@${esc(f.username || '')}</small></span></label>`).join('')}</div>
    </div>
    <div class="modal-foot"><button class="btn ghost" data-close>Abbrechen</button><button class="btn primary shine" id="mu-inv">${icon('send')} Einladen</button></div>`, { cls: 'mu-modal' });
  m.querySelector('#mu-inv').addEventListener('click', async () => {
    const uids = [...m.querySelectorAll('input:checked')].map(x => x.value);
    if (!uids.length) { toast('Wähle mindestens einen Freund.', 'info'); return; }
    close();
    startHosting();
    const { sendMessage } = await import('./chat.js');
    let ok = 0;
    for (const uid of uids) {
      try { await sendMessage(uid, `🎵 Hör mit mir zusammen: ${t.title}${t.artist ? ` – ${t.artist}` : ''}`, { listen: { host: me(), title: t.title, artist: t.artist, art: t.art || null } }); ok++; }
      catch (e) { console.warn('listen invite', e); }
    }
    toast(ok ? `Einladung an ${ok} ${ok === 1 ? 'Freund' : 'Freunde'} geschickt 🎧` : 'Einladung fehlgeschlagen.', ok ? 'success' : 'error');
  });
}

// Einladungskarte im Chat – der Knopf rechts aktualisiert sich live (Sitzung läuft / beendet / du hörst schon mit)
const isLive = host => host === me() ? L.role === 'host' : !!hostingFor(host);
function inviteActionHTML(host) {
  if (host === me()) return `<span class="mu-inv-state">${isLive(host) ? 'Du bist Gastgeber' : 'Beendet'}</span>`;
  if (L.role === 'guest' && L.host === host) return `<button class="btn ghost sm" data-listen-leave>Verlassen</button>`;
  return isLive(host) ? `<button class="btn primary sm shine" data-listen-join="${esc(host)}">${icon('headphones')} Beitreten</button>` : `<span class="mu-inv-state">Beendet</span>`;
}
export function listenCardHTML(m) {
  const l = m.listen;
  return `<div class="mu-invite ${isLive(l.host) ? 'live' : ''}" data-listen-card="${esc(l.host)}">
    <div class="mu-inv-art">${l.art ? `<img src="${esc(l.art)}" alt="" loading="lazy" data-hb>` : ''}${icon('music')}</div>
    <div class="mu-inv-txt"><small>${icon('headphones')} Nyx Music · Zusammen hören</small><b>${esc(l.title || 'Musik')}</b><span>${esc(l.artist || '')}</span></div>
    <span class="mu-inv-act">${inviteActionHTML(l.host)}</span>
  </div>`;
}
function refreshInviteCards() {
  document.querySelectorAll('[data-listen-card]').forEach(c => {
    const host = c.dataset.listenCard, html = inviteActionHTML(host), act = c.querySelector('.mu-inv-act');
    c.classList.toggle('live', isLive(host));
    if (act.innerHTML !== html) act.innerHTML = html;
  });
}
on('presence', refreshInviteCards);
on('music', refreshInviteCards);

document.addEventListener('click', e => {
  const j = e.target.closest('[data-listen-join]');
  if (j) { e.stopPropagation(); joinListening(j.dataset.listenJoin); return; }
  if (e.target.closest('[data-listen-leave]')) { e.stopPropagation(); leaveListening(); }
});

// ---------- Ansicht ----------
let view = null, raf = 0, searchT = 0;
const listCache = new Map();

export function showMusic() {
  const main = $('#main');
  if (!main) return;
  runCleanup();
  state.view = 'music'; state.activeChat = null; state.activeGroup = null;
  main.innerHTML = `
  <div class="music-view">
    <div class="mv-bg"><div class="mv-bg-img"></div><div class="mv-bg-shade"></div></div>
    <header class="mv-head">
      <button class="icon-btn mobile-only" data-mv="menu">${icon('menu')}</button>
      <div class="mv-brand">${icon('music')}<b>Nyx Music</b><small>Gratis · ohne Werbung</small></div>
      <label class="mv-search">${icon('search')}<input id="mv-q" placeholder="Songs oder Künstler suchen…" autocomplete="off" value="${esc(P.query)}"></label>
    </header>
    <div class="mv-body">
      <section class="mv-browse">
        <div class="mv-genres" id="mv-genres">${GENRES.map(([g, n]) => `<button class="mv-chip ${!P.query && P.genre === g ? 'active' : ''}" data-genre="${esc(g)}">${esc(n)}</button>`).join('')}</div>
        <h2 class="mv-list-title" id="mv-list-title"></h2>
        <div class="mv-list" id="mv-list"></div>
      </section>
      <section class="mv-now" id="mv-now"></section>
    </div>
  </div>`;
  view = main.querySelector('.music-view');
  const q = view.querySelector('#mv-q');
  q.addEventListener('input', () => { clearTimeout(searchT); searchT = setTimeout(() => browse({ query: q.value.trim() }), 350); });
  view.addEventListener('click', onViewClick);
  view.addEventListener('input', e => { if (e.target.id === 'mv-vol') setVol(+e.target.value); });
  view.addEventListener('pointerdown', onSeekDown);
  renderNow(); renderList();
  if (!P.list.length && !P.loading) browse({ genre: P.genre });
  const offs = [on('presence', renderTogether), on('friends', renderTogether)];
  loop();
  const watch = setInterval(watchArts, 1000);
  setCleanup(() => { cancelAnimationFrame(raf); clearInterval(watch); offs.forEach(o => o()); view = null; emit('nav'); });
  emit('nav');
}

async function browse({ genre = null, query = null }) {
  if (query != null) P.query = query;
  if (genre != null) { P.genre = genre; P.query = ''; const q = view?.querySelector('#mv-q'); if (q) q.value = ''; }
  const key = P.query ? `q:${P.query}` : `g:${P.genre}`;
  P.listTitle = P.query ? `Suche: „${P.query}“` : P.genre === 'lyrics' ? 'Mit Songtext · zum Mitsingen' : `${GENRES.find(g => g[0] === P.genre)?.[1] || 'Trending'} · diese Woche`;
  view?.querySelectorAll('.mv-chip[data-genre]').forEach(b => b.classList.toggle('active', !P.query && b.dataset.genre === P.genre));
  if (listCache.has(key)) { P.list = listCache.get(key); renderList(); return; }
  P.loading = true; renderList();
  try {
    const data = P.query
      ? await api(`/tracks/search?query=${encodeURIComponent(P.query)}&limit=40`)
      : P.genre === 'lyrics' ? (await api(`/tracks?${LYRIC_SONGS.map(id => `id=${id}`).join('&')}`)).sort((a, b) => LYRIC_SONGS.indexOf(a.id) - LYRIC_SONGS.indexOf(b.id))
      : await api(`/tracks/trending?time=week&limit=50${P.genre ? `&genre=${encodeURIComponent(P.genre)}` : ''}`);
    const list = data.filter(t => t.is_streamable !== false && !t.is_delete).map(mapTrack);
    listCache.set(key, list);
    if ((P.query ? `q:${P.query}` : `g:${P.genre}`) === key) P.list = list;
  } catch (e) { console.warn('music', e); P.list = []; toast('Musik konnte nicht geladen werden – Internet prüfen.', 'error'); }
  P.loading = false; renderList();
}

function renderList() {
  if (!view) return;
  view.querySelector('#mv-list-title').textContent = P.listTitle;
  const box = view.querySelector('#mv-list');
  if (P.loading) { box.innerHTML = `<div class="mv-empty"><div class="loader-ring sm"></div>Lade Songs…</div>`; return; }
  if (!P.list.length) { box.innerHTML = `<div class="mv-empty">${icon('music')}<p>${P.query ? 'Nichts gefunden – versuch einen anderen Namen.' : 'Keine Songs.'}</p></div>`; return; }
  const cur = current();
  box.innerHTML = P.list.map((t, i) => `<div class="mv-row ${cur?.id === t.id ? 'on' : ''} ${cur?.id === t.id && !audio.paused ? 'playing' : ''}" data-row="${i}">
    <span class="mv-n">${cur?.id === t.id && !audio.paused ? '<span class="eq"><i></i><i></i><i></i></span>' : i + 1}</span>
    <div class="mv-art">${icon('music')}${artImg(t, true)}<button class="mv-art-play" data-play="${i}">${icon(cur?.id === t.id && !audio.paused ? 'pause' : 'play')}</button></div>
    <div class="mv-meta"><b>${esc(t.title)}</b><small>${esc(t.artist)}${t.genre ? ` · ${esc(t.genre)}` : ''}</small></div>
    <button class="icon-btn sm mv-q" data-queue="${i}" title="Als Nächstes spielen">${icon('plus')}</button>
    <span class="mv-dur">${fmt(t.dur)}</span>
  </div>`).join('');
}

function renderNow() {
  if (!view) return;
  const t = current(), box = view.querySelector('#mv-now');
  view.querySelector('.mv-bg-img').style.backgroundImage = t?.art ? `url("${t.art}")` : '';
  if (!t) {
    box.innerHTML = `<div class="mv-idle"><div class="mv-idle-disc">${icon('music')}</div><h3>Such dir einen Song aus</h3><p class="muted">Klick links auf einen Song – oder such nach deinem Lieblingskünstler.</p></div>`;
    return;
  }
  const guest = L.role === 'guest';
  box.innerHTML = `
    <div id="mv-tog"></div>
    <div class="mv-cover-wrap"><canvas class="mv-viz" id="mv-viz" width="440" height="440"></canvas><div class="mv-cover">${icon('music')}${artImg(t)}</div></div>
    <div class="mv-title"><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></div>
    <div class="mv-seek ${guest ? 'locked' : ''}" id="mv-seek"><div class="mv-seek-fill"></div><div class="mv-seek-knob"></div></div>
    <div class="mv-times"><span id="mv-cur">0:00</span><span id="mv-dur">${fmt(t.dur)}</span></div>
    <div class="mv-ctrl ${guest ? 'locked' : ''}">
      <button class="icon-btn ${P.shuffle ? 'on' : ''}" data-mv="shuffle" title="Zufällig">${icon('shuffle')}</button>
      <button class="icon-btn lg" data-mv="prev" title="Zurück">${icon('skipBack')}</button>
      <button class="mv-play" data-mv="play" title="Abspielen/Pause">${icon(audio.paused ? 'play' : 'pause')}</button>
      <button class="icon-btn lg" data-mv="next" title="Weiter">${icon('skipForward')}</button>
      <button class="icon-btn ${P.repeat !== 'off' ? 'on' : ''}" data-mv="repeat" title="Wiederholen: ${P.repeat === 'one' ? 'diesen Song' : P.repeat === 'all' ? 'alle' : 'aus'}">${icon('repeat')}${P.repeat === 'one' ? '<small class="mv-one">1</small>' : ''}</button>
    </div>
    <div class="mv-extra">
      <label class="mv-vol">${icon('volume')}<input type="range" id="mv-vol" min="0" max="100" value="${P.vol}" style="--v:${P.vol}%"></label>
      <button class="btn ghost sm ${P.showLyrics ? 'active' : ''}" data-mv="lyrics">${icon('message')} Songtext</button>
      ${guest ? '' : `<button class="btn primary sm shine" data-mv="invite">${icon('headphones')} Zusammen hören</button>`}
    </div>
    <div class="mv-lyrics" id="mv-lyrics" ${P.showLyrics ? '' : 'hidden'}></div>
    <div class="mv-queue" id="mv-queue"></div>`;
  renderTogether(); renderLyrics(); renderQueue(); paintTime();
}

function renderTogether() {
  const box = view?.querySelector('#mv-tog');
  if (!box) return;
  const lis = listeners();
  box.innerHTML = L.role === 'guest'
    ? `<div class="mv-together">${avatarHTML(state.friends.get(L.host) || { uid: L.host }, 22)}<span>Du hörst mit <b>${esc(nameOf(L.host))}</b> zusammen</span><button class="btn ghost sm" data-listen-leave>Verlassen</button></div>`
    : L.role === 'host' ? `<div class="mv-together host">${icon('headphones')}<span>${lis.length ? `Mit dir hören: ${lis.map(u => `<b>${esc(nameOf(u))}</b>`).join(', ')}` : 'Warte auf deine Freunde…'}</span><button class="btn ghost sm" data-mv="stop-host">Beenden</button></div>` : '';
}

function renderQueue() {
  const box = view?.querySelector('#mv-queue');
  if (!box) return;
  const up = P.queue.slice(P.i + 1, P.i + 6);
  box.innerHTML = up.length && L.role !== 'guest' ? `<h4>Als Nächstes</h4>${up.map((t, k) => `<div class="mv-qrow" data-qi="${P.i + 1 + k}">${artImg(t)}<span><b>${esc(t.title)}</b><small>${esc(t.artist)}</small></span></div>`).join('')}` : '';
}

function renderLyrics() {
  const box = view?.querySelector('#mv-lyrics');
  if (!box) return;
  const ly = P.lyrics;
  if (!ly?.loading) view.classList.toggle('has-ly', !!(ly?.synced || ly?.plain) && P.showLyrics); // Platz für den Text: Cover kleiner
  if (!ly || ly.loading) box.innerHTML = `<div class="mv-ly-empty"><div class="loader-ring sm"></div>Suche Songtext…</div>`;
  else if (ly.none) box.innerHTML = `<div class="mv-ly-empty">${esc(ly.none)}${ly.retry ? '<button class="btn ghost sm" data-mv="ly-retry">Nochmal versuchen</button>'
    : P.genre !== 'lyrics' ? '<button class="btn ghost sm" data-genre="lyrics">🎤 Songs mit Text zeigen</button>' : ''}</div>`;
  else if (ly.plain) box.innerHTML = `<div class="mv-ly-plain">${ly.plain.map(l => `<p>${esc(l) || '&nbsp;'}</p>`).join('')}</div>`;
  else box.innerHTML = ly.synced.map((l, k) => `<p class="ly" data-ly="${k}">${esc(l.text) || '♪'}</p>`).join('');
  lastLy = -1;
}

let lastLy = -1;
function paintTime() {
  if (!view) return;
  const d = audio.duration && isFinite(audio.duration) ? audio.duration : (current()?.dur || 0);
  const c = audio.currentTime || 0;
  const s = view.querySelector('#mv-seek');
  if (s && !seeking) s.style.setProperty('--p', d ? Math.min(1, c / d) : 0);
  const cur = view.querySelector('#mv-cur'); if (cur && !seeking) cur.textContent = fmt(c);
  const du = view.querySelector('#mv-dur'); if (du && d) du.textContent = fmt(d);
  const vol = view.querySelector('#mv-vol'); if (vol) vol.style.setProperty('--v', `${P.vol}%`);
  // Songtext mitlaufen lassen
  const ly = P.lyrics?.synced;
  if (ly && P.showLyrics) {
    let k = -1; for (let j = 0; j < ly.length && ly[j].t <= c + 0.25; j++) k = j;
    if (k !== lastLy) {
      lastLy = k;
      const box = view.querySelector('#mv-lyrics');
      box?.querySelectorAll('.ly.on').forEach(x => x.classList.remove('on'));
      const line = box?.querySelector(`[data-ly="${k}"]`);
      if (line) { line.classList.add('on'); box.scrollTo({ top: line.offsetTop - box.clientHeight / 2 + line.clientHeight / 2, behavior: 'smooth' }); }
    }
  }
}

// Visualizer + Glow im Takt (Bass)
function loop() {
  cancelAnimationFrame(raf);
  const draw = () => {
    if (!view) return;
    paintTime();
    const cv = view.querySelector('#mv-viz');
    if (cv) {
      const g = cv.getContext('2d'), W = cv.width, H = cv.height, cx = W / 2, cy = H / 2;
      g.clearRect(0, 0, W, H);
      let bass = 0;
      if (analyser && !audio.paused) {
        analyser.getByteFrequencyData(freq);
        for (let i = 1; i < 8; i++) bass += freq[i];
        bass = bass / 7 / 255;
        const N = 72, r0 = W * 0.355;
        const accent = getComputedStyle(view).getPropertyValue('--accent').trim() || '#a855f7';
        g.lineCap = 'round';
        for (let i = 0; i < N; i++) {
          const v = freq[Math.floor(3 + (i < N / 2 ? i : N - i) * 0.9)] / 255;
          const a = (i / N) * Math.PI * 2 - Math.PI / 2, len = 4 + v * v * W * 0.12;
          g.strokeStyle = accent; g.globalAlpha = 0.35 + v * 0.65; g.lineWidth = 4;
          g.beginPath(); g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0); g.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len)); g.stroke();
        }
        g.globalAlpha = 1;
      }
      view.style.setProperty('--bass', bass.toFixed(3));
    }
    raf = requestAnimationFrame(draw);
  };
  raf = requestAnimationFrame(draw);
}

let seeking = false;
function onSeekDown(e) {
  const s = e.target.closest('#mv-seek');
  if (!s || L.role === 'guest') return;
  seeking = true;
  const at = ev => { const r = s.getBoundingClientRect(); return Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)); };
  const mv = ev => { const f = at(ev); s.style.setProperty('--p', f); const c = view?.querySelector('#mv-cur'); if (c) c.textContent = fmt(f * (audio.duration || current()?.dur || 0)); };
  const up = ev => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); seeking = false; seek(at(ev)); };
  mv(e);
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}

function onViewClick(e) {
  const g = e.target.closest('[data-genre]');
  if (g) { browse({ genre: g.dataset.genre }); return; }
  const pl = e.target.closest('[data-play]');
  if (pl) { e.stopPropagation(); const i = +pl.dataset.play; if (current()?.id === P.list[i]?.id) togglePlay(); else playList(P.list, i); return; }
  const qu = e.target.closest('[data-queue]');
  if (qu) { addToQueue(P.list[+qu.dataset.queue]); return; }
  const row = e.target.closest('[data-row]');
  if (row) { const i = +row.dataset.row; if (current()?.id === P.list[i]?.id) togglePlay(); else playList(P.list, i); return; }
  const qi = e.target.closest('[data-qi]');
  if (qi && L.role !== 'guest') { P.i = +qi.dataset.qi; load(P.queue[P.i]); hostPublish(); return; }
  const ly = e.target.closest('[data-ly]');
  if (ly && P.lyrics?.synced && L.role !== 'guest') { audio.currentTime = P.lyrics.synced[+ly.dataset.ly].t; hostPublish(); return; }
  const a = e.target.closest('[data-mv]')?.dataset.mv;
  if (!a) return;
  if (a === 'menu') document.querySelector('.app-shell')?.classList.toggle('show-sidebar');
  if (a === 'play') togglePlay();
  if (a === 'next') next();
  if (a === 'prev') prev();
  if (a === 'shuffle' && !guestBlocked()) { P.shuffle = !P.shuffle; renderNow(); }
  if (a === 'repeat' && !guestBlocked()) { P.repeat = { off: 'all', all: 'one', one: 'off' }[P.repeat]; localStorage.setItem('nyx.music.repeat', P.repeat); renderNow(); }
  if (a === 'lyrics') { P.showLyrics = !P.showLyrics; localStorage.setItem('nyx.music.lyrics', P.showLyrics ? '1' : '0'); renderNow(); }
  if (a === 'ly-retry' && current()) loadLyrics(current());
  if (a === 'invite') inviteDialog();
  if (a === 'stop-host') stopHosting();
}

// ---------- Mini-Player in der Seitenleiste ----------
function renderMini() {
  let box = $('#music-mini');
  const t = current();
  if (!t) { box?.remove(); return; }
  if (!box) {
    const vp = $('#voice-panel');
    if (!vp) return;
    box = el('<div class="music-mini" id="music-mini"></div>');
    vp.before(box);
    box.addEventListener('click', e => {
      const a = e.target.closest('[data-mm]')?.dataset.mm;
      if (a === 'play') togglePlay();
      else if (a === 'next') next();
      else if (a === 'leave') leaveListening();
      else showMusic();
    });
  }
  box.classList.toggle('playing', !audio.paused);
  box.innerHTML = `<div class="mm-art">${icon('music')}${artImg(t)}</div>
    <div class="mm-txt"><b>${esc(t.title)}</b><small>${L.role === 'guest' ? `🎧 mit ${esc(nameOf(L.host))}` : L.role === 'host' ? '🎧 Gastgeber' : esc(t.artist)}</small></div>
    ${L.role === 'guest' ? `<button class="icon-btn sm" data-mm="leave" title="Verlassen">${icon('x')}</button>`
      : `<button class="icon-btn sm" data-mm="play" title="Abspielen/Pause">${icon(audio.paused ? 'play' : 'pause')}</button><button class="icon-btn sm" data-mm="next" title="Weiter">${icon('skipForward')}</button>`}`;
}

// Beim Abmelden alles stoppen
export function stopMusic() {
  if (L.role === 'host') stopHosting();
  if (L.role === 'guest') leaveListening(true);
  audio.pause(); audio.removeAttribute('src'); audio.load();
  P.queue = []; P.i = -1;
  $('#music-mini')?.remove();
}
