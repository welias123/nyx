// Sprach-/Videoanrufe & Bildschirm teilen (WebRTC, direkt von PC zu PC; Firestore nur zum Verbinden)
import { db, doc, collection, setDoc, updateDoc, onSnapshot, addDoc, query, where, serverTimestamp, emulator } from './firebase.js';
import { iceServers } from './firebase-config.js';
import { state, emit, on } from './state.js';
import { settings, setSetting, onSetting } from './settings-store.js';
import { sendCallLog } from './chat.js';
import * as snd from './sounds.js';
import { $, el, esc, icon, toast, avatarHTML, openModal, fmtDuration, toMs, userVolPct, setUserVolPct, volumeMenu, callFullscreen, toggleSideChat } from './ui.js';
import { desktop } from './desktop.js';
import { inVoice, leaveVoice, renderVoiceRoomPanel } from './voice.js';
import { pickCodec, av1SendCheck, av1RecvCheck, codecName, tune } from './codec.js';
import { PLAY_KBPS } from './playrate.js';
import { remoteHello, remoteMsg, remoteGone, remoteCheck, decorateRemote, controlBtn, toggleControl, giveControl, endControl } from './remote.js';
import { openPlay, playBtn, playOwner } from './play.js';

// ---------- Qualitätsstufen ----------
// Wie bei Discord: nur 1080p und 1440p, jeweils 30 oder 60 FPS. Die Bitraten liegen bewusst in dem Bereich, den
// normaler Heim-Upload schafft – höhere Werte schossen über die Leitung, und dann brach der Stream ein.
export const RESOLUTIONS = [
  { key: '1080', label: '1080p', sub: 'Full HD', w: 1920, h: 1080 },
  { key: '1440', label: '1440p', sub: '2K', w: 2560, h: 1440 },
];
// 120 FPS gibt es nur für 1080p (1440p mit 120 FPS bräuchte ~23 Mbit/s Upload – das schafft kaum ein Heim-Internet)
export const FPS = [30, 60, 120];
// Mbit/s bei 30/60/120 FPS
const BITRATE = { 1080: [5, 7, 12], 1440: [8, 12, 12] };
export const fpsAllowed = (resKey, f) => f !== 120 || resKey === '1080';
export const nearestFps = f => FPS.reduce((a, b) => (Math.abs(b - f) < Math.abs(a - f) ? b : a), 60);
// Kommen kaum Bilder an, gibt es zwei Gründe: Es bewegt sich wirklich nichts (das meldet der Sender mit) – oder die Verbindung hakt.
// still: true = Sender sagt Standbild, false = Sender sagt Bewegung, undefined = unbekannt
// Steht das Bild still, gibt es nichts Neues zu schicken – dann sind 0,1 Mbit/s normal und das Bild bleibt voll scharf
export const fpsTxt = (fps, mbps, still) => still === true ? `${fps > 2 ? `${fps} FPS · ` : ''}Bild steht – volle Qualität`
  : fps > 2 ? `${fps} FPS · ${mbps} Mbit/s`
  : still === false ? '⚠ Bild hakt – Verbindung zu langsam' : 'Standbild oder Verbindung hakt';

export function qualityOf(resKey = settings.streamRes, fps = settings.streamFps) {
  const r = RESOLUTIONS.find(x => x.key === resKey) || RESOLUTIONS[0];
  fps = nearestFps(Number(fps) || 60);
  if (!fpsAllowed(r.key, fps)) fps = 60;
  const br = BITRATE[r.key][FPS.indexOf(fps)] * 1e6;
  return { ...r, fps, br };
}
// Ungefährer Upload, den man dafür braucht (Bitrate + Puffer)
export const uploadNeed = q => Math.ceil((q.br / 1e6) * 1.25);

export const callState = { muted: localStorage.getItem('nyx.muted') === '1', deaf: localStorage.getItem('nyx.deaf') === '1' };
let C = null;             // aktueller Anruf
if (emulator) window.__nyxDebug = { get call() { return C; }, startScreen: (s, q) => startScreen(s, q) }; // nur im lokalen Testmodus
let incomingUnsub = null;
const incomingUI = new Map();
let pttDown = false;

export const currentPeer = () => C?.peer || null;
export const inCall = () => !!C;

// ---------- Mikrofon ----------
export async function getMic() {
  const audio = {
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseSuppression,
    autoGainControl: settings.autoGain,
    channelCount: 1,
  };
  if (settings.inputDevice !== 'default') audio.deviceId = { exact: settings.inputDevice };
  let raw;
  try { raw = await navigator.mediaDevices.getUserMedia({ audio }); }
  catch (e) {
    if (e.name === 'OverconstrainedError' || e.name === 'NotFoundError') raw = await navigator.mediaDevices.getUserMedia({ audio: true });
    else throw e;
  }
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(raw);
  const gain = ctx.createGain(); gain.gain.value = settings.inputVolume / 100;
  const analyser = ctx.createAnalyser(); analyser.fftSize = 512;
  const dest = ctx.createMediaStreamDestination();
  src.connect(gain); gain.connect(analyser); gain.connect(dest);
  return { raw, ctx, gain, analyser, track: dest.stream.getAudioTracks()[0] };
}

export function level(an) {
  if (!an) return 0;
  const buf = new Uint8Array(an.fftSize);
  an.getByteTimeDomainData(buf);
  let s = 0; for (const v of buf) { const x = (v - 128) / 128; s += x * x; }
  return Math.sqrt(s / buf.length);
}

export function micShouldBeOn() {
  return !callState.muted && !callState.deaf && (!settings.pushToTalk || pttDown);
}
function applyMic() {
  if (C?.mic) C.mic.track.enabled = micShouldBeOn();
  sendState();
  emit('micstate');
}

function applyOutput() {
  if (!C) return;
  const vol = settings.outputVolume / 100;
  for (const [a, k] of [[C.audioEl, 'peerVol'], [C.screenAudioEl, 'streamVol']]) {
    a.muted = callState.deaf || (a === C.screenAudioEl && !!C.streamHidden);
    a.volume = Math.min(1, vol * (C[k] ?? 1));
    if (a.setSinkId) a.setSinkId(settings.outputDevice === 'default' ? '' : settings.outputDevice).catch(() => {});
  }
}

export function toggleMute() {
  if (callState.deaf) { toggleDeaf(); return; }
  callState.muted = !callState.muted;
  localStorage.setItem('nyx.muted', callState.muted ? '1' : '0');
  callState.muted ? snd.mute() : snd.unmute();
  applyMic(); emit('audio'); renderStage(); renderVoicePanel();
}
export function toggleDeaf() {
  callState.deaf = !callState.deaf;
  localStorage.setItem('nyx.deaf', callState.deaf ? '1' : '0');
  callState.deaf ? snd.deafen() : snd.undeafen();
  applyMic(); applyOutput(); emit('audio'); renderStage(); renderVoicePanel();
}

export function initCallHotkeys() {
  if (initCallHotkeys.done) return;
  initCallHotkeys.done = true;
  const isTyping = t => t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  addEventListener('keydown', e => {
    if (settings.pushToTalk && e.code === settings.pttKey && !isTyping(e.target) && !pttDown) { pttDown = true; applyMic(); renderStage(); }
    if (e.ctrlKey && e.shiftKey && !desktop) {
      if (e.code === 'KeyM') { e.preventDefault(); toggleMute(); }
      if (e.code === 'KeyD') { e.preventDefault(); toggleDeaf(); }
    }
  });
  addEventListener('keyup', e => { if (settings.pushToTalk && e.code === settings.pttKey) { pttDown = false; applyMic(); renderStage(); } });
  addEventListener('blur', () => { if (pttDown) { pttDown = false; applyMic(); } });
  desktop?.onHotkey(a => { if (a === 'mute') toggleMute(); if (a === 'deafen') toggleDeaf(); });

  onSetting(async k => {
    if (!C) return;
    if (k === 'inputVolume') C.mic.gain.gain.value = settings.inputVolume / 100;
    if (['outputDevice', 'outputVolume'].includes(k)) applyOutput();
    if (k === 'pushToTalk') applyMic();
    if (['inputDevice', 'noiseSuppression', 'echoCancellation', 'autoGain'].includes(k)) refreshMic();
  });
  addEventListener('beforeunload', () => { if (C) updateDoc(C.ref, { status: 'ended' }).catch(() => {}); });
}

async function refreshMic() {
  if (!C) return;
  try {
    const m = await getMic();
    const old = C.mic;
    C.mic = m;
    await C.tx[0].sender.replaceTrack(m.track);
    applyMic();
    old.raw.getTracks().forEach(t => t.stop()); old.ctx.close().catch(() => {});
  } catch (e) { toast(`Mikrofon wechseln fehlgeschlagen: ${e.message}`, 'error'); }
}

// ---------- Peer-Verbindung ----------
function newCall({ id, ref, role, peer, mic, video }) {
  const c = {
    id, ref, role, peer, mic, video,
    pc: null, dc: null, tx: [], cam: null, screen: null, screenQ: null,
    remote: {}, remoteState: { mic: true, deaf: false, cam: false, screen: false },
    status: role === 'caller' ? 'ringing' : 'connecting',
    startedAt: null, unsubs: [], timers: [], candQueue: [], remoteCandQueue: [], docReady: role === 'callee',
    peerVol: userVolPct(peer) / 100, streamVol: 1, stats: {},
    audioEl: Object.assign(document.createElement('audio'), { autoplay: true }),
    screenAudioEl: Object.assign(document.createElement('audio'), { autoplay: true }),
  };
  document.body.append(c.audioEl, c.screenAudioEl);
  return c;
}

function createPC() {
  const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
  pc.onicecandidate = e => { if (e.candidate) pushCandidate(e.candidate.toJSON()); };
  pc.ontrack = e => onRemoteTrack(e, pc);
  pc.onconnectionstatechange = () => onConnState(pc.connectionState);
  return pc;
}

function pushCandidate(cand) {
  if (!C) return;
  if (!C.docReady) { C.candQueue.push(cand); return; }
  addDoc(collection(C.ref, C.role === 'caller' ? 'callerCandidates' : 'calleeCandidates'), cand).catch(e => console.warn('cand', e));
}
function flushCandidates() { const q = C.candQueue; C.candQueue = []; q.forEach(pushCandidate); }

