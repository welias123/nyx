// Alle Sounds werden live per Web-Audio synthetisiert – keine Dateien nötig.
import { settings } from './settings-store.js';

let ctx = null;
export function ac() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    applySink();
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}
// Browser erlauben Audio erst nach einer Nutzer-Aktion
['pointerdown', 'keydown'].forEach(ev => addEventListener(ev, () => ac(), { once: true, capture: true }));

export function applySink() {
  if (!ctx || typeof ctx.setSinkId !== 'function') return;
  const id = settings.outputDevice === 'default' ? '' : settings.outputDevice;
  ctx.setSinkId(id).catch(() => {});
}

const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

function bus(vol, { echo = 0.28, time = 0.19 } = {}) {
  const c = ac();
  const out = c.createGain();
  out.gain.value = vol;
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -14; comp.ratio.value = 4;
  out.connect(comp); comp.connect(c.destination);
  if (echo) {
    const d = c.createDelay(1); d.delayTime.value = time;
    const fb = c.createGain(); fb.gain.value = echo;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2800;
    out.connect(d); d.connect(lp); lp.connect(fb); fb.connect(d); lp.connect(comp);
  }
  return {
    out,
    stop() {
      const t = c.currentTime;
      out.gain.cancelScheduledValues(t);
      out.gain.setValueAtTime(out.gain.value, t);
      out.gain.linearRampToValueAtTime(0, t + 0.08);
      setTimeout(() => { try { out.disconnect(); comp.disconnect(); } catch {} }, 1800);
    }
  };
}

// Ein einzelner Ton mit Hüllkurve (+ optional Filter-Sweep / Pitch-Glide)
function tone(dest, t, o) {
  const c = ac();
  const osc = c.createOscillator();
  osc.type = o.type || 'sine';
  osc.frequency.setValueAtTime(o.f, t);
  if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t + (o.glide || o.d));
  if (o.detune) osc.detune.value = o.detune;
  const g = c.createGain();
  const v = o.v ?? 0.2, a = o.a ?? 0.005, r = o.r ?? 0.15;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(v, t + a);
  if (o.hold) g.gain.setValueAtTime(v, t + o.d);
  g.gain.exponentialRampToValueAtTime(0.0001, t + o.d + r);
  let node = osc;
  if (o.cutoff) {
    const f = c.createBiquadFilter();
    f.type = 'lowpass'; f.Q.value = o.q || 2;
    f.frequency.setValueAtTime(o.cutoff, t);
    if (o.cutoff2) f.frequency.exponentialRampToValueAtTime(o.cutoff2, t + o.d + r);
    osc.connect(f); node = f;
  }
  node.connect(g); g.connect(dest);
  osc.start(t); osc.stop(t + o.d + r + 0.05);
}

function bell(dest, t, m, v = 0.14, r = 0.9) {
  const f = mtof(m);
  tone(dest, t, { f, d: 0.02, v, r, type: 'sine' });
  tone(dest, t, { f: f * 2.756, d: 0.01, v: v * 0.35, r: r * 0.5, type: 'sine' });
  tone(dest, t, { f: f * 2, d: 0.01, v: v * 0.25, r: r * 0.7, type: 'triangle' });
}

// Rauschen (für Hi-Hats & Klicks)
let noiseBuf = null;
function noise(dest, t, { d = 0.03, v = 0.05, hp = 7000, r = 0.03 } = {}) {
  const c = ac();
  if (!noiseBuf) {
    noiseBuf = c.createBuffer(1, c.sampleRate * 0.5, c.sampleRate);
    const ch = noiseBuf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
  }
  const src = c.createBufferSource(); src.buffer = noiseBuf;
  const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = hp;
  const g = c.createGain();
  g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + d + r);
  src.connect(f); f.connect(g); g.connect(dest);
  src.start(t); src.stop(t + d + r + 0.02);
}
// Kick / 808 (Sinus mit Pitch-Drop)
function kick(dest, t, v = 0.5) { tone(dest, t, { f: 160, f2: 42, glide: 0.11, d: 0.12, v, r: 0.1 }); }
function sub(dest, t, m, d, v = 0.34) { tone(dest, t, { f: mtof(m), f2: mtof(m) * 0.97, glide: d, d, v, type: 'sine', hold: true, r: 0.12 }); }

