// Sprachkanäle auf Servern – mehrere Leute gleichzeitig.
// Jeder ist direkt mit jedem verbunden (WebRTC-Mesh). Die Realtime Database dient nur zum Verbinden
// (wer ist im Kanal + Verbindungsaufbau) und räumt automatisch auf, wenn jemand die Verbindung verliert.
import { rtdb, ref, onValue, set, remove, onDisconnect, push, rtdbUpdate, emulator } from './firebase.js';
import { iceServers } from './firebase-config.js';
import { direct } from './direct.js';
import { state, emit, on, setCleanup } from './state.js';
import { settings, onSetting } from './settings-store.js';
import { callState, level, micShouldBeOn, setEncoding, preferH264, boostSdp, openStreamPicker, fpsTxt, newBwGuard, guardScreenBitrate, guardNote, smoothReceiver, screenIsStill, streamLogRecv, streamLogSend, senderLimit, slimNote, inCall, hangupIfAny, toggleMute, toggleDeaf } from './call.js';
import { can, profileOf, nameIn, ensureProfile, openVoiceChannel } from './servers.js';
import { pickCodec, av1SendCheck, av1RecvCheck } from './codec.js';
import { readPing, showPing } from './ping.js';
import { getMic, closeMic, noiseButton, toggleNoise } from './mic.js';
import { playSound, stopSound, MAX_VOL } from './loud.js';
import { remoteHello, remoteMsg, remoteGone, remoteCheck, decorateRemote, controlBtn, toggleControl, giveControl, endControl } from './remote.js';
import { openPlay, playBtn, playOwner } from './play.js';
import * as snd from './sounds.js';
import { $, el, esc, icon, toast, avatarHTML, fmtDuration, userVolPct, setUserVolPct, volumeMenu, callFullscreen, toggleSideChat } from './ui.js';

const me = () => state.user?.uid;
const KINDS = ['audio', 'cam', 'screen', 'screenAudio'];
let V = null;                 // aktuelle Sprachverbindung
const parts = new Map();      // cid -> Map(uid -> Eintrag) für die Kanalliste
if (emulator) window.__nyxVoice = { get v() { return V; } }; // nur im lokalen Testmodus

export const voiceChannel = () => (V ? { sid: V.sid, cid: V.cid } : null);
export const inVoice = () => !!V;
const micOn = () => !!V && micShouldBeOn() && V.canSpeak;
const nameOf = uid => (V ? nameIn(V.sid, uid) : profileOf(uid)?.displayName) || V?.parts.get(uid)?.name || '…';
const roomName = () => (V?.group ? V.group.title() : state.channels.get(V?.sid)?.get(V?.cid)?.name) || 'Sprachkanal';
const userVol = uid => userVolPct(uid) / 100;

// ================= Wer ist in welchem Sprachkanal (für die Kanalliste) =================
// Bewegt sich nichts auf dem Bildschirm, schickt Windows kaum neue Bilder – dann nicht "1 FPS" anzeigen, sondern ehrlich "Standbild"

export function watchVoiceChannels(sid) {
  if (!rtdb) return () => {};
  const subs = new Map();
  const sync = () => {
    const vcs = [...(state.channels.get(sid)?.values() || [])].filter(c => c.type === 'voice');
    for (const c of vcs) if (!subs.has(c.id)) subs.set(c.id, onValue(ref(rtdb, `voice/${c.id}`), s => {
      if (V?.cid === c.id) return; // eigener Kanal wird von der Verbindung selbst verwaltet
      const map = new Map(Object.entries(s.val() || {}).filter(([, e]) => e?.sid === sid));
      parts.set(c.id, map);
      map.forEach((e, uid) => { if (!profileOf(uid)) ensureProfile(uid); });
      emit('voice');
    }, () => {}));
    for (const [cid, u] of subs) if (!vcs.some(c => c.id === cid)) { u(); subs.delete(cid); parts.delete(cid); }
  };
  sync();
  const off = on('channels', sync);
  return () => { off(); subs.forEach(u => u()); subs.clear(); };
}

export function voiceUsersHTML(sid, cid) {
  const map = (V?.cid === cid ? V.parts : parts.get(cid)) || new Map();
  if (!map.size) return '';
  return `<div class="vc-users" data-vc="${cid}">${[...map.entries()].sort((a, b) => (a[1].t || 0) - (b[1].t || 0)).map(([uid, e]) => {
    const p = profileOf(uid) || { uid, displayName: e.name || '…' };
    const speaking = V?.cid === cid && V.speaking.has(uid);
    return `<button class="vc-user ${speaking ? 'speaking' : ''}" data-vuser="${uid}">${avatarHTML(p, 22)}
      <span class="vc-name">${esc(nameIn(sid, uid) !== 'Unbekannt' ? nameIn(sid, uid) : (e.name || '…'))}</span>
      <span class="vc-icons">${e.screen ? '<b class="live-pill">LIVE</b>' : ''}${e.cam ? icon('video') : ''}${e.deaf ? icon('headphonesOff') : e.mic === false ? icon('micOff') : ''}</span></button>`;
  }).join('')}</div>`;
}

