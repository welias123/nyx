// Fernsteuerung: Ein Freund hilft dir und darf dafür Maus und Tastatur deines PCs benutzen.
// - Nur unter Freunden, nur im Anruf und nur, solange du deinen ganzen Bildschirm teilst.
// - Erlauben musst du es jedes Mal selbst. Das fragt der Hauptprozess in einem eigenen Fenster ab (electron/remote.js).
// - Maus und Tastatur gehen direkt von PC zu PC (WebRTC-Datenkanal des Anrufs), nichts davon läuft über Firebase.
// Nachrichten: { t: 'rc', a: 'hi' | 'h264' | 'ln' (Ping seiner Leitung) | 'req' | 'no' | 'on' | 'offer' | 'ok' | 'off' } und Eingaben { t: 'ri', k: … }
//
// call.js (1:1) und voice.js (Gruppen, Server-Lobbys) geben je Gegenüber ein „ctx“ mit:
//   uid, alive(), send(obj), full(), share() = meine geteilte Quelle, tile() = Kachel mit dem Stream des anderen
import { desktop } from './desktop.js';
import { state, emit } from './state.js';
import { settings, onSetting } from './settings-store.js';
import { emulator } from './firebase.js';
import { el, esc, icon, toast, openModal } from './ui.js';
import * as snd from './sounds.js';
import { playMsg, playGone, playBusy } from './play.js';
import { av1Viewer } from './codec.js';
import { farLine } from './ping.js';

let R = null;        // laufende Steuerung: { role: 'owner' | 'viewer', uid, ctx, live, src | tile, detach }
let ask = null;      // offene Frage: { role: 'viewer' (ich habe gefragt) | 'owner' (ich werde gefragt), uid, ctx, … }
let offerBox = null; // offenes „Willst du steuern?“-Fenster beim Zuschauer
const capable = new Set(); // wessen Nyx die Fernsteuerung schon kann (ab 1.5.0)
export const canPlay = new Set(); // … und „Play Game by Stream“ (ab 1.6.0)
const quiet = new Map();   // uid → bis wann neue Anfragen nach einem „Nein“ ignoriert werden

const nameFor = uid => state.friends.get(uid)?.displayName || 'Dein Freund';
const isScreen = src => src?.type === 'screen' && !!src.pt;

const NO = {
  declined: n => `${n} hat die Steuerung abgelehnt.`,
  timeout: n => `${n} hat nicht geantwortet.`,
  busy: n => `Bei ${n} läuft gerade schon eine Steuerung oder Anfrage.`,
  noscreen: n => `${n} muss dafür den ganzen Bildschirm teilen, nicht nur ein Fenster.`,
  off: n => `${n} hat die Fernsteuerung in den Einstellungen ausgeschaltet.`,
  friends: () => 'Die Fernsteuerung geht nur unter Freunden.',
  missing: n => `Bei ${n} ließ sich die Fernsteuerung nicht starten.`,
};
const STOPPED = {
  owner: () => 'Fernsteuerung beendet.',
  lost: n => `Verbindung zu ${n} verloren – Fernsteuerung beendet.`,
  lock: () => 'PC gesperrt – Fernsteuerung beendet.',
  noscreen: () => 'Bildschirm getrennt – Fernsteuerung beendet.',
  helper: () => 'Die Fernsteuerung wurde unerwartet beendet.',
};
const text = (map, why, uid, or) => (Object.hasOwn(map, why) ? map[why] : map[or])(nameFor(uid));

// ---------- Nachrichten vom anderen ----------
export const remoteHello = ctx => ctx.send({ t: 'rc', a: 'hi', p: 1, v: 1 }); // p = Play Game by Stream, v = zeigt AV1 an (codec.js)
export const remoteBusy = () => !!(R || ask || offerBox);

