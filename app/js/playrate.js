// Bitrate für „Play Game by Stream“: so viel, wie die Leitung schafft, ohne dass es sich staut.
// Zwei Versuche, jeden kleinen Stau vorherzusehen, haben in echten Runden nur geschadet: 1.7.0 ging bei jedem verlorenen Paket runter,
// 1.7.1 hielt späte Bilder für eine volle Leitung (dabei war nur der PC beschäftigt) und blieb bei 2,5 Mbit/s hängen.
// Darum jetzt: Start bei SAFE, von da langsam hoch, solange nichts später ankommt als sonst. Kommt es darüber später an, zurück: Jede Millisekunde
// Stau spürt der Spieler. Es zählt die Mitte aus 5 Sekunden, denn einzelne Zucker macht der Ping auch ohne Stau (gemessen: alle 20 s einer).
// Unter SAFE geht es nur, wenn es gar nicht durchgeht.
// (Ohne Importe, damit es sich einzeln nachrechnen lässt.)

// WebRTC hält sich raus, es zählt nur die Obergrenze vom Encoder. Absichtlich mehr als MAX: Danach richtet sich, wie schnell die Pakete von einem Bild rausgehen
export const PLAY_KBPS = { start: 16000, min: 16000, max: 16000 };
const SAFE = 7_000_000, MAX = 15_000_000, FLOOR = 3_500_000;       // Bit/s, Reparatur-Pakete eingerechnet
const LOW = 2_000_000;                                             // nur nach einem Zusammenbruch: So viel kam in fast allen gemessenen noch durch

export const newPace = fps => ({ cap: SAFE, top: MAX, bad: 0, over: 0, dead: 0, mute: 0, saved: 0, base: 0, wait: 0, hit: -1e9, probe: 0, hits: 0, limit: 0, q: 0,
  lates: [], pics: [], jam: 0, gain: fps > 60 ? 1.5 : 1, gains: [] });
const mid = a => [...a].sort((x, y) => x - y)[a.length >> 1];

// Einmal pro Sekunde: t = Zeit (ms), rtt = Ping (ms), loss = Verlust (0 bis 1), rate = wirklich gesendet (Bit/s). Ergebnis: Obergrenze (Bit/s)
export function pace(g, { t, rtt, loss, rate }) {
  if (rtt) g.base = Math.min(g.base ? g.base + .2 : rtt, rtt);
  // Zusammenbruch: Zwei Sekunden hintereinander gehen über 30 % verloren, da wird kein Bild mehr fertig. Einfach weiterzusenden hält den Stau
  // am Leben (gemessen: 21 s lang gingen 9 Mbit/s raus, 2 kamen durch). Darum sendet play.js jetzt eine Sekunde nichts, danach geht es klein weiter
  if (t < g.mute) return g.cap;                              // kurz nach der Pause zählen noch die Verluste von davor
  g.dead = loss > .3 && rate > 1e6 ? g.dead + 1 : 0;
  if (g.dead >= 2) {
    if (g.cap > SAFE) full(g, t);
    g.pause = true; g.saved++; g.mute = t + 3500; g.dead = g.bad = g.over = 0;
    return g.cap = LOW;
  }
  const late = rtt ? rtt - g.base : 0, bad = late > 350 ? 2 : late > 100 || loss > .12 ? 1 : 0;
  g.bad = bad ? g.bad + bad : Math.max(0, g.bad - 1);
  g.lates = [...g.lates, late].slice(-5); g.pics = [...g.pics, g.q].slice(-5);
  const lag = mid(g.lates), pic = mid(g.pics); // so viel später als im besten Fall: Ping und Bilder, Mitte aus 5 Sekunden
  g.jam = g.cap > SAFE && late > 30 && g.q > 30 ? g.jam + 1 : 0; // Ping und Bilder zugleich zu spät: Das ist Stau, kein Zucker
  g.over = g.cap > SAFE && rate > g.cap * .5 && (late > 60 || loss > .06) ? g.over + 1 : 0;
  if (g.over >= 3) {               // mehr als SAFE, und es bleibt unruhig: Hier ist die Leitung voll
    full(g, t);
    g.cap = Math.max(SAFE, g.cap * .6);                      // kurz weniger, damit sich der Stau auflöst
    g.over = g.bad = 0; g.lates = [];
  } else if (g.cap > SAFE && (g.jam >= 2 || (g.lates.length === 5 && lag > 30))) { // es geht zwar durch, aber nur mit Wartezeit: lieber etwas weniger, in einer Minute nochmal
    g.limit = g.cap;
    g.cap = g.top = Math.max(SAFE, g.cap * .85);
    g.probe = t + 60_000; g.lates = []; g.jam = 0;
  } else if (g.bad >= 4) {         // auch SAFE geht nicht durch
    g.wait = t + (t - g.hit < 90_000 ? 45_000 : 12_000);
    g.hit = t; g.bad = 1;
    g.cap = g.cap < FLOOR ? LOW : Math.max(FLOOR, g.cap * .75);
  } else if (g.cap < FLOOR) {      // nach einem Zusammenbruch zügig zurück
    if (!bad && loss < .1) g.cap *= 1.15;
  } else {
    if (t > g.probe && g.top < MAX) g.top = Math.min(MAX, g.top * 1.02);
    if (g.limit && g.cap > g.limit * 1.1) g.hits = g.limit = 0; // geht jetzt doch: Das war nicht die Leitung
    // Höher nur, wenn das Bild die Bitrate auch wirklich braucht: Sonst weiß man nicht, ob die Leitung sie schafft
    if (!bad && (g.cap < SAFE ? late < 40 : lag < 20 && pic < 25 && late < 35) && loss < .02 && t > g.wait && (g.cap < SAFE || rate > g.cap * .6)) g.cap = g.cap < SAFE ? Math.min(SAFE, g.cap * 1.08) : Math.min(g.top, g.cap * 1.025);
  }
  return g.cap;
}
// Hier war die Leitung voll: mit Abstand darunter bleiben (sonst braucht jedes Bild länger) und erst später nochmal höher versuchen
function full(g, t) {
  g.limit = g.cap;
  g.top = Math.max(SAFE, g.cap * .8);
  g.probe = t + Math.min(480_000, 60_000 * 2 ** g.hits++);
}