async function addRemoteCandidate(cand) {
  if (!C) return;
  if (!C.pc.remoteDescription) { C.remoteCandQueue.push(cand); return; }
  try { await C.pc.addIceCandidate(cand); } catch (e) { console.warn('addIceCandidate', e); }
}
async function flushRemoteCandidates() { const q = C.remoteCandQueue; C.remoteCandQueue = []; for (const c of q) await addRemoteCandidate(c); }

const KINDS = ['audio', 'cam', 'screen', 'screenAudio'];
function onRemoteTrack(e, pc) {
  if (!C) return;
  const idx = pc.getTransceivers().indexOf(e.transceiver);
  const kind = KINDS[idx];
  if (!kind) return;
  const ms = new MediaStream([e.track]);
  C.remote[kind] = ms;
  if (kind === 'audio') {
    C.audioEl.srcObject = ms;
    try { const src = C.mic.ctx.createMediaStreamSource(ms); C.peerAnalyser = C.mic.ctx.createAnalyser(); C.peerAnalyser.fftSize = 512; src.connect(C.peerAnalyser); } catch {}
  }
  if (kind === 'screen' || kind === 'screenAudio') smoothReceiver(e.receiver || e.transceiver?.receiver);
  if (kind === 'screenAudio') C.screenAudioEl.srcObject = ms;
  if (kind === 'cam') C.stageEl.querySelector('[data-tile="peer"] video').srcObject = ms;
  if (kind === 'screen') C.stageEl.querySelector('[data-tile="peer-screen"] video').srcObject = ms;
  applyOutput();
}

function setupDC(dc) {
  C.dc = dc;
  const c = C;
  dc.onopen = () => { sendState(); remoteHello(rcCtx(c)); };
  dc.onclose = () => { if (c.dc === dc) remoteGone(c.peer); };
  dc.onmessage = e => {
    try {
      const m = JSON.parse(e.data);
      if (m.t === 'rc' || m.t === 'ri' || m.t === 'pg') { if (C === c && c.dc === dc) remoteMsg(rcCtx(c), m); return; }
      if (m.t === 'state' && C) {
        const before = C.remoteState;
        C.remoteState = m;
        if (m.screen && !before.screen) { snd.streamStart(); toast(`${peerName()} streamt jetzt ${m.q ? `in ${m.q}` : ''}`, 'info'); }
        if (!m.screen && before.screen) snd.streamStop();
        renderStage(); renderVoicePanel();
      }
    } catch {}
  };
}

// Verbindung zur Fernsteuerung (remote.js)
const rcCtx = c => c.rc ||= {
  uid: c.peer,
  alive: () => C === c,
  send: o => { if (c.dc?.readyState !== 'open') return false; try { c.dc.send(JSON.stringify(o)); return true; } catch { return false; } },
  full: () => c.dc?.bufferedAmount > 8192,
  share: () => (C === c && c.screen ? c.screenSrc : null),
  unshare: () => { if (C === c && c.screen) stopScreen(); },
  tile: () => { const t = C === c ? c.stageEl?.querySelector('[data-tile="peer-screen"]') : null; return t && !t.hidden ? t : null; },
  open: () => { if (C === c && c.streamHidden) { c.streamHidden = false; applyOutput(); renderStage(); } },
  grow: t => { if (!t.classList.contains('focused')) focusTile(c.stageEl, t); },
};
on('remote', () => renderStage());

function sendState() {
  if (C?.dc?.readyState !== 'open') return;
  C.dc.send(JSON.stringify({
    t: 'state', mic: micShouldBeOn(), deaf: callState.deaf, cam: !!C.cam, screen: !!C.screen,
    q: C.screen ? `${C.screenQ.label} · ${C.screenQ.fps} FPS` : null, still: C.screen ? !!C.screenStill : false,
    slim: C.screen ? C.screenSlim || 'ok' : null,
  }));
}

function onConnState(s) {
  if (!C) return;
  if (s === 'connected') {
    if (!C.startedAt) { C.startedAt = Date.now(); snd.join(); }
    C.status = 'connected';
    applyEncodings();
  }
  if (s === 'disconnected') C.status = 'reconnecting';
  if (s === 'failed') {
    toast('Verbindung fehlgeschlagen. Bei manchen Netzwerken braucht man einen TURN-Server (README → „Anrufe verbinden nicht“).', 'error', 9000);
    hangup();
    return;
  }
  renderStage(); renderVoicePanel(); emit('call');
}

export async function setEncoding(sender, br, fps, pref, scale = 1, prio = 'high') {
  if (!sender?.track) return;
  try {
    await tune(sender, p => {
      const e = p.encodings[0];
      e.maxBitrate = br;
      // Unsere eigene Aufnahme hält die FPS schon ein. Mit Grenze wirft WebRTC jedes Bild weg, das kurz nach dem vorigen ankommt –
      // bei voller Grafikkarte kommen sie in Schüben, da fehlte bis zu jedes vierte
      e.maxFramerate = sender.track?.nyxStats ? undefined : fps;
      e.scaleResolutionDownBy = scale;
      e.priority = prio;      // Stream bekommt Vorrang vor der Kamera (wie bei Discord)
      e.networkPriority = prio;
    });
  } catch (e) { console.warn('setParameters', e); }
  if (pref) {
    try { await tune(sender, p => { p.degradationPreference = pref; }); } catch {}
  }
}
// Bildschirm-Streams bevorzugt in H.264: Das kodiert die Grafikkarte (NVIDIA NVENC, Intel Quick Sync, AMD AMF)
// statt der CPU – gemessen: gleiche Qualität, deutlich weniger CPU-Last, mehr FPS bei 1440p/4K.
export function preferH264(tx) {
  try {
    if (!tx?.setCodecPreferences) return;
    const canSend = (RTCRtpSender.getCapabilities('video')?.codecs || []).some(c => c.mimeType === 'video/H264');
    const recv = RTCRtpReceiver.getCapabilities('video')?.codecs || [];
    const h264 = recv.filter(c => c.mimeType === 'video/H264' && /packetization-mode=1/.test(c.sdpFmtpLine || ''));
    if (!canSend || !h264.length) return;
    tx.setCodecPreferences([...h264, ...recv.filter(c => !h264.includes(c))]);
  } catch (e) { console.warn('codec prefs', e); }
}