export function remoteMsg(ctx, m) {
  if (m.t === 'pg') return playMsg(ctx, m);
  if (m.t === 'ri') { // Maus/Tastatur: nur von genau der Person, der ich es erlaubt habe
    if (R?.role === 'owner' && R.live && R.uid === ctx.uid) desktop.remote.input(m);
    return;
  }
  if (m.t !== 'rc') return;
  const asked = role => ask?.role === role && ask.uid === ctx.uid;
  if (m.a === 'hi') { capable.add(ctx.uid); if (m.p) canPlay.add(ctx.uid); av1Viewer(ctx.uid, m.v); }
  else if (m.a === 'h264') av1Viewer(ctx.uid, false); // sein PC kommt mit AV1 nicht hinterher
  else if (m.a === 'ln') farLine(ctx.uid, m.ms, m.to);
  else if (m.a === 'req') onRequest(ctx);
  else if (m.a === 'offer') onOffer(ctx);
  else if (m.a === 'on') {
    if (asked('viewer')) { clearAsk(); startViewer(ctx); } else ctx.send({ t: 'rc', a: 'off' });
  } else if (m.a === 'no' && asked('viewer')) {
    clearAsk(); snd.errorSnd();
    toast(text(NO, m.why, ctx.uid, 'declined'), 'warn', 5000);
  } else if (m.a === 'ok' && R?.role === 'owner' && R.uid === ctx.uid && !R.live) {
    R.live = true; snd.join();
    toast(`${nameFor(ctx.uid)} steuert jetzt deinen PC. Beenden: oben im Balken oder Strg+Alt+S.`, 'info', 6000);
    emit('remote');
  } else if (m.a === 'off') {
    if (asked('owner')) cancelAsk();
    else if (offerBox?.uid === ctx.uid) offerBox.close();
    else if (R?.uid === ctx.uid) {
      const n = nameFor(ctx.uid);
      end(R.role === 'viewer' ? `${n} hat die Steuerung beendet.` : R.live ? `${n} steuert deinen PC nicht mehr.` : `${n} hat abgelehnt.`, false);
    }
  }
}

// ---------- Ich bin der PC-Besitzer ----------
async function onRequest(ctx) {
  const no = why => ctx.send({ t: 'rc', a: 'no', why });
  const src = ctx.share();
  if (!state.friends.has(ctx.uid)) return no('friends');
  if (!desktop?.remote || !settings.allowRemote) return no('off');
  if (remoteBusy() || playBusy()) return no('busy');
  if (Date.now() < (quiet.get(ctx.uid) || 0)) return no('declined');
  if (!isScreen(src)) return no('noscreen');
  snd.request(); desktop.win.flash(true);
  toast(`${nameFor(ctx.uid)} möchte deinen PC steuern. Antworte oben auf dem Bildschirm, den du teilst.`, 'info', 8000);
  const why = await grant(ctx, src, false);
  if (why === 'declined') quiet.set(ctx.uid, Date.now() + 20000);
  if (why && why !== 'cancelled') no(why);
}

// Fragt den Besitzer im eigenen Fenster. Ergebnis: null = erlaubt, sonst der Grund
async function grant(ctx, src, offer) {
  const a = ask = { role: 'owner', uid: ctx.uid, ctx, src };
  const f = state.friends.get(ctx.uid);
  const r = await desktop.remote.start({ name: nameFor(ctx.uid), tag: f?.username, pt: src.pt, offer }).catch(() => ({ ok: false, why: 'missing' }));
  if (ask === a) ask = null;
  if (!r.ok) return a.cancelled ? 'cancelled' : a.gone ? 'noscreen' : r.why;
  if (a.cancelled || !ctx.alive() || ctx.share() !== src) { desktop.remote.stop(); return a.cancelled ? 'cancelled' : 'noscreen'; }
  R = { role: 'owner', uid: ctx.uid, ctx, src, live: !offer };
  ctx.send({ t: 'rc', a: offer ? 'offer' : 'on' });
  if (!offer) { snd.join(); toast(`${nameFor(ctx.uid)} steuert jetzt deinen PC. Beenden: oben im Balken oder Strg+Alt+S.`, 'info', 6000); }
  emit('remote');
  return null;
}

