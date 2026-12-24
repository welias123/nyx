// Erst direkt, VPN nur im Notfall (Anruf, Lobby, Play Game by Stream, Dateien)
//
// Viele haben zum Zocken ein VPN wie Radmin oder Hamachi an. Für WebRTC sieht das aus wie ein gemeinsames Heimnetz, und das nimmt es immer zuerst.
// In Wirklichkeit ist es ein Umweg. Radmin schickt dabei alles per TCP: Geht ein Paket verloren, wartet alles dahinter. Gemessen am 24.12.2026:
// Ping im Schnitt 200 bis 400 ms statt 40 bis 130 ms, und eine Datei kam nur mit 0,3 MB/s an.
// Darum bekommen VPN-Adressen hier den letzten Platz. Es reicht, wenn einer der beiden das macht. Klappt der direkte Weg nicht, geht es weiter über das VPN.

// Radmin 26.x und fdfd:, Hamachi 25.x und 2620:9b:, Tailscale 100.64 bis 100.127 und fd7a:115c:, Teredo 2001:0:
const VPN = /^(2[56]\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|fdfd:|2620:0?9b:|fd7a:115c:|2001:0{0,4}:)/i;
export const isVpn = ip => VPN.test(ip || '');

// Eine Zeile „candidate:<…> 1 udp <Rang> <Adresse> <Port> typ …“. WebRTC vergleicht erst die Kosten (WLAN hat 10, LAN 0), dann den Rang
function last(line) {
  const p = line.split(' ');
  if (p.length < 8 || !isVpn(p[4])) return line;
  p[3] = Math.max(1, p[3] % 2 ** 24);
  const i = p.indexOf('network-cost');
  if (i > 0) p[i + 1] = 900; else p.push('network-cost', 900);
  return p.join(' ');
}
// Nimmt eine Adresse ({ candidate }), eine Beschreibung ({ type, sdp }) oder den reinen Text
export const direct = x => (typeof x === 'string' ? x.replace(/^(a=)?candidate:[^\r\n]*/gm, last)
  : x?.candidate ? { ...x, candidate: direct(x.candidate) }
  : x?.sdp ? { type: x.type, sdp: direct(x.sdp) } : x);
