// „Play Game by Stream“: Ein Freund spielt ein Spiel, das auf deinem PC läuft.
// - Übertragen wird nur das Spiel: Bild, Ton und Steuerung. Der Rest deines PCs bleibt unsichtbar und unerreichbar.
// - Eigene Direktverbindung nur zwischen euch beiden, ganz ohne Puffer. Normale Streams bleiben davon unberührt.
// - Erlauben musst du es jedes Mal selbst, im Fenster vom Hauptprozess (electron/remote.js).
//
// Verbinden über den Datenkanal des Anrufs: { t: 'pg', a: 'offer' | 'ok' | 'off' | 'sdp' | 'ice' }. Danach zwei eigene Kanäle:
//   „in“ (zuverlässig)  Spieler → Besitzer: Tasten, Klicks, Mausrad, Lebenszeichen · zurück: Infos zum Mauszeiger
//   „mv“ (verlustbar)   Spieler → Besitzer: Mausbewegungen, immer als Gesamtstand [Nr, 0, SummeX, SummeY] (umschauen)
//                       oder [Nr, Zeiger-Stand, X, Y] (Menü). Geht ein Paket verloren, gleicht das nächste es aus.
import { desktop } from './desktop.js';
import { state, emit, on } from './state.js';
import { settings, setSetting } from './settings-store.js';
import { emulator } from './firebase.js';
import { iceServers } from './firebase-config.js';
import { el, esc, icon, toast, openModal } from './ui.js';
import { resolveGame } from './activity.js';
import { remoteBusy, canPlay } from './remote.js';
import { qualityOf, gpuScreenTrack, systemAudioTrack, setEncoding, preferH264, boostSdp, streamLogSend, streamLogRecv } from './call.js';
import { pickCodec, av1SendCheck, av1RecvCheck, tune } from './codec.js';
import { newPace, check, newLag } from './playrate.js';
import * as snd from './sounds.js';

let P = null;       // laufendes Spiel: { role: 'owner' | 'player', uid, ctx, game, live, pc, in, mv, … }
let asking = null;  // Besitzer: Auswahl offen oder „Erlauben“ steht noch aus. Spieler: „Mitspielen?“ ist offen
const Q = () => qualityOf('1080', P?.fps || settings.playFps);

const nameFor = uid => state.friends.get(uid)?.displayName || 'Dein Freund';
export const playBusy = () => !!(P || asking);
on('codec', () => { if (P?.role === 'owner' && P.ready) pickCodec(P.sender, P.uid, Q().h, Q().fps); });
export const playOwner = () => P?.role === 'owner';

const WHY = {
  owner: () => 'Spielen beendet.',
  closed: g => `${g} wurde geschlossen.`,
  lost: (g, n) => `Verbindung zu ${n} verloren.`,
  lock: () => 'PC gesperrt – Spielen beendet.',
  noscreen: () => 'Bildschirm getrennt – Spielen beendet.',
  helper: () => 'Die Steuerung wurde unerwartet beendet.',
  nogame: g => `${g} ist nicht mehr offen.`,
  timeout: () => 'Nicht bestätigt, darum abgebrochen.',
  busy: () => 'Es läuft gerade schon eine Steuerung oder Anfrage.',
  missing: () => 'Die Steuerung ließ sich nicht starten.',
};
const why = (w, p) => (Object.hasOwn(WHY, w) ? WHY[w] : WHY.owner)(p.game.name, nameFor(p.uid));

// ---------- Nachrichten vom anderen (über den Anruf) ----------
export function playMsg(ctx, m) {
  if (m.a === 'offer') return onOffer(ctx, m);
  const p = P;
  if (m.a === 'off' && asking?.uid === ctx.uid) return asking.close?.();
  if (!p || p.uid !== ctx.uid) return;
  if (m.a === 'ok' && p.role === 'owner' && !p.live) { clearTimeout(p.timer); p.live = true; startStream(p); }
  else if (m.a === 'sdp') onSdp(p, m.d);
  else if (m.a === 'ice') { if (p.ready) p.pc.addIceCandidate(m.c).catch(() => {}); else (p.ice ||= []).push(m.c); }
  else if (m.a === 'off') {
    const n = nameFor(p.uid);
    end(p.role === 'player' ? `${n} hat das Spielen beendet.` : p.live ? `${n} spielt nicht mehr.`
      : m.w === 'busy' ? `${n} ist gerade beschäftigt.` : m.w === 'time' ? `${n} hat nicht geantwortet.` : `${n} hat abgelehnt.`, false);
  }
}
export function playGone(uid) {
  if (asking?.uid === uid) asking.close?.();
  if (P?.uid === uid) end(P.role === 'owner' ? `${nameFor(uid)} ist weg – Spielen beendet.` : 'Spielen beendet.');
}

