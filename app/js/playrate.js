// Bitrate für „Play Game by Stream“: bleibt oben.
// Zwei Versuche, jeden kleinen Stau vorherzusehen, haben in echten Runden nur geschadet: 1.7.0 ging bei jedem verlorenen Paket runter,
// 1.7.1 hielt späte Bilder für eine volle Leitung (dabei war nur der PC beschäftigt) und blieb bei 2,5 Mbit/s hängen.
// Darum jetzt: volle Bitrate. Runter geht es nur, wenn Ping oder Verlust mehrere Sekunden am Stück klar zu hoch sind.
// (Ohne Importe, damit es sich einzeln nachrechnen lässt.)

export const PLAY_KBPS = { start: 8000, min: 8000, max: 8000 }; // WebRTC hält sich raus, es zählt nur die Obergrenze vom Encoder
export const PLAY_BR = 7_000_000;                               // Bit/s, Reparatur-Pakete eingerechnet
const FLOOR = 2_500_000;

export const newPace = br => ({ br, cap: br, bad: 0, base: 0, next: 0, hit: -1e9, small: false, q: 0 });

// Einmal pro Sekunde: t = Zeit (ms), rtt = Ping (ms), loss = Verlust (0 bis 1). Ergebnis: Obergrenze (Bit/s)
export function pace(g, { t, rtt, loss }) {
  if (rtt) g.base = Math.min(g.base ? g.base + .5 : rtt, rtt);
  const late = rtt ? rtt - g.base : 0, bad = late > 350 ? 2 : late > 100 || loss > .12 ? 1 : 0;
  g.bad = bad ? g.bad + bad : Math.max(0, g.bad - 1);
  if (g.bad >= 4) {
    g.next = t + (t - g.hit < 90_000 ? 45_000 : 12_000); // kommt es bald wieder, dann länger unten bleiben
    g.hit = t; g.bad = 1;
    g.cap = Math.max(FLOOR, g.cap * .75);
  } else if (!bad && t > g.next) g.cap = Math.min(g.br, g.cap * 1.06);
  g.small = g.cap < 3_000_000 || (g.small && g.cap < 4_200_000); // so langsame Leitung, dass 1080p nur Matsch wäre → scharfe 720p
  return g.cap;
}

// Besitzer, jede Sekunde
export async function check(pc, g, t) {
  let o, i;
  (await pc.getStats()).forEach(r => {
    if (r.kind !== 'video') return;
    if (r.type === 'outbound-rtp') o = r; else if (r.type === 'remote-inbound-rtp') i = r;
  });
  if (!o || !i) return g.cap;
  const n = { sent: o.packetsSent, lost: i.packetsLost || 0 }, a = g.last || n;
  g.last = n;
  return pace(g, { t, rtt: (i.roundTripTime || 0) * 1000, loss: n.sent > a.sent ? Math.max(0, n.lost - a.lost) / (n.sent - a.sent) : 0 });
}

// Spieler: Um wie viel später als im besten Fall kommen die Bilder an? Nur fürs Protokoll.
// Ankunft gegen Aufnahmezeit, verglichen mit dem besten Wert der letzten 20 s. Es zählt das pünktlichste Bild seit der letzten Abfrage.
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