// ================= Beitreten & Verlassen =================
// opts.group = { gid, title() } → Gruppenanruf statt Server-Sprachkanal
export async function joinVoice(sid, cid, opts = {}) {
  if (!rtdb) { toast('Sprachkanäle brauchen die Realtime Database („databaseURL“ in firebase-config.js).', 'error', 7000); return false; }
  if (V?.cid === cid) return true;
  const grp = opts.group || null;
  const c = grp ? null : state.channels.get(sid)?.get(cid);
  const cur = parts.get(cid);
  if (c?.userLimit && cur && cur.size >= c.userLimit && !cur.has(me()) && !can(sid, 'manageChannels')) { toast(`„${c.name}“ ist voll (${c.userLimit} Personen).`, 'warn'); return false; }
  if (inCall()) await hangupIfAny();
  if (V) await leaveVoice(true);
  let mic;
  try { mic = await getMic(); }
  catch (e) { toast(`Kein Zugriff aufs Mikrofon: ${e.message}`, 'error', 6000); return false; }
  V = {
    sid, cid, sess: Math.random().toString(36).slice(2, 10), mic,
    peers: new Map(), parts: new Map(), speaking: new Set(),
    cam: null, screen: null, screenQ: null, screenScale: 1, watching: null,
    unsubs: [], timers: [], joinedAt: Date.now(), gotParts: false,
    bitrate: (c?.bitrate || 96) * 1000, canSpeak: grp ? true : can(sid, 'speak'), canStream: grp ? true : can(sid, 'stream'), group: grp,
    myRef: ref(rtdb, `voice/${cid}/${me()}`), stats: {},
  };
  const v = V;
  buildStage();
  try {
    // Ohne Verbindung zur Echtzeit-Datenbank würde das hier ewig warten – lieber klar Bescheid geben
    const slow = new Promise((_, no) => setTimeout(() => no(new Error('Keine Verbindung zum Echtzeit-Server. Prüf dein Internet (oder Firewall/VPN) und versuch es gleich nochmal.')), 10000));
    await Promise.race([(async () => { await onDisconnect(v.myRef).remove(); await set(v.myRef, entry()); })(), slow]);
  } catch (e) {
    toast(`Beitreten fehlgeschlagen: ${e.message}`, 'error', 8000);
    onDisconnect(v.myRef).cancel().catch(() => {}); remove(v.myRef).catch(() => {});
    V = null; cleanupMedia(v); return false;
  }
  if (V !== v) return false;
  v.unsubs.push(onValue(ref(rtdb, `voice/${cid}`), s => onParts(v, s.val() || {}), () => {}));
  // Nach einem Verbindungsabbruch zur Datenbank: Eintrag wiederherstellen
  v.unsubs.push(onValue(ref(rtdb, '.info/connected'), s => {
    if (s.val() !== true || V !== v) return;
    onDisconnect(v.myRef).remove().then(() => set(v.myRef, entry())).catch(() => {});
  }));
  v.unsubs.push(on('micstate', applyMic), on('audio', () => { applyMic(); applyOutput(); }), on('channels', () => {
    // Nur rausgehen, wenn der Kanal wirklich gelöscht wurde – nicht, wenn die Kanalliste kurz neu lädt
    const gone = () => { if (v.group) return false; const m = state.channels.get(v.sid); return !!m && m.size > 0 && !m.has(v.cid); };
    if (V !== v || !gone()) return;
    clearTimeout(v.goneT);
    v.goneT = setTimeout(() => { if (V === v && gone()) { toast('Der Sprachkanal wurde gelöscht.', 'info'); leaveVoice(); } }, 4000);
  }));
  v.timers.push(setInterval(speakingLoop, 120), setInterval(statsLoop, 1000));
  applyMic();
  snd.join();
  emit('voice'); emit('call');
  return true;
}

function entry() {
  return {
    sid: V.sid, sess: V.sess, name: state.me?.displayName || '', t: V.joinedAt,
    mic: micOn(), deaf: callState.deaf, cam: !!V.cam, screen: !!V.screen,
    q: V.screen ? `${V.screenQ.label} · ${V.screenQ.fps} FPS` : null, watch: V.watching || null, still: V.screen ? !!V.screenStill : false,
    slim: V.screen ? V.screenSlim || 'ok' : null,
  };
}
let pushT = 0;
function pushEntry() {
  if (!V) return;
  clearTimeout(pushT);
  const v = V;
  pushT = setTimeout(() => { if (V === v) rtdbUpdate(v.myRef, entry()).catch(() => {}); }, 60);
}

export async function leaveVoice(switching = false) {
  if (!V) return;
  const v = V;
  V = null;
  v.unsubs.forEach(u => { try { u(); } catch {} });
  v.timers.forEach(t => clearInterval(t));
  for (const p of [...v.peers.values()]) closePeer(v, p);
  try { await onDisconnect(v.myRef).cancel(); await remove(v.myRef); } catch {}
  cleanupMedia(v);
  parts.get(v.cid)?.delete(me());
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  if (!switching) snd.leave();
  emit('voice'); emit('call');
  if (!switching && state.view === 'server' && state.activeChannel === v.cid) {
    const main = $('#main');
    if (main) renderNotConnected(main, v.sid, v.cid);
  }
}

function cleanupMedia(v) {
  closeMic(v.mic); v.ear?.close().catch(() => {});
  v.cam?.getTracks().forEach(t => t.stop());
  v.screen?.getTracks().forEach(t => t.stop());
  v.stageEl?.remove();
}

// ================= Teilnehmer & Verbindungen =================
function onParts(v, val) {
  if (V !== v) return;
  const prev = v.parts;
  const next = new Map(Object.entries(val).filter(([, e]) => e && e.sid === v.sid && e.sess));
  if (!next.has(me())) set(v.myRef, entry()).catch(() => {}); // z. B. nach kurzem Verbindungsabbruch
  else if (next.get(me()).sess !== v.sess) { // im selben Kanal auf einem anderen Gerät beigetreten
    toast('Du bist auf einem anderen Gerät beigetreten.', 'info'); leaveVoice(); return;
  }
  v.parts = next;
  parts.set(v.cid, next);
  const firstSnap = !v.gotParts;
  v.gotParts = true;
  for (const [uid, e] of next) {
    if (uid === me()) continue;
    if (!profileOf(uid)) ensureProfile(uid);
    const p = v.peers.get(uid);
    if (!p || p.remoteSess !== e.sess) {
      if (p) closePeer(v, p);
      if (!firstSnap && !prev.has(uid)) snd.join();
      ensurePeer(v, uid, e.sess);
    }
    const pe = prev.get(uid);
    if (!firstSnap && e.screen && !pe?.screen) { snd.streamStart(); toast(`${nameOf(uid)} streamt jetzt${e.q ? ` in ${e.q}` : ''} – klicke auf „Stream ansehen“`, 'info', 5000); }
    if (pe?.screen && !e.screen) { if (v.watching === uid) stopWatching(); else snd.streamStop(); }
  }
  for (const p of [...v.peers.values()]) if (!next.has(p.uid)) { closePeer(v, p); snd.leave(); }
  if (v.watching && !next.get(v.watching)?.screen) stopWatching();
  updateScreenSenders();
  applyOutput();
  renderStage();
  emit('voice');
}