// ---------- Besitzer: Freund und Spiel auswählen ----------
export async function openPlay(ctxs) {
  if (P) return end('Spielen beendet.');
  if (!desktop?.play) return;
  if (asking || remoteBusy()) return toast('Es läuft gerade schon eine Steuerung oder Anfrage.', 'warn');
  const friends = ctxs.filter(c => state.friends.has(c.uid));
  if (!friends.length) return toast('Das geht nur mit einem Freund, der gerade mit dir im Anruf ist.', 'warn', 5000);
  const ready = friends.filter(c => canPlay.has(c.uid));
  if (!ready.length) return toast(`${friends.map(c => nameFor(c.uid)).join(' und ')} braucht dafür die neueste Nyx-Version.`, 'warn', 5000);

  let ctx = ready[0], games = [], pick = null, go = false;
  const { el: m, close } = openModal(`
    <div class="modal-head"><h3>${icon('gamepad')} Play Game by Stream</h3><button class="icon-btn" data-close>${icon('x')}</button></div>
    <div class="modal-body pg-body">
      <p class="muted">Dein Freund spielt ein Spiel, das auf deinem PC läuft. Zu sehen, zu hören und zu steuern ist nur das Spiel, nicht der Rest. Benachrichtigungen, die über dem Spiel aufploppen, sieht er aber mit.</p>
      ${ready.length > 1 ? `<div class="pg-who">${ready.map(c => `<button class="chip" data-u="${esc(c.uid)}">${esc(nameFor(c.uid))}</button>`).join('')}</div>` : ''}
      <div class="pg-list"><div class="muted pg-empty">Suche Spiele …</div></div>
      <div class="pg-who pg-fps"><button class="chip" data-f="60">60 FPS</button><button class="chip" data-f="120">120 FPS</button><span class="muted"></span></div>
      <div class="note pg-warn" hidden></div>
    </div>
    <div class="modal-foot"><span class="muted pg-q"></span>
      <button class="btn ghost" data-again>Neu suchen</button><button class="btn primary shine" data-go disabled>${icon('gamepad')} Starten</button></div>`,
  { cls: 'pg', onClose: () => { if (asking === a) asking = null; if (go) begin(ctx, pick); } });
  const a = asking = { close };

  const draw = () => {
    m.querySelectorAll('[data-u]').forEach(b => b.classList.toggle('active', b.dataset.u === ctx.uid));
    m.querySelectorAll('[data-g]').forEach(b => b.classList.toggle('active', b.dataset.g === pick?.id));
    m.querySelectorAll('[data-f]').forEach(b => b.classList.toggle('active', Number(b.dataset.f) === Q().fps));
    m.querySelector('.pg-fps span').textContent = Q().fps > 60 ? 'Nur, wenn das Spiel über 60 FPS schafft und dein Freund mindestens 120 Hz hat. Kostet beide PCs mehr Leistung.' : 'Läuft auf jedem PC.';
    m.querySelector('.pg-q').textContent = `1080p · ${Q().fps} FPS · 7 bis 15 Mbit/s, je nach Leitung`;
    m.querySelector('[data-go]').disabled = !pick;
    const w = m.querySelector('.pg-warn');
    w.hidden = !pick?.ac;
    if (pick?.ac) w.innerHTML = `<b>Vorsicht:</b> ${esc(pick.name)} hat einen Anti-Cheat (${esc(pick.ac)}). Solche Spiele blockieren fremde Steuerung oft, im schlimmsten Fall wird dein Konto gesperrt. Besser ein Spiel ohne Anti-Cheat nehmen.`;
  };
  const card = g => {
    const cover = g.known ? resolveGame(g)?.cover : null;
    return `<button class="pg-game" data-g="${esc(g.id)}" title="${esc(g.title)}">${cover ? `<img src="${esc(cover)}" alt="">` : `<span class="pg-ic">${g.icon ? `<img src="${esc(g.icon)}" alt="">` : icon('gamepad')}</span>`}<b>${esc(g.name)}</b></button>`;
  };
  const load = async () => {
    games = await desktop.play.games().catch(() => []);
    if (asking !== a) return;
    const known = games.filter(g => g.known), other = games.filter(g => !g.known);
    pick = games.find(g => g.id === pick?.id) || known[0] || null;
    m.querySelector('.pg-list').innerHTML = (known.length ? known.map(card).join('')
      : '<div class="muted pg-empty">Kein Spiel gefunden. Starte zuerst das Spiel und klick dann auf „Neu suchen“.</div>')
      + (other.length ? `<details ${known.length ? '' : 'open'}><summary>Andere Fenster (${other.length})</summary><div>${other.map(card).join('')}</div></details>` : '');
    draw();
  };
  m.addEventListener('click', e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.u) { ctx = ready.find(c => c.uid === t.dataset.u); draw(); }
    if (t.dataset.g) { pick = games.find(g => g.id === t.dataset.g); draw(); }
    if (t.dataset.f) { setSetting('playFps', Number(t.dataset.f)); draw(); }
    if ('again' in t.dataset) load();
    if ('go' in t.dataset && pick) { go = true; close(); }
  });
  draw(); load();
}