// ---------- Klingeltöne ----------
export const RINGTONES = {
  nyx: {
    name: 'Nyx Theme', desc: 'Der Nyx-Sound: Glocken, 808 & Hi-Hats', len: 2.4,
    play(d, t) {
      const s = 0.15;
      // Flächen-Akkorde (Am → F)
      [[57, 60, 64, 71], [53, 57, 60, 67]].forEach((ch, k) => ch.forEach(m => [-8, 8].forEach(dt =>
        tone(d, t + k * 8 * s, { f: mtof(m), d: 8 * s - 0.1, type: 'sawtooth', v: 0.018, a: 0.25, hold: true, cutoff: 1400, cutoff2: 600, r: 0.25, detune: dt }))));
      // Melodie
      const mel = [81, null, 79, 76, null, 79, 83, null, 81, null, 76, 74, 76, null, 72, null];
      mel.forEach((m, i) => { if (!m) return; bell(d, t + i * s, m, 0.12, 0.55); tone(d, t + i * s, { f: mtof(m), d: s * 0.6, type: 'square', v: 0.025, cutoff: 3000, cutoff2: 900, r: 0.08 }); });
      // 808 + Kick + Hi-Hats
      kick(d, t); kick(d, t + 6 * s, 0.35); kick(d, t + 8 * s); kick(d, t + 11 * s, 0.3);
      sub(d, t, 33, 5 * s); sub(d, t + 8 * s, 29, 6 * s);
      for (let i = 0; i < 16; i++) noise(d, t + i * s, { v: i % 4 === 2 ? 0.07 : 0.035 });
      [13.33, 13.66].forEach(i => noise(d, t + i * s, { v: 0.03 }));
    }
  },
  trap: {
    name: 'Night Trap', desc: 'Dunkle Trap-Glocken mit rollenden Hi-Hats', len: 2.4,
    play(d, t) {
      const s = 0.15;
      const mel = [73, null, 76, null, 80, 78, null, 76, 73, null, 76, null, 81, 80, 78, null];
      mel.forEach((m, i) => m && bell(d, t + i * s, m, 0.13, 0.7));
      kick(d, t, 0.55); kick(d, t + 7 * s, 0.4); kick(d, t + 10 * s, 0.45);
      sub(d, t, 37, 6 * s, 0.38); sub(d, t + 10 * s, 33, 5 * s, 0.38);
      noise(d, t + 4 * s, { d: 0.08, v: 0.12, hp: 1800, r: 0.12 }); noise(d, t + 12 * s, { d: 0.08, v: 0.12, hp: 1800, r: 0.12 });
      for (let i = 0; i < 16; i++) {
        if (i === 6 || i === 14) { for (let k = 0; k < 3; k++) noise(d, t + (i + k / 3) * s, { v: 0.04 }); }
        else noise(d, t + i * s, { v: i % 2 ? 0.03 : 0.05 });
      }
    }
  },
  neon: {
    name: 'Neon Drive', desc: 'Synthwave-Arpeggio mit Bass', len: 2.7,
    play(d, t) {
      const s = 0.13;
      const seq = [57, 60, 64, 69, 72, 76, 72, 69, 53, 57, 60, 65, 69, 72, 69, 65];
      seq.forEach((m, i) => [-10, 10].forEach(dt =>
        tone(d, t + i * s, { f: mtof(m), d: s * 0.85, type: 'sawtooth', v: 0.06, cutoff: 3200, cutoff2: 700, r: 0.12, detune: dt })));
      tone(d, t, { f: mtof(33), d: s * 7.6, type: 'triangle', v: 0.32, hold: true, r: 0.08 });
      tone(d, t + 8 * s, { f: mtof(29), d: s * 7.6, type: 'triangle', v: 0.32, hold: true, r: 0.08 });
    }
  },
  pulse: {
    name: 'Hyperpulse', desc: 'Pumpender Bass & helle Glocken', len: 2.5,
    play(d, t) {
      const s = 0.145;
      for (let i = 0; i < 16; i++) tone(d, t + i * s, { f: mtof(i % 8 === 6 ? 43 : 40), d: 0.05, type: 'square', v: 0.13, cutoff: 900, cutoff2: 120, r: 0.06 });
      const lead = { 0: 76, 2: 79, 4: 83, 7: 88, 8: 86, 10: 83, 12: 79, 14: 81 };
      Object.entries(lead).forEach(([i, m]) => bell(d, t + i * s, m, 0.12, 0.5));
    }
  },
  retro: {
    name: '8-Bit Hero', desc: 'Chiptune wie im Arcade', len: 2.2,
    play(d, t) {
      const s = 0.105;
      const mel = [72, 76, 79, 84, 79, 76, 72, null, 74, 77, 81, 86, 84, 81, 79, null];
      mel.forEach((m, i) => m && tone(d, t + i * s, { f: mtof(m), d: s * 0.8, type: 'square', v: 0.07, r: 0.03 }));
      [48, 48, 53, 55].forEach((m, i) => tone(d, t + i * s * 4, { f: mtof(m), d: s * 3.5, type: 'triangle', v: 0.2, hold: true, r: 0.04 }));
    }
  },
  crystal: {
    name: 'Crystal', desc: 'Schimmernde Glocken', len: 2.4,
    play(d, t) {
      const s = 0.19;
      [88, 83, 79, 76, 79, 83, 91, 88].forEach((m, i) => bell(d, t + i * s, m, 0.13, 1.1));
    }
  },
  void: {
    name: 'Void', desc: 'Dunkler Sci-Fi-Sweep', len: 3.0,
    play(d, t) {
      tone(d, t, { f: 55, f2: 110, d: 1.0, type: 'sawtooth', v: 0.16, cutoff: 200, cutoff2: 2400, r: 0.4, q: 8 });
      tone(d, t, { f: 55.6, f2: 111, d: 1.0, type: 'sawtooth', v: 0.12, cutoff: 200, cutoff2: 2400, r: 0.4, q: 8 });
      [0.9, 1.1, 1.3].forEach((o, i) => bell(d, t + o, [81, 84, 88][i], 0.12, 0.8));
    }
  },
  classic: {
    name: 'Klassisch', desc: 'Das gute alte Telefon', len: 3.0,
    play(d, t) {
      for (let k = 0; k < 2; k++) for (let i = 0; i < 10; i++) {
        const tt = t + k * 0.5 + i * 0.04;
        tone(d, tt, { f: 440, d: 0.02, v: 0.08, r: 0.02 });
        tone(d, tt, { f: 480, d: 0.02, v: 0.08, r: 0.02 });
      }
    }
  },
};

