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

export function startActivity() {
  published = undefined; detected = null;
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
  desktop?.activity?.stop();
  detected = null;
  if (state.user && (published || state.me?.activity)) {
    try { await updateDoc(doc(db, 'users', state.user.uid), { activity: deleteField() }); } catch {}
  }
  published = undefined;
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

// Kurzer Text für Listen: "🎮 Spielt Valorant"
export const activityLine = p => { const a = activityOf(p); return a ? `${icon('gamepad')} Spielt <b>${esc(a.name)}</b>` : ''; };

// Karte im Profil
export function activityCardHTML(p) {
  const a = activityOf(p);
  if (!a) return '';
  return `<div class="pc-sec pc-activity"><h4>Spielt gerade</h4>
    <div class="act-card">
      <div class="act-cover">${a.cover ? `<img src="${esc(a.cover)}" alt="" loading="lazy" data-hb>` : ''}${icon('gamepad')}</div>
      <div class="act-txt"><b>${esc(a.name)}</b><small>${elapsed(a)}</small></div>
    </div></div>`;
}