// WebRTC startet normalerweise mit ~0,3 Mbit/s und regelt nur langsam hoch – ein 2K-Stream wäre
// dann die ersten 10–20 Sekunden matschig. Diese Codec-Hinweise lassen ihn sofort mit hoher Bitrate starten.
// Untergrenze: Steht das Bild eine Weile still (Menü, Ladebildschirm), soll die Leitung danach nicht bei fast 0 neu anfangen müssen
const START_KBPS = 12000, MIN_KBPS = 3500, MAX_KBPS = 60000;
// Reparatur-Pakete (FlexFEC) gibt es nur für „Play Game by Stream“: Beim Zuschauen reicht der Puffer, um Verlorenes nochmal zu schicken
function noRepair(sec) {
  const pt = /^a=rtpmap:(\d+) flexfec-03\//m.exec(sec)?.[1];
  if (!pt) return sec;
  const ids = [...sec.matchAll(/^a=ssrc-group:FEC-FR \d+ (\d+)/gm)].map(m => m[1]);
  return sec.split('\r\n').filter(l => !new RegExp(`^a=(rtpmap|fmtp|rtcp-fb):${pt} `).test(l) && !l.startsWith('a=ssrc-group:FEC-FR ') && !ids.some(id => l.startsWith(`a=ssrc:${id} `)))
    .map(l => (l.startsWith('m=video') ? l.split(' ').filter((x, i) => i < 3 || x !== pt).join(' ') : l)).join('\r\n');
}
export function boostSdp(desc, instant = false) {
  if (!desc?.sdp) return desc;
  const k = instant ? PLAY_KBPS : { start: START_KBPS, min: MIN_KBPS, max: MAX_KBPS };
  const extra = `x-google-start-bitrate=${k.start};x-google-min-bitrate=${k.min};x-google-max-bitrate=${k.max}`;
  const sdp = desc.sdp.split(/\r\n(?=m=)/).map(sec => {
    if (!sec.startsWith('m=video')) return sec;
    // „Bild sofort zeigen“ (playout-delay) nur für „Play Game by Stream“. Normale Streams behalten ihren Puffer gegen Ruckler.
    if (!instant) sec = noRepair(sec.replace(/\r\na=extmap:[^\r\n]*\/playout-delay(?=\r\n|$)/g, ''));
    const pts = [...sec.matchAll(/^a=rtpmap:(\d+) (VP8|VP9|H264|AV1)\//gm)].map(m => m[1]);
    for (const pt of pts) {
      const fmtp = new RegExp(`^a=fmtp:${pt} (.*)$`, 'm');
      if (fmtp.test(sec)) sec = sec.replace(fmtp, (line, p) => p.includes('x-google-start-bitrate') ? line : `a=fmtp:${pt} ${p};${extra}`);
      else sec = sec.replace(new RegExp(`^(a=rtpmap:${pt} .*)$`, 'm'), `$1\r\na=fmtp:${pt} ${extra}`);
    }
    return sec;
  }).join('\r\n');
  return { type: desc.type, sdp };
}

// ---------- Stabiler Stream ----------
// Kommt beim Zuschauer Paketverlust an, ist der Upload voll: Dann die Bitrate etwas unter das stellen, was die Leitung
// wirklich schafft. So pumpt der Stream nicht ständig zwischen scharf und matschig/ruckelig, und es bleibt Upload
// zum Zocken übrig. Läuft es wieder sauber, geht es Schritt für Schritt zurück nach oben. Die Auflösung bleibt immer.
export const newBwGuard = q => ({ q, cap: q.br, bad: 0, good: 0, last: 0, bytes: null, t: 0, sent: null, lost: null });
export const setMaxBitrate = (sender, br) => tune(sender, p => { p.encodings[0].maxBitrate = br; }).catch(() => {});
// Sanfte Upload-Anpassung: Nur wenn die Leitung WIRKLICH voll ist (2 Sekunden am Stück deutlicher Paketverlust),
// etwas unter das gehen, was gerade durchkommt – so bleibt Upload fürs Spiel. Kurze WLAN-Aussetzer zählen nicht.
// Nie unter die Hälfte der gewählten Qualität, und nach 3 ruhigen Sekunden sofort wieder hoch (kein Abwärts-Rutschen).
export async function guardScreenBitrate(sender, q, g) {
  if (!sender?.track || !g || !q) return;
  if (g.q !== q) Object.assign(g, newBwGuard(q));
  let out, rin;
  (await sender.getStats()).forEach(r => {
    if (r.type === 'outbound-rtp' && r.kind === 'video') out = r;
    if (r.type === 'remote-inbound-rtp' && r.kind === 'video') rin = r;
  });
  if (!out) return;
  const now = Date.now();
  let rate = 0;
  if (g.bytes != null && out.timestamp > g.t) rate = (out.bytesSent - g.bytes) * 8 / ((out.timestamp - g.t) / 1000);
  g.bytes = out.bytesSent; g.t = out.timestamp;
  let loss = 0;
  if (rin && g.lost != null && out.packetsSent > g.sent) loss = Math.max(0, rin.packetsLost - g.lost) / (out.packetsSent - g.sent);
  if (rin) { g.lost = rin.packetsLost; g.sent = out.packetsSent; }
  const busy = rate > g.cap * 0.6 || out.qualityLimitationReason === 'bandwidth';
  const floor = Math.max(3_500_000, q.br * 0.5);
  if (loss > 0.05 && busy && rate > 0) {
    g.good = 0;
    if (++g.bad >= 2 && now - g.last > 3000) {
      g.bad = 0;
      const target = Math.round(Math.max(floor, Math.min(q.br, rate * 0.9)));
      if (target < g.cap * 0.95) { g.cap = target; g.last = now; await setMaxBitrate(sender, target); }
    }
  } else {
    g.bad = 0;
    if (g.cap < q.br && loss < 0.03 && ++g.good >= 3 && now - g.last > 3000) {
      g.good = 0; g.last = now; g.cap = Math.min(q.br, Math.round(g.cap * 1.25)); await setMaxBitrate(sender, g.cap);
    }
  }
}
export const guardNote = (g, q) => g && q && g.cap < q.br * 0.95 ? ` · an Upload angepasst (${Math.round(g.cap / 1e6)} Mbit/s)` : '';
// Zuschauer: kleiner Puffer (~0,12 s) fängt kurze Internet-Schwankungen ab, statt dass das Bild hakt
// Zuschauen: 0,3 s Puffer (Discord-Streams laufen ähnlich verzögert). In der Zeit kommen verlorene Pakete
// nochmal an, BEVOR das Bild sie braucht – sonst stockt das Bild bei jedem kleinen Aussetzer der Leitung.
const STREAM_BUFFER_MS = 300;
export function smoothReceiver(rcv) {
  try { if (!rcv) return; if ('jitterBufferTarget' in rcv) rcv.jitterBufferTarget = STREAM_BUFFER_MS; else if ('playoutDelayHint' in rcv) rcv.playoutDelayHint = STREAM_BUFFER_MS / 1000; } catch {}
}
// ---- Stream-Protokoll (liegt nur auf diesem PC: %APPDATA%\Nyx\stream-log.txt) ----
// Zeigt bei Rucklern, WO es hakt: Leitung (Verlust/Nachsenden), PC des Streamers oder der eigene PC (Anzeige).
const logBuf = []; let logT = 0;
function logLine(s) {
  state.streamAt = Date.now(); // jede Sekunde, solange ein Stream läuft: Dateien nehmen dann Rücksicht (files.js)
  logBuf.push(s);
  if (Date.now() - logT > 2000 && desktop?.streamlog) { logT = Date.now(); desktop.streamlog.write(logBuf.splice(0).join('\n')); }
}
const hhmmss = () => new Date().toTimeString().slice(0, 8);
// Wie gleichmäßig kommen die Bilder wirklich auf den Bildschirm? (größte Lücke zwischen zwei angezeigten Bildern)
function watchRender(video, st) {
  if (!video?.requestVideoFrameCallback || st.vid === video) return;
  st.vid = video; st.vr = { n: 0, gap: 0, last: 0 };
  const cb = now => { if (st.vid !== video) return; const r = st.vr; if (r.last) r.gap = Math.max(r.gap, now - r.last); r.last = now; r.n++; video.requestVideoFrameCallback(cb); };
  video.requestVideoFrameCallback(cb);
}
export function streamLogRecv(st, tag, rep, pcRep, video, extra = '') {
  let i; rep.forEach(r => { if (r.type === 'inbound-rtp' && r.kind === 'video') i = r; });
  if (!i) return;
  watchRender(video, st);
  let cp; pcRep?.forEach(r => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') cp = r; });
  const lc = cp && pcRep.get(cp.localCandidateId), rc = cp && pcRep.get(cp.remoteCandidateId);
  if (!st.started) { st.started = true; logLine(`--- ${new Date().toLocaleString('de-DE')} · Zuschauen (${tag})`); }
  const p = st.prev; st.prev = i;
  if (!p) return;
  const dt = (i.timestamp - p.timestamp) / 1000; if (dt <= 0) return;
  const d = k => (i[k] || 0) - (p[k] || 0);
  const r = st.vr || { n: 0, gap: 0 }, fr = d('framesDecoded');
  st.dec = Math.round(fr / dt);
  logLine([hhmmss(), tag, `${i.frameWidth || 0}x${i.frameHeight || 0}`, `${(d('bytesReceived') * 8 / dt / 1e6).toFixed(1)}M`,
    `empf=${Math.round(d('framesReceived') / dt)} dek=${Math.round(fr / dt)} angez=${Math.round(r.n / dt)} lücke=${Math.round(r.gap)}ms weg=${d('framesDropped')}`,
    `stock=${d('freezeCount')}x/${Math.round(d('totalFreezesDuration') * 1000)}ms`,
    `verl=${d('packetsLost')}/${d('packetsReceived')} nack=${d('nackCount')} pli=${d('pliCount')} key=${d('keyFramesDecoded')}`,
    `jit=${Math.round((i.jitter || 0) * 1000)}ms puffer=${d('jitterBufferEmittedCount') ? Math.round(d('jitterBufferDelay') / d('jitterBufferEmittedCount') * 1000) : '-'}ms`,
    `dekMs=${fr ? (d('totalDecodeTime') / fr * 1000).toFixed(1) : '-'} ${codecName(rep, i)}`,
    cp ? `rtt=${Math.round((cp.currentRoundTripTime || 0) * 1000)}ms ${lc?.candidateType || '?'}-${rc?.candidateType || '?'}/${lc?.protocol || '?'}` : '',
    document.hidden ? 'versteckt' : document.hasFocus() ? 'fokus' : 'hintergrund', extra].join(' '));
  const fps = Math.round(r.n / dt);
  r.n = 0; r.gap = 0;
  return fps; // wirklich angezeigte Bilder pro Sekunde
}
export function streamLogSend(st, tag, rep, track, extra = '') {
  let o, ri; rep.forEach(r => { if (r.type === 'outbound-rtp' && r.kind === 'video') o = r; if (r.type === 'remote-inbound-rtp' && r.kind === 'video') ri = r; });
  if (!o) return;
  const ns = track?.nyxStats ? { ...track.nyxStats } : null;
  if (!st.started) { st.started = true; logLine(`--- ${new Date().toLocaleString('de-DE')} · Streamen (${tag})`); }
  const p = st.prev, pn = st.ns; st.prev = o; st.ns = ns;
  if (!p) return;
  const dt = (o.timestamp - p.timestamp) / 1000; if (dt <= 0) return;
  const d = k => (o[k] || 0) - (p[k] || 0), fe = d('framesEncoded');
  st.game = ns?.game && pn ? Math.round((ns.game - pn.game) / dt) : 0; // so viele Bilder malt das Spiel selbst pro Sekunde
  logLine([hhmmss(), tag + '-senden', `${o.frameWidth || 0}x${o.frameHeight || 0}`, `${(d('bytesSent') * 8 / dt / 1e6).toFixed(1)}M ziel=${((o.targetBitrate || 0) / 1e6).toFixed(1)}M ${codecName(rep, o)}`,
    `kodiert=${Math.round(fe / dt)} qp=${fe ? Math.round(d('qpSum') / fe) : '-'} encMs=${fe ? (d('totalEncodeTime') / fe * 1000).toFixed(1) : '-'} lim=${o.qualityLimitationReason}`,
    ns && pn ? `${ns.game ? `spiel=${st.game} ` : ''}aufnahme=${Math.round((ns.in - pn.in) / dt)} neu=${Math.round((ns.neu - pn.neu) / dt)} weg=${ns.drop - pn.drop} umweg=${Math.round(((ns.hop || 0) - (pn.hop || 0)) / Math.max(1, ns.in - pn.in))}ms` : '',
    ri ? `verlust=${Math.round((ri.fractionLost || 0) * 100)}% rtt=${Math.round((ri.roundTripTime || 0) * 1000)}ms` : '', extra].join(' '));
  return Math.round(fe / dt); // gesendete Bilder pro Sekunde
}
// Was bremst den Streamer gerade? Wird den Zuschauern mitgeschickt (nur wenn es sich ändert).
export function senderLimit(st, rep, track, fps) {
  let o; rep.forEach(r => { if (r.type === 'outbound-rtp' && r.kind === 'video') o = r; });
  let lim = o?.qualityLimitationReason === 'cpu' ? 'cpu' : o?.qualityLimitationReason === 'bandwidth' ? 'leitung' : 'ok';
  const ns = track?.nyxStats, now = performance.now();
  if (ns && st.lin != null && !screenIsStill(track)) {
    const dt = (now - st.lt) / 1000, rate = (ns.in - st.lin) / dt, drop = ns.drop - st.ldrop;
    if (lim === 'ok' && rate < fps * 0.6) lim = 'aufnahme';
    if (lim === 'ok' && drop > rate * dt * 0.05) lim = 'encoder';
  }
  if (ns) { st.lin = ns.in; st.ldrop = ns.drop; st.lt = now; }
  if (lim === st.cand) st.n++; else { st.cand = lim; st.n = 1; }
  if (st.n >= 3 || !st.cur) st.cur = st.n >= 3 ? lim : 'ok';
  return st.cur;
}
export const slimNote = s => ({ cpu: ' · ⚠ PC des Streamers am Limit', leitung: ' · ⚠ Upload des Streamers am Limit', aufnahme: ' · ⚠ Aufnahme beim Streamer hakt', encoder: ' · ⚠ Encoder beim Streamer hakt' })[s] || '';

// Sender: Bewegt sich gerade wirklich nichts? (GPU-Aufnahme weiß das genau, sonst an den FPS erkennen)
export function screenIsStill(track, outFps) {
  const st = track?.nyxStats;
  if (st) return performance.now() - st.lastFull > 1500;
  return outFps != null ? outFps <= 2 : false;
}

function applyEncodings() {
  if (!C) return;
  if (C.cam) setEncoding(C.tx[1].sender, 2_500_000, 30, 'balanced', 1, 'low');
  if (C.screen) setEncoding(C.tx[2].sender, C.bwGuard?.cap || C.screenQ.br, C.screenQ.fps, 'maintain-resolution', C.screenScale).then(sharpen);
  setEncoding(C.tx[0].sender, 128_000, undefined);
}

// Bestes Bildformat für diesen Zuschauer (codec.js)
const sharpen = () => (C?.screen ? pickCodec(C.tx[2].sender, C.peer, C.screenQ.h) : null);
on('codec', sharpen);

// ---------- Anrufen ----------
export async function startCall(peerUid, withVideo = false, rejoinId = null) {
  if (C) { if (C.peer === peerUid) return; return toast('Du bist schon in einem Anruf.', 'warn'); }
  // Läuft mit dieser Person noch ein Anruf, den man gerade verlassen hat? → wieder beitreten
  const rj = rejoinFor(peerUid);
  if (rj) { rejoinId = rj.id; clearRejoinable(rj); }
  const peer = state.friends.get(peerUid);
  if (!peer) return;
  if (inVoice()) await leaveVoice();
  let mic;
  try { mic = await getMic(); }
  catch (e) { return toast(`Kein Zugriff aufs Mikrofon: ${e.message}`, 'error', 6000); }

  const ref = doc(collection(db, 'calls'));
  C = newCall({ id: ref.id, ref, role: 'caller', peer: peerUid, mic, video: withVideo });
  buildStage();
  const pc = C.pc = createPC();
  C.tx = [
    pc.addTransceiver(mic.track, { direction: 'sendrecv' }),
    pc.addTransceiver('video', { direction: 'sendrecv' }),
    pc.addTransceiver('video', { direction: 'sendrecv' }),
    pc.addTransceiver('audio', { direction: 'sendrecv' }),
  ];
  preferH264(C.tx[2]);
  setupDC(pc.createDataChannel('ctrl'));
  applyMic();
  attachStage(); renderVoicePanel(); emit('call');

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await setDoc(ref, {
      caller: state.user.uid, callee: peerUid,
      callerName: state.me.displayName, callerUsername: state.me.username,
      video: withVideo, status: 'ringing',
      ...(rejoinId ? { rejoin: rejoinId } : {}),
      offer: { type: offer.type, sdp: offer.sdp },
      createdAt: serverTimestamp(),
    });
  } catch (e) {
    console.error(e);
    toast(`Anruf konnte nicht gestartet werden: ${e.message}`, 'error', 6000);
    finish('error');
    return;
  }
  if (!C || C.ref !== ref) return;
  C.docReady = true; flushCandidates();
  snd.startRingback();

  C.unsubs.push(onSnapshot(ref, s => onCallDoc(s.data())));
  C.unsubs.push(onSnapshot(collection(ref, 'calleeCandidates'), s => s.docChanges().forEach(ch => ch.type === 'added' && addRemoteCandidate(ch.doc.data()))));
  C.timers.push(setTimeout(() => {
    if (C?.ref === ref && C.status === 'ringing') {
      updateDoc(ref, { status: 'missed' }).catch(() => {});
      toast(`${peer.displayName} geht nicht ran.`, 'info');
      finish('missed');
    }
  }, 45000));
  if (withVideo) toggleCam(true);
}

async function onCallDoc(d) {
  if (!C || !d) return;
  if (C.role === 'caller' && d.answer && !C.pc.currentRemoteDescription) {
    snd.stopRingback();
    C.status = 'connecting';
    try { await C.pc.setRemoteDescription(boostSdp(d.answer)); await flushRemoteCandidates(); }
    catch (e) { console.error(e); toast('Verbindung fehlgeschlagen.', 'error'); hangup(); return; }
    renderStage(); renderVoicePanel();
  }
  if (d.status === 'declined') { toast(`${peerName()} hat abgelehnt.`, 'info'); finish('declined'); }
  else if (d.status === 'busy') { toast(`${peerName()} ist gerade in einem anderen Anruf.`, 'info'); finish('busy'); }
  else if (d.status === 'ended' || d.status === 'missed') finish('ended');
  else if (d.status === 'left' && d.leftBy !== state.user.uid && !C.alone) peerLeft();
  else if (d.status === 'moved' && d.moveTo) {
    // Der andere hat Leute dazugeholt → wir wechseln beide ohne neues Anrufen in den Gruppenanruf
    const gid = d.moveTo;
    finish('moved');
    import('./groups.js').then(m => m.joinGroupCall(gid, { ring: false }));
  }
}

// 1:1-Anruf → Gruppenanruf (wird von groups.js aufgerufen)
export async function moveCallToGroup(gid) {
  const c = C;
  if (!c) return;
  try { await updateDoc(c.ref, { status: 'moved', moveTo: gid, endedAt: serverTimestamp() }); } catch (e) { console.warn('move', e); }
  if (C === c) finish('moved');
}

// ---------- Verlassen & wieder beitreten (wie bei Discord) ----------
// Legt jemand auf, während der andere noch drin ist, bleibt der Anruf 1 Minute offen.
const REJOIN_MS = 60000;
let rejoinable = null; // { id, ref, peer, until } – Anruf, den ICH verlassen habe

function peerLeft() {
  const c = C;
  c.alone = true; c.status = 'waiting'; c.aloneUntil = Date.now() + REJOIN_MS;
  try { c.pc?.close(); } catch {}
  c.remoteState = { mic: true, deaf: false, cam: false, screen: false };
  snd.leave();
  toast(`${peerName()} hat den Anruf verlassen – kann aber noch 1 Minute lang zurückkommen.`, 'info', 5000);
  c.timers.push(setTimeout(() => {
    if (C !== c || !c.alone) return;
    updateDoc(c.ref, { status: 'ended', endedAt: serverTimestamp() }).catch(() => {});
    finish('ended');
  }, REJOIN_MS));
  renderStage(); renderVoicePanel(); emit('call');
}

export function rejoinFor(uid) {
  return rejoinable && rejoinable.peer === uid && Date.now() < rejoinable.until ? rejoinable : null;
}
function setRejoinable(old) {
  clearRejoinable();
  const r = { id: old.id, ref: old.ref, peer: old.peer, until: Date.now() + REJOIN_MS };
  r.unsub = onSnapshot(old.ref, s => { const d = s.data(); if (!d || d.status !== 'left') clearRejoinable(r); }, () => clearRejoinable(r));
  r.timer = setTimeout(() => clearRejoinable(r), REJOIN_MS);
  rejoinable = r;
  emit('incoming'); emit('call');
}
function clearRejoinable(r = rejoinable) {
  if (!r || rejoinable !== r) return;
  rejoinable = null;
  try { r.unsub?.(); } catch {}
  clearTimeout(r.timer);
  emit('incoming'); emit('call');
}
export function rejoinCall(uid) {
  const r = rejoinFor(uid);
  if (r) startCall(r.peer, false);
}
// Die andere Person kommt zurück → alten (leeren) Anruf schließen und den neuen direkt annehmen
async function rejoinAccept(id, d) {
  const old = C;
  updateDoc(old.ref, { status: 'ended', endedAt: serverTimestamp() }).catch(() => {});
  finish('rejoined');
  await acceptCall(id, d, false);
  snd.join();
}

// ---------- Eingehende Anrufe ----------
export function startCallListener() {
  const q = query(collection(db, 'calls'), where('callee', '==', state.user.uid), where('status', '==', 'ringing'));
  incomingUnsub = onSnapshot(q, snap => {
    snap.docChanges().forEach(ch => {
      const d = ch.doc.data({ serverTimestamps: 'estimate' });
      if (ch.type === 'added') {
        const age = Date.now() - (toMs(d.createdAt) || Date.now());
        if (age > 50000) return;
        if (C?.alone && d.caller === C.peer && d.rejoin === C.id) { rejoinAccept(ch.doc.id, d); return; }
        if (C) { updateDoc(ch.doc.ref, { status: 'busy' }).catch(() => {}); return; }
        showIncoming(ch.doc.id, d);
      }
      if (ch.type === 'removed') hideIncoming(ch.doc.id, true);
    });
  }, err => console.warn('calls', err));
}
export function stopCallListener() {
  incomingUnsub?.(); incomingUnsub = null;
  [...incomingUI.keys()].forEach(id => hideIncoming(id));
}

function showIncoming(id, d) {
  const f = state.friends.get(d.caller) || { uid: d.caller, displayName: d.callerName };
  incomingUI.set(id, { box: null, d, f });
  openIncomingPopup(id);
  if (state.myPresence !== 'dnd') snd.startRingtone();
  desktop?.win.flash(true);
  if (settings.desktopNotifs && (document.hidden || !document.hasFocus()) && Notification.permission === 'granted') {
    const n = new Notification(`${f.displayName} ruft an`, { body: 'Klicke, um Nyx zu öffnen', icon: 'assets/icon.png', silent: true, requireInteraction: true });
    n.onclick = () => { desktop?.win.show(); window.focus(); openIncomingPopup(id); };
  }
  emit('incoming');
}

// Das große Anruf-Fenster (kann mit X geschlossen werden – der Anruf bleibt offen)
function openIncomingPopup(id) {
  const ui = incomingUI.get(id);
  if (!ui || ui.box) return;
  const { d, f } = ui;
  const box = el(`<div class="incoming-call">
    <div class="ic-card">
      <button class="ic-close" data-i="dismiss" title="Fenster schließen – du kannst oben im Chat noch annehmen">${icon('x')}</button>
      <div class="ic-av">${avatarHTML(f, 96)}<span class="call-ring r1"></span><span class="call-ring r2"></span><span class="call-ring r3"></span></div>
      <h3>${esc(f.displayName)}</h3>
      <p class="muted">${d.video ? 'Videoanruf' : 'Sprachanruf'} · ruft dich an…</p>
      <div class="ic-btns">
        <button class="call-btn decline" data-i="decline" title="Ablehnen">${icon('phone')}</button>
        <button class="call-btn accept" data-i="accept" title="Annehmen">${icon('phone')}</button>
        <button class="call-btn accept video" data-i="video" title="Mit Video annehmen">${icon('video')}</button>
      </div>
    </div></div>`);
  ui.box = box;
  document.body.appendChild(box);
  requestAnimationFrame(() => box.classList.add('show'));
  box.addEventListener('click', e => {
    const a = e.target.closest('[data-i]')?.dataset.i;
    if (a) handleIncoming(id, a);
    else if (e.target === box) handleIncoming(id, 'dismiss'); // Klick daneben = auch schließen
  });
}

function closePopup(ui) {
  if (!ui?.box) return;
  const b = ui.box; ui.box = null;
  b.classList.remove('show');
  setTimeout(() => b.remove(), 300);
}

// Annehmen / Ablehnen / nur Fenster schließen – auch von der Leiste im Chat aus
export function handleIncoming(id, action) {
  const ui = incomingUI.get(id);
  if (!ui) return;
  if (action === 'dismiss') {
    closePopup(ui);
    ui.dismissed = true;
    if ([...incomingUI.values()].every(x => x.dismissed)) snd.stopRingtone();
    emit('incoming');
    toast(`Du kannst den Anruf von ${ui.f.displayName} oben im Chat noch annehmen.`, 'info', 4000);
  }
  if (action === 'decline') { updateDoc(doc(db, 'calls', id), { status: 'declined' }).catch(() => {}); hideIncoming(id); }
  if (action === 'accept' || action === 'video') acceptCall(id, ui.d, action === 'video');
}

// Klingelt gerade ein Anruf von dieser Person? → { id, video }
export function incomingFrom(uid) {
  for (const [id, ui] of incomingUI) if (ui.d.caller === uid) return { id, video: !!ui.d.video };
  return null;
}

function hideIncoming(id, remote = false) {
  const ui = incomingUI.get(id);
  if (!ui) return;
  incomingUI.delete(id);
  closePopup(ui);
  if (![...incomingUI.values()].some(x => !x.dismissed)) snd.stopRingtone();
  if (remote && C?.id !== id) toast(`Verpasster Anruf von ${ui.f.displayName}`, 'info', 6000);
  emit('incoming');
}

async function acceptCall(id, d, withVideo) {
  hideIncoming(id);
  if (C) return;
  if (inVoice()) await leaveVoice();
  let mic;
  try { mic = await getMic(); }
  catch (e) {
    toast(`Kein Zugriff aufs Mikrofon: ${e.message}`, 'error', 6000);
    updateDoc(doc(db, 'calls', id), { status: 'declined' }).catch(() => {});
    return;
  }
  const ref = doc(db, 'calls', id);
  C = newCall({ id, ref, role: 'callee', peer: d.caller, mic, video: withVideo });
  buildStage();
  const pc = C.pc = createPC();
  pc.ondatachannel = e => setupDC(e.channel);
  try {
    await pc.setRemoteDescription(boostSdp(d.offer));
    C.tx = pc.getTransceivers();
    C.tx.forEach(t => { t.direction = 'sendrecv'; });
    preferH264(C.tx[2]);
    await C.tx[0].sender.replaceTrack(mic.track);
    applyMic();
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await updateDoc(ref, { answer: { type: answer.type, sdp: answer.sdp }, status: 'accepted', acceptedAt: serverTimestamp() });
  } catch (e) {
    console.error(e);
    toast(`Annehmen fehlgeschlagen: ${e.message}`, 'error');
    finish('error');
    return;
  }
  C.unsubs.push(onSnapshot(ref, s => onCallDoc(s.data())));
  C.unsubs.push(onSnapshot(collection(ref, 'callerCandidates'), s => s.docChanges().forEach(ch => ch.type === 'added' && addRemoteCandidate(ch.doc.data()))));
  emit('openChat', d.caller);
  attachStage(); renderVoicePanel(); emit('call');
  if (withVideo) toggleCam(true);
}

// ---------- Auflegen ----------
export async function hangup() {
  if (!C) return;
  const c = C;
  // Der andere ist noch drin → Anruf bleibt für ihn offen, ich kann 1 Minute lang zurück
  if (c.startedAt && !c.alone && (c.status === 'connected' || c.status === 'reconnecting')) {
    try { await updateDoc(c.ref, { status: 'left', leftBy: state.user.uid, leftAt: serverTimestamp() }); } catch {}
    finish('left');
    setRejoinable(c);
    return;
  }
  const status = c.role === 'caller' && !c.startedAt && c.status === 'ringing' ? 'missed' : 'ended';
  try { await updateDoc(c.ref, { status, endedAt: serverTimestamp() }); } catch {}
  finish(status);
}
export async function hangupIfAny() { if (C) await hangup(); }

function finish(reason) {
  const c = C;
  if (!c) return;
  C = null;
  c.unsubs.forEach(u => { try { u(); } catch {} });
  c.timers.forEach(t => { clearTimeout(t); clearInterval(t); });
  snd.stopRingback();
  remoteGone(c.peer);
  try { c.pc?.close(); } catch {}
  c.mic?.raw.getTracks().forEach(t => t.stop());
  c.mic?.ctx.close().catch(() => {});
  c.cam?.getTracks().forEach(t => t.stop());
  c.screen?.getTracks().forEach(t => t.stop());
  c.audioEl.remove(); c.screenAudioEl.remove();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  c.stageEl?.remove();
  if (c.startedAt && !['rejoined', 'moved'].includes(reason)) snd.leave();
  if ((c.role === 'caller' || c.alone) && !['error', 'left', 'rejoined', 'moved'].includes(reason)) {
    sendCallLog(c.peer, { missed: !c.startedAt, duration: c.startedAt ? Date.now() - c.startedAt : 0 });
  }
  renderVoicePanel(); emit('call');
}

// ---------- Kamera ----------
export async function toggleCam(force) {
  if (!C) return;
  const on = force ?? !C.cam;
  try {
    if (on && !C.cam) {
      const video = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
      if (settings.videoDevice !== 'default') video.deviceId = { exact: settings.videoDevice };
      const s = await navigator.mediaDevices.getUserMedia({ video });
      if (!C) { s.getTracks().forEach(t => t.stop()); return; }
      C.cam = s;
      await C.tx[1].sender.replaceTrack(s.getVideoTracks()[0]);
      C.stageEl.querySelector('[data-tile="me"] video').srcObject = s;
      setEncoding(C.tx[1].sender, 2_500_000, 30, 'balanced', 1, 'low');
    } else if (!on && C.cam) {
      await C.tx[1].sender.replaceTrack(null);
      C.cam.getTracks().forEach(t => t.stop());
      C.cam = null;
    }
  } catch (e) { toast(`Kamera: ${e.message}`, 'error'); }
  sendState(); renderStage(); renderVoicePanel();
}

// ---------- Bildschirm teilen ----------
export function openStreamDialog() {
  if (!C) return;
  if (C.screen) { stopScreen(); return; }
  if (playOwner()) return toast('Beende zuerst „Play Game by Stream“.', 'warn');
  openStreamPicker((stream, q, src) => startScreen(stream, q, src));
}

// Auswahl: Bildschirm/Fenster + Qualität. Wird von Anrufen und Sprachkanälen benutzt.
export function openStreamPicker(onPicked) {
  let res = qualityOf().key, fps = qualityOf().fps, audio = settings.streamAudio;
  let sources = [], selected = null, tab = 'screen';

  const { el: m, close } = openModal(`
    <div class="modal-head"><h3>${icon('screen')} Bildschirm übertragen</h3><button class="icon-btn sm" data-close>${icon('x')}</button></div>
    <div class="modal-body">
      ${desktop ? `
        <div class="seg small" id="src-tabs"><button data-t="screen" class="active">Bildschirme</button><button data-t="window">Anwendungen</button></div>
        <div class="src-grid" id="src-grid"><div class="src-loading"><div class="loader-ring sm"></div>Suche Bildschirme…</div></div>`
      : `<p class="muted small">Im nächsten Schritt wählst du, was du teilst: einen <b>Tab</b>, ein <b>Fenster</b> oder einen <b>ganzen Bildschirm</b>.</p>`}
      <div class="q-row"><span class="q-label">Auflösung</span><div class="q-opts" id="q-res">${RESOLUTIONS.map(r => `<button data-r="${r.key}" class="${r.key === res ? 'active' : ''}">${r.label}${r.sub ? `<small>${r.sub}</small>` : ''}</button>`).join('')}</div></div>
      <div class="q-row"><span class="q-label">Bildrate</span><div class="q-opts" id="q-fps">${FPS.map(f => `<button data-f="${f}" class="${f === fps ? 'active' : ''}">${f} FPS${f === 120 ? '<small>nur 1080p</small>' : ''}</button>`).join('')}</div></div>
      <label class="toggle-row"><span><b>Ton übertragen</b><small class="muted">Spiel-/PC-Sound mitsenden (nur bei ganzem Bildschirm)</small></span>
        <input type="checkbox" class="switch" id="q-audio" ${audio ? 'checked' : ''}></label>
      <p class="q-info muted small" id="q-info"></p>
    </div>
    <div class="modal-foot"><button class="btn ghost" data-close>Abbrechen</button><button class="btn primary shine" id="go-live">${icon('live')} Live gehen</button></div>`,
    { cls: 'stream-modal' });

  const info = m.querySelector('#q-info');
  const updInfo = () => {
    const q = qualityOf(res, fps);
    const hz = selected?.type === 'screen' ? selected.hz : 0;
    info.textContent = `${q.label}${q.sub ? ' (' + q.sub + ')' : ''} · ${fps} FPS · bis ${(q.br / 1e6).toFixed(0)} Mbit/s. Dafür brauchst du ca. ${uploadNeed(q)} Mbit/s Upload.${hz && fps > hz + 1 ? ` Achtung: Dieser Bildschirm hat nur ${hz} Hz – mehr als ${hz} FPS gehen damit nicht.` : ''}${fps > 60 ? ' Wie viele FPS wirklich ankommen, hängt von deinem PC ab – die echten FPS siehst du oben rechts im Stream.' : ''}`;
  };
  updInfo();
  const syncQ = () => { m.querySelectorAll('[data-r]').forEach(x => x.classList.toggle('active', x.dataset.r === res)); m.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('active', Number(x.dataset.f) === fps)); setSetting('streamRes', res); setSetting('streamFps', fps); updInfo(); };
  // 120 FPS nur mit 1080p: 120 gewählt -> 1080p, 1440p gewählt -> 60 FPS
  m.querySelector('#q-res').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (!b) return; res = b.dataset.r; if (!fpsAllowed(res, fps)) fps = 60; syncQ(); });
  m.querySelector('#q-fps').addEventListener('click', e => { const b = e.target.closest('[data-f]'); if (!b) return; fps = Number(b.dataset.f); if (!fpsAllowed(res, fps)) res = '1080'; syncQ(); });
  m.querySelector('#q-audio').addEventListener('change', e => { audio = e.target.checked; setSetting('streamAudio', audio); });

  if (desktop) {
    const grid = m.querySelector('#src-grid');
    const renderSrc = () => {
      const list = sources.filter(s => s.type === tab);
      grid.innerHTML = list.map(s => `<button class="src ${selected?.id === s.id ? 'active' : ''}" data-s="${esc(s.id)}">
        <div class="src-thumb">${s.thumb ? `<img src="${s.thumb}" alt="">` : icon(s.type === 'screen' ? 'monitor' : 'image')}</div>
        <div class="src-name">${s.icon ? `<img class="src-ic" src="${s.icon}" alt="">` : ''}<span>${esc(s.name)}</span></div>
        ${s.type === 'screen' ? `<div class="src-meta">${s.primary ? '<b class="pill">Hauptbildschirm</b>' : ''}${s.width ? `${s.width}×${s.height}` : ''}${s.hz ? ` · ${s.hz} Hz` : ''}</div>` : ''}
      </button>`).join('') || `<p class="muted pad">Keine ${tab === 'screen' ? 'Bildschirme' : 'Fenster'} gefunden.</p>`;
      updInfo();
    };
    desktop.screen.sources().then(list => {
      sources = list;
      selected = list.find(s => s.primary) || list.find(s => s.type === 'screen') || list[0] || null;
      renderSrc();
    }).catch(e => { grid.innerHTML = `<p class="bad pad">Konnte Bildschirme nicht laden: ${esc(e.message)}</p>`; });
    grid.addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (!b) return; selected = sources.find(s => s.id === b.dataset.s); renderSrc(); });
    grid.addEventListener('dblclick', e => { if (e.target.closest('[data-s]')) m.querySelector('#go-live').click(); });
    m.querySelector('#src-tabs').addEventListener('click', e => {
      const b = e.target.closest('[data-t]'); if (!b) return;
      tab = b.dataset.t; m.querySelectorAll('#src-tabs button').forEach(x => x.classList.toggle('active', x === b));
      if (selected?.type !== tab) selected = sources.find(s => s.type === tab && s.primary) || sources.find(s => s.type === tab) || null;
      renderSrc();
    });
  }

  m.querySelector('#go-live').addEventListener('click', () => {
    if (desktop && !selected) return toast('Wähle zuerst einen Bildschirm oder ein Fenster.', 'warn');
    const q = qualityOf(res, fps);
    // Wichtig: Capture direkt im Klick starten (Browser verlangen eine Nutzer-Aktion)
    const src = desktop ? selected : null;
    const p = desktop ? captureDesktop(src, q, audio) : captureBrowser(q, audio);
    close();
    p.then(stream => stream && onPicked(stream, q, src)).catch(e => {
      if (e?.name !== 'NotAllowedError' && e?.name !== 'AbortError') toast(`Bildschirm teilen fehlgeschlagen: ${e.message}`, 'error', 6000);
    });
  });
}

