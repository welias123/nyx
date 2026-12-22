// Bitrate für „Play Game by Stream“. Beim Zuschauen zählt vor allem die Schärfe, beim Spielen die Verzögerung:
// Schickt man mehr, als der Upload schafft, stauen sich die Bilder, und jede Bewegung kommt eine halbe Sekunde zu spät an.
// Darum bleibt der Stream hier immer ein Stück unter dem, was die Leitung schafft, merkt sich diese Grenze
// und tastet sich nur selten wieder heran. (Ohne Importe, damit es sich einzeln messen lässt.)

export const PLAY_KBPS = { start: 4000, min: 2000, max: 20000 }; // Schätzung von WebRTC: Anfang, Untergrenze, Obergrenze
const ROOM = .85, HOLD = 8000; // Abstand zur Grenze; so lange (ms) nach einem Stau nicht höher gehen

export const newPace = (br, floor = 2_000_000) => ({ br, floor, cap: 0, bwe: 0, rate: 0, loss: 0, wait: 0, limit: 0, top: Infinity, sure: 0, next: 0, calm: 0, drain: 0, end: 0 });

// t = Zeit in ms, bwe = so viel traut WebRTC der Leitung gerade zu, rate = so viel ging zuletzt raus,
// loss = Anteil verlorener Pakete, late = es stauen sich gerade Pakete. Ergebnis: Obergrenze für den Encoder (Bit/s)
export function pace(g, { t, bwe, rate, loss, late }) {
  if (!bwe) return g.cap || g.br;
  if (t > g.calm && ((g.bwe && bwe < g.bwe * .92) || (loss > .05 && late))) { // WebRTC hat gerade gebremst: Es staut sich
    const at = Math.max(g.floor, Math.min(rate || bwe, g.bwe || bwe));
    const same = g.limit && Math.abs(at / g.limit - 1) < .2;   // wieder an derselben Stelle: Das ist wirklich die Grenze
    g.sure = same ? Math.min(g.sure + 1, 4) : 0;
    g.limit = same ? (g.limit + at) / 2 : at;
    g.top = g.limit * ROOM;
    g.next = t + HOLD * 2 ** g.sure;                           // 8 s, 16 s … 128 s Ruhe
    g.calm = t + 1500;                                         // der gleiche Stau zählt nur einmal
    g.drain = t + 700; g.end = t + 6000;                       // kurz viel weniger schicken, damit er sich auflöst
  } else if (t < g.drain && late) g.drain = Math.min(t + 500, g.end);
  else if (t > g.next && g.top < g.br) { g.top *= 1.05; g.next = t + 3000; }
  g.bwe = bwe;
  const most = Math.min(g.br, g.top, bwe * ROOM);
  return g.cap = Math.round(Math.max(g.floor, t < g.drain ? most * .5 : most));
}

// Alle 200 ms: Lage messen. Gibt die neue Obergrenze zurück, oder 0, wenn sich nichts Nennenswertes geändert hat
export async function steer(pc, g) {
  let o, i, id;
  const all = await pc.getStats();
  all.forEach(r => {
    if (r.type === 'transport') id = r.selectedCandidatePairId;
    else if (r.kind === 'video' && r.type === 'outbound-rtp') o = r;
    else if (r.kind === 'video' && r.type === 'remote-inbound-rtp') i = r;
  });
  const bwe = all.get(id)?.availableOutgoingBitrate;
  if (!o || !bwe) return 0;
  const n = { t: o.timestamp, bytes: o.bytesSent + (o.headerBytesSent || 0), sent: o.packetsSent, wait: o.totalPacketSendDelay || 0, lost: i?.packetsLost || 0 };
  const a = g.sec ||= n, b = g.last || n;
  g.last = n;
  if (n.sent > b.sent) g.wait = (n.wait - b.wait) / (n.sent - b.sent) * 1000;  // so lange (ms) warten Pakete noch im eigenen PC
  if (n.t - a.t >= 900) {
    g.rate = (n.bytes - a.bytes) * 8000 / (n.t - a.t);
    g.loss = n.sent > a.sent ? Math.max(0, n.lost - a.lost) / (n.sent - a.sent) : 0;
    g.sec = n;
  }
  const rtt = (i?.roundTripTime || 0) * 1000;
  if (rtt) g.base = Math.min(g.base || rtt, rtt);
  const cap = pace(g, { t: n.t, bwe, rate: g.rate, loss: g.loss, late: g.wait > 30 || rtt > g.base + 60 });
  if (g.set && Math.abs(cap / g.set - 1) < .03) return 0;
  return g.set = cap;
}
