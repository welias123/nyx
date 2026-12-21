// Sprachnachrichten: Mikrofon-Knopf gedrückt halten → sprechen → loslassen = senden.
// Die Aufnahme (Opus, ~24 kbit/s) liegt direkt in der Nachricht – kein extra Speicher, keine neuen Firebase-Regeln.
import { settings } from './settings-store.js';
import { el, icon, toast } from './ui.js';

const MAX_SEC = 120;          // längste Sprachnachricht
const BARS = 48;              // Balken in der Wellenform
export const VOICE_TEXT = '🎤 Sprachnachricht';

const fmt = s => { s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

// ---------- Aufnehmen ----------
// form: das Composer-Formular; send(text, extra) schickt die Nachricht im jeweiligen Chat
export function attachVoiceRecorder(form, send) {
  if (!form || form.querySelector('.vm-rec-btn') || !window.MediaRecorder) return;
  const btn = el(`<button type="button" class="icon-btn vm-rec-btn" title="Gedrückt halten für eine Sprachnachricht">${icon('mic')}</button>`);
  form.querySelector('.send-btn')?.before(btn);
  if (form.querySelector('textarea')?.disabled) btn.disabled = true;

  let rec = null;   // laufende Aufnahme
  const stopAll = r => { clearInterval(r.timer); cancelAnimationFrame(r.raf); r.stream.getTracks().forEach(t => t.stop()); r.ctx.close().catch(() => {}); r.bar.remove(); form.classList.remove('recording'); };

  async function start() {
    if (rec) return;
    const audio = { echoCancellation: settings.echoCancellation, noiseSuppression: settings.noiseSuppression, autoGainControl: settings.autoGain, channelCount: 1 };
    if (settings.inputDevice && settings.inputDevice !== 'default') audio.deviceId = { exact: settings.inputDevice };
    const r = { pressed: true, chunks: [], levels: [], t0: 0 };
    rec = r;
    try { r.stream = await navigator.mediaDevices.getUserMedia({ audio }).catch(() => navigator.mediaDevices.getUserMedia({ audio: true })); }
    catch { rec = null; toast('Kein Mikrofon gefunden – prüfe die Spracheinstellungen.', 'error'); return; }
    if (rec !== r || !r.pressed) { r.stream.getTracks().forEach(t => t.stop()); if (rec === r) rec = null; hint(); return; }
    r.ctx = new AudioContext();
    const an = r.ctx.createAnalyser(); an.fftSize = 1024;
    r.ctx.createMediaStreamSource(r.stream).connect(an);
    const buf = new Float32Array(an.fftSize);
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    r.mr = new MediaRecorder(r.stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 24000 });
    r.mr.ondataavailable = e => { if (e.data.size) r.chunks.push(e.data); };
    r.bar = el(`<div class="vm-recbar"><span class="vm-dot"></span><b class="vm-rt">0:00</b><div class="vm-live"></div><small>Loslassen = senden · Esc = abbrechen</small></div>`);
    form.append(r.bar); form.classList.add('recording');
    const live = r.bar.querySelector('.vm-live'), rt = r.bar.querySelector('.vm-rt');
    r.t0 = performance.now();
    r.mr.start(250);
    // Lautstärke mitschreiben (für die Wellenform) und live anzeigen
    const tick = () => {
      an.getFloatTimeDomainData(buf);
      let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      const lv = Math.min(1, Math.sqrt(s / buf.length) * 4);
      r.levels.push(lv);
      live.style.setProperty('--lv', lv.toFixed(2));
      r.raf = requestAnimationFrame(tick);
    };
    tick();
    r.timer = setInterval(() => {
      const sec = (performance.now() - r.t0) / 1000;
      rt.textContent = fmt(sec);
      if (sec >= MAX_SEC) finish(true);
    }, 200);
  }

  function hint() { toast('Halte den Mikrofon-Knopf gedrückt, solange du sprichst.', 'info'); }

  async function finish(doSend) {
    const r = rec;
    if (!r) return;
    r.pressed = false;
    if (!r.mr) return; // Mikrofon startet noch – start() räumt dann selbst auf
    rec = null;
    const dur = (performance.now() - r.t0) / 1000;
    const done = new Promise(res => { r.mr.onstop = res; });
    try { r.mr.stop(); } catch {}
    await done;
    stopAll(r);
    if (!doSend) return;
    if (dur < 0.7) { hint(); return; }
    const blob = new Blob(r.chunks, { type: r.mr.mimeType || 'audio/webm' });
    const data = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
    if (data.length > 900000) { toast('Die Sprachnachricht ist zu lang.', 'error'); return; }
    // Wellenform auf feste Balkenzahl bringen (Werte 1–10)
    const L = r.levels, wave = [];
    for (let i = 0; i < BARS; i++) {
      const a = Math.floor(i * L.length / BARS), b = Math.max(a + 1, Math.floor((i + 1) * L.length / BARS));
      let m = 0; for (let j = a; j < b && j < L.length; j++) m = Math.max(m, L[j]);
      wave.push(Math.max(1, Math.min(10, Math.round(m * 10))));
    }
    btn.disabled = true;
    try { await send(VOICE_TEXT, { voice: { data, dur: Math.round(dur * 10) / 10, wave } }); }
    catch (e) { toast(`Senden fehlgeschlagen: ${e.message}`, 'error'); }
    finally { btn.disabled = false; }
  }

  btn.addEventListener('pointerdown', e => { if (e.button !== 0) return; e.preventDefault(); btn.setPointerCapture?.(e.pointerId); start(); });
  btn.addEventListener('pointerup', () => { if (rec) finish(true); });
  btn.addEventListener('pointercancel', () => { if (rec) finish(false); });
  btn.addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); start(); } });
  btn.addEventListener('keyup', e => { if (e.key === ' ' || e.key === 'Enter') finish(true); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && rec && form.isConnected) finish(false); });
}