async function captureDesktop(src, q, audio) {
  // Ganze Bildschirme in nativer Auflösung aufnehmen (max. 4K) und erst im Encoder verkleinern:
  // Das Verkleinern beim Aufnehmen kostet viel CPU (gemessen 4K→1440p: 30 statt 44 FPS).
  const native = src.type === 'screen' && src.width && src.height;
  const capW = native ? Math.min(src.width, 3840) : q.w;
  const capH = native ? Math.min(src.height, 2160) : q.h;
  const mandatory = { chromeMediaSource: 'desktop', chromeMediaSourceId: src.id, maxFrameRate: q.fps, maxWidth: capW, maxHeight: capH };
  const wantAudio = audio && src.type === 'screen';
  // Am besten: ganzer Bildschirm über die Grafikkarte (60–144 FPS statt ~30)
  if (src.type === 'screen' && src.pt && desktop?.gpucap && window.MediaStreamTrackGenerator) {
    try {
      const vt = await gpuScreenTrack(src, q);
      if (vt) {
        const ms = new MediaStream([vt]);
        if (wantAudio) {
          const at = desktop.sysaudio ? await systemAudioTrack().catch(() => null) : null;
          if (at) ms.addTrack(at); else toast('PC-Sound konnte nicht aufgenommen werden – Stream läuft ohne Ton.', 'warn');
        }
        return ms;
      }
    } catch (e) { console.warn('GPU-Aufnahme', e); }
  }
  // Bevorzugt: PC-Ton OHNE Nyx selbst – sonst hört dein Freund seine eigene Stimme im Stream (Echo)
  if (wantAudio && desktop?.sysaudio && window.MediaStreamTrackGenerator) {
    try {
      const vs = await navigator.mediaDevices.getUserMedia({ video: { mandatory }, audio: false });
      const at = await systemAudioTrack();
      if (at) { vs.addTrack(at); return vs; }
      vs.getTracks().forEach(t => t.stop());
    } catch (e) { console.warn('PC-Ton ohne Nyx', e); }
  }
  try {
    return await navigator.mediaDevices.getUserMedia({ video: { mandatory }, audio: wantAudio ? { mandatory: { chromeMediaSource: 'desktop' } } : false });
  } catch (e) {
    console.warn('desktop capture', e);
    if (wantAudio) {
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: { mandatory }, audio: false });
        toast('PC-Sound konnte nicht aufgenommen werden – Stream läuft ohne Ton.', 'warn');
        return s;
      } catch {}
    }
    await desktop.screen.select({ id: src.id, audio: wantAudio });
    return navigator.mediaDevices.getDisplayMedia({ video: { width: { ideal: q.w }, height: { ideal: q.h }, frameRate: { ideal: q.fps, max: q.fps } }, audio: wantAudio });
  }
}

