// Ping im Anruf und in der Lobby (der Wert unten links im Kasten)
//
// WebRTC misst ihn nur alle 2,5 Sekunden, jedes Mal mit einem einzigen Paket. Kam genau das zufällig spät, stand da kurz 300, obwohl
// der Anruf gut lief (gemessen in 111 Minuten: 80 % der Sprünge waren eine einzige Messung). Darum zählt die Mitte der letzten 5 Messungen:
// Ein Ausreißer fällt raus, und bleibt es länger schlecht, steht das auch da.
import { desktop } from './desktop.js';
import { isVpn } from './direct.js';

// Eine Verbindung auslesen, jede Sekunde. st merkt sich die Messungen, st.mid ist der Wert zum Anzeigen
export function readPing(st, stats) {
  // Nur der Weg, der wirklich benutzt wird: Als „nominated“ sind oft mehrere markiert (IPv4 und IPv6, ein VPN …), mit ganz anderem Ping
  const r = usedPair(stats);
  if (r?.currentRoundTripTime == null) return st.mid;
  if (st.id !== r.id) { st.id = r.id; st.n = -1; st.last = []; }
  st.vpn = overVpn(stats, r);
  if (st.n !== r.responsesReceived) { st.n = r.responsesReceived; st.last = [...st.last, Math.round(r.currentRoundTripTime * 1000)].slice(-5); }
  st.mid = [...st.last].sort((a, b) => a - b)[(st.last.length - 1) >> 1];
  return st.mid;
}
const overVpn = (stats, r) => isVpn(stats.get(r.localCandidateId)?.address);
// Läuft diese Verbindung direkt oder über ein VPN? (nur die Art, nie die Adresse)
export async function wayOf(pc) { const s = await pc.getStats(), r = usedPair(s); return !r ? '?' : overVpn(s, r) ? 'VPN' : 'direkt'; }
export function usedPair(stats) {
  let id;
  stats?.forEach(r => { if (r.type === 'transport') id = r.selectedCandidatePairId; });
  return id && stats.get(id);
}

// Wie weit ist es von hier bis ins Internet (ms)? 5 Anfragen an den nächsten Google-Server, über gut eine Sekunde verteilt.
// So sieht man, wessen Leitung bremst (best) und ob sie gerade hängt (worst)
export async function ownLine() {
  const t = [];
  for (let i = 0; i < 6; i++) {
    const from = performance.now();
    await fetch('https://www.gstatic.com/generate_204', { mode: 'no-cors', cache: 'no-store' });
    if (i) t.push(Math.round(performance.now() - from)); // die erste baut nur die Verbindung auf
    await new Promise(r => setTimeout(r, 250));
  }
  return { best: Math.min(...t), worst: Math.max(...t) };
}
const span = o => (o.worst > o.best + 60 ? `${o.best} bis ${o.worst} ms` : `${o.best} ms`);

// Jeder misst seine eigene Leitung und sagt sie den anderen im Anruf (Datenkanal, remote.js). So sieht man auch von hier, bei wem es hakt
const far = new Map(); // uid → { best, worst, at }
export function farLine(uid, best, worst) { if (best >= 0 && Number.isInteger(best) && Number.isInteger(worst)) far.set(uid, { best, worst, at: Date.now() }); }
const lineOf = uid => { const f = far.get(uid); return f && Date.now() - f.at < 150_000 ? span(f) : ''; };

// Anzeigen, jede Sekunde. list = [{ uid, name, st, send }], eine Zeile pro Person. Beim Draufzeigen steht da, bei wem es hakt
let own = null, ownAt = 0, noteAt = 0;
export function showPing(box, list) {
  const ok = list.filter(p => p.st?.mid != null), now = Date.now();
  if (ok.length) {
    const hangs = ok.some(p => p.st.last.at(-1) > 150); // dann öfter nachsehen, damit klar wird, von wo es kommt
    if (now - ownAt > (hangs ? 15_000 : 60_000)) {
      ownAt = Infinity; // erst wieder, wenn diese Messung fertig ist
      ownLine().then(o => { own = o; ok.forEach(p => p.send({ t: 'rc', a: 'ln', ms: o.best, to: o.worst })); }, () => { own = null; }).finally(() => { ownAt = Date.now(); });
    }
    let note = ''; // fürs Protokoll (nur auf diesem PC, ohne Namen)
    if (now - noteAt > (hangs ? 5_000 : 30_000)) { noteAt = now; note = `Ping ${ok.map(p => `${p.st.mid}ms (${p.st.last.join(' ')}) weg=${p.st.vpn ? 'VPN' : 'direkt'} dort=${lineOf(p.uid) || '-'}`).join(' | ')} eigene=${own ? span(own) : '-'}`; }
    desktop?.callAlive?.(note); // hält das WLAN ruhig, solange der Anruf läuft (electron/main.js)
  }
  if (!box) return;
  const ms = ok.length ? Math.round(ok.reduce((sum, p) => sum + p.st.mid, 0) / ok.length) : null;
  box.textContent = ms == null ? '' : `${ms} ms`;
  box.className = `vp-ping ${ms < 80 ? 'good' : ms < 180 ? 'mid' : 'bad'}`;
  const tip = [...ok.map(p => `${p.name}: ${p.st.mid} ms${p.st.vpn ? ' (Umweg über ein VPN, direkt ging es nicht)' : ''}${lineOf(p.uid) && ` · Leitung bei ${p.name}: ${lineOf(p.uid)}`}`), own ? `Deine eigene Leitung: ${span(own)}` : ''].filter(Boolean).join('\n');
  if (box.title !== tip) box.title = tip;
}