function ensurePeer(v, uid, remoteSess) {
  const p = {
    uid, remoteSess, pc: null, tx: [], n: 0, remote: {}, candSeen: new Set(), candQ: [], outQ: [], sent: false,
    state: 'new', sendingScreen: false, analyser: null, stats: {},
    audioEl: Object.assign(document.createElement('audio'), { autoplay: true }),
    screenAudioEl: Object.assign(document.createElement('audio'), { autoplay: true }),
  };
  document.body.append(p.audioEl, p.screenAudioEl);
  v.peers.set(uid, p);
  p.unsub = onValue(ref(rtdb, `rtc/${me()}/${uid}`), s => onSignal(v, p, s.val()), () => {});
  onDisconnect(ref(rtdb, `rtc/${uid}/${me()}`)).remove().catch(() => {});
  if (me() < uid) makeOffer(v, p); // der mit der "kleineren" ID ruft an, der andere nimmt an
}

function closePeer(v, p) {
  p.unsub?.();
  clearTimeout(p.failT);
  remoteGone(p.uid);
  try { p.pc?.close(); } catch {}
  stopSound(p.audioEl); p.audioEl.remove(); p.screenAudioEl.remove();
  v.peers.delete(p.uid);
  remove(ref(rtdb, `rtc/${p.uid}/${me()}`)).catch(() => {});
  remove(ref(rtdb, `rtc/${me()}/${p.uid}`)).catch(() => {});
  onDisconnect(ref(rtdb, `rtc/${p.uid}/${me()}`)).cancel().catch(() => {});
}

// Kleiner Datenkanal direkt zum anderen – nur für die Fernsteuerung (remote.js)
const rcCtx = (v, p) => p.rc ||= {
  uid: p.uid,
  alive: () => V === v && v.peers.get(p.uid) === p,
  send: o => { if (p.dc?.readyState !== 'open') return false; try { p.dc.send(JSON.stringify(o)); return true; } catch { return false; } },
  full: () => p.dc?.bufferedAmount > 8192,
  share: () => (V === v && v.screen && v.parts.get(p.uid)?.watch === me() ? v.screenSrc : null), // nur wer gerade zuschaut
  unshare: () => { if (V === v && v.screen) stopVoiceScreen(); },
  tile: () => (V === v && v.watching === p.uid && v.tiles.get(`w:${p.uid}`)) || null,
};
function setupCtl(v, p, dc) {
  p.dc = dc;
  dc.onopen = () => remoteHello(rcCtx(v, p));
  dc.onclose = () => { if (p.dc === dc) { p.dc = null; remoteGone(p.uid); } };
  dc.onmessage = e => { if (V === v && p.dc === dc) try { remoteMsg(rcCtx(v, p), JSON.parse(e.data)); } catch {} };
}
on('remote', () => renderStage());

function newPC(v, p) {
  if (p.dc) { remoteGone(p.uid); p.dc = null; } // neue Verbindung → eine laufende Fernsteuerung endet
  try { p.pc?.close(); } catch {}
  const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
  Object.assign(p, { pc, remote: {}, candSeen: new Set(), candQ: [], outQ: [], sent: false, state: 'connecting', sendingScreen: false, analyser: null });
  pc.onicecandidate = e => { if (e.candidate && p.pc === pc) sendCand(p, JSON.parse(JSON.stringify(direct(e.candidate.toJSON())))); };
  pc.ontrack = e => onTrack(v, p, pc, e);
  pc.ondatachannel = e => { if (p.pc === pc) setupCtl(v, p, e.channel); };
  pc.onconnectionstatechange = () => onConn(v, p, pc);
  return pc;
}

function sendCand(p, c) {
  if (!p.sent) { p.outQ.push(c); return; }
  push(ref(rtdb, `rtc/${p.uid}/${me()}/c`), { ...c, n: p.n }).catch(() => {});
}
function flushOut(p) { const q = p.outQ; p.outQ = []; q.forEach(c => sendCand(p, c)); }
async function flushRemote(p) {
  const q = p.candQ; p.candQ = [];
  for (const c of q) await p.pc.addIceCandidate(c).catch(() => {});
}

async function makeOffer(v, p) {
  p.n++;
  const pc = newPC(v, p);
  p.tx = [0, 1, 2, 3].map(i => pc.addTransceiver(i === 0 || i === 3 ? 'audio' : 'video', { direction: 'sendrecv' }));
  preferH264(p.tx[2]);
  setupCtl(v, p, pc.createDataChannel('ctl'));
  try {
    await attachTracks(p);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    if (p.pc !== pc || V !== v) return;
    await set(ref(rtdb, `rtc/${p.uid}/${me()}`), { sess: v.sess, to: p.remoteSess, n: p.n, sdp: { type: offer.type, sdp: offer.sdp } });
    p.sent = true; flushOut(p);
  } catch (e) { console.warn('voice offer', e); }
}

async function onSignal(v, p, val) {
  if (V !== v || !val || val.to !== v.sess || val.sess !== p.remoteSess) return;
  const sdp = val.sdp;
  if (sdp?.type === 'offer' && me() > p.uid && (val.n !== p.n || !p.pc)) {
    p.n = val.n;
    const pc = newPC(v, p);
    try {
      await pc.setRemoteDescription(boostSdp(sdp));
      p.tx = pc.getTransceivers();
      p.tx.forEach(t => { t.direction = 'sendrecv'; });
      preferH264(p.tx[2]);
      await attachTracks(p);
      const ans = await pc.createAnswer();
      await pc.setLocalDescription(ans);
      if (p.pc !== pc || V !== v) return;
      await set(ref(rtdb, `rtc/${p.uid}/${me()}`), { sess: v.sess, to: p.remoteSess, n: p.n, sdp: { type: ans.type, sdp: ans.sdp } });
      p.sent = true; flushOut(p);
      await flushRemote(p);
    } catch (e) { console.warn('voice answer', e); }
  } else if (sdp?.type === 'answer' && me() < p.uid && val.n === p.n && p.pc?.signalingState === 'have-local-offer') {
    try { await p.pc.setRemoteDescription(boostSdp(sdp)); await flushRemote(p); }
    catch (e) { console.warn('voice set answer', e); }
  }
  if (val.c && val.n === p.n && p.pc) {
    for (const [k, c] of Object.entries(val.c)) {
      if (p.candSeen.has(k) || c.n !== p.n) continue;
      p.candSeen.add(k);
      const { n, ...raw } = c, cand = direct(raw);
      if (p.pc.remoteDescription) p.pc.addIceCandidate(cand).catch(() => {});
      else p.candQ.push(cand);
    }
  }
}