// Bildschirm über die Grafikkarte: NyxCapture.exe liefert fertige NV12-Bilder in Zielgröße,
// daraus wird eine Videospur für WebRTC. Gibt null zurück, wenn das nicht geht (dann alter Weg).
export async function gpuScreenTrack(src, q) {
  const r = await desktop.gpucap.start(src.game ? { game: true, fps: q.fps } : { x: src.pt.x, y: src.pt.y, h: q.key === 'source' ? 0 : q.h, fps: q.fps, cursor: true });
  if (!r?.url) { console.warn('GPU-Aufnahme nicht möglich:', r?.error); return null; }
  const ac = new AbortController();
  let res;
  try { res = await fetch(r.url, { signal: ac.signal, cache: 'no-store' }); } catch (e) { desktop.gpucap.stop(); throw e; }
  const reader = res.body.getReader();
  const gen = new MediaStreamTrackGenerator({ kind: 'video' });
  const writer = gen.writable.getWriter();
  let stopped = false, pending = 0;
  const hdr = new Uint8Array(16), dv = new DataView(hdr.buffer);
  let hn = 0, frame = null, fn = 0, need = 0, w = 0, h = 0;
  const cs = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
  const st = gen.nyxStats = { in: 0, neu: 0, out: 0, drop: 0, game: 0, lastFull: performance.now() }; // in = alle Bilder, neu = davon keine Wiederholung, game = vom Spiel gemalt
  const push = vf => {
    st.in++;
    if (stopped || pending > 2) { st.drop++; vf.close(); return; }
    st.out++;   // Encoder hängt hinterher → Bild auslassen statt stauen
    pending++;
    writer.write(vf).then(() => pending--, () => pending--);
  };
  // Zeitstempel = wann das Bild AUFGENOMMEN wurde, nicht wann es hier ankam. Ist der PC voll ausgelastet, kommen Bilder in Schüben an:
  // Mit der Ankunftszeit läuft das Bild beim Zuschauer ungleichmäßig.
  let capAt = null, cap = 0, shift = Infinity, stamp = 0, full = false;
  const emit = type => {
    const t = dv.getUint32(0, true);
    cap += capAt == null ? 0 : (t - capAt) | 0; capAt = t;      // Uhr der Aufnahme (µs), läuft alle 71 Minuten über
    shift = Math.min(shift, performance.now() * 1000 - cap);    // kürzester Weg von der Aufnahme bis hierher
    const timestamp = stamp = Math.round(Math.max(stamp + 1000, cap + shift));
    st.hop = (st.hop || 0) + performance.now() - (cap + shift) / 1000; // Umweg gegenüber dem schnellsten Bild (ms, fürs Protokoll)
    if (type === 1 && !full) return;                            // 1 = nichts Neues, letztes Bild nochmal
    if (type !== 1) { full = true; st.lastFull = performance.now(); }
    // Auch Wiederholungen frisch aus den Daten bauen: Eine Kopie vom letzten VideoFrame nimmt dessen Zeit mit, das bringt WebRTC aus dem Takt
    push(new VideoFrame(frame, { format: 'NV12', codedWidth: w, codedHeight: h, timestamp, colorSpace: cs }));
  };
  (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || stopped) break;
        let off = 0; const n = value.length;
        while (off < n) {
          if (!need) {
            const take = Math.min(16 - hn, n - off);
            hdr.set(value.subarray(off, off + take), hn); hn += take; off += take;
            if (hn < 16) break;
            hn = 0;
            const type = hdr[4]; w = dv.getInt32(8, true); h = dv.getInt32(12, true);
            st.game += dv.getUint16(5, true); // nur beim Spielen gezählt, sonst 0
            if (type === 1) { emit(1); continue; }
            if (type === 0) st.neu++;
            need = w * h * 3 / 2;
            if (!frame || frame.length !== need) frame = new Uint8Array(need);
            fn = 0;
          } else {
            const take = Math.min(need - fn, n - off);
            frame.set(value.subarray(off, off + take), fn); fn += take; off += take;
            if (fn === need) { need = 0; emit(0); }
          }
        }
      }
    } catch {}
    if (!stopped) { stopped = true; desktop.gpucap.stop(); try { await writer.close(); } catch {} }
  })();
  const stop0 = gen.stop.bind(gen);
  gen.stop = () => {
    if (stopped) return stop0();
    stopped = true; ac.abort(); desktop.gpucap.stop();
    stop0();
  };
  return gen;
}

