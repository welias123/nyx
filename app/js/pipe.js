// Dateien von PC zu PC, so schnell wie die Leitung kann (files.js)
//
// WebRTC schickt Dateien einfach drauflos, bis der Puffer im Router überläuft. Dann gehen hunderte Pakete auf einmal verloren, und danach macht es
// 5 bis 8 Sekunden lang fast nichts. Im Labor blieben so von 2,5 MB/s keine 0,1 übrig (24.12.2026). Darum macht Nyx es selbst:
// 1. Takt: gleichmäßig senden und langsam schneller werden, bis sich vor der Leitung etwas staut. Dann etwas langsamer, sodass der Stau kurz bleibt.
//    So ist die Leitung voll, ohne dass etwas verloren geht, und der Ping im Anruf bleibt gut.
// 2. Mehrere Spuren: Jede ist eine eigene Verbindung. Bleibt eine nach einem Verlust stehen, nimmt Nyx eine frische und schickt nur nach, was fehlt.
// Der Hauptkanal bleibt frei für Messung und Rückmeldung. Beide Seiten brauchen 1.8.4, sonst läuft es wie früher über den Hauptkanal.
const MB = 1024 * 1024, HEAD = 8, BLOCK = MB, BIG = 64 * 1024, SMALL = 2048;
const LANES = 6, SPARE = 3;        // so viele senden, so viele stehen bereit
const AHEAD = 64 * MB;             // so weit darf der Absender dem letzten lückenlosen Stück voraus sein
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const say = (dc, o) => { if (dc.readyState === 'open') dc.send(JSON.stringify(o)); };

// ---------- Takt ----------
// lo/hi: ab so viel Stau (ms) nicht mehr schneller / langsamer. 2 = neben einem Stream, da ist Nyx viel vorsichtiger
const RULES = { 0: { lo: 20, hi: 45, max: 200e6 }, 1: { lo: 20, hi: 45, max: 200e6 }, 2: { lo: 10, hi: 25, max: 750_000 } };
const MIN = 60_000;
export function newTempo(clock = () => performance.now()) {
  const T = { rate: 400_000, start: true, q: 0, base: 0, speed: 0 };
  let pings = [], seen = [], tops = [], best = 0, step = 0, calm = 0, clean = 0, dip = 0, used = 0, heard = clock();
  let jam = 0, was = 0, others = false, probe = 0; // Stau, der nicht weggeht: Dann lädt jemand anderes mit
  const floor = () => Math.max(MIN, best * 0.15); // auch wenn andere die Leitung voll machen, etwas geht immer
  T.used = n => { used += n; };
  T.limit = mode => Math.min(RULES[mode].max, clock() < dip ? T.rate * (others ? 0.2 : 0.4) : T.rate);
  // So viel darf unterwegs sein. Es zählt das beste Tempo der letzten 3 Sekunden, sonst bremst sich Nyx nach einem kurzen Einbruch selbst immer weiter aus
  T.window = () => Math.max(...tops.map(x => x.v), T.start ? T.rate : 0, MIN) * (T.base + 80 + (others ? T.q : 0)) / 1000 + 48 * 1024;
  T.quiet = () => clock() - heard;
  T.others = () => others;
  // Rückmeldung vom Empfänger: Ping der letzten Messung (oder null) und wie viel insgesamt angekommen ist
  T.report = (ping, bytes, mode) => {
    const t = clock(), r = RULES[mode];
    if (t - heard > 1000) { seen = []; T.start = false; } // da war eine Lücke
    heard = t;
    seen.push({ t, bytes });
    while (seen.length > 2 && seen[1].t <= t - 500) seen.shift();
    if (t - seen[0].t > 200) { T.speed = (bytes - seen[0].bytes) / (t - seen[0].t) * 1000; best = Math.max(best, T.speed); tops = tops.filter(x => x.t > t - 3000 && x.v > T.speed); tops.push({ t, v: T.speed }); }
    if (ping == null) return;
    pings.push({ t, ms: ping });
    if (pings[0].t < t - 20_000) pings = pings.filter(p => p.t >= t - 20_000);
    if (!step) { step = clean = t; used = 0; return; }
    if (t - step < 100) return;
    T.base = Math.min(...pings.map(p => p.ms));
    T.q = Math.min(...pings.slice(-3).map(p => p.ms)) - T.base; // ein einzelnes spätes Paket zählt nicht
    const full = used > Math.min(r.max, T.rate) * (t - step) / 1000 * 0.7; // nur schneller werden, wenn das Tempo auch ausgenutzt war
    step = t; used = 0;
    if (T.q < 8) clean = t;
    if (T.q <= r.lo) { jam = 0; others = false; } else { T.start = false; if (!jam) { jam = t; was = T.rate; } }
    // Nyx ist schon viel langsamer, und der Stau bleibt trotzdem → er kommt von jemand anderem (ein Download auf demselben Anschluss).
    // Immer weiter nachzugeben hilft dann keinem: Am 25.12.2026 blieben so nur 0,06 MB/s. Also holt sich Nyx seinen Teil, neben einem Stream aber nicht
    if (!others && mode < 2 && jam && t - jam > 1500 && T.rate < was * 0.6) { others = true; probe = t + 4000; }
    if (others) {
      if (t > probe) { probe = t + 5000; dip = t + T.q + 150; } // kurz vom Gas: Geht der Stau dabei weg, war es doch der eigene
      else if (t > calm && t > dip) {
        if (T.speed < T.rate * 0.6) { T.rate = Math.max(floor(), T.speed * 1.1); calm = t + 400; } else if (full) T.rate = Math.min(r.max, T.rate * 1.04);
      }
      return;
    }
    if (T.q > r.hi) {
      if (t > calm) { T.rate = Math.max(floor(), Math.min(T.rate * 0.9, T.speed * (T.q > r.hi * 4 ? 0.6 : 0.9))); tops = [{ t, v: T.speed }]; calm = t + T.base + 150; } // erst wirken lassen
    } else if (T.q <= r.lo && full && t > calm) T.rate = Math.min(r.max, T.rate * (T.start ? 1.08 : T.q < 5 ? 1.03 : 1.015));
    if (t - clean > 8000) { clean = t; dip = t + 250; } // den Stau kurz ganz abfließen lassen, sonst hält Nyx ihn irgendwann für normal
  };
  // Eine Spur steht: Da ist gerade viel verloren gegangen
  T.stuck = () => { const t = clock(); T.start = false; if (t < calm) return; best *= 0.7; T.rate = Math.max(floor(), Math.min(T.rate, T.speed || T.rate) * 0.7); tops = []; calm = t + T.base + 300; };
  return T;
}