function onConn(v, p, pc) {
  if (p.pc !== pc || V !== v) return;
  const s = pc.connectionState;
  p.state = s;
  clearTimeout(p.failT);
  if (s === 'connected') applyEncodings(p);
  if ((s === 'failed' || s === 'disconnected') && me() < p.uid) {
    // Neu verbinden (z. B. WLAN gewechselt)
    p.failT = setTimeout(() => { if (V === v && p.pc === pc && pc.connectionState !== 'connected') makeOffer(v, p); }, s === 'failed' ? 400 : 5000);
  }
  if (s === 'failed' && me() > p.uid) p.failT = setTimeout(() => { if (V === v && p.pc === pc && pc.connectionState === 'failed') toast(`Keine Verbindung zu ${nameOf(p.uid)} – evtl. wird ein TURN-Server gebraucht (README).`, 'warn', 7000); }, 15000);
  renderStage(); emit('call');
}

function onTrack(v, p, pc, e) {
  const kind = KINDS[pc.getTransceivers().indexOf(e.transceiver)];
  if (!kind) return;
  const ms = new MediaStream([e.track]);
  p.remote[kind] = ms;
  if (kind === 'audio') {
    p.audioEl.srcObject = ms;
    try { const x = v.ear ||= new AudioContext(), src = x.createMediaStreamSource(ms); p.analyser = x.createAnalyser(); p.analyser.fftSize = 512; src.connect(p.analyser); } catch {} // eigener Kontext, siehe call.js
  }
  if (kind === 'screen' || kind === 'screenAudio') smoothReceiver(e.receiver || e.transceiver?.receiver);
  if (kind === 'screenAudio') p.screenAudioEl.srcObject = ms;
  applyOutput();
  renderStage();
}

async function attachTracks(p) {
  if (!V || p.tx.length < 4) return;
  const watching = V.parts.get(p.uid)?.watch === me();
  const sendScreen = !!(V.screen && watching);
  await p.tx[0].sender.replaceTrack(V.mic.track);
  await p.tx[1].sender.replaceTrack(V.cam?.getVideoTracks()[0] || null);
  await p.tx[2].sender.replaceTrack(sendScreen ? V.screen.getVideoTracks()[0] : null);
  await p.tx[3].sender.replaceTrack(sendScreen ? V.screen.getAudioTracks()[0] || null : null);
  p.sendingScreen = sendScreen;
}

function applyEncodings(p) {
  if (!V || p.tx.length < 4) return;
  setEncoding(p.tx[0].sender, V.mic.clean ? Math.max(V.bitrate, 128_000) : V.bitrate, undefined); // Soundboard braucht mehr als Stimme
  if (V.cam) setEncoding(p.tx[1].sender, 1_500_000, 30, 'balanced', 1, 'low');
  if (p.sendingScreen) setEncoding(p.tx[2].sender, (p.bwGuard?.q === V.screenQ && p.bwGuard.cap) || V.screenQ.br, V.screenQ.fps, 'maintain-resolution', V.screenScale).then(() => sharpen(p));
}
// Bestes Bildformat für diesen Zuschauer (codec.js)
const sharpen = async p => { if (V?.screen && p.sendingScreen) await pickCodec(p.tx[2]?.sender, p.uid, V.screenQ.h); };
on('codec', uid => V?.peers.forEach(p => { if (!uid || p.uid === uid) sharpen(p); }));

// Bildschirm nur an die senden, die auf "Stream ansehen" geklickt haben (spart Upload – wie bei Discord)
function updateScreenSenders() {
  if (!V) return;
  for (const p of V.peers.values()) {
    if (p.tx.length < 4 || !p.pc) continue;
    const want = !!(V.screen && V.parts.get(p.uid)?.watch === me());
    if (want === p.sendingScreen) continue;
    p.sendingScreen = want;
    sharpen(p).then(() => { if (V && p.sendingScreen === want) return p.tx[2].sender.replaceTrack(want ? V.screen.getVideoTracks()[0] : null); }).then(() => { if (want) applyEncodings(p); }).catch(() => {});
    p.tx[3].sender.replaceTrack(want ? V.screen.getAudioTracks()[0] || null : null).catch(() => {});
  }
}

// ================= Mikrofon, Ton, Kamera, Bildschirm =================
function applyMic() {
  if (!V) return;
  V.mic.on(micOn());
  pushEntry();
  renderStage();
}

function applyOutput() {
  if (!V) return;
  const vol = settings.outputVolume / 100;
  for (const p of V.peers.values()) {
    for (const [a, k] of [[p.audioEl, 'user'], [p.screenAudioEl, 'stream']]) {
      playSound(a, vol * (k === 'user' ? userVol(p.uid) : (V.streamVol ?? 1)), callState.deaf || (k === 'stream' && V.watching !== p.uid), settings.outputDevice);
    }
  }
}

let micTurn = 0;
onSetting(async k => {
  if (!V) return;
  if (k === 'inputVolume') V.mic.gain.gain.value = settings.inputVolume / 100;
  if (['outputDevice', 'outputVolume'].includes(k)) applyOutput();
  if (k === 'pushToTalk') applyMic();
  if (['inputDevice', 'noiseMode', 'cleanVoicemod', 'echoCancellation', 'autoGain'].includes(k)) {
    const turn = ++micTurn, v = V;
    try {
      const m = await getMic();
      if (V !== v || turn !== micTurn) return closeMic(m); // schon weg oder schon wieder umgeschaltet
      const old = V.mic; V.mic = m;
      for (const p of V.peers.values()) if (p.tx[0]) await p.tx[0].sender.replaceTrack(m.track);
      applyMic(); V.peers.forEach(applyEncodings);
      const box = $('#voice-panel'); if (box) renderVoiceRoomPanel(box);
      closeMic(old);
    } catch (e) { toast(`Mikrofon wechseln fehlgeschlagen: ${e.message}`, 'error'); }
  }
});