// Macht aus den Daten von NyxAudio.exe (48 kHz, Stereo, 16 Bit) eine Audiospur für WebRTC
export async function systemAudioTrack(o) {
  if (!(await desktop.sysaudio.start(o))) return null;
  const gen = new MediaStreamTrackGenerator({ kind: 'audio' });
  const writer = gen.writable.getWriter();
  let ts = 0, stopped = false;
  const off = desktop.sysaudio.onData(u8 => {
    const frames = u8.byteLength / 4;
    if (!frames || stopped) return;
    try { writer.write(new AudioData({ format: 's16', sampleRate: 48000, numberOfFrames: frames, numberOfChannels: 2, timestamp: ts, data: u8 })).catch(() => {}); } catch {}
    ts += Math.round(frames * 1e6 / 48000);
  });
  const stop0 = gen.stop.bind(gen);
  gen.stop = () => { if (stopped) return; stopped = true; off(); desktop.sysaudio.stop(); writer.close().catch(() => {}); stop0(); };
  return gen;
}

function captureBrowser(q, audio) {
  return navigator.mediaDevices.getDisplayMedia({
    video: { width: { ideal: q.w }, height: { ideal: q.h }, frameRate: { ideal: q.fps, max: q.fps }, displaySurface: 'monitor' },
    audio: audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, suppressLocalAudioPlayback: false } : false,
    selfBrowserSurface: 'exclude', surfaceSwitching: 'include', systemAudio: 'include', monitorTypeSurfaces: 'include',
  });
}