// Knopf am eigenen Stream: einem Zuschauer die Steuerung anbieten
export async function giveControl(ctxs) {
  if (R?.role === 'owner') return end('Fernsteuerung beendet.');
  if (R || ask || playBusy()) return toast('Es läuft gerade schon eine Steuerung oder Anfrage.', 'warn');
  if (!desktop?.remote) return;
  const list = ctxs.filter(c => state.friends.has(c.uid));
  if (!list.length) return toast('Gerade schaut keiner deiner Freunde zu.', 'warn');
  const ctx = list.length === 1 ? list[0] : await pickFriend(list);
  if (!ctx || R || ask || playBusy()) return;
  if (!capable.has(ctx.uid)) return toast(`${nameFor(ctx.uid)} braucht dafür die neueste Nyx-Version.`, 'warn', 5000);
  const src = ctx.share();
  if (!isScreen(src)) return toast('Das geht nur, wenn du einen ganzen Bildschirm teilst, nicht nur ein Fenster.', 'warn', 5000);
  const why = await grant(ctx, src, true);
  if (!why) toast(`${nameFor(ctx.uid)} muss jetzt noch annehmen.`, 'info');
  else if (why === 'missing') toast('Die Fernsteuerung ließ sich nicht starten.', 'error');
}
function pickFriend(list) {
  return new Promise(resolve => {
    let picked = null;
    const { el: m, close } = openModal(`
      <div class="modal-head"><h3>Wer darf steuern?</h3></div>
      <div class="modal-body rc-pick">${list.map(c => `<button class="btn ghost" data-u="${esc(c.uid)}">${esc(nameFor(c.uid))}</button>`).join('')}</div>
      <div class="modal-foot"><button class="btn ghost" data-close>Abbrechen</button></div>`, { cls: 'sm', onClose: () => resolve(picked) });
    m.addEventListener('click', e => { const u = e.target.closest('[data-u]')?.dataset.u; if (u) { picked = list.find(c => c.uid === u); close(); } });
  });
}
desktop?.remote?.onStopped(why => { if (R?.role === 'owner') end(text(STOPPED, why, R.uid, 'owner')); });
onSetting((k, v) => { if (k === 'allowRemote' && !v && R?.role === 'owner') end('Fernsteuerung beendet.'); });

// ---------- Ich will steuern ----------
export function toggleControl(ctx) {
  const n = nameFor(ctx.uid);
  if (R?.role === 'viewer' && R.uid === ctx.uid) return end('Fernsteuerung beendet.');
  if (ask?.role === 'viewer' && ask.uid === ctx.uid) { cancelAsk(); return toast('Anfrage zurückgezogen.', 'info'); }
  if (R || ask || playBusy()) return toast('Es läuft gerade schon eine Steuerung oder Anfrage.', 'warn');
  if (!capable.has(ctx.uid)) return toast(`${n} braucht dafür die neueste Nyx-Version.`, 'warn', 5000);
  if (!ctx.send({ t: 'rc', a: 'req' })) return toast('Die Verbindung steht noch nicht ganz, versuch es gleich nochmal.', 'warn');
  ask = { role: 'viewer', uid: ctx.uid, ctx, timer: setTimeout(() => { cancelAsk(); toast(`${n} hat nicht geantwortet.`, 'warn'); }, 36000) };
  toast(`Anfrage gesendet. ${n} muss es erst erlauben.`, 'info', 5000);
  emit('remote');
}

