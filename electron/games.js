// „Play Game by Stream“: Welche Spiele laufen gerade, und lassen sie sich überhaupt fremdsteuern?
// Der Hauptprozess führt diese Liste selbst. Gestreamt und gesteuert werden kann nur, was hier drinsteht –
// Browser, Chats, Explorer, Eingabeaufforderung, Passwort-Programme usw. sind nie dabei.
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const activity = require('./activity');

const NEVER = new Set(`nyx electron explorer applicationframehost systemsettings searchhost startmenuexperiencehost shellexperiencehost textinputhost lockapp
taskmgr regedit mmc cmd powershell pwsh powershell_ise windowsterminal openconsole conhost wt mstsc control rundll32 msiexec notepad notepad++ wordpad
chrome msedge msedgewebview2 brave firefox opera opera_gx vivaldi iexplore arc zen librewolf waterfox tor thunderbird outlook olk hxoutlook winword excel powerpnt onenote
discord discordptb discordcanary slack teams ms-teams whatsapp whatsapp.root telegram signal skype zoom element claude chatgpt code cursor devenv idea64 rider64
steam steamwebhelper epicgameslauncher epicwebhelper battle.net eadesktop ealauncher origin ubisoftconnect upc uplaywebcore galaxyclient riotclientux riotclientuxrender riotclientservices
playnite.desktopapp playnite.fullscreenapp xboxpcapp gamebar gamebarftserver obs64 obs32 streamlabs spotify vlc nvidia~overlay nvidia~app nvcplui radeonsoftware crosshairx
keepass keepassxc 1password bitwarden dashlane lastpass protonpass onedrive dropbox lghub icue steelseriesggclient razer~synapse synapse3 msiafterburner rtss`
  .split(/[ \n]+/).map(s => s.replace('~', ' ')));

// Anti-Cheat am Ordner des Spiels erkennen. Nyx umgeht so etwas nicht, sondern warnt nur davor.
const AC_FILES = [[/^easyanticheat|^start_protected_game/i, 'Easy Anti-Cheat'], [/^battleye|^be(service|launcher)/i, 'BattlEye'], [/^eaanticheat/i, 'EA Anti-Cheat'],
  [/^gameguard/i, 'GameGuard'], [/^xigncode/i, 'XIGNCODE3'], [/^anticheatexpert/i, 'Anti-Cheat Expert'], [/^faceit/i, 'FACEIT']];
const AC_EXE = { 'valorant-win64-shipping': 'Riot Vanguard', 'league of legends': 'Riot Vanguard', cod: 'Ricochet', overwatch: 'Blizzard Anti-Cheat' };
const LIBRARY = /^(common|games?|spiele|xboxgames|windowsapps|programs|epic games|program files.*|[a-z]:\\?)$/i;
function antiCheat(exe, file) {
  if (AC_EXE[exe]) return AC_EXE[exe];
  let dir = file ? path.dirname(file) : '';
  for (let i = 0; i < 5 && dir && dir !== path.dirname(dir) && !LIBRARY.test(path.basename(dir)); i++, dir = path.dirname(dir)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch {}
    for (const n of names) { const hit = AC_FILES.find(([re]) => re.test(n)); if (hit) return hit[1]; }
  }
  return null;
}

let games = new Map(); // Fenster-Nummer → Spiel
async function list() {
  const wins = await activity.listWindows();
  const next = new Map();
  for (const w of wins || []) {
    const exe = w.name.toLowerCase();
    if (NEVER.has(exe) || w.pid === process.pid) continue;
    const g = activity.identify(w);
    let icon = null;
    if (!g && w.path) { try { icon = (await app.getFileIcon(w.path, { size: 'normal' })).toDataURL(); } catch {} }
    next.set(w.hwnd, {
      id: w.hwnd, pid: w.pid, x: w.x, y: w.y, name: String(g?.name || w.title || w.name).slice(0, 60), title: String(w.title).slice(0, 80),
      appid: g?.appid || null, known: !!g, ac: antiCheat(exe, w.path), icon,
    });
  }
  games = next;
  return [...games.values()].map(({ id, name, title, appid, known, ac, icon }) => ({ id, name, title, appid, known, ac, icon }))
    .sort((a, b) => b.known - a.known);
}

module.exports = { list, get: id => games.get(String(id)) || null, antiCheat };