async function startScreen(stream, q, src = null) {
  if (!C) { stream.getTracks().forEach(t => t.stop()); return; }
  if (C.screen) C.screen.getTracks().forEach(t => t.stop());
  const vt = stream.getVideoTracks()[0];
  vt.contentHint = q.fps >= 60 ? 'motion' : 'detail';
  vt.onended = () => stopScreen();
  // Auf Zielauflösung herunterskalieren (Seitenverhältnis bleibt, nie hochskalieren)
  const st = vt.getSettings();
  const scale = st.width && st.height ? Math.max(1, st.width / q.w, st.height / q.h) : 1;
  C.screen = stream; C.screenQ = q; C.screenSrc = src; C.screenScale = scale; C.bwGuard = newBwGuard(q); C.screenStill = false;
  await sharpen();
  await C.tx[2].sender.replaceTrack(vt);
  const at = stream.getAudioTracks()[0];
  await C.tx[3].sender.replaceTrack(at || null);
  C.stageEl.querySelector('[data-tile="my-screen"] video').srcObject = new MediaStream([vt]);
  // Immer die gewählte Auflösung halten (wie bei Discord): wird das Internet knapp, gibt es kurz weniger FPS statt eines matschigen Bildes
  await setEncoding(C.tx[2].sender, q.br, q.fps, 'maintain-resolution', scale);
  snd.streamStart();
  sendState(); renderStage(); renderVoicePanel();
}

export async function stopScreen() {
  if (!C?.screen) return;
  const s = C.screen;
  C.screen = null;
  s.getTracks().forEach(t => t.stop());
  try { await C.tx[2].sender.replaceTrack(null); await C.tx[3].sender.replaceTrack(null); } catch {}
  snd.streamStop();
  sendState(); renderStage(); renderVoicePanel();
}

// ---------- Anruf-Bühne (UI) ----------
const peerName = () => state.friends.get(C?.peer)?.displayName || 'Dein Freund';

function buildStage() {
  const peer = state.friends.get(C.peer) || { uid: C.peer, displayName: '?' };
  C.stageEl = el(`<div class="call-stage">
    <div class="stage-top"><span class="cs-status"></span><span class="cs-timer"></span><div class="mh-spacer"></div>
      <button class="icon-btn sm side-chat-btn" data-c="side-chat" title="Chat neben dem Stream ein/aus">${icon('message')}<span>Chat</span></button>
      <button class="icon-btn sm" data-c="fs" title="Vollbild">${icon('maximize')}</button></div>
    <div class="stage-main">
      <div class="tile screen-tile" data-tile="peer-screen" hidden>
        <video autoplay playsinline></video>
        <div class="tile-badge live">${icon('live')} LIVE</div><div class="stream-stats"></div>
        <div class="tile-name">${icon('screen')}<span>${esc(peer.displayName)}s Bildschirm</span></div>
        <div class="tile-tools"><label class="vol" title="Stream-Lautstärke">${icon('volume')}<input type="range" min="0" max="100" value="100" data-c="svol"></label>
          ${controlBtn()}
          <button class="icon-btn sm" data-c="tile-fs" title="Vollbild">${icon('maximize')}</button>
          <button class="icon-btn sm" data-c="close-stream" title="Stream schließen">${icon('x')}</button></div>
      </div>
      <div class="tile screen-tile mine" data-tile="my-screen" hidden>
        <video autoplay playsinline muted></video>
        <div class="tile-badge live">${icon('live')} LIVE</div><div class="stream-stats"></div>
        <div class="tile-name">${icon('screen')}<span>Dein Stream</span></div>
        <div class="tile-tools">${controlBtn(true)}<button class="icon-btn sm" data-c="tile-fs" title="Vollbild">${icon('maximize')}</button></div>
      </div>
      <div class="tile user-tile" data-tile="peer">
        <video autoplay playsinline></video>
        <button class="watch-btn" data-c="watch-stream" hidden>${icon('live')} Stream ansehen</button>
        <div class="tile-av">${avatarHTML(peer, 84)}</div>
        <div class="tile-name"><span>${esc(peer.displayName)}</span><i class="mic-off">${icon('micOff')}</i></div>
        <div class="tile-tools"><label class="vol" title="Lautstärke">${icon('volume')}<input type="range" min="0" max="100" value="${Math.round(C.peerVol * 100)}" data-c="pvol"></label></div>
      </div>
      <div class="tile user-tile" data-tile="me">
        <video autoplay playsinline muted class="mirror"></video>
        <div class="tile-av">${avatarHTML(state.me, 84)}</div>
        <div class="tile-name"><span>${esc(state.me.displayName)}</span><i class="mic-off">${icon('micOff')}</i></div>
      </div>
    </div>
    <div class="stage-controls">
      <button class="ctrl" data-c="mic"></button>
      <button class="ctrl" data-c="deaf"></button>
      <button class="ctrl" data-c="cam"></button>
      <button class="ctrl" data-c="screen"></button>
      ${playBtn('data-c')}
      <button class="ctrl add" data-c="add-people" title="Freunde in den Anruf holen">${icon('userPlus')}</button>
      <button class="ctrl hang" data-c="hangup" title="Auflegen">${icon('phone')}</button>
    </div>
  </div>`);

  C.stageEl.addEventListener('click', e => {
    const c = e.target.closest('[data-c]')?.dataset.c;
    if (c === 'mic') toggleMute();
    if (c === 'deaf') toggleDeaf();
    if (c === 'cam') toggleCam();
    if (c === 'screen') openStreamDialog();
    if (c === 'play' && C) openPlay([rcCtx(C)]);
    if (c === 'hangup') hangup();
    if (c === 'add-people' && C) { const peer = C.peer; import('./groups.js').then(m => m.addPeopleFromDM(peer)); }
    if (c === 'side-chat') toggleSideChat();
    if (c === 'fs') callFullscreen(C.stageEl);
    if (c === 'tile-fs') tileFs(e.target.closest('.tile'));
    const rc = C && e.target.closest('[data-rc]')?.dataset.rc;
    if (rc === 'view') toggleControl(rcCtx(C));
    if (rc === 'give') giveControl([rcCtx(C)]);
    if (rc === 'end') endControl();
    if (c === 'close-stream' || c === 'watch-stream') {
      C.streamHidden = c === 'close-stream';
      if (C.streamHidden && document.fullscreenElement?.dataset?.tile === 'peer-screen') document.exitFullscreen().catch(() => {});
      applyOutput(); renderStage();
    }
  });
  C.stageEl.addEventListener('contextmenu', e => {
    const t = e.target.closest('[data-tile="peer"], [data-tile="peer-screen"]');
    if (!t || !C) return;
    const peer = state.friends.get(C.peer) || { displayName: '?' };
    volumeMenu(e, { uid: C.peer, name: peer.displayName, onChange: pct => {
      if (!C) return;
      C.peerVol = pct / 100;
      const r = C.stageEl.querySelector('[data-c="pvol"]'); if (r) r.value = pct;
      applyOutput();
    } });
  });
  C.stageEl.addEventListener('click', e => {
    const t = e.target.closest('.screen-tile');
    if (!t || e.target.closest('button, input, label, .tile-tools')) return;
    focusTile(C.stageEl, t);
  });
  C.stageEl.addEventListener('dblclick', e => { const t = e.target.closest('.screen-tile'); if (t) tileFs(t); });
  C.stageEl.addEventListener('input', e => {
    if (e.target.dataset.c === 'pvol') { C.peerVol = e.target.value / 100; setUserVolPct(C.peer, Number(e.target.value)); }
    if (e.target.dataset.c === 'svol') C.streamVol = e.target.value / 100;
    applyOutput();
  });

  // Sprech-Anzeige + Statistik
  C.timers.push(setInterval(() => {
    if (!C) return;
    const me = level(C.mic.analyser) > 0.035 && micShouldBeOn();
    const pe = level(C.peerAnalyser) > 0.03 && C.remoteState.mic !== false;
    C.stageEl.querySelector('[data-tile="me"]').classList.toggle('speaking', me);
    C.stageEl.querySelector('[data-tile="peer"]').classList.toggle('speaking', pe);
    $('#voice-panel')?.classList.toggle('speaking', me || pe);
  }, 120));
  C.timers.push(setInterval(updateStats, 1000));
}

