// Online-Status über die Firebase Realtime Database (erkennt automatisch, wenn jemand offline geht)
import { rtdb, ref, onValue, set, onDisconnect, rtdbTs, rtdbUpdate } from './firebase.js';
import { state, emit } from './state.js';
import { toast } from './ui.js';

let myUid = null;
let connUnsub = null;
let selfUnsub = null, lastFix = 0;
const watchers = new Map();
let idleTimer = null;
let autoIdle = false;
const IDLE_MS = 10 * 60 * 1000;

function publicState() {
  const p = state.myPresence;
  if (p === 'invisible') return 'offline';
  if (autoIdle && p === 'online') return 'idle';
  return p;
}

export function publish() {
  if (!rtdb || !myUid) return;
  // update statt set: „Zusammen hören“ (listen/with) liegt im selben Knoten und darf nicht gelöscht werden
  rtdbUpdate(ref(rtdb, `status/${myUid}`), { state: publicState(), last: rtdbTs() }).catch(e => console.warn('presence', e));
}

function activity() {
  if (autoIdle) { autoIdle = false; publish(); emit('presence'); }
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { autoIdle = true; publish(); emit('presence'); }, IDLE_MS);
}
const ACT_EVENTS = ['mousemove', 'keydown', 'pointerdown', 'focus'];

export function startPresence(uid) {
  myUid = uid;
  if (!rtdb) {
    toast('Online-Status ist aus: "databaseURL" fehlt in firebase-config.js (README, Schritt 4).', 'warn', 7000);
    return;
  }
  const myRef = ref(rtdb, `status/${uid}`);
  connUnsub = onValue(ref(rtdb, '.info/connected'), snap => {
    if (snap.val() !== true) return;
    onDisconnect(myRef).set({ state: 'offline', last: rtdbTs() }).then(publish).catch(() => {});
  });
  // Ein altes Nyx (z. B. vor einem Update oder nach einem Absturz) meldet sich bei der Datenbank manchmal erst
  // nach bis zu einer Minute ab – und setzt uns dabei auf "offline", obwohl wir längst wieder online sind.
  // Deshalb den eigenen Status beobachten und sofort korrigieren.
  selfUnsub = onValue(myRef, s => {
    if (myUid !== uid || s.val()?.state !== 'offline' || publicState() === 'offline') return;
    if (Date.now() - lastFix < 2000) return;
    lastFix = Date.now();
    publish();
  }, () => {});
  ACT_EVENTS.forEach(e => addEventListener(e, activity, { passive: true }));
  activity();
}

export async function stopPresence() {
  ACT_EVENTS.forEach(e => removeEventListener(e, activity));
  clearTimeout(idleTimer);
  selfUnsub?.(); selfUnsub = null;
  if (rtdb && myUid) {
    try { await set(ref(rtdb, `status/${myUid}`), { state: 'offline', last: rtdbTs() }); } catch {}
  }
  connUnsub?.(); connUnsub = null;
  watchers.forEach(w => w.unsub()); watchers.clear();
  state.presence.clear();
  myUid = null;
}

export function setMyPresence(p) {
  state.myPresence = p;
  localStorage.setItem('nyx.presence', p);
  publish();
  emit('presence');
}

// Mehrere Stellen (Freundesliste, Server-Mitglieder) können denselben Status beobachten → mitzählen, wer zuschaut
export function watchPresence(uid, tag = 'friend') {
  if (!rtdb || !uid || uid === myUid) return;
  const w = watchers.get(uid);
  if (w) { w.tags.add(tag); return; }
  watchers.set(uid, {
    tags: new Set([tag]),
    unsub: onValue(ref(rtdb, `status/${uid}`), s => {
      const v = s.val();
      state.presence.set(uid, v?.state || 'offline');
      (state.listenOf ||= new Map()).set(uid, v?.listen?.t ? v.listen : null);   // hostet „Zusammen hören“
      (state.listenWith ||= new Map()).set(uid, v?.with || null);                  // hört bei jemandem mit
      emit('presence');
    }, () => {}),
  });
}

export function unwatchPresence(uid, tag = 'friend') {
  const w = watchers.get(uid);
  if (!w) return;
  w.tags.delete(tag);
  if (w.tags.size) return;
  w.unsub();
  watchers.delete(uid);
  state.presence.delete(uid);
  state.listenOf?.delete(uid); state.listenWith?.delete(uid);
}

// ---- "schreibt…" in Server-Kanälen ----
export function setChannelTyping(cid, on) {
  if (!rtdb || !myUid) return;
  const r = ref(rtdb, `ctyping/${cid}/${myUid}`);
  if (on) { set(r, Date.now()).catch(() => {}); onDisconnect(r).remove().catch(() => {}); }
  else set(r, null).catch(() => {});
}
export function watchChannelTyping(cid, cb) {
  if (!rtdb) return () => {};
  return onValue(ref(rtdb, `ctyping/${cid}`), s => cb(s.val() || {}), () => {});
}

// ---- "schreibt…" Anzeige ----
export function setTyping(pair, on) {
  if (!rtdb || !myUid) return;
  const r = ref(rtdb, `typing/${pair}/${myUid}`);
  if (on) { set(r, Date.now()).catch(() => {}); onDisconnect(r).remove().catch(() => {}); }
  else set(r, null).catch(() => {});
}

export function watchTyping(pair, cb) {
  if (!rtdb) return () => {};
  return onValue(ref(rtdb, `typing/${pair}`), s => cb(s.val() || {}), () => {});
}