// Erst im Fenster vom Hauptprozess erlauben, dann den Freund fragen
async function begin(ctx, game) {
  const a = asking = { uid: ctx.uid, close: () => { a.off = true; desktop.remote.stop(); } };
  const f = state.friends.get(ctx.uid);
  const r = await desktop.remote.start({ name: nameFor(ctx.uid), tag: f?.username, game: game.id, offer: true }).catch(() => ({ ok: false, why: 'missing' }));
  if (asking === a) asking = null;
  if (!r.ok) { if (!a.off && r.why !== 'declined') toast(why(r.why, { game, uid: ctx.uid }), 'warn', 5000); return; }
  if (a.off || !ctx.alive() || !ctx.send({ t: 'pg', a: 'offer', g: game.name, i: game.appid })) { desktop.remote.stop(); return; }
  const p = P = { role: 'owner', uid: ctx.uid, ctx, game, fps: Q().fps, live: false, seq: 0, sx: 0, sy: 0, lines: new Map() };
  p.timer = setTimeout(() => { if (P === p) end(`${nameFor(p.uid)} hat nicht geantwortet.`); }, 40000);
  emit('play');
}

// ---------- Besitzer: Spiel aufnehmen und schicken ----------
async function startStream(p) {
  const gone = t => { if (P === p) return false; t?.stop(); return true; };
  desktop.play.focus();
  p.ctx.unshare?.(); // zwei Aufnahmen gleichzeitig wären doppelte Last
  emit('play');
  const vt = await gpuScreenTrack({ game: true }, Q()).catch(() => null);
  if (gone(vt)) return;
  if (!vt) return end('Das Spiel ließ sich nicht aufnehmen.');
  p.vt = vt;
  vt.contentHint = 'motion';
  vt.onended = () => { if (P === p) end(`${p.game.name} wurde geschlossen oder lässt sich nicht mehr aufnehmen.`); };
  const at = await systemAudioTrack({ game: true }).catch(() => null);
  if (gone(at)) return;
  p.at = at;
  ownLine().then(ms => { p.own = ms; }, () => {});
  const pc = connect(p);
  // Bild und Ton absichtlich in getrennten Streams: Sonst bremst WebRTC das Bild, bis der Ton so weit ist
  const tx = pc.addTransceiver(vt, { direction: 'sendrecv', streams: [new MediaStream([vt])] });
  if (at) pc.addTransceiver(at, { direction: 'sendrecv', streams: [new MediaStream([at])] });
  preferH264(tx);
  channel(p, pc.createDataChannel('in'));
  channel(p, pc.createDataChannel('mv', { ordered: false, maxRetransmits: 0 }));
  p.sender = tx.sender;
  try {
    await pc.setLocalDescription(await pc.createOffer());
    p.ctx.send({ t: 'pg', a: 'sdp', d: { type: 'offer', sdp: pc.localDescription.sdp } });
  } catch (e) { console.warn('play offer', e); if (P === p) end('Die Verbindung ließ sich nicht aufbauen.'); }
}

