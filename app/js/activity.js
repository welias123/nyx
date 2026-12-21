// Spiel-Aktivität: "Spielt Valorant" bei Freunden anzeigen
import { db, doc, updateDoc, deleteField, serverTimestamp } from './firebase.js';
import { state, emit, on } from './state.js';
import { settings, onSetting } from './settings-store.js';
import { desktop } from './desktop.js';
import { GAMES, findGame, gameCover } from './games.js';
import { esc, icon, presenceOf, toMs } from './ui.js';

let detected = null;   // was der PC gerade meldet
let published;         // was zuletzt gespeichert wurde (Name oder null)
let offs = [];

// Erkanntes Spiel → Name + Cover (Cover aus der Spieleliste, sonst von Steam)
export function resolveGame(g) {
  if (!g?.name) return null;
  const byId = g.appid ? GAMES.find(x => x.appid === g.appid) : null;
  const known = byId || (findGame(g.name).appid || findGame(g.name).cover ? findGame(g.name) : null);
  const name = known?.name || g.name;
  const cover = (known && gameCover(known.name)) || (g.appid ? `https://cdn.cloudflare.steamstatic.com/steam/apps/${g.appid}/header.jpg` : null);
  return { name: String(name).slice(0, 80), cover };
}

function sync() {
  if (!state.user) return;
  const want = settings.shareActivity && state.myPresence !== 'invisible' ? resolveGame(detected) : null;
  const name = want?.name || null;
  if (published === undefined && !name && !state.me?.activity) { published = null; return; }
  if (name === published) return;
  published = name;
  const ref = doc(db, 'users', state.user.uid);
  updateDoc(ref, { activity: want ? { name: want.name, cover: want.cover || null, since: serverTimestamp() } : deleteField() })
    .catch(e => console.warn('activity', e));
  emit('activity');
}

// ---------- „Hört gerade“ ----------
// Quelle 1: Windows (Spotify, YouTube im Browser, Apple Music …) über NyxMedia.exe · Quelle 2: Nyx Music selbst
let pcMusic = null, nyxMusic = null, musicPublished, musicClearT = 0;
const coverCache = new Map();
const APPS = [[/spotify/i, 'Spotify'], [/applemusic|itunes/i, 'Apple Music'], [/deezer/i, 'Deezer'], [/tidal/i, 'TIDAL'], [/amazon/i, 'Amazon Music'],
  [/soundcloud/i, 'SoundCloud'], [/zunemusic|mediaplayer/i, 'Media Player'], [/chrome|msedge|firefox|308046b0af4a39cb|brave|opera|vivaldi/i, 'Browser']];
const appName = id => (APPS.find(([r]) => r.test(id || '')) || [null, ''])[1];

async function coverFor(title, artist) {
  const k = `${artist}|${title}`.toLowerCase();
  if (coverCache.has(k)) return coverCache.get(k);
  let url = null;
  try {
    const r = await fetch(`https://itunes.apple.com/search?media=music&entity=song&limit=1&term=${encodeURIComponent(`${artist} ${title}`.slice(0, 120))}`);
    url = (await r.json()).results?.[0]?.artworkUrl100?.replace('100x100bb', '300x300bb') || null;
  } catch {}
  coverCache.set(k, url);
  return url;
}

export function setNyxMusic(t) { nyxMusic = t; syncMusic(); }

async function syncMusic() {
  if (!state.user) return;
  const src = nyxMusic ? { ...nyxMusic, app: 'Nyx Music' }
    : pcMusic?.title ? { title: pcMusic.title, artist: pcMusic.artist || '', app: appName(pcMusic.app) } : null;
  const want = settings.shareMusic && state.myPresence !== 'invisible' ? src : null;
  const key = want ? `${want.title}|${want.artist}|${want.app}` : null;
  if (musicPublished === undefined && !key && !state.me?.music) { musicPublished = null; return; }
  // Kurze Pausen / Songwechsel nicht sofort als „hört nichts“ melden
  if (!key && musicPublished) { if (!musicClearT) musicClearT = setTimeout(() => { musicClearT = 0; publishMusic(null, null); }, 15000); return; }
  clearTimeout(musicClearT); musicClearT = 0;
  if (key === musicPublished) return;
  publishMusic(want, key);
}
async function publishMusic(want, key) {
  musicPublished = key;
  let cover = want?.cover || null;
  if (want && !cover) cover = await coverFor(want.title, want.artist);
  if (musicPublished !== key || !state.user) return;
  updateDoc(doc(db, 'users', state.user.uid), {
    music: want ? { title: want.title.slice(0, 120), artist: (want.artist || '').slice(0, 120), app: want.app || '', cover: cover || null, since: serverTimestamp() } : deleteField(),
  }).catch(e => console.warn('music', e));
  emit('activity');
}
function startNowPlaying() {
  if (!desktop?.nowPlaying) return;
  if (settings.shareMusic) desktop.nowPlaying.start(); else { desktop.nowPlaying.stop(); pcMusic = null; }
}