let ringLoop = null;
function loop(def, vol) {
  stopRingtone();
  const b = bus(vol);
  let next = ac().currentTime + 0.05;
  let alive = true;
  const tick = () => {
    if (!alive) return;
    while (next < ac().currentTime + 1.2) { def.play(b.out, next); next += def.len; }
  };
  tick();
  const iv = setInterval(tick, 250);
  ringLoop = { stop() { alive = false; clearInterval(iv); b.stop(); } };
}

export function startRingtone(id = settings.ringtone) {
  loop(RINGTONES[id] || RINGTONES.nyx, (settings.ringVolume / 100) * 0.9);
}
export function stopRingtone() { ringLoop?.stop(); ringLoop = null; }

// Freizeichen für den Anrufer
export function startRingback() {
  loop({
    len: 2.6, play(d, t) {
      tone(d, t, { f: mtof(76), d: 0.12, v: 0.09, r: 0.25 });
      tone(d, t + 0.16, { f: mtof(83), d: 0.18, v: 0.09, r: 0.35 });
    }
  }, (settings.ringVolume / 100) * 0.7);
}
export const stopRingback = stopRingtone;

let previewBus = null;
export function previewRingtone(id) {
  previewBus?.stop();
  const def = RINGTONES[id] || RINGTONES.nyx;
  previewBus = bus((settings.ringVolume / 100) * 0.9);
  const t = ac().currentTime + 0.05;
  def.play(previewBus.out, t);
  const b = previewBus;
  setTimeout(() => { if (previewBus === b) { b.stop(); previewBus = null; } }, def.len * 1000 + 600);
}