// Klick auf einen Bildschirm: groß nach vorne, die anderen klein darunter. Nochmal klicken = zurück.
export function focusTile(stage, t) {
  const main = t.parentElement;
  const on = !t.classList.contains('focused') && !t.hidden;
  main.querySelectorAll('.tile.focused').forEach(x => x.classList.remove('focused'));
  if (on) t.classList.add('focused');
  main.classList.toggle('focus-mode', on);
}

// Vollbild für einen Bildschirm: im Chat groß nach vorne + Vollbild mit Chat daneben
function tileFs(t) {
  if (!t || !C) return;
  if (!document.fullscreenElement && t.closest('.chat-col') && t.classList.contains('screen-tile') && !t.classList.contains('focused')) focusTile(C.stageEl, t);
  callFullscreen(C.stageEl, t);
}

async function updateStats() {
  if (C?.alone) { renderStage(); renderVoicePanel(); return; } // Countdown beim Warten
  if (!C?.pc) return;
  const tStage = C.stageEl.querySelector('.cs-timer');
  if (C.startedAt) tStage.textContent = fmtDuration(Date.now() - C.startedAt);
  try {
    const all = await C.pc.getStats();
    all.forEach(r => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && r.currentRoundTripTime != null) C.stats.rtt = Math.round(r.currentRoundTripTime * 1000); });
    const fmt = (r, prevKey, bytesKey) => {
      const prev = C.stats[prevKey];
      const kbps = prev ? ((r[bytesKey] - prev.b) * 8) / ((r.timestamp - prev.t) / 1000) / 1000 : 0;
      C.stats[prevKey] = { b: r[bytesKey], t: r.timestamp };
      return { w: r.frameWidth, h: r.frameHeight, fps: Math.round(r.framesPerSecond || 0), mbps: (kbps / 1000).toFixed(1), lim: r.qualityLimitationReason };
    };
    // z. B. "H.264 · GPU" – zeigt, ob die Grafikkarte kodiert/dekodiert
    const codecInfo = (rep, r, hw) => {
      const mime = rep.get(r.codecId)?.mimeType?.split('/')[1];
      if (!mime) return '';
      return ` · ${mime === 'H264' ? 'H.264' : mime}${hw ? ' GPU' : ''}`;
    };
    if (C.remoteState.screen) {
      const rep = await C.tx[2].receiver.getStats();
      rep.forEach(r => {
        if (r.type === 'inbound-rtp' && r.kind === 'video') {
          const s = fmt(r, 'inS', 'bytesReceived');
          C.stageEl.querySelector('[data-tile="peer-screen"] .stream-stats').textContent = s.w ? `${s.w}×${s.h} · ${fpsTxt(s.fps, s.mbps, C.remoteState.still)}${codecInfo(rep, r, r.powerEfficientDecoder)}${slimNote(C.remoteState.slim)}` : 'Warte auf Bild…';
        }
      });
      streamLogRecv(C.recvLog ||= {}, '1:1', rep, all, C.stageEl.querySelector('[data-tile="peer-screen"] video'), `sender=${C.remoteState.slim || '?'}${C.remoteState.still ? ' still' : ''}`);
      av1RecvCheck(C.recvLog, rep, rcCtx(C));
    } else C.recvLog = null;
    if (C.screen) {
      await guardScreenBitrate(C.tx[2].sender, C.screenQ, C.bwGuard).catch(() => {});
      const rep = await C.tx[2].sender.getStats();
      rep.forEach(r => {
        if (r.type === 'outbound-rtp' && r.kind === 'video') {
          const s = fmt(r, 'outS', 'bytesSent');
          const lim = { cpu: ' · ⚠ CPU am Limit', bandwidth: ' · ⚠ Internet am Limit' }[s.lim] || '';
          const still = screenIsStill(C.screen.getVideoTracks()[0], s.fps);
          if (still !== C.screenStill) { C.screenStill = still; sendState(); }
          C.stageEl.querySelector('[data-tile="my-screen"] .stream-stats').textContent = s.w ? `${s.w}×${s.h} · ${fpsTxt(s.fps, s.mbps, still)}${codecInfo(rep, r, r.powerEfficientEncoder)}${lim}${guardNote(C.bwGuard, C.screenQ)}` : 'Startet…';
        }
      });
      const trk = C.screen.getVideoTracks()[0];
      const sl = senderLimit(C.slimSt ||= {}, rep, trk, C.screenQ.fps);
      if (sl !== C.screenSlim) { C.screenSlim = sl; sendState(); }
      streamLogSend(C.sendLog ||= {}, '1:1', rep, trk);
      av1SendCheck(C.sendLog, rep);
    } else { C.sendLog = null; C.slimSt = null; C.screenSlim = null; }
    const ping = $('#voice-panel .vp-ping');
    if (ping && C.stats.rtt != null) { ping.textContent = `${C.stats.rtt} ms`; ping.className = `vp-ping ${C.stats.rtt < 80 ? 'good' : C.stats.rtt < 180 ? 'mid' : 'bad'}`; }
  } catch {}
}

function statusText() {
  if (!C) return '';
  return {
    ringing: `Klingelt bei ${peerName()}…`, connecting: 'Verbinde…',
    connected: 'Verbunden', reconnecting: 'Verbindung wird wiederhergestellt…',
    waiting: `${peerName()} hat verlassen – wartet noch ${Math.max(0, Math.ceil(((C.aloneUntil || 0) - Date.now()) / 1000))} s…`,
  }[C.status] || '';
}

function renderStage() {
  if (!C?.stageEl) return;
  const s = C.stageEl;
  const fo = s.querySelector('.tile.focused'); // Fokus aufheben, wenn der Stream weg ist
  if (fo?.hidden) focusTile(s, fo);
  const rs = C.remoteState;
  s.dataset.status = C.status;
  s.classList.toggle('no-stats', !settings.showStats);
  s.querySelector('.cs-status').innerHTML = `<i class="dot ${C.status}"></i>${statusText()}`;
  const me = s.querySelector('[data-tile="me"]');
  me.classList.toggle('cam-on', !!C.cam);
  me.classList.toggle('muted', !micShouldBeOn());
  const pe = s.querySelector('[data-tile="peer"]');
  pe.classList.toggle('cam-on', !!rs.cam);
  pe.classList.toggle('muted', rs.mic === false);
  pe.classList.toggle('waiting', C.status === 'ringing' || C.status === 'waiting');
  if (!rs.screen && C.streamHidden) { C.streamHidden = false; applyOutput(); } // neuer Stream startet wieder offen
  const showPeer = !!rs.screen && !C.streamHidden;
  s.querySelector('[data-tile="peer-screen"]').hidden = !showPeer;
  pe.querySelector('.watch-btn').hidden = !(rs.screen && C.streamHidden);
  s.querySelector('[data-tile="my-screen"]').hidden = !C.screen;
  remoteCheck();
  decorateRemote(s.querySelector('[data-tile="peer-screen"]'), C.peer);
  decorateRemote(s.querySelector('[data-tile="my-screen"]'), null, true);
  s.querySelector('.stage-main').classList.toggle('has-screen', !!(showPeer || C.screen));
  const ctrl = (c, ic, on, title) => { const b = s.querySelector(`[data-c="${c}"]`); b.innerHTML = icon(ic); b.classList.toggle('off', !on); b.title = title; };
  ctrl('mic', callState.muted ? 'micOff' : 'mic', !callState.muted, callState.muted ? 'Stummschaltung aufheben' : 'Stummschalten');
  ctrl('deaf', callState.deaf ? 'headphonesOff' : 'headphones', !callState.deaf, callState.deaf ? 'Ton an' : 'Taub schalten');
  ctrl('cam', C.cam ? 'video' : 'videoOff', !!C.cam, C.cam ? 'Kamera aus' : 'Kamera an');
  const sb = s.querySelector('[data-c="screen"]');
  sb.innerHTML = icon('screen'); sb.classList.toggle('live', !!C.screen); sb.classList.remove('off');
  sb.title = C.screen ? 'Stream beenden' : 'Bildschirm teilen';
}

export function attachStage() {
  if (!C?.stageEl) return;
  const slot = document.getElementById('call-slot');
  if (slot && state.activeChat === C.peer) {
    if (C.stageEl.parentElement !== slot) slot.appendChild(C.stageEl);
    C.stageEl.querySelectorAll('video').forEach(v => v.srcObject && v.play().catch(() => {}));
  }
  renderStage();
}
export function detachStage() {
  if (C?.stageEl?.isConnected) C.stageEl.remove();
}

export function renderVoicePanel() {
  const box = document.getElementById('voice-panel');
  if (!box) return;
  if (!C && inVoice()) { renderVoiceRoomPanel(box); return; }
  if (!C) { box.innerHTML = ''; box.className = ''; box.onclick = null; return; }
  const ok = C.status === 'connected';
  box.className = 'voice-panel';
  box.innerHTML = `
    <div class="vp-top">
      <button class="vp-info" data-v="open">
        <b class="vp-state ${ok ? 'ok' : 'wait'}">${icon(ok ? 'live' : 'phone')} ${ok ? 'Sprachverbindung' : statusText()}</b>
        <small>mit ${esc(peerName())}${C.screen ? ' · 🔴 Du streamst' : ''}</small>
      </button>
      <span class="vp-ping"></span>
      <button class="icon-btn sm hang" data-v="hangup" title="Auflegen">${icon('phone')}</button>
    </div>
    <div class="vp-btns">
      <button class="vp-btn ${C.cam ? 'on' : ''}" data-v="cam">${icon(C.cam ? 'video' : 'videoOff')}<span>Kamera</span></button>
      <button class="vp-btn ${C.screen ? 'on live' : ''}" data-v="screen">${icon('screen')}<span>${C.screen ? 'Stream aus' : 'Bildschirm'}</span></button>
    </div>`;
  box.onclick = e => {
    const v = e.target.closest('[data-v]')?.dataset.v;
    if (v === 'hangup') hangup();
    if (v === 'cam') toggleCam();
    if (v === 'screen') openStreamDialog();
    if (v === 'open' && C) emit('openChat', C.peer);
  };
}