// Der Besitzer bietet mir die Steuerung an
function onOffer(ctx) {
  if (!state.friends.has(ctx.uid) || remoteBusy() || playBusy()) return ctx.send({ t: 'rc', a: 'off' });
  const n = nameFor(ctx.uid);
  if (document.fullscreenElement && document.fullscreenElement !== document.documentElement) document.exitFullscreen().catch(() => {});
  snd.request(); desktop?.win.flash(true);
  let yes = false;
  const { el: m, close } = openModal(`
    <div class="modal-head"><h3>PC von ${esc(n)} steuern?</h3></div>
    <div class="modal-body"><p class="muted">${esc(n)} lässt dich an Maus und Tastatur. Du steuerst direkt im Stream, beenden könnt ihr beide jederzeit.</p></div>
    <div class="modal-foot"><button class="btn ghost" data-close>Ablehnen</button><button class="btn primary shine" data-ok>${icon('pointer')} Steuern</button></div>`,
  { cls: 'sm', onClose: () => {
    clearTimeout(t); offerBox = null;
    if (!yes || !ctx.alive()) return ctx.send({ t: 'rc', a: 'off' });
    ctx.send({ t: 'rc', a: 'ok' });
    startViewer(ctx);
  } });
  const t = setTimeout(close, 30000);
  offerBox = { uid: ctx.uid, close };
  m.querySelector('[data-ok]').addEventListener('click', () => { yes = true; close(); });
}

function startViewer(ctx) {
  ctx.open?.();
  const tile = ctx.tile();
  if (!tile) { ctx.send({ t: 'rc', a: 'off' }); return toast(`Öffne zuerst den Stream von ${nameFor(ctx.uid)}.`, 'warn'); }
  R = { role: 'viewer', uid: ctx.uid, ctx, live: true, tile, detach: capture(tile, ctx) };
  desktop?.remote?.viewing(true);
  ctx.grow?.(tile);
  snd.join();
  toast(`Du steuerst jetzt den PC von ${nameFor(ctx.uid)}.`, 'info', 5000);
  emit('remote');
}

