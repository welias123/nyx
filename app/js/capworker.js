// Nyx – Bildschirm-Aufnahme in einem eigenen Thread.
// Liest die NV12-Bilder von NyxCapture.exe und baut daraus fertige VideoFrames.
// Vorher lief das im Haupt-Thread (bei 1440p/144 FPS fast 1 GB/s kopieren) – hatte die Oberfläche
// kurz zu tun (Chat, Listen, Bilder), ruckelte der Stream mit. Hier stört das nicht mehr.

let ac = null, stopped = false, inflight = 0;
const MAX_INFLIGHT = 3; // mehr Bilder unterwegs = Stau → lieber auslassen

self.onmessage = e => {
  const m = e.data || {};
  if (m.ack) { inflight = Math.max(0, inflight - 1); return; }
  if (m.cmd === 'stop') { stopped = true; try { ac?.abort(); } catch {} return; }
  if (m.cmd === 'start') run(m.url);
};

async function run(url) {
  ac = new AbortController();
  let res;
  try {
    res = await fetch(url, { signal: ac.signal, cache: 'no-store' });
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
  } catch (err) {
    self.postMessage({ failed: true, end: true, error: String(err?.message || err) });
    return;
  }
  self.postMessage({ started: true });

  const reader = res.body.getReader();
  const hdr = new Uint8Array(16), dv = new DataView(hdr.buffer);
  const cs = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
  let hn = 0, frame = null, fn = 0, need = 0, w = 0, h = 0, last = null, dropped = 0;

  const send = (vf, full) => {
    if (stopped || inflight >= MAX_INFLIGHT) { dropped++; vf.close(); return; }
    inflight++;
    self.postMessage({ frame: vf, full, dropped }, [vf]);
  };
  const emit = type => {
    const timestamp = Math.round((performance.timeOrigin + performance.now()) * 1000);
    if (type === 1) { if (last) send(new VideoFrame(last, { timestamp }), false); return; } // Bild unverändert → letztes nochmal
    const vf = new VideoFrame(frame, { format: 'NV12', codedWidth: w, codedHeight: h, timestamp, colorSpace: cs });
    try { last?.close(); } catch {}
    last = vf.clone();
    send(vf, true);
  };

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
          const type = dv.getInt32(4, true); w = dv.getInt32(8, true); h = dv.getInt32(12, true);
          if (type === 1) { emit(1); continue; }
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
  try { last?.close(); } catch {}
  self.postMessage({ end: true });
}
