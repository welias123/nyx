// In welchem Format gehen Bildschirm-Streams raus?
// - AV1 sieht bei gleicher Leitung viel besser aus als H.264: gemessen bei 3,5 Mbit/s +2,9 dB, das entspricht fast doppelt so viel Upload.
//   Nur wenn die Grafikkarte es selbst kodiert (ab RTX 40, RX 7000, Intel Arc) und der Zuschauer es anzeigen kann (Nyx ab 1.7.0).
// - Über 1080p bleibt es bei H.264: Ist die Grafikkarte durch ein Spiel voll, schafft sie 1440p in AV1 nur mit ~23 FPS.
// - Beim Spielen („Play Game by Stream“) mit 120 FPS auch: AV1 anzeigen dauert auf einem schnellen Prozessor 6,4 ms, pro Bild sind aber nur 8,3 ms Zeit.
// - H.264 im Main-Profil statt Baseline: +0,9 dB, ohne Mehrkosten. Das kann jede Nyx-Version anzeigen.
// Gewechselt wird im laufenden Stream, ohne neu zu verbinden. Kommt eine Seite mit AV1 nicht hinterher, geht es zurück auf H.264.
import { emit } from './state.js';

let hardware = null;           // Promise: Kann diese Grafikkarte AV1 kodieren?
let broken = false;            // Hier schon mal nicht hinterhergekommen → bis zum Neustart von Nyx H.264
const viewers = new Set();     // wessen Nyx AV1 anzeigen kann

const av1Hardware = () => hardware ||= navigator.mediaCapabilities
  .encodingInfo({ type: 'webrtc', video: { contentType: 'video/AV1', width: 1920, height: 1080, bitrate: 6_000_000, framerate: 60 } })
  .then(r => !!(r.supported && r.powerEfficient), () => false);

export function av1Viewer(uid, can) {
  if (viewers.has(uid) === !!can) return;
  if (can) viewers.add(uid); else viewers.delete(uid);
  emit('codec', uid);
}

const main = c => c.mimeType === 'video/H264' && /packetization-mode=1/.test(c.sdpFmtpLine || '') && /profile-level-id=4d/i.test(c.sdpFmtpLine);

// Einstellungen vom Sender immer nacheinander ändern: Zwei gleichzeitig, und die eine überschreibt die andere mit alten Werten
const lanes = new WeakMap();
export function tune(sender, change) {
  const run = (lanes.get(sender) || Promise.resolve()).then(async () => {
    const p = sender.getParameters();
    if (!p.encodings?.length || change(p) === false) return;
    await sender.setParameters(p);
  });
  lanes.set(sender, run.catch(() => {}));
  return run;
}

// Vor dem Senden und immer, wenn sich etwas geändert hat. Geht das hier nicht, bleibt einfach das ausgehandelte H.264
export async function pickCodec(sender, uid, height, fps = 60) {
  if (!sender) return;
  try {
    const av1 = height <= 1080 && fps <= 60 && !broken && viewers.has(uid) && await av1Hardware();
    await tune(sender, p => {
      const e = p.encodings[0], want = (av1 && p.codecs?.find(c => c.mimeType === 'video/AV1')) || p.codecs?.find(main); // leer: noch nicht ausgehandelt
      if (!want || (e.codec?.mimeType === want.mimeType && e.codec.sdpFmtpLine === want.sdpFmtpLine)) return false;
      e.codec = want;
    });
  } catch (e) { console.warn('codec', e); }
}

const rtp = (rep, type) => { let x = null; rep.forEach(r => { if (r.type === type && r.kind === 'video') x = r; }); return x; };
export const codecName = (rep, r) => { const m = rep.get(r?.codecId)?.mimeType?.split('/')[1]; return m === 'H264' ? 'H.264' : m || ''; };

// Streamer, jede Sekunde: Schafft die Grafikkarte AV1 wirklich? Sonst staut sich das Bild
export function av1SendCheck(st, rep) {
  const o = rtp(rep, 'outbound-rtp');
  if (!o || broken || codecName(rep, o) !== 'AV1') { st.o = null; st.bad = 0; return; }
  const p = st.o; st.o = o;
  if (!p || p.codecId !== o.codecId) return;
  const n = o.framesEncoded - p.framesEncoded, ms = n > 0 ? (o.totalEncodeTime - p.totalEncodeTime) / n * 1000 : 0;
  const cpu = /libaom/i.test(o.encoderImplementation || ''); // darf nie passieren: Das würde der Prozessor kodieren
  st.bad = ms > 45 || cpu ? (st.bad || 0) + 1 : 0;
  if (st.bad < (cpu ? 1 : 3)) return;
  broken = true;
  console.warn(`AV1 zu langsam (${ms.toFixed(0)} ms${cpu ? ', Prozessor' : ''}) → H.264`);
  emit('codec');
}

// Zuschauer, jede Sekunde: Kommt der Prozessor mit dem Anzeigen von AV1 hinterher? Sonst den Streamer um H.264 bitten
export function av1RecvCheck(st, rep, ctx) {
  const i = rtp(rep, 'inbound-rtp');
  if (!i || codecName(rep, i) !== 'AV1') { st.i = null; st.slow = 0; return; }
  const p = st.i; st.i = i;
  if (!p || p.codecId !== i.codecId) return;
  const dt = (i.timestamp - p.timestamp) / 1000, busy = dt > 0 ? (i.totalDecodeTime - p.totalDecodeTime) / dt : 0;
  st.slow = busy > .75 ? (st.slow || 0) + 1 : 0;
  if (st.slow === 3) ctx.send({ t: 'rc', a: 'h264' });
}