// Maus und Tastatur über der Stream-Kachel einfangen und an den anderen PC schicken
function capture(tile, ctx) {
  const video = tile.querySelector('video');
  const ac = new AbortController();
  const on = (target, type, fn, o = {}) => target.addEventListener(type, fn, { signal: ac.signal, ...o });
  const send = o => ctx.send({ t: 'ri', ...o });
  const down = new Set(); // Maustasten, die gerade gedrückt sind
  const ui = e => e.target.closest?.('button, input, label, .rc-bar'); // Bedienelemente von Nyx selbst
  let next = null, sentAt = 0, moveT = 0, wx = 0, wy = 0;

  // Mausposition → 0…1 im Bild (ohne die schwarzen Ränder). Klicks zählen nur im Bild oder knapp daneben,
  // Bewegungen (clamp) werden an den Rand gesetzt – so kommt man sicher in die Ecken (X-Knopf, Startmenü).
  const point = (e, clamp) => {
    const r = video.getBoundingClientRect(), vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || !r.width) return null;
    const f = Math.min(r.width / vw, r.height / vh), w = vw * f, h = vh * f;
    const x = e.clientX - r.left - (r.width - w) / 2, y = e.clientY - r.top - (r.height - h) / 2;
    if (!clamp && (x < -12 || y < -12 || x > w + 12 || y > h + 12)) return null;
    const rel = (v, size) => (v < 1.5 ? 0 : v > size - 1.5 ? 1 : Math.round(v / size * 1e5) / 1e5);
    return [rel(x, w), rel(y, h)];
  };
  const flush = () => {
    clearTimeout(moveT); moveT = 0;
    if (!next) return;
    if (ctx.full?.()) { moveT = setTimeout(flush, 20); return; } // Leitung voll: nur die neueste Position zählt
    send({ k: 'm', x: next[0], y: next[1] });
    next = null; sentAt = performance.now();
  };
  const move = p => {
    next = p;
    const wait = 8 - (performance.now() - sentAt); // höchstens ~120-mal pro Sekunde
    if (wait <= 0) flush(); else moveT ||= setTimeout(flush, wait);
  };
  const press = (p, b) => {
    clearTimeout(moveT); moveT = 0; next = null;
    if (p) send({ k: 'm', x: p[0], y: p[1] }); // erst genau hinzeigen, dann klicken
    send({ k: b.k, b: b.b });
  };
  const release = () => { down.clear(); send({ k: 'r' }); };

  on(tile, 'pointerdown', e => { if (!ui(e) && point(e)) tile.setPointerCapture(e.pointerId); });
  // Fährt die Maus schnell aus dem Bild, fehlt sonst das letzte Stück bis zum Rand → einmal dort hinsetzen
  let outside = false;
  const edge = e => {
    if (outside || down.size || !document.hasFocus()) return;
    outside = true;
    const p = point(e, true);
    if (p) move(p);
  };
  on(tile, 'pointermove', e => {
    if (!document.hasFocus()) return;
    if (ui(e) && !down.size) { edge(e); return; }
    outside = false;
    const p = point(e, true);
    if (p) move(p);
  });
  on(tile, 'pointerleave', edge);
  on(tile, 'mousedown', e => {
    if (ui(e)) return;
    const p = point(e);
    e.preventDefault(); e.stopPropagation();
    if (!p) return;
    tile.focus({ preventScroll: true });
    down.add(e.button);
    press(p, { k: 'd', b: e.button });
  });
  on(window, 'mouseup', e => { if (down.delete(e.button)) { e.preventDefault(); press(point(e, true), { k: 'u', b: e.button }); } }, { capture: true });
  on(tile, 'wheel', e => {
    if (ui(e) || !point(e)) return;
    e.preventDefault(); e.stopPropagation();
    wy += e.wheelDeltaY ?? -e.deltaY * 1.2; wx -= e.wheelDeltaX ?? -e.deltaX * 1.2;
    const dy = Math.trunc(wy), dx = Math.trunc(wx);
    wy -= dy; wx -= dx;
    if (dy) send({ k: 'w', d: dy });
    if (dx) send({ k: 'h', d: dx });
  }, { passive: false });
  // Klick, Doppelklick, Rechtsklick gehören dem anderen PC – nicht der Anruf-Ansicht (Vollbild, Fokus, Lautstärke-Menü)
  for (const type of ['click', 'dblclick', 'auxclick', 'contextmenu']) {
    on(tile, type, e => { if (!e.target.closest('button, input, label')) { e.preventDefault(); e.stopPropagation(); } });
  }
  // Tastatur: nur wenn vorher ins Bild geklickt wurde, sonst tippt man ganz normal in Nyx weiter
  const key = d => e => {
    if (document.activeElement !== tile) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.code) send({ k: 'k', c: e.code, d });
  };
  on(window, 'keydown', key(1), { capture: true });
  on(window, 'keyup', key(0), { capture: true });
  on(tile, 'blur', release);
  on(window, 'blur', release);
  const beat = setInterval(() => send({ k: 'p' }), 1000); // Lebenszeichen
  const hadTab = tile.getAttribute('tabindex');
  tile.tabIndex = -1; // per Klick fokussierbar

  return () => {
    ac.abort(); clearInterval(beat); clearTimeout(moveT);
    if (document.activeElement === tile) tile.blur();
    if (hadTab == null) tile.removeAttribute('tabindex');
    desktop?.remote?.viewing(false);
  };
}

// ---------- Beenden ----------
function clearAsk() { clearTimeout(ask?.timer); ask = null; emit('remote'); }
function cancelAsk() {
  const a = ask;
  if (!a) return;
  if (a.role === 'owner') { a.cancelled = true; desktop.remote.stop(); return; } // grant() räumt auf
  a.ctx.send({ t: 'rc', a: 'off' });
  clearAsk();
}
function end(msg, tell = true) {
  const r = R;
  if (!r) return;
  R = null;
  if (tell) r.ctx.send({ t: 'rc', a: 'off' });
  if (r.role === 'owner') desktop.remote.stop(); else r.detach();
  snd.leave();
  if (msg) toast(msg, 'info', 5000);
  emit('remote');
}
export const endControl = () => end('Fernsteuerung beendet.');