// Eine Verbindung für eine Spur. Aufgebaut wird sie über den Hauptkanal: { l: Nummer, o | a | c: … }. fix = direkter Weg zuerst (direct.js)
function link(dc, l, ice, fix) {
  const pc = new RTCPeerConnection({ iceServers: ice }), wait = [];
  pc.onicecandidate = e => { if (e.candidate) say(dc, { l, c: fix(e.candidate.toJSON()) }); };
  const cand = c => { if (pc.remoteDescription) pc.addIceCandidate(fix(c)).catch(() => {}); else wait.push(c); };
  return { l, pc, cand, remote: async d => { await pc.setRemoteDescription(d); wait.splice(0).forEach(cand); } };
}

// ---------- Senden ----------
// src = { size, read(von, bis) }. Jedes Häppchen trägt vorne seine Stelle in der Datei, denn über mehrere Spuren kommen sie durcheinander an
export function newPour(dc, { src, pos, ice, fix, mode, hold, alive }) {
  const T = newTempo(), all = new Map(), again = [];
  let next = 1, got = pos, total = 0, out = 0, fresh = 0, wake = () => {};

  function add(x) { Object.assign(x, { q: [], out: 0, n: 0 }); all.set(x.l, x); return x; }
  async function openLane() {
    const x = add(link(dc, next++, ice, fix));
    try {
      x.ch = x.pc.createDataChannel('lane');
      x.pc.onconnectionstatechange = () => { if (x.pc.connectionState === 'failed') drop(x); };
      x.ch.onclose = () => drop(x);
      await x.pc.setLocalDescription(await x.pc.createOffer());
      say(dc, { l: x.l, o: x.pc.localDescription.sdp });
      setTimeout(() => { if (all.has(x.l) && x.ch.readyState === 'connecting') drop(x); }, 15_000);
    } catch { drop(x); }
  }
  function drop(x) { // Spur weg: Was darüber nicht angekommen ist, geht nochmal raus
    if (!all.delete(x.l)) return;
    again.push(...x.q.map(c => ({ at: c.at, n: c.n }))); again.sort((a, b) => a.at - b.at);
    out -= x.out;
    if (x.pc) { x.ch.onclose = x.pc.onconnectionstatechange = null; x.pc.close(); say(dc, { l: x.l, x: 1 }); }
    wake();
  }
  const usable = () => [...all.values()].filter(x => x.ch?.readyState === 'open').sort((a, b) => a.l - b.l).slice(0, LANES); // die ältesten senden, die neueren stehen bereit

  // Der letzte und der nächste Block bleiben im Speicher, alles andere kommt einzeln von der Festplatte
  const blocks = new Map();
  const block = b => { if (!blocks.has(b)) { const p = src.read(b, Math.min(b + BLOCK, src.size)); p.catch(() => {}); blocks.set(b, p); while (blocks.size > 4) blocks.delete(blocks.keys().next().value); } return blocks.get(b); };
  async function bytes(at, n) {
    const b = Math.floor(at / BLOCK) * BLOCK;
    if (b + BLOCK < src.size) block(b + BLOCK);
    return new Uint8Array(await block(b), at - b, n);
  }

  return {
    tempo: T,
    note: () => `${(T.speed / 1e6).toFixed(2)} MB/s takt=${(T.rate / 1e6).toFixed(2)} stau=${Math.round(T.q)}ms ping=${Math.round(T.base)}ms spuren=${usable().length} neu=${fresh}${T.others() ? ' andere laden mit' : ''}`, // fürs Protokoll
    msg(m) {
      if (m.l) { const x = all.get(m.l); if (m.a) x?.remote({ type: 'answer', sdp: String(m.a) }).catch(() => drop(x)); else if (m.c) x?.cand(m.c); return; }
      if (!m.r) return;
      got = Math.max(got, m.g || 0);
      for (const [l, n] of Object.entries(m.r)) { // so viele Häppchen sind je Spur da
        const x = all.get(+l);
        for (; x && x.n < n && x.q.length; x.n++) { const c = x.q.shift(); x.out -= c.n; out -= c.n; total += c.n; }
      }
      T.report(m.e == null ? null : performance.now() - m.e - m.d, total, mode());
      wake();
    },
    async run() {
      for (let i = 0; i < LANES + SPARE; i++) openLane();
      const probe = setInterval(() => {
        say(dc, { p: Math.round(performance.now() * 10) / 10 });
        if (T.quiet() > 700) return; // es kommt gerade gar nichts zurück: Dann steht die ganze Leitung, nicht die Spur
        const old = performance.now() - Math.max(800, (T.base + Math.max(0, T.q)) * 4 + 300);
        for (const x of [...all.values()]) if (x.pc && x.q[0]?.t < old) { fresh++; T.stuck(); drop(x); }
        if (all.size < LANES + SPARE + (all.has(0) ? 1 : 0)) openLane();
      }, 50);
      const since = performance.now();
      let at = 0;
      try {
        while (alive() && got < src.size) {
          const lanes = usable();
          if (!lanes.length && performance.now() - since > 8000 && !all.has(0)) add({ l: 0, ch: dc }); // keine Spur kam zustande → über den Hauptkanal
          if (!lanes.length || hold() || out > T.window() || !(again.length || (pos < src.size && pos - got < AHEAD))) {
            await Promise.race([new Promise(ok => { wake = ok; }), sleep(50)]);
            continue;
          }
          const r = T.limit(mode()), w = at - performance.now();
          if (w > 1) { await sleep(Math.min(w, 1000)); continue; }
          const c = again.shift() || { at: pos, n: Math.min(src.size - pos, BLOCK - pos % BLOCK, Math.max(SMALL, Math.min(BIG, Math.ceil(r / 100 / 1024) * 1024))) }; // höchstens rund 10 ms am Stück
          if (c.at === pos) pos += c.n;
          const part = await bytes(c.at, c.n), x = usable().sort((a, b) => a.out - b.out)[0];
          if (!x) { again.unshift(c); continue; }
          const m = new Uint8Array(HEAD + c.n);
          new DataView(m.buffer).setFloat64(0, c.at);
          m.set(part, HEAD);
          at = Math.max(at, performance.now() - 20) + c.n / r * 1000;
          c.t = performance.now();
          x.q.push(c); x.out += c.n; out += c.n; T.used(c.n);
          try { x.ch.send(m); } catch { drop(x); }
        }
      } finally { clearInterval(probe); }
    },
    close() { for (const x of all.values()) { if (x.ch && x.pc) x.ch.onclose = null; x.pc?.close(); } all.clear(); },
  };
}