// Der Encoder schickt mehr, als er darf, sobald es mehr als 60 Bilder pro Sekunde sind. Gemessen: 7 Mbit/s erlaubt, 13 gesendet (108 Bilder),
// die Leitung lief voll, jedes dritte Paket ging verloren. Darum nachmessen und die Grenze um diesen Faktor kleiner stellen.
// Es zählen nur Sekunden, in denen er wirklich an der Grenze war: Dann ist das Bild gröber (qp). Sonst brauchte es einfach nicht mehr.
export function learn(g, { rate, set, qp, av1 }) {
  if (!(set > 0) || qp < (av1 ? 60 : 22)) return;
  g.gains = [...g.gains, rate / set].slice(-5);
  if (g.gains.length >= 3) g.gain = Math.max(1, Math.min(2.2, mid(g.gains)));
}

// Besitzer, jede Sekunde: set = so ist der Encoder gerade eingestellt (Bit/s). Ergebnis: So gehört er eingestellt
export async function check(pc, g, t, set) {
  let o, i; const rep = await pc.getStats();
  rep.forEach(r => {
    if (r.kind !== 'video') return;
    if (r.type === 'outbound-rtp') o = r; else if (r.type === 'remote-inbound-rtp') i = r;
  });
  if (!o || !i) return set;
  const n = { t: o.timestamp, bytes: o.bytesSent + (o.headerBytesSent || 0), sent: o.packetsSent, lost: i.packetsLost || 0, made: o.framesEncoded || 0, qp: o.qpSum || 0 }, a = g.last;
  g.last = n;
  if (!a || n.t <= a.t) return set;
  const rate = (n.bytes - a.bytes) * 8000 / (n.t - a.t);
  learn(g, { rate, set, qp: n.made > a.made ? (n.qp - a.qp) / (n.made - a.made) : 0, av1: rep.get(o.codecId)?.mimeType === 'video/AV1' });
  return pace(g, { t, rtt: (i.roundTripTime || 0) * 1000, loss: n.sent > a.sent ? Math.max(0, n.lost - a.lost) / (n.sent - a.sent) : 0, rate }) / g.gain;
}

// Spieler: Um wie viel später als im besten Fall kommen die Bilder an? Fürs Protokoll, und damit die Bitrate dann nicht weiter steigt.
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
