// Ton von anderen abspielen, auf Wunsch lauter als 100 %.
//
// Ein <audio> kann höchstens 100 %. Darüber läuft der Ton durch einen Verstärker (Web Audio), mit einem Begrenzer für die Spitzen,
// damit es laut wird und nicht kratzt. Bis 100 % bleibt der normale Weg.
export const MAX_VOL = 300; // Prozent pro Person

let ctx = null, limit = null;
const lines = new Map(); // <audio> → { ms, src, gain }, nur solange es verstärkt wird

// vol: 1 = 100 %. off: gerade nicht zu hören. device: Ausgabegerät aus den Einstellungen
export function playSound(a, vol, off, device) {
  const id = device === 'default' ? '' : device, ms = a.srcObject;
  let loud = vol > 1 && !off && !!ms?.getAudioTracks().length;
  if (loud) {
    try {
      if (!ctx) {
        ctx = new AudioContext();
        limit = new DynamicsCompressorNode(ctx, { threshold: -4, knee: 2, ratio: 20, attack: 0.002, release: 0.12 });
        limit.connect(ctx.destination);
      }
      ctx.setSinkId?.(id).catch(() => {});
      if (ctx.state !== 'running') ctx.resume().catch(() => {});
      let l = lines.get(a);
      if (l?.ms !== ms) {
        stopSound(a, true);
        l = { ms, src: ctx.createMediaStreamSource(ms), gain: new GainNode(ctx, { gain: 1 }) };
        l.src.connect(l.gain).connect(limit);
        lines.set(a, l);
      }
      l.gain.gain.setTargetAtTime(vol * 0.8, ctx.currentTime, 0.02); // der Begrenzer macht selbst alles um ein Viertel lauter (gemessen)
    } catch (e) { console.warn('Verstärker', e?.message); loud = false; } // lieber normal laut als gar nichts
  }
  if (!loud) stopSound(a);
  a.muted = off || loud; // stumm, aber angeschlossen: Sonst bekäme der Verstärker von Chromium keinen Ton
  a.volume = Math.min(1, vol);
  if (a.setSinkId) a.setSinkId(id).catch(() => {});
}

// Verstärker für dieses <audio> weg (Person ist gegangen, Anruf vorbei, wieder höchstens 100 %)
export function stopSound(a, more = false) {
  const l = lines.get(a);
  if (l) { l.src.disconnect(); l.gain.disconnect(); lines.delete(a); }
  if (!lines.size && !more && ctx?.state === 'running') ctx.suspend().catch(() => {});
}