// Verbindung zu dieser Person ist weg (aufgelegt, Kanal verlassen, Leitung unterbrochen)
export function remoteGone(uid) {
  capable.delete(uid); canPlay.delete(uid); av1Viewer(uid, false);
  playGone(uid);
  if (ask?.uid === uid) cancelAsk();
  if (offerBox?.uid === uid) offerBox.close();
  if (R?.uid === uid) end(R.role === 'owner' ? `${nameFor(uid)} ist weg – Fernsteuerung beendet.` : 'Fernsteuerung beendet.');
}

// Läuft bei jedem Neuzeichnen der Anruf-Ansicht: Passt noch alles? Stream aus/geschlossen → Steuerung aus.
export function remoteCheck() {
  if (ask?.role === 'owner' && !ask.gone && ask.ctx.share() !== ask.src) { ask.gone = true; desktop.remote.stop(); }
  if (ask?.role === 'viewer' && !ask.ctx.tile()) cancelAsk();
  if (R?.role === 'owner' && R.ctx.share() !== R.src) end('Dein Stream ist nicht mehr offen – Fernsteuerung beendet.');
  if (R?.role === 'viewer' && R.ctx.tile() !== R.tile) end('Der Stream ist zu – Fernsteuerung beendet.');
}

// ---------- Knöpfe und Balken in den Stream-Kacheln ----------
export const controlBtn = (mine = false) => mine
  ? `<button class="btn ghost sm rc-btn" data-rc="give" title="Einen Freund deinen PC steuern lassen">${icon('pointer')}<span>Steuerung geben</span></button>`
  : `<button class="btn ghost sm rc-btn" data-rc="view" title="Um Erlaubnis bitten, diesen PC mit Maus und Tastatur zu steuern">${icon('pointer')}<span>Steuern</span></button>`;

export function decorateRemote(tile, uid, mine = false) {
  if (!tile) return;
  const on = !!R && (mine ? R.role === 'owner' : R.role === 'viewer' && R.uid === uid);
  const asked = !mine && ask?.role === 'viewer' && ask.uid === uid;
  tile.classList.toggle('rc-on', on && !mine);
  const btn = tile.querySelector('.rc-btn');
  if (btn) {
    btn.hidden = !desktop?.remote || (!mine && !state.friends.has(uid));
    btn.classList.toggle('on', on || asked);
    btn.lastElementChild.textContent = on ? 'Steuerung beenden' : asked ? 'Angefragt …' : mine ? 'Steuerung geben' : 'Steuern';
  }
  const key = !on ? '' : `${mine ? 'o' : 'v'}${R.live}${R.uid}`;
  let bar = tile.querySelector('.rc-bar');
  if (bar && bar.dataset.key !== key) { bar.remove(); bar = null; }
  if (!on || bar) return;
  const n = esc(nameFor(R.uid));
  bar = el(mine
    ? `<div class="rc-bar mine">${icon('pointer')}<b>${R.live ? `${n} steuert deinen PC` : `Warte auf ${n} …`}</b><button class="btn danger sm" data-rc="end">Beenden</button></div>`
    : `<div class="rc-bar">${icon('pointer')}<b>Du steuerst den PC von ${n}</b><span class="rc-kb off">Klick ins Bild, dann geht auch die Tastatur</span><span class="rc-kb act">Tastatur an</span>
        <div class="mh-spacer"></div><button class="icon-btn sm" data-c="tile-fs" data-tfs title="Vollbild">${icon('maximize')}</button><button class="btn danger sm" data-rc="end">Beenden</button></div>`);
  bar.dataset.key = key;
  tile.append(bar);
}

if (emulator) window.__nyxRemote = { get R() { return R; }, get ask() { return ask; }, capable }; // nur im lokalen Testmodus