function connect(p) {
  const pc = p.pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
  pc.onicecandidate = e => { if (e.candidate && P === p) p.ctx.send({ t: 'pg', a: 'ice', c: e.candidate.toJSON() }); };
  pc.ondatachannel = e => channel(p, e.channel);
  pc.ontrack = e => { if (P === p) p.view?.track(e); };
  pc.onconnectionstatechange = () => {
    if (P !== p) return;
    const s = pc.connectionState;
    if (s === 'failed') return end('Die Verbindung zum Spiel ist abgebrochen.');
    if (s === 'connected' && !p.startedAt) {
      p.startedAt = Date.now();
      snd.join();
      if (p.role === 'owner') {
        p.pace = newPace(p.fps);
        setEncoding(p.sender, p.br = p.pace.cap / p.pace.gain, Q().fps, 'maintain-framerate-and-resolution').then(() => { if (P === p) p.pacer = setInterval(() => pacing(p), 1000); });
        toast(`${nameFor(p.uid)} spielt jetzt ${p.game.name}. Beenden: oben im Balken oder Strg+Alt+S.`, 'info', 6000);
      }
    }
    p.weak = s === 'disconnected';
    p.view?.status(); emit('play');
  };
  p.stats = setInterval(() => watch(p).catch(() => {}), 1000);
  setTimeout(() => { if (P === p && !p.startedAt) end('Die Verbindung zum Spiel kam nicht zustande.'); }, 25000);
  return pc;
}
async function onSdp(p, d) {
  try {
    if (d?.type === 'offer' && p.role === 'player' && !p.pc) {
      const pc = connect(p);
      await pc.setRemoteDescription(boostSdp(d, true));
      pc.getTransceivers().forEach(t => { t.direction = 'recvonly'; });
      await pc.setLocalDescription(await pc.createAnswer());
      p.ctx.send({ t: 'pg', a: 'sdp', d: { type: 'answer', sdp: pc.localDescription.sdp } });
    } else if (d?.type === 'answer' && p.role === 'owner' && p.pc?.signalingState === 'have-local-offer') {
      await p.pc.setRemoteDescription(boostSdp(d, true));
      await pickCodec(p.sender, p.uid, Q().h, Q().fps);
    } else return;
    p.ready = true;
    for (const c of p.ice || []) await p.pc.addIceCandidate(c).catch(() => {});
  } catch (e) { console.warn('play sdp', e); if (P === p) end('Die Verbindung zum Spiel ließ sich nicht aufbauen.'); }
}
function channel(p, dc) {
  if (dc.label !== 'in' && dc.label !== 'mv') return;
  p[dc.label] = dc;
  dc.onopen = () => {
    if (P !== p || dc.label !== 'in') return;
    if (p.role === 'owner') [...p.lines.values()].sort((a, b) => (b[0] === 'i') - (a[0] === 'i')).forEach(l => dc.send(l)); // erst die Zeiger-Bilder
    else p.view.status();
  };
  dc.onmessage = e => {
    if (P !== p) return;
    try { if (p.role === 'player') p.view.line(e.data); else onInput(p, dc.label === 'mv' ? ['m', 0, JSON.parse(e.data)] : JSON.parse(e.data)); } catch {}
  };
}
const send = (dc, o) => { try { if (dc?.readyState === 'open') dc.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch {} };

// Eingaben vom Spieler → Hauptprozess (prüft alles nochmal) → NyxInput.exe
function onInput(p, [k, v, at, extra, show, own]) {
  const put = desktop.remote.input;
  if (Array.isArray(at) && at[0] > p.seq) { // Mausbewegung: nur, wenn sie neuer ist als die letzte
    p.seq = at[0];
    if (at[1]) put({ k: 'c', e: at[1], x: at[2], y: at[3] });
    else { put({ k: 'v', x: at[2] - p.sx, y: at[3] - p.sy }); p.sx = at[2]; p.sy = at[3]; }
  }
  if (k === 'd' || k === 'u') put({ k, b: v });
  else if (k === 'w' || k === 'h') put({ k, d: v });
  else if (k === 'k') put({ k, c: v, d: extra ? 1 : 0 });
  else if (k === 'r') put({ k });
  else if (k === 'b') put({ k: 'p' }); // Lebenszeichen
  else if (k === 'q' && p.pace) { // so spät kommen die Bilder an, so viele sieht der Spieler, und so viele kann sein Monitor zeigen
    p.pace.q = Math.max(0, Number(v) || 0);
    if (extra !== undefined) p.far = { fps: Math.round(Number(at)) || 0, hz: Math.round(Number(extra)) || 0, show: Math.round(Number(show)) || 0, own: Math.round(Number(own)) || 0 };
  }
}
// Zeiger, Spiel vorne/hinten, Größe … von NyxInput.exe → zum Spieler
desktop?.play?.onGame(line => {
  const p = P;
  if (p?.role !== 'owner') return;
  if (line === 'e') return end(`${p.game.name} läuft als Administrator, dann lässt Windows keine Steuerung zu. Starte es normal, dann geht es.`);
  p.lines.set(line[0] === 'i' ? line.split(' ', 2).join(' ') : line[0], line);
  if (line[0] === 'f') { p.front = line === 'f 1'; emit('play'); }
  send(p.in, line);
});
desktop?.remote?.onStopped(w => { if (P?.role === 'owner') end(why(w, P)); });

// ---------- Spieler ----------
function onOffer(ctx, m) {
  const g = { name: String(m.g || 'ein Spiel').slice(0, 60), appid: Number(m.i) || null };
  if (!state.friends.has(ctx.uid) || !desktop || P || asking || remoteBusy()) return ctx.send({ t: 'pg', a: 'off', w: 'busy' });
  const n = nameFor(ctx.uid), cover = resolveGame(g)?.cover;
  if (document.fullscreenElement && document.fullscreenElement !== document.documentElement) document.exitFullscreen().catch(() => {});
  snd.request(); desktop.win.flash(true);
  let yes = false, late = false;
  const { el: d, close } = openModal(`
    <div class="modal-head"><h3>${icon('gamepad')} ${esc(g.name)} spielen?</h3></div>
    <div class="modal-body pg-offer">${cover ? `<img src="${esc(cover)}" alt="">` : ''}
      <p class="muted">${esc(n)} lässt dich <b>${esc(g.name)}</b> per Stream spielen. Das Spiel läuft auf dem PC von ${esc(n)}, du steuerst mit deiner Maus und Tastatur.</p>
      <p class="muted"><kbd>Esc</kbd> lange drücken macht Pause.</p></div>
    <div class="modal-foot"><button class="btn ghost" data-close>Ablehnen</button><button class="btn primary shine" data-ok>${icon('gamepad')} Spielen</button></div>`,
  { cls: 'sm', onClose: () => {
    clearTimeout(t); if (asking === a) asking = null;
    if (!yes || !ctx.alive()) return ctx.send({ t: 'pg', a: 'off', w: late ? 'time' : '' });
    const p = P = { role: 'player', uid: ctx.uid, ctx, game: g, live: true };
    p.view = openView(p); // sofort im Klick, sonst erlaubt der Browser weder Vollbild noch Maus-Fang
    ctx.send({ t: 'pg', a: 'ok' });
    ownLine().then(ms => { p.own = ms; if (P === p) p.view.own(ms); }, () => {});
    emit('play');
  } });
  const t = setTimeout(() => { late = true; close(); }, 30000);
  const a = asking = { uid: ctx.uid, close };
  d.querySelector('[data-ok]').addEventListener('click', () => { yes = true; close(); });
}

// Das Spiel im Vollbild: Bild, eigener Mauszeiger, Pause-Menü und alle Eingaben
function openView(p) {
  const n = esc(nameFor(p.uid));
  const v = el(`<div class="play-view paused">
    <video autoplay playsinline muted></video><audio autoplay></audio>
    <img class="play-cur" alt="" hidden>
    <div class="play-fps" hidden></div>
    <div class="play-info">Verbinde …</div>
    <div class="play-menu">
      <h3>${icon('gamepad')} ${esc(p.game.name)}</h3><p class="muted">Pause · PC von ${n} <span class="play-ping"></span></p>
      <button class="btn primary shine" data-p="go">Weiterspielen</button>
      <label><span>Maus-Geschwindigkeit <b data-l="playSens"></b></span><input type="range" min="10" max="300" step="5" data-p="playSens"></label>
      <label><span>Lautstärke vom Spiel <b data-l="playVol"></b></span><input type="range" min="0" max="100" data-p="playVol"></label>
      <button class="btn danger" data-p="end">Spielen beenden</button>
      <small class="muted">Im Spiel: <kbd>Esc</kbd> lange drücken = Pause</small>
      <small class="muted play-own" hidden></small>
      <small class="muted">Fühlt es sich träge an? Im Spiel V-Sync aus und ein FPS-Limit setzen, bei dem die Grafikkarte nicht ganz voll ist.</small>
    </div></div>`);
  const $v = s => v.querySelector(s), video = $v('video'), audio = $v('audio'), img = $v('.play-cur');
  const ac = new AbortController();
  const listen = (t, type, fn, o = {}) => t.addEventListener(type, fn, { signal: ac.signal, ...o });

  // --- Mauszeiger vom anderen PC: vis = zu sehen (Menü, Inventar), rel = nur Bewegungen (umschauen) ---
  const cur = { e: 0, vis: false, rel: true, x: .5, y: .5, img: 0 }, imgs = new Map();
  let view = null, front = true, rect = { l: 0, t: 0, w: 1, h: 1 };
  const layout = () => {
    const W = v.clientWidth, H = v.clientHeight, vw = video.videoWidth || 16, vh = video.videoHeight || 9, f = Math.min(W / vw, H / vh);
    rect = { w: vw * f, h: vh * f, l: (W - vw * f) / 2, t: (H - vh * f) / 2 };
    paint();
  };
  const paint = () => {
    const i = imgs.get(cur.img);
    img.hidden = !cur.vis || !i || !front;
    if (img.hidden) return;
    const f = Math.max(.6, Math.min(2, rect.w / (view?.w || 1920)));
    if (img.dataset.i !== String(cur.img)) { img.dataset.i = cur.img; img.src = i.src; }
    img.style.width = `${i.w * f}px`;
    img.style.transform = `translate(${rect.l + cur.x * rect.w - i.hx * f}px, ${rect.t + cur.y * rect.h - i.hy * f}px)`;
  };
  const line = s => {
    const a = s.split(' ');
    if (a[0] === 'c') {
      const [e, vis, rel, x, y, id] = a.slice(1).map(Number);
      if (e !== cur.e) { cur.x = x / 65535; cur.y = y / 65535; } // neuer Stand: Das Spiel hat den Zeiger bewegt
      Object.assign(cur, { e, vis: !!vis, rel: !!rel, img: id });
      paint();
    } else if (a[0] === 'i') {
      const [id, hx, hy, w] = a.slice(1).map(Number);
      if (/^[\w+/=]+$/.test(a[6])) imgs.set(id, { hx, hy, w, src: `data:image/png;base64,${a[6]}` });
    } else if (a[0] === 's') { view = { w: Number(a[3]), h: Number(a[4]) }; paint(); }
    else if (a[0] === 'f') { front = a[1] === '1'; status(); paint(); }
  };

  // --- Eingaben ---
  let paused = true, seq = 0, sx = 0, sy = 0, fx = 0, fy = 0, rawOk = false, dirty = false, sentAt = 0, moveT = 0, echoT = 0, wx = 0, wy = 0;
  const now = () => [++seq, ...(cur.rel ? [0, sx, sy] : [cur.e, Math.round(cur.x * 65535), Math.round(cur.y * 65535)])];
  const flush = () => {
    clearTimeout(moveT); moveT = 0;
    if (!dirty || !p.mv) return;
    if (p.mv.bufferedAmount > 2000) { moveT = setTimeout(flush, 4); return; }
    dirty = false; sentAt = performance.now();
    send(p.mv, now());
    clearTimeout(echoT);
    echoT = setTimeout(() => { send(p.mv, now()); echoT = setTimeout(() => send(p.mv, now()), 60); }, 25); // falls ausgerechnet das letzte Stück verloren ging
  };
  const move = e => {
    if (paused || !(e.movementX || e.movementY)) return;
    if (cur.rel) {
      const f = settings.playSens / 100;
      fx += e.movementX * f; fy += e.movementY * f;
      const dx = Math.trunc(fx), dy = Math.trunc(fy);
      fx -= dx; fy -= dy; sx += dx; sy += dy;
      if (!dx && !dy) return;
    } else {
      cur.x = Math.max(0, Math.min(1, cur.x + e.movementX / rect.w));
      cur.y = Math.max(0, Math.min(1, cur.y + e.movementY / rect.h));
      paint();
    }
    dirty = true;
    const wait = 4 - (performance.now() - sentAt); // höchstens ~250-mal pro Sekunde
    if (wait <= 0) flush(); else moveT ||= setTimeout(flush, wait);
  };
  // „raw“ meldet Bewegungen sofort, „mousemove“ erst zum nächsten Bild
  listen(v, 'pointerrawupdate', e => { if (e.movementX || e.movementY) { rawOk = true; move(e); } });
  listen(v, 'mousemove', e => { if (!rawOk) move(e); });
  const down = new Set();
  listen(v, 'mousedown', e => {
    if (paused) return;
    e.preventDefault(); e.stopPropagation();
    down.add(e.button); send(p.in, ['d', e.button, now()]);
  });
  listen(window, 'mouseup', e => { if (down.delete(e.button)) { e.preventDefault(); e.stopPropagation(); send(p.in, ['u', e.button, now()]); } }, { capture: true });
  listen(v, 'wheel', e => {
    if (paused) return;
    e.preventDefault();
    wy += e.wheelDeltaY ?? -e.deltaY * 1.2; wx -= e.wheelDeltaX ?? -e.deltaX * 1.2;
    const dy = Math.trunc(wy), dx = Math.trunc(wx);
    wy -= dy; wx -= dx;
    if (dy) send(p.in, ['w', dy]);
    if (dx) send(p.in, ['h', dx]);
  }, { passive: false });
  for (const t of ['click', 'dblclick', 'auxclick', 'contextmenu']) listen(v, t, e => { e.stopPropagation(); if (!paused) e.preventDefault(); });
  const key = d => e => {
    if (paused) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.code) send(p.in, ['k', e.code, 0, d]);
  };
  listen(window, 'keydown', key(1), { capture: true });
  listen(window, 'keyup', key(0), { capture: true });
  const beat = setInterval(() => send(p.in, ['b']), 1000);

  // --- Vollbild, Maus fangen, Pause ---
  const caught = () => document.pointerLockElement === v;
  const lock = () => v.requestPointerLock({ unadjustedMovement: true }).catch(e => (e.name === 'NotSupportedError' ? v.requestPointerLock() : Promise.reject(e)));
  const pause = on => {
    if (paused === on) return;
    paused = on;
    v.classList.toggle('paused', on);
    if (!on) return;
    down.clear(); clearTimeout(moveT); moveT = 0; dirty = false;
    send(p.in, ['r']); // alles loslassen, was noch gedrückt ist
    if (caught()) document.exitPointerLock();
  };
  const go = () => {
    lock().catch(() => {}); // klappt es hier noch nicht, dann gleich nochmal im Vollbild
    (document.fullscreenElement === v ? Promise.resolve() : v.requestFullscreen({ navigationUI: 'hide' }))
      .then(() => navigator.keyboard?.lock?.(['Escape']))     // Esc soll ins Spiel gehen, erst langes Halten macht Pause
      .then(() => (caught() ? null : lock())).catch(e => console.warn('play', e.name, e.message));
  };
  listen(document, 'pointerlockchange', () => pause(!caught()));
  listen(document, 'fullscreenchange', () => { if (document.fullscreenElement !== v) pause(true); layout(); });
  listen(window, 'blur', () => pause(true));
  listen(window, 'resize', layout);
  listen(video, 'resize', () => { layout(); status(); });

  // --- Menü und Anzeige ---
  const show = () => ['playSens', 'playVol'].forEach(k => { $v(`[data-l="${k}"]`).textContent = `${settings[k]} %`; $v(`[data-p="${k}"]`).value = settings[k]; });
  listen(v, 'input', e => {
    const k = e.target.dataset.p;
    setSetting(k, Number(e.target.value)); show();
    if (k === 'playVol') audio.volume = settings.playVol / 100;
  });
  $v('.play-menu').addEventListener('click', e => {
    const k = e.target.closest('button')?.dataset.p;
    if (k === 'go') go();
    if (k === 'end') end('Spielen beendet.');
  });
  const status = () => {
    const t = p.weak ? 'Verbindung hakt …' : !front ? `${nameFor(p.uid)} hat das Spiel gerade nicht vorne` : !video.videoWidth ? 'Verbinde …' : '';
    $v('.play-info').textContent = t; $v('.play-info').hidden = !t;
  };
  // Dem Besitzer jede Sekunde melden, wie viel später als im besten Fall die Bilder ankommen (steht dann in seinem Protokoll)
  const lag = newLag();
  let shows = []; // so lange dauert es vom Ankommen, bis das Bild zu sehen ist (ms)
  const seen = (t, m) => {
    if (ac.signal.aborted) return;
    lag.add(m.receiveTime ?? t, m.rtpTimestamp ?? t * 90);
    if (m.receiveTime) shows.push(m.expectedDisplayTime - m.receiveTime);
    video.requestVideoFrameCallback(seen);
  };
  video.requestVideoFrameCallback(seen);
  const report = setInterval(() => {
    const q = lag.take(performance.now()), show = shows.sort((a, b) => a - b)[shows.length >> 1] || 0;
    shows = [];
    if (q != null) send(p.in, ['q', q, p.seen || 0, hz, Math.round(show), p.own || 0]);
  }, 1000);
  // Wie viele Bilder pro Sekunde kann dieser Monitor zeigen? Einmal kurz mitzählen, sobald das Vollbild steht
  let hz = 0, ticks = 0, from = 0;
  const count = t => {
    if (ac.signal.aborted) return;
    if (!ticks++) from = t;
    if (t - from < 1000) return requestAnimationFrame(count);
    hz = Math.round((ticks - 1) * 1000 / (t - from));
  };
  setTimeout(() => requestAnimationFrame(count), 4000);
  audio.volume = settings.playVol / 100;
  if (settings.outputDevice !== 'default') audio.setSinkId?.(settings.outputDevice).catch(() => {});
  document.body.append(v);
  desktop.remote.viewing(true);
  show(); layout(); go();
  return {
    el: v, video, line, status, cur,
    track: e => {
      e.receiver.jitterBufferTarget = 0; // kein Puffer: jedes Bild sofort zeigen
      (e.track.kind === 'video' ? video : audio).srcObject = new MediaStream([e.track]);
    },
    ping: t => { $v('.play-ping').textContent = t; },
    own: ms => { const o = $v('.play-own'); o.hidden = ms < 35; o.textContent = `Dein Internet braucht allein schon ${ms} ms. Besser wird es mit LAN-Kabel statt WLAN, ohne VPN und ohne Downloads.`; },
    fps: (n, got) => { const f = $v('.play-fps'); f.hidden = false; f.textContent = `${n} FPS${hz && hz < 90 && got > hz * 1.1 ? ` · Monitor ${hz} Hz` : ''}`; }, // es kommt mehr an, als er zeigen kann
    close: () => {
      ac.abort(); clearInterval(beat); clearInterval(report); clearTimeout(moveT); clearTimeout(echoT);
      if (caught()) document.exitPointerLock();
      if (document.fullscreenElement === v) document.exitFullscreen().catch(() => {});
      navigator.keyboard?.unlock?.();
      video.srcObject = audio.srcObject = null;
      v.remove();
      desktop.remote.viewing(false);
    },
  };
}