// ---------- Abspielen ----------
const store = new Map();     // Nachrichten-ID → Audio-Daten (nicht ins HTML, das wäre bei jedem Neuzeichnen riesig)
let player = null, playingId = null, raf = 0;

export function voiceHTML(m) {
  store.set(m.id, m.voice.data);
  const wave = Array.isArray(m.voice.wave) && m.voice.wave.length ? m.voice.wave : Array(BARS).fill(3);
  const on = playingId === m.id;
  return `<div class="vmsg ${on && !player?.paused ? 'playing' : ''}" data-vmsg="${m.id}" style="--p:${on && player?.duration ? (player.currentTime / (m.voice.dur || player.duration)).toFixed(3) : 0}">
    <button class="vm-play" data-vplay="${m.id}" title="Abspielen">${icon('play', 'i-play')}${icon('pause', 'i-pause')}</button>
    <div class="vm-wave" data-vseek="${m.id}">${[0, 1].map(k => `<div class="vm-bars ${k ? 'top' : ''}">${wave.map(v => `<i style="--h:${Math.max(1, Math.min(10, +v || 1))}"></i>`).join('')}</div>`).join('')}</div>
    <span class="vm-time" data-dur="${m.voice.dur || 0}">${fmt(m.voice.dur || 0)}</span>
  </div>`;
}

const boxes = id => document.querySelectorAll(`[data-vmsg="${CSS.escape(id)}"]`);
function paint() {
  if (!playingId || !player) return;
  const dur = player.duration && isFinite(player.duration) ? player.duration : (+boxes(playingId)[0]?.querySelector('.vm-time')?.dataset.dur || 1);
  boxes(playingId).forEach(b => {
    b.style.setProperty('--p', Math.min(1, player.currentTime / dur).toFixed(3));
    b.classList.toggle('playing', !player.paused);
    b.querySelector('.vm-time').textContent = fmt(player.paused && player.currentTime === 0 ? dur : player.currentTime);
  });
  if (!player.paused) raf = requestAnimationFrame(paint);
}
function reset(id) { boxes(id).forEach(b => { b.classList.remove('playing'); b.style.setProperty('--p', 0); const t = b.querySelector('.vm-time'); t.textContent = fmt(+t.dataset.dur || 0); }); }

function play(id, at = null) {
  const data = store.get(id);
  if (!data) return;
  if (playingId !== id) {
    if (player) { player.pause(); reset(playingId); }
    player = new Audio(data);
    playingId = id;
    if (player.setSinkId && settings.outputDevice && settings.outputDevice !== 'default') player.setSinkId(settings.outputDevice).catch(() => {});
    player.volume = Math.min(1, (settings.outputVolume ?? 100) / 100);
    player.onended = () => { reset(id); playingId = null; };
    player.onpause = paint; player.onplay = () => { cancelAnimationFrame(raf); paint(); };
  }
  if (at != null) {
    const dur = +boxes(id)[0]?.querySelector('.vm-time')?.dataset.dur || player.duration || 0;
    if (dur) player.currentTime = at * dur;
    if (!player.paused) return paint();
  }
  if (player.paused) player.play().catch(() => {}); else player.pause();
}

document.addEventListener('click', e => {
  const b = e.target.closest('[data-vplay]');
  if (b) { e.stopPropagation(); play(b.dataset.vplay); return; }
  const w = e.target.closest('[data-vseek]');
  if (w) { e.stopPropagation(); const r = w.getBoundingClientRect(); play(w.dataset.vseek, Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))); }
});