// ---------- Kurze Effekte ----------
function sfx(fn, vol = 0.5, echo = 0.18) {
  if (!settings.sounds) return;
  try { const b = bus(vol, { echo }); fn(b.out, ac().currentTime + 0.02); setTimeout(() => b.stop(), 2500); } catch {}
}
// ---------- Nachrichten-Töne (in den Einstellungen auswählbar) ----------
export const MESSAGE_TONES = {
  nyx: { name: 'Nyx Ping', desc: 'Zwei helle Glocken', play: (d, t) => { bell(d, t, 84, 0.16, 0.35); bell(d, t + 0.09, 91, 0.13, 0.5); } },
  bubble: { name: 'Bubble', desc: 'Weicher Blubber-Pop', play: (d, t) => {
    tone(d, t, { f: 380, f2: 1150, glide: 0.07, d: 0.07, v: 0.22, r: 0.06 });
    tone(d, t + 0.085, { f: 620, f2: 1700, glide: 0.06, d: 0.06, v: 0.16, r: 0.08 });
  } },
  chime: { name: 'Sternschnuppe', desc: 'Funkelnder Dreiklang', play: (d, t) => [84, 88, 91, 96].forEach((m, i) => bell(d, t + i * 0.055, m, 0.12 - i * 0.015, 0.6)) },
  coin: { name: 'Arcade Coin', desc: 'Wie eine Münze im Spiel', play: (d, t) => {
    tone(d, t, { f: mtof(83), d: 0.07, type: 'square', v: 0.06, r: 0.01 });
    tone(d, t + 0.07, { f: mtof(88), d: 0.22, type: 'square', v: 0.06, r: 0.12 });
  } },
  pop: { name: 'Pop', desc: 'Kurz & dezent', play: (d, t) => { tone(d, t, { f: 900, f2: 280, glide: 0.04, d: 0.04, type: 'triangle', v: 0.25, r: 0.05 }); noise(d, t, { d: 0.005, v: 0.05, hp: 3000, r: 0.01 }); } },
  drop: { name: 'Tropfen', desc: 'Wassertropfen mit Hall', play: (d, t) => { tone(d, t, { f: 1500, f2: 700, glide: 0.05, d: 0.05, v: 0.2, r: 0.2 }); bell(d, t + 0.04, 91, 0.06, 0.8); } },
};
export const message = () => settings.messageSound && sfx((d, t) => (MESSAGE_TONES[settings.messageTone] || MESSAGE_TONES.nyx).play(d, t), 0.5);
export function previewMessageTone(id) {
  try { const b = bus(0.5, { echo: 0.18 }); (MESSAGE_TONES[id] || MESSAGE_TONES.nyx).play(b.out, ac().currentTime + 0.02); setTimeout(() => b.stop(), 2500); } catch {}
}
export const request = () => sfx((d, t) => [79, 83, 86, 91].forEach((m, i) => bell(d, t + i * 0.07, m, 0.12, 0.5)), 0.5);
export const join = () => sfx((d, t) => [72, 76, 79].forEach((m, i) => tone(d, t + i * 0.08, { f: mtof(m), d: 0.1, v: 0.14, type: 'triangle', r: 0.25 })), 0.6);
export const leave = () => sfx((d, t) => [79, 76, 72].forEach((m, i) => tone(d, t + i * 0.08, { f: mtof(m), d: 0.1, v: 0.14, type: 'triangle', r: 0.25 })), 0.6);
export const mute = () => sfx((d, t) => tone(d, t, { f: 520, f2: 260, d: 0.1, v: 0.16, type: 'sine', r: 0.08 }), 0.5, 0);
export const unmute = () => sfx((d, t) => tone(d, t, { f: 260, f2: 620, d: 0.1, v: 0.16, type: 'sine', r: 0.08 }), 0.5, 0);
export const deafen = () => sfx((d, t) => { tone(d, t, { f: 440, f2: 180, d: 0.16, v: 0.16, r: 0.1 }); }, 0.5, 0);
export const undeafen = () => sfx((d, t) => { tone(d, t, { f: 180, f2: 520, d: 0.16, v: 0.16, r: 0.1 }); }, 0.5, 0);
export const streamStart = () => sfx((d, t) => {
  tone(d, t, { f: 200, f2: 1600, d: 0.35, type: 'sawtooth', v: 0.07, cutoff: 400, cutoff2: 6000, r: 0.2 });
  bell(d, t + 0.32, 88, 0.12, 0.6);
}, 0.55);
export const streamStop = () => sfx((d, t) => tone(d, t, { f: 1400, f2: 200, d: 0.3, type: 'sawtooth', v: 0.06, cutoff: 5000, cutoff2: 300, r: 0.15 }), 0.55);
export const errorSnd = () => sfx((d, t) => { tone(d, t, { f: 220, d: 0.12, type: 'square', v: 0.06, r: 0.05 }); tone(d, t + 0.14, { f: 180, d: 0.18, type: 'square', v: 0.06, r: 0.08 }); }, 0.5, 0);