// ---------- Bitrate, Ping, Protokoll ----------
// Wie weit ist es von hier bis ins Internet (ms)? Schnellste von 5 Anfragen an den nächsten Google-Server. So sieht man, wessen Leitung bremst
async function ownLine() {
  let best = 0;
  for (let i = 0; i < 6; i++) {
    const t = performance.now();
    await fetch('https://www.gstatic.com/generate_204', { mode: 'no-cors', cache: 'no-store' });
    if (i) best = Math.min(best || Infinity, performance.now() - t); // die erste baut nur die Verbindung auf
  }
  return Math.round(best);
}
// Besitzer: so viel Bitrate, wie die Leitung schafft (playrate.js)
function setRate(p, br) {
  if (P !== p) return;
  if (Math.abs(br / p.br - 1) < .03) return;
  p.br = br;
  tune(p.sender, s => { s.encodings[0].maxBitrate = br; }).catch(() => {});
}
async function pacing(p) {
  if (P !== p || p.pacing) return;
  p.pacing = true;
  try {
    setRate(p, await check(p.pc, p.pace, performance.now(), p.br));
    if (p.pace.pause) { p.pace.pause = false; await rest(p); }
  } catch {}
  p.pacing = false;
}
// Die Leitung ist zusammengebrochen: eine Sekunde gar nichts senden, damit sie sich leert. Danach fängt WebRTC von selbst mit einem ganzen Bild an
async function rest(p) {
  const send = v => tune(p.sender, s => { s.encodings[0].active = v; });
  try { await send(false); await new Promise(r => setTimeout(r, 1000)); } finally { if (P === p) await send(true); }
}
async function watch(p) {
  if (P !== p || !p.startedAt) return;
  const all = await p.pc.getStats();
  const line = all.get([...all.values()].find(r => r.type === 'transport')?.selectedCandidatePairId);
  if (line?.currentRoundTripTime != null) p.ping = Math.round(line.currentRoundTripTime * 1000);
  // Welcher Weg wird benutzt? Nur die Art fürs Protokoll, nie die Adresse
  const ends = [line?.localCandidateId, line?.remoteCandidateId].map(id => all.get(id) || {}), ip = ends.map(e => e.address || '').join(' ');
  const way = `${ends.map(e => e.candidateType || '?').join('-')}/${/:\w*:/.test(ip) ? 'v6' : /\d\.\d+\.\d+\.\d/.test(ip) ? 'v4' : '?'} leitung=${p.own ?? '-'}/${p.far?.own || '-'}ms`;
  if (p.role === 'owner') {
    p.shown = streamLogSend(p.log ||= {}, 'Spielen', all, p.vt, p.pace ? `deckel=${(p.pace.cap / 1e6).toFixed(1)}M faktor=${p.pace.gain.toFixed(2)} stau=${Math.round(p.pace.q)}ms${p.pace.saved ? ` rettung=${p.pace.saved}` : ''}${p.far ? ` freund=${p.far.fps}/${p.far.hz}Hz anzeige=${p.far.show}ms` : ''} ping=${p.ping ?? '-'}ms ${way}` : '') ?? p.shown;
    av1SendCheck(p.log, all);
    emit('play');
  } else {
    const fps = streamLogRecv(p.log ||= {}, 'Spielen', all, all, p.view.video);
    if (fps != null) p.view.fps(p.seen = fps, p.log.dec);
    av1RecvCheck(p.log, all, p.ctx);
    if (p.ping != null) p.view.ping(`· Ping ${p.ping} ms`);
  }
}