// ---------- Empfangen ----------
// put bekommt die Häppchen lückenlos und in der richtigen Reihenfolge
export function newTake(dc, { at, ice, fix, put }) {
  const all = new Map([[0, { n: 0 }]]), wait = new Map();
  let ping = null, since = 0;
  function data(x, buf) {
    x.n++;
    const off = new DataView(buf).getFloat64(0);
    if (off < at) return; // kam schon über eine andere Spur
    if (off > at) { wait.set(off, new Uint8Array(buf, HEAD)); return; }
    for (let b = new Uint8Array(buf, HEAD); b; b = wait.get(at)) { wait.delete(at); at += b.byteLength; put(b); }
  }
  const beat = setInterval(() => {
    const r = {};
    for (const [l, x] of all) if (x.n) r[l] = x.n;
    say(dc, { ...(ping != null && { e: ping, d: Math.round((performance.now() - since) * 10) / 10 }), g: at, r });
    ping = null;
  }, 50);
  const shut = l => { const x = all.get(l); if (l && x) { all.delete(l); x.pc.close(); } };
  return {
    data: buf => data(all.get(0), buf), // Häppchen über den Hauptkanal
    async msg(m) {
      if (m.p != null) { ping = m.p; since = performance.now(); return; }
      if (m.x) return shut(m.l);
      if (m.c) return all.get(m.l)?.cand(m.c);
      if (!m.o || !(m.l > 0) || all.has(m.l) || all.size > 20) return;
      const x = link(dc, m.l, ice, fix);
      x.n = 0; all.set(m.l, x);
      x.pc.ondatachannel = e => { e.channel.binaryType = 'arraybuffer'; e.channel.onmessage = d => data(x, d.data); };
      try {
        await x.remote({ type: 'offer', sdp: String(m.o) });
        await x.pc.setLocalDescription(await x.pc.createAnswer());
        say(dc, { l: m.l, a: x.pc.localDescription.sdp });
      } catch { shut(m.l); }
    },
    close() { clearInterval(beat); for (const l of [...all.keys()]) shut(l); wait.clear(); },
  };
}