export function startActivity() {
  published = undefined; detected = null; musicPublished = undefined; pcMusic = null;
  if (desktop?.nowPlaying) offs.push(desktop.nowPlaying.on(m => { pcMusic = m || null; syncMusic(); }));
  startNowPlaying();
  offs.push(on('presence', syncMusic), onSetting(k => { if (k === 'shareMusic') { startNowPlaying(); syncMusic(); } }));
  if (desktop?.activity) {
    offs.push(desktop.activity.on(g => { detected = g || null; sync(); emit("activity"); }));
    desktop.activity.start();
  }
  offs.push(on("presence", sync), onSetting(k => { if (k === "shareActivity") sync(); }));
  sync();
}

// Beim Abmelden: Aktivität entfernen
export async function stopActivity() {
  offs.forEach(o => { try { o(); } catch {} }); offs = [];
  desktop?.activity?.stop(); desktop?.nowPlaying?.stop();
  detected = null; pcMusic = null; nyxMusic = null; clearTimeout(musicClearT); musicClearT = 0;
  if (state.user && (published || state.me?.activity || musicPublished || state.me?.music)) {
    try { await updateDoc(doc(db, 'users', state.user.uid), { activity: deleteField(), music: deleteField() }); } catch {}
  }
  published = undefined; musicPublished = undefined;
}

export const myDetectedGame = () => resolveGame(detected);

// Aktivität einer Person (nur wenn sie online ist)
export function activityOf(p) {
  const a = p?.activity;
  if (!a?.name) return null;
  if (p.uid && p.uid !== state.user?.uid && presenceOf(p.uid) === 'offline') return null;
  return a;
}

export function elapsed(a) {
  const ms = toMs(a?.since);
  if (!ms) return '';
  const min = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  if (min < 1) return 'gerade gestartet';
  if (min < 60) return `seit ${min} Min.`;
  const h = Math.floor(min / 60);
  return `seit ${h} Std.${min % 60 ? ` ${min % 60} Min.` : ''}`;
}

// Was hört die Person gerade? (nur wenn online)
export function musicOf(p) {
  const m = p?.music;
  if (!m?.title) return null;
  if (p.uid && p.uid !== state.user?.uid && presenceOf(p.uid) === 'offline') return null;
  return m;
}

// Kurzer Text für Listen: "🎮 Spielt Valorant" – sonst "🎵 Hört Song"
export const activityLine = p => { const a = activityOf(p); return a ? `${icon('gamepad')} Spielt <b>${esc(a.name)}</b>` : ''; };
export function statusShort(p) {
  const a = activityOf(p); if (a) return `🎮 Spielt <b>${esc(a.name)}</b>`;
  const m = musicOf(p); if (m) return `🎵 Hört <b>${esc(m.title)}</b>`;
  return '';
}

// Karte im Profil
export function activityCardHTML(p) {
  return gameCardHTML(p) + musicCardHTML(p);
}
function musicCardHTML(p) {
  const m = musicOf(p);
  if (!m) return '';
  const canJoin = m.app === 'Nyx Music' && p.uid !== state.user?.uid && state.listenOf?.get(p.uid);
  return `<div class="pc-sec pc-activity pc-music"><h4>Hört gerade${m.app ? ` · ${esc(m.app)}` : ''}</h4>
    <div class="act-card music">
      <div class="act-cover sq">${m.cover ? `<img src="${esc(m.cover)}" alt="" loading="lazy" data-hb>` : ''}${icon('music')}</div>
      <div class="act-txt"><b>${esc(m.title)}</b><small>${esc(m.artist || '')}</small>${canJoin ? `<button class="btn primary sm shine" data-listen-join="${esc(p.uid)}">${icon('headphones')} Mithören</button>` : ''}</div>
      <span class="eq"><i></i><i></i><i></i></span>
    </div></div>`;
}
function gameCardHTML(p) {
  const a = activityOf(p);
  if (!a) return '';
  return `<div class="pc-sec pc-activity"><h4>Spielt gerade</h4>
    <div class="act-card">
      <div class="act-cover">${a.cover ? `<img src="${esc(a.cover)}" alt="" loading="lazy" data-hb>` : ''}${icon('gamepad')}</div>
      <div class="act-txt"><b>${esc(a.name)}</b><small>${elapsed(a)}</small></div>
    </div></div>`;
}