// ---------- Beenden ----------
function end(msg, tell = true) {
  const p = P;
  if (!p) return;
  P = null;
  clearTimeout(p.timer); clearInterval(p.stats); clearInterval(p.pacer);
  if (tell) p.ctx.send({ t: 'pg', a: 'off' });
  if (p.role === 'owner') { desktop.remote.stop(); if (p.vt) p.vt.onended = null; p.vt?.stop(); p.at?.stop(); } else p.view.close();
  try { p.pc?.close(); } catch {}
  snd.leave();
  if (msg) toast(msg, 'info', 6000);
  emit('play');
}

// Kleine Leiste in Nyx, solange ein Freund auf deinem PC spielt
// Kommt der Stream nicht auf 120 FPS, obwohl Nyx könnte, steht im Balken, woran es liegt
const brake = (p, n) => (p.fps < 120 || p.shown == null ? ''
  : p.log.game && p.log.game < 110 && p.shown > p.log.game * .9 ? ` · ${p.game.name} selbst: ${p.log.game} FPS`
  : p.far?.hz && p.far.hz < 90 ? ` · Monitor von ${n}: ${p.far.hz} Hz` : '');
let pill = null;
on('play', () => {
  const p = P?.role === 'owner' ? P : null;
  document.querySelectorAll('.ctrl.play').forEach(b => b.classList.toggle('live', !!p));
  if (!p) { pill?.remove(); pill = null; return; }
  if (!pill) {
    pill = el(`<div class="play-pill">${icon('gamepad')}<span></span><button class="btn danger sm">Beenden</button></div>`);
    pill.querySelector('button').addEventListener('click', () => end('Spielen beendet.'));
    document.body.append(pill);
  }
  const n = nameFor(p.uid);
  pill.querySelector('span').textContent = !p.live ? `Warte auf ${n} …` : !p.startedAt ? `Verbinde mit ${n} …`
    : p.front === false ? `Klick wieder in ${p.game.name}, damit ${n} weiterspielen kann` : `${n} spielt ${p.game.name}${p.shown != null ? ` · ${p.shown} FPS` : ''}${p.ping != null ? ` · Ping ${p.ping} ms` : ''}${brake(p, n)}`;
  pill.title = p.own && p.far?.own ? `Weg ins Internet: du ${p.own} ms, ${n} ${p.far.own} ms` : '';
});

export const playBtn = attr => (desktop?.play ? `<button class="ctrl play" ${attr}="play" title="Play Game by Stream: Freund auf deinem PC spielen lassen">${icon('gamepad')}</button>` : '');

if (emulator) window.__nyxPlay = { get P() { return P; }, get asking() { return asking; } }; // nur im lokalen Testmodus