export async function toggleVoiceCam() {
  if (!V) return;
  if (!V.canStream) return toast('Du darfst auf diesem Server keine Kamera teilen.', 'warn');
  try {
    if (!V.cam) {
      const video = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
      if (settings.videoDevice !== 'default') video.deviceId = { exact: settings.videoDevice };
      const s = await navigator.mediaDevices.getUserMedia({ video });
      if (!V) { s.getTracks().forEach(t => t.stop()); return; }
      V.cam = s;
    } else {
      V.cam.getTracks().forEach(t => t.stop());
      V.cam = null;
    }
    for (const p of V.peers.values()) if (p.tx[1]) { await p.tx[1].sender.replaceTrack(V.cam?.getVideoTracks()[0] || null); applyEncodings(p); }
  } catch (e) { toast(`Kamera: ${e.message}`, 'error'); }
  pushEntry(); renderStage(); emit('call');
}

export function toggleVoiceScreen() {
  if (!V) return;
  if (V.screen) { stopVoiceScreen(); return; }
  if (playOwner()) return toast('Beende zuerst „Play Game by Stream“.', 'warn');
  if (!V.canStream) return toast('Du darfst auf diesem Server nicht streamen.', 'warn');
  openStreamPicker((stream, q, src) => startVoiceScreen(stream, q, src));
}

function startVoiceScreen(stream, q, src = null) {
  if (!V) { stream.getTracks().forEach(t => t.stop()); return; }
  V.screen?.getTracks().forEach(t => t.stop());
  const vt = stream.getVideoTracks()[0];
  vt.contentHint = q.fps >= 60 ? 'motion' : 'detail';
  vt.onended = () => stopVoiceScreen();
  const st = vt.getSettings();
  V.screen = stream; V.screenQ = q; V.screenSrc = src; V.screenStill = false;
  V.screenScale = st.width && st.height ? Math.max(1, st.width / q.w, st.height / q.h) : 1;
  for (const p of V.peers.values()) p.sendingScreen = false; // neu zuweisen
  updateScreenSenders();
  snd.streamStart();
  pushEntry(); renderStage(); emit('call'); emit('voice');
}

export function stopVoiceScreen() {
  if (!V?.screen) return;
  const s = V.screen;
  V.screen = null;
  s.getTracks().forEach(t => t.stop());
  for (const p of V.peers.values()) {
    if (!p.sendingScreen) continue;
    p.sendingScreen = false;
    p.tx[2]?.sender.replaceTrack(null).catch(() => {});
    p.tx[3]?.sender.replaceTrack(null).catch(() => {});
  }
  snd.streamStop();
  pushEntry(); renderStage(); emit('call'); emit('voice');
}

function watchStream(uid) {
  if (!V) return;
  V.watching = uid;
  pushEntry(); applyOutput(); renderStage();
}
function stopWatching() {
  if (!V) return;
  if (V.watching) snd.streamStop();
  V.watching = null;
  if (document.fullscreenElement && !document.fullscreenElement.classList.contains('play-view')) document.exitFullscreen().catch(() => {});
  pushEntry(); applyOutput(); renderStage();
}

// ================= Anzeige: Sprachraum =================
function buildStage() {
  V.stageEl = el(`<div class="voice-room">
    <header class="main-head">
      <button class="icon-btn mobile-only" data-vr="menu">${icon('menu')}</button>
      <div class="mh-title">${icon('speaker')}<span class="vr-name"></span></div>
      <span class="vr-status"></span>
      <div class="mh-spacer"></div>
      <button class="icon-btn" data-vr="invite" title="${V.group ? 'Freunde in den Anruf holen' : 'Leute einladen'}">${icon('userPlus')}</button>
      <button class="icon-btn side-chat-btn" data-vr="side-chat" title="Chat neben dem Stream ein/aus">${icon('message')}<span>Chat</span></button>
      <button class="icon-btn" data-vr="fs" title="Vollbild">${icon('maximize')}</button>
    </header>
    <div class="vr-body">
      <div class="vr-focus" hidden></div>
      <div class="vr-grid"></div>
    </div>
    <div class="stage-controls">
      <button class="ctrl" data-vr="mic"></button>
      <button class="ctrl" data-vr="deaf"></button>
      <button class="ctrl" data-vr="cam"></button>
      <button class="ctrl" data-vr="screen"></button>
      ${playBtn('data-vr')}
      <button class="ctrl hang" data-vr="leave" title="Verbindung trennen">${icon('phone')}</button>
    </div>
  </div>`);
  V.tiles = new Map();
  V.stageEl.addEventListener('click', async e => {
    const a = e.target.closest('[data-vr]')?.dataset.vr;
    if (a === 'mic') toggleMute();
    if (a === 'deaf') toggleDeaf();
    if (a === 'cam') toggleVoiceCam();
    if (a === 'screen') toggleVoiceScreen();
    if (a === 'play' && V) openPlay([...V.peers.values()].filter(p => p.dc?.readyState === 'open').map(p => rcCtx(V, p)));
    if (a === 'leave') leaveVoice();
    if (a === 'menu') $('.app-shell')?.classList.toggle('show-sidebar');
    if (a === 'invite' && V) { if (V.group) (await import('./groups.js')).addPeopleToGroup(V.sid); else (await import('./servers.js')).openInviteDialog(V.sid); }
    if (a === 'side-chat') toggleSideChat();
    if (a === 'fs') callFullscreen(V.stageEl);
    const w = e.target.closest('[data-watch]')?.dataset.watch;
    if (w) watchStream(w);
    if (e.target.closest('[data-unwatch]')) stopWatching();
    if (e.target.closest('[data-tfs]')) callFullscreen(V.stageEl, e.target.closest('.tile'));
    const rc = V && e.target.closest('[data-rc]')?.dataset.rc;
    if (rc === 'view' && V.peers.has(V.watching)) toggleControl(rcCtx(V, V.peers.get(V.watching)));
    if (rc === 'give') giveControl([...V.peers.values()].map(p => rcCtx(V, p)).filter(c => c.share()));
    if (rc === 'end') endControl();
    const av = e.target.closest('[data-prof]')?.dataset.prof;
    if (av && V) { if (V.group) (await import('./profile.js')).openProfile(av, {}); else (await import('./servers.js')).openMemberProfile(V.sid, av); }
  });
  V.stageEl.addEventListener('contextmenu', e => {
    const t = e.target.closest('[data-vuser-tile]');
    const uid = t?.dataset.vuserTile;
    if (!uid || uid === state.me?.uid) return;
    const name = t.querySelector('.tile-name span')?.textContent || '?';
    volumeMenu(e, { uid, name, onChange: pct => {
      const r = t.querySelector('[data-uvol]'); if (r) r.value = pct;
      applyOutput();
    } });
  });
  V.stageEl.addEventListener('dblclick', e => { const t = e.target.closest('.screen-tile'); if (t) callFullscreen(V.stageEl, t); });
  V.stageEl.addEventListener('input', e => {
    const u = e.target.dataset.uvol;
    if (u) { setUserVolPct(u, Number(e.target.value)); applyOutput(); }
    if (e.target.dataset.svol !== undefined && V) { V.streamVol = e.target.value / 100; applyOutput(); }
  });
}


