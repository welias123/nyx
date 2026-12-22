// Bitrate für „Play Game by Stream“: so scharf wie möglich, aber nie so viel, dass sich etwas staut.
// WebRTC hält jeden Paketverlust für eine volle Leitung, fällt dann auf 2 Mbit/s und kommt kaum wieder hoch. In echten Leitungen
// gehen aber ständig ein paar Pakete verloren, auch wenn alles frei ist (gemessen: in jeder fünften Sekunde). Darum steuert Nyx hier selbst:
// Der Spieler misst, ob die Bilder später ankommen als nötig. Nur dann staut es sich wirklich, und nur dann geht die Bitrate runter.
// (Ohne Importe, damit es sich einzeln messen lässt.)

export const PLAY_KBPS = { start: 9000, min: 9000, max: 9000 }; // WebRTC hält sich raus, es zählt nur die Obergrenze vom Encoder
export const PLAY_BR = 8_000_000;                                 // so scharf, wenn die Leitung es hergibt (Bit/s)
const FLOOR = 2_500_000, HIGH = 30, LOW = 12;                      // ms: ab hier staut es sich / wieder frei
const REST = [3000, 8000, 20000, 45000, 90000];                    // so lange nach einem Stau nicht höher gehen (je öfter an derselben Stelle, desto länger)

export const newPace = (br, from) => {
  const cap = Math.min(br, Math.max(4_000_000, from || 6_500_000));
  return { br, cap, top: cap, limit: 0, sure: 0, next: 0, calm: 0, drain: 0, hold: 0, high: 0, q: 0, got: 0, heard: 0 };
};

// t = Zeit (ms), q = um so viel kommen die Bilder gerade zu spät (ms), got = so viel kommt wirklich an (Bit/s). Ergebnis: Obergrenze (Bit/s)
// g.small: So langsame Leitung, dass 1080p nur noch Matsch wäre → lieber scharfe 720p
export function pace(g, s) {
  const cap = step(g, s);
  g.small = g.top < 3_600_000 || (g.small && g.top < 4_800_000);
  return cap;
}
function step(g, { t, q, got }) {
  g.high = q > HIGH ? g.high + (q > 120 ? 2 : 1) : 0;
  if (g.high >= 3 && t > g.calm) {
    const at = Math.max(FLOOR, Math.min(got || g.cap * .8, g.cap)); // staut es sich, dann ist das die Grenze der Leitung
    const same = g.limit && Math.abs(at / g.limit - 1) < .2;        // wieder an derselben Stelle
    g.sure = same ? Math.min(g.sure + 1, REST.length - 1) : 0;
    g.limit = same ? (g.limit + at) / 2 : at;
    g.top = Math.max(FLOOR, g.limit * .9);
    const hard = q > 120 || g.drain;                                // schlimmer Stau, oder weniger schicken hat nicht gereicht
    if (hard) g.hold = t + Math.min(700, Math.max(250, q * 1.5));   // dann ganz kurz gar kein Bild: Sonst hängt es sekundenlang hinterher
    g.next = t + REST[g.sure]; g.calm = t + (hard ? 900 : 600); g.drain = t + 3000; g.high = 0;
    return g.cap = Math.max(FLOOR, g.limit * (hard ? .55 : .7));    // kurz viel weniger, damit sich der Stau auflöst
  }
  if (g.drain) { if (q < LOW || t > g.drain) { g.drain = 0; g.cap = g.top; } return g.cap; }
  if (t > g.next && g.top < g.br) { g.top = Math.min(g.br, g.top * (g.top > g.limit * .85 && g.limit ? 1.02 : 1.06)); g.next = t + 500; }
  return g.cap = g.top;
}

// Spieler: Um wie viel später als nötig kommen die Bilder an? Ankunft gegen Aufnahmezeit, verglichen mit dem besten Wert der letzten 20 s.
// Es zählt immer das pünktlichste Bild seit der letzten Abfrage: Ein einzelnes verspätetes ist noch kein Stau.
export function newLag() {
  let last = null, media = 0, low = Infinity, best = [];
  return {
    add(at, rtp) { // at = Ankunft (ms), rtp = Zeitstempel vom Bild (90 kHz, läuft über)
      const d = last == null ? 0 : ((rtp - last) | 0) / 90;
      last = rtp; media += d;
      if (Math.abs(d) > 2000) best = []; // Aufnahme neu gestartet
      low = Math.min(low, at - media);
    },
    take(t) {
      if (low === Infinity) return null;
      const s = Math.floor(t / 1000), b = best[best.length - 1];
      if (b?.[0] === s) b[1] = Math.min(b[1], low); else best.push([s, low]);
      if (best.length > 20) best.shift();
      const q = low - Math.min(...best.map(x => x[1]));
      low = Infinity;
      return Math.round(q);
    },
  };
}

// Besitzer: Der Spieler hat gemeldet (alle 100 ms)
export function heard(g, t, q, got) { g.heard = t; g.q = q; g.got = got; return pace(g, { t, q, got }); }

// Besitzer, alle 200 ms: Rate, Verlust und Ping messen. Meldet der Spieler nichts (ältere Nyx-Version), zählt der Ping.
export async function check(pc, g, t) {
  let o, i;
  (await pc.getStats()).forEach(r => {
    if (r.kind !== 'video') return;
    if (r.type === 'outbound-rtp') o = r; else if (r.type === 'remote-inbound-rtp') i = r;
  });
  if (!o) return g.cap;
  const n = { t: o.timestamp, bytes: o.bytesSent + (o.headerBytesSent || 0), sent: o.packetsSent, lost: i?.packetsLost || 0 }, a = g.sec ||= n;
  const rtt = (i?.roundTripTime || 0) * 1000;
  if (rtt) g.base = Math.min(g.base || rtt, rtt);
  if (n.t - a.t >= 900) {
    g.rate = (n.bytes - a.bytes) * 8000 / (n.t - a.t);
    g.loss = n.sent > a.sent ? Math.max(0, n.lost - a.lost) / (n.sent - a.sent) : 0;
    g.sec = n;
    if (g.loss > .2) return pace(Object.assign(g, { high: 9 }), { t, q: HIGH + 1, got: g.rate * (1 - g.loss) }); // so viel Verlust ist kein Zufall mehr
  }
  if (t - g.heard < 1500) return g.cap;
  g.q = rtt ? Math.max(0, rtt - g.base - 30) : 0;
  return pace(g, { t, q: g.q, got: (g.rate || 0) * (1 - (g.loss || 0)) });
}