function tile(key, html, parent) {
  let t = V.tiles.get(key);
  if (!t) { t = el(html); V.tiles.set(key, t); }
  if (t.parentElement !== parent) parent.append(t);
  return t;
}
function setVideo(video, stream) {
  if (video.srcObject !== stream) { video.srcObject = stream || null; if (stream) video.play().catch(() => {}); }
}

function renderStage() {
  if (!V?.stageEl) return;
  const s = V.stageEl;
  s.querySelector('.vr-name').textContent = roomName();
  s.classList.toggle('group-room', !!V.group);
  const n = V.parts.size || 1;
  const waiting = [...V.peers.values()].some(p => p.state !== 'connected');
  s.querySelector('.vr-status').innerHTML = `<i class="dot ${waiting ? 'connecting' : 'connected'}"></i>${waiting ? 'Verbinde…' : 'Verbunden'} · ${n} ${n === 1 ? 'Person' : 'Personen'}`;
  const grid = s.querySelector('.vr-grid');
  const focus = s.querySelector('.vr-focus');
  const keep = new Set();
  const ordered = [...V.parts.entries()].sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
  if (!V.parts.has(me())) ordered.unshift([me(), entry()]);

  // Zuschauen: großer Stream oben
  focus.hidden = !V.watching;
  s.querySelector('.vr-body').classList.toggle('has-focus', !!V.watching);
  if (V.watching) {
    const uid = V.watching;
    const k = `w:${uid}`; keep.add(k);
    const t = tile(k, `<div class="tile screen-tile" data-k="${k}">
      <video autoplay playsinline></video>
      <div class="tile-badge live">${icon('live')} LIVE</div><div class="stream-stats"></div>
      <div class="tile-name">${icon('screen')}<span></span></div>
      <div class="tile-tools"><label class="vol" title="Stream-Lautstärke">${icon('volume')}<input type="range" min="0" max="100" value="${Math.round((V.streamVol ?? 1) * 100)}" data-svol></label>
        ${controlBtn()}
        <button class="icon-btn sm" data-tfs title="Vollbild">${icon('maximize')}</button>
        <button class="btn ghost sm" data-unwatch>${icon('x')} Stream verlassen</button></div>
    </div>`, focus);
    t.querySelector('.tile-name span').textContent = `${nameOf(uid)}s Bildschirm`;
    setVideo(t.querySelector('video'), V.peers.get(uid)?.remote.screen);
  }

  for (const [uid, e] of ordered) {
    const isMe = uid === me();
    const p = profileOf(uid) || { uid, displayName: e.name };
    const k = `u:${uid}`; keep.add(k);
    const t = tile(k, `<div class="tile user-tile" data-k="${k}" data-vuser-tile="${uid}">
      <video autoplay playsinline muted ${isMe ? 'class="mirror"' : ''}></video>
      <div class="tile-av" data-prof="${uid}"></div>
      <div class="tile-name"><span></span><i class="mic-off">${icon('micOff')}</i><i class="deaf-ic">${icon('headphonesOff')}</i></div>
      ${isMe ? '' : `<div class="tile-tools"><label class="vol" title="Lautstärke von ${esc(p.displayName)}">${icon('volume')}<input type="range" min="0" max="${MAX_VOL}" step="5" value="${Math.round(userVol(uid) * 100)}" data-uvol="${uid}"></label></div>`}
    </div>`, grid);
    const av = t.querySelector('.tile-av');
    const avKey = `${p.avatarUrl || ''}|${p.displayName || ''}`;
    if (av.dataset.key !== avKey) { av.innerHTML = avatarHTML(p, 84); av.dataset.key = avKey; }
    t.querySelector('.tile-name span').textContent = nameOf(uid) + (isMe ? ' (du)' : '');
    const camOn = isMe ? !!V.cam : !!e.cam;
    t.classList.toggle('cam-on', camOn);
    t.classList.toggle('muted', isMe ? !micOn() : e.mic === false);
    t.classList.toggle('deaf', isMe ? callState.deaf : !!e.deaf);
    t.classList.toggle('waiting', !isMe && V.peers.get(uid)?.state !== 'connected');
    setVideo(t.querySelector('video'), camOn ? (isMe ? V.cam : V.peers.get(uid)?.remote.cam) : null);

    // Streams: eigene Vorschau bzw. "Stream ansehen"-Karte
    if (isMe && V.screen) {
      const sk = 'm:me'; keep.add(sk);
      const st = tile(sk, `<div class="tile screen-tile mine" data-k="${sk}">
        <video autoplay playsinline muted></video>
        <div class="tile-badge live">${icon('live')} LIVE</div><div class="stream-stats"></div>
        <div class="tile-name">${icon('screen')}<span>Dein Stream</span></div>
        <div class="tile-tools">${controlBtn(true)}<button class="icon-btn sm" data-tfs title="Vollbild">${icon('maximize')}</button></div>
      </div>`, grid);
      setVideo(st.querySelector('video'), V.screen);
    } else if (!isMe && e.screen && V.watching !== uid) {
      const sk = `s:${uid}`; keep.add(sk);
      const st = tile(sk, `<div class="tile stream-card" data-k="${sk}">
        <div class="sc-av"></div>
        <div class="tile-badge live">${icon('live')} LIVE</div>
        <p class="sc-txt"></p>
        <button class="btn primary shine" data-watch="${uid}">${icon('eye')} Stream ansehen</button>
      </div>`, grid);
      st.querySelector('.sc-av').innerHTML = avatarHTML(p, 64);
      st.querySelector('.sc-txt').innerHTML = `<b>${esc(nameOf(uid))}</b> streamt${e.q ? ` · ${esc(e.q)}` : ''}`;
    }
  }
  for (const [k, t] of V.tiles) if (!keep.has(k)) { t.remove(); V.tiles.delete(k); }
  remoteCheck();
  if (V.watching) decorateRemote(V.tiles.get(`w:${V.watching}`), V.watching);
  decorateRemote(V.tiles.get('m:me'), null, true);
  grid.dataset.count = String(grid.children.length);

  // Steuerleiste
  const ctrl = (c2, ic, on, title, extra = '') => { const b = s.querySelector(`[data-vr="${c2}"]`); b.innerHTML = icon(ic); b.className = `ctrl ${on ? '' : 'off'} ${extra}`; b.title = title; };
  ctrl('mic', callState.muted || !V.canSpeak ? 'micOff' : 'mic', !callState.muted && V.canSpeak, !V.canSpeak ? 'Du darfst hier nicht sprechen' : callState.muted ? 'Stummschaltung aufheben' : 'Stummschalten');
  ctrl('deaf', callState.deaf ? 'headphonesOff' : 'headphones', !callState.deaf, callState.deaf ? 'Ton an' : 'Taub schalten');
  ctrl('cam', V.cam ? 'video' : 'videoOff', !!V.cam, V.cam ? 'Kamera aus' : 'Kamera an');
  ctrl('screen', 'screen', true, V.screen ? 'Stream beenden' : 'Bildschirm teilen', V.screen ? 'live' : '');
  s.classList.toggle('no-stats', !settings.showStats);
}

function renderNotConnected(main, sid, cid) {
  const c = state.channels.get(sid)?.get(cid);
  const list = parts.get(cid) || new Map();
  main.innerHTML = `<header class="main-head"><button class="icon-btn mobile-only" data-act="menu">${icon('menu')}</button><div class="mh-title">${icon('speaker')}<span>${esc(c?.name || 'Sprachkanal')}</span></div></header>
    <div class="empty-state voice-empty">
      <div class="ve-ic">${icon('speaker')}</div>
      <h3>${esc(c?.name || 'Sprachkanal')}</h3>
      <p class="muted">${list.size ? `${list.size} ${list.size === 1 ? 'Person ist' : 'Personen sind'} gerade hier.` : 'Gerade ist niemand hier.'}</p>
      <button class="btn primary shine big" data-join>${icon('phone')} Beitreten</button>
    </div>`;
  main.querySelector('[data-join]').onclick = () => openVoiceChannel(sid, cid);
  main.querySelector('[data-act="menu"]').onclick = () => $('.app-shell')?.classList.toggle('show-sidebar');
}

// Gruppenanruf: Bühne oben im Gruppen-Chat einhängen
export function attachGroupStage(slot, gid) {
  if (!V?.group || V.sid !== gid || !V.stageEl) return false;
  if (V.stageEl.parentElement !== slot) {
    slot.innerHTML = '';
    slot.append(V.stageEl);
    V.stageEl.querySelectorAll('video').forEach(v => v.srcObject && v.play().catch(() => {}));
  }
  renderStage();
  return true;
}

export function showVoiceRoom(main) {
  if (!V) return;
  main.innerHTML = '';
  main.append(V.stageEl);
  V.stageEl.querySelectorAll('video').forEach(v => v.srcObject && v.play().catch(() => {}));
  renderStage();
  const v = V;
  setCleanup(() => { if (v.stageEl?.isConnected) v.stageEl.remove(); });
}

// Sprech-Anzeige (grüner Rand) in Kacheln & Kanalliste
function speakingLoop() {
  if (!V) return;
  const now = new Set();
  if (micOn() && level(V.mic.analyser) > 0.035) now.add(me());
  for (const p of V.peers.values()) if (p.analyser && V.parts.get(p.uid)?.mic !== false && !callState.deaf && level(p.analyser) > 0.03) now.add(p.uid);
  const changed = now.size !== V.speaking.size || [...now].some(u => !V.speaking.has(u));
  V.speaking = now;
  if (!changed) return;
  document.querySelectorAll(`.vc-users[data-vc="${V.cid}"] [data-vuser]`).forEach(b => b.classList.toggle('speaking', now.has(b.dataset.vuser)));
  V.stageEl.querySelectorAll('[data-vuser-tile]').forEach(t => t.classList.toggle('speaking', now.has(t.dataset.vuserTile)));
  $('#voice-panel')?.classList.toggle('speaking', now.size > 0);
}

const pingList = () => [...V.peers.values()].filter(p => p.state === 'connected').map(p => ({ uid: p.uid, name: nameOf(p.uid), st: p.stats.ping, send: rcCtx(V, p).send }));
async function statsLoop() {
  if (!V) return;
  const v = V;
  const fmt = (r, key, bytesKey, store) => {
    const prev = store[key];
    const kbps = prev ? ((r[bytesKey] - prev.b) * 8) / ((r.timestamp - prev.t) / 1000) / 1000 : 0;
    store[key] = { b: r[bytesKey], t: r.timestamp };
    return { w: r.frameWidth, h: r.frameHeight, fps: Math.round(r.framesPerSecond || 0), mbps: (kbps / 1000).toFixed(1), lim: r.qualityLimitationReason };
  };
  const codec = (rep, r, hw) => { const m = rep.get(r.codecId)?.mimeType?.split('/')[1]; return m ? ` · ${m === 'H264' ? 'H.264' : m}${hw ? ' GPU' : ''}` : ''; };
  try {
    for (const p of v.peers.values()) {
      if (!p.pc || p.state !== 'connected') continue;
      const all = await p.pc.getStats();
      readPing(p.stats.ping ||= {}, all);
      if (v.watching === p.uid) {
        const rep = await p.tx[2].receiver.getStats();
        rep.forEach(r => {
          if (r.type !== 'inbound-rtp' || r.kind !== 'video') return;
          const s = fmt(r, 'in', 'bytesReceived', p.stats);
          const box = v.tiles.get(`w:${p.uid}`)?.querySelector('.stream-stats');
          if (box) box.textContent = s.w ? `${s.w}×${s.h} · ${fpsTxt(s.fps, s.mbps, v.parts.get(p.uid)?.still)}${codec(rep, r, r.powerEfficientDecoder)}${slimNote(v.parts.get(p.uid)?.slim)}` : 'Warte auf Bild…';
        });
        streamLogRecv(p.recvLog ||= {}, 'Lobby', rep, all, v.tiles.get(`w:${p.uid}`)?.querySelector('video'), `sender=${v.parts.get(p.uid)?.slim || '?'}${v.parts.get(p.uid)?.still ? ' still' : ''}`);
        av1RecvCheck(p.recvLog, rep, rcCtx(v, p));
      } else p.recvLog = null;
    }
    if (v.screen) {
      // Jede Verbindung zu einem Zuschauer bekommt ihre eigene Bitrate-Anpassung
      for (const x of v.peers.values()) if (x.sendingScreen && x.state === 'connected') await guardScreenBitrate(x.tx[2].sender, v.screenQ, x.bwGuard ||= newBwGuard(v.screenQ)).catch(() => {});
      const p = [...v.peers.values()].find(x => x.sendingScreen);
      const box = v.tiles.get('m:me')?.querySelector('.stream-stats');
      const viewers = [...v.parts.values()].filter(e => e.watch === me()).length;
      if (p && box) {
        const rep = await p.tx[2].sender.getStats();
        rep.forEach(r => {
          if (r.type !== 'outbound-rtp' || r.kind !== 'video') return;
          const s = fmt(r, 'out', 'bytesSent', p.stats);
          const lim = { cpu: ' · ⚠ CPU am Limit', bandwidth: ' · ⚠ Internet am Limit' }[s.lim] || '';
          const still = screenIsStill(v.screen.getVideoTracks()[0], s.fps);
          if (still !== v.screenStill) { v.screenStill = still; pushEntry(); }
          box.textContent = `${viewers} ${viewers === 1 ? 'Zuschauer' : 'Zuschauer'} · ${s.w ? `${s.w}×${s.h} · ${fpsTxt(s.fps, s.mbps, still)}${codec(rep, r, r.powerEfficientEncoder)}${lim}${guardNote(p.bwGuard, v.screenQ)}` : 'Startet…'}`;
        });
        const trk = v.screen.getVideoTracks()[0];
        const sl = senderLimit(v.slimSt ||= {}, rep, trk, v.screenQ.fps);
        if (sl !== v.screenSlim) { v.screenSlim = sl; pushEntry(); }
        streamLogSend(p.sendLog ||= {}, 'Lobby', rep, trk, viewers + ' Zuschauer');
        av1SendCheck(p.sendLog, rep);
      } else if (box) box.textContent = 'Noch niemand schaut zu';
    }
  } catch {}
  if (V === v) showPing($('#voice-panel .vp-ping'), pingList());
  const timer = $('#voice-panel .vp-time');
  if (timer) timer.textContent = fmtDuration(Date.now() - v.joinedAt);
}

// Kasten unten in der Seitenleiste ("Sprachverbindung")
export function renderVoiceRoomPanel(box) {
  if (!V) return;
  const c = { name: roomName() };
  const s = V.group ? { name: 'Gruppe' } : state.servers.get(V.sid);
  const waiting = [...V.peers.values()].some(p => p.state !== 'connected');
  box.className = 'voice-panel';
  box.innerHTML = `
    <div class="vp-top">
      <button class="vp-info" data-v="open">
        <b class="vp-state ${waiting ? 'wait' : 'ok'}">${icon(waiting ? 'phone' : 'live')} ${waiting ? 'Verbinde…' : 'Verbunden'} <small class="vp-time"></small></b>
        <small>${esc(c?.name || 'Sprachkanal')} / ${esc(s?.name || '')}${V.screen ? ' · 🔴 Du streamst' : ''}</small>
      </button>
      <span class="vp-ping"></span>
      <button class="icon-btn sm hang" data-v="leave" title="Verbindung trennen">${icon('phone')}</button>
    </div>
    <div class="vp-btns">
      <button class="vp-btn ${V.cam ? 'on' : ''}" data-v="cam">${icon(V.cam ? 'video' : 'videoOff')}<span>Kamera</span></button>
      <button class="vp-btn ${V.screen ? 'on live' : ''}" data-v="screen">${icon('screen')}<span>${V.screen ? 'Stream aus' : 'Bildschirm'}</span></button>
      ${noiseButton()}
    </div>`;
  box.onclick = e => {
    const a = e.target.closest('[data-v]')?.dataset.v;
    if (a === 'leave') leaveVoice();
    if (a === 'cam') toggleVoiceCam();
    if (a === 'screen') toggleVoiceScreen();
    if (a === 'noise') toggleNoise();
    if (a === 'open' && V) { if (V.group) import('./groups.js').then(m => m.openGroup(V.sid)); else openVoiceChannel(V.sid, V.cid); }
  };
}

addEventListener('beforeunload', () => { if (V) remove(V.myRef).catch(() => {}); });
