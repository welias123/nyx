// Spiel-Aktivität: erkennt, welches Spiel gerade läuft (Prozessliste + Steam/Epic-Daten)
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// Bekannte Programmnamen (klein, ohne .exe) → Spielname wie in app/js/games.js
const EXE = {
  'fortniteclient-win64-shipping': 'Fortnite', 'valorant-win64-shipping': 'Valorant', 'league of legends': 'League of Legends',
  'cs2': 'Counter-Strike 2', 'gta5': 'Grand Theft Auto V', 'gta5_enhanced': 'Grand Theft Auto V', 'gta5_be': 'Grand Theft Auto V',
  'robloxplayerbeta': 'Roblox', 'r5apex': 'Apex Legends', 'r5apex_dx12': 'Apex Legends', 'cod': 'Call of Duty: Warzone',
  'rocketleague': 'Rocket League', 'fc25': 'EA SPORTS FC 25', 'fc26': 'EA SPORTS FC 26', 'rainbowsix': 'Rainbow Six Siege',
  'rainbowsix_vulkan': 'Rainbow Six Siege', 'rainbowsix_be': 'Rainbow Six Siege', 'overwatch': 'Overwatch 2', 'dota2': 'Dota 2',
  'tslgame': 'PUBG: Battlegrounds', 'rustclient': 'Rust', 'eldenring': 'Elden Ring', 'nightreign': 'Elden Ring Nightreign',
  'rdr2': 'Red Dead Redemption 2', 'cyberpunk2077': 'Cyberpunk 2077', 'witcher3': 'The Witcher 3: Wild Hunt', 'bg3': "Baldur's Gate 3",
  'bg3_dx11': "Baldur's Gate 3", 'hogwartslegacy': 'Hogwarts Legacy', 'marvel-win64-shipping': 'Marvel Rivals',
  'b1-win64-shipping': 'Black Myth: Wukong', 'helldivers2': 'Helldivers 2', 'palworld-win64-shipping': 'Palworld',
  'lethal company': 'Lethal Company', 'phasmophobia': 'Phasmophobia', 'deadbydaylight-win64-shipping': 'Dead by Daylight',
  'among us': 'Among Us', 'fallguys_client_game': 'Fall Guys', 'terraria': 'Terraria', 'stardew valley': 'Stardew Valley',
  'valheim': 'Valheim', 'sotgame': 'Sea of Thieves', 'destiny2': 'Destiny 2', 'warframe.x64': 'Warframe',
  'pathofexile_x64steam': 'Path of Exile', 'pathofexile_x64': 'Path of Exile', 'pathofexilesteam': 'Path of Exile 2',
  'diablo iv': 'Diablo IV', 'gmod': "Garry's Mod", 'left4dead2': 'Left 4 Dead 2', 'portal2': 'Portal 2',
  'hollow_knight': 'Hollow Knight', 'hollow knight silksong': 'Hollow Knight: Silksong', 'hades': 'Hades', 'hades2': 'Hades II',
  'monsterhunterworld': 'Monster Hunter: World', 'monsterhunterwilds': 'Monster Hunter Wilds', 'darksoulsiii': 'Dark Souls III',
  'sekiro': 'Sekiro: Shadows Die Twice', 'lop-win64-shipping': 'Lies of P', 'armoredcore6': 'Armored Core VI',
  'dayz_x64': 'DayZ', 'eurotrucks2': 'Euro Truck Simulator 2', 'factorygame-win64-shipping': 'Satisfactory', 'factorio': 'Factorio',
  'rimworldwin64': 'RimWorld', 'dontstarve_steam_x64': "Don't Starve Together", 'fsd-win64-shipping': 'Deep Rock Galactic',
  'sonsoftheforest': 'Sons of the Forest', 'subnautica': 'Subnautica', 'nms': "No Man's Sky", 'narakabladepoint': 'Naraka: Bladepoint',
  'discovery': 'The Finals', 'aces': 'War Thunder', 'brawlhalla': 'Brawlhalla', 'unturned': 'Unturned', '7daystodie': '7 Days to Die',
  'projectzomboid64': 'Project Zomboid', 'squadgame': 'Squad', 'hll-win64-shipping': 'Hell Let Loose', 'arma3_x64': 'Arma 3',
  'escapefromtarkov': 'Escape from Tarkov', 'huntgame': 'Hunt: Showdown', 'mk12': 'Mortal Kombat 1', 'polaris-win64-shipping': 'Tekken 8',
  'streetfighter6': 'Street Fighter 6', 'p5r': 'Persona 5 Royal', 'ffxiv_dx11': 'Final Fantasy XIV', 'lostark': 'Lost Ark',
  'bf2042': 'Battlefield 2042', 'bf6': 'Battlefield 6', 'forzahorizon5': 'Forza Horizon 5', 'forzahorizon4': 'Forza Horizon 4',
  'ittakestwo': 'It Takes Two', 'splitfiction': 'Split Fiction', 'stray-win64-shipping': 'Stray', 'celeste': 'Celeste',
  'cuphead': 'Cuphead', 'undertale': 'Undertale', 'vampiresurvivors': 'Vampire Survivors', 'balatro': 'Balatro',
  'enshrouded': 'Enshrouded', 'vrising': 'V Rising', 'once_human': 'Once Human', 'starfield': 'Starfield', 'fallout4': 'Fallout 4',
  'fallout76': 'Fallout 76', 'skyrimse': 'The Elder Scrolls V: Skyrim', 'detroitbecomehuman': 'Detroit: Become Human',
  're4': 'Resident Evil 4', 're8': 'Resident Evil Village', 'dyinglightgame': 'Dying Light', 'dyinglightgame_x64_rwdi': 'Dying Light 2',
  'readyornot-win64-shipping': 'Ready or Not', 'doometernalx64vk': 'DOOM Eternal', 'titanfall2': 'Titanfall 2',
  'payday2_win32_release': 'Payday 2', 'payday3client-win64-shipping': 'Payday 3', 'golf with your friends': 'Golf With Your Friends',
  'pummel party': 'Pummel Party', 'gang beasts': 'Gang Beasts', 'human': 'Human: Fall Flat', 'overcooked2': 'Overcooked! 2',
  'risk of rain 2': 'Risk of Rain 2', 'maine-win64-shipping': 'Grounded', 'chivalry2-win64-shipping': 'Chivalry 2', 'forhonor': 'For Honor',
  'geometrydash': 'Geometry Dash', 'gow': 'God of War', 'gowr': 'God of War Ragnarök', 'spider-man2': "Marvel's Spider-Man 2",
  'spider-man': "Marvel's Spider-Man Remastered", 'ghostoftsushima': 'Ghost of Tsushima', 'tlou-i': 'The Last of Us Part I',
  'horizonzerodawn': 'Horizon Zero Dawn', 'haloinfinite': 'Halo Infinite', 'pioneergame': 'Arc Raiders', 'borderlands4': 'Borderlands 4',
  'borderlands3': 'Borderlands 3', 'sandfall-win64-shipping': 'Clair Obscur: Expedition 33', 'kingdomcome': 'Kingdom Come: Deliverance II',
  'acshadows': "Assassin's Creed Shadows", 'acvalhalla': "Assassin's Creed Valhalla", 'genshinimpact': 'Genshin Impact',
  'yuanshen': 'Genshin Impact', 'starrail': 'Honkai: Star Rail', 'zenlesszonezero': 'Zenless Zone Zero', 'wow': 'World of Warcraft',
  'hearthstone': 'Hearthstone', 'sc2_x64': 'StarCraft II', 'osu!': 'osu!', 'ts4_x64': 'The Sims 4', 'needforspeedheat': 'Need for Speed Heat',
  'needforspeedunbound': 'Need for Speed Unbound', 'f1_25': 'F1 25', 'nba2k25': 'NBA 2K25', 'madden25': 'Madden NFL 25',
  'sparkingzero-win64-shipping': 'Dragon Ball: Sparking! Zero', 'schedule i': 'Schedule I', 'repo': 'R.E.P.O.', 'peak': 'Peak',
  'minecraft.windows': 'Minecraft', 'ark': 'ARK: Survival Evolved', 'theforest': 'The Forest', 'raft': 'Raft',
};
// Programme mit allgemeinen Namen → nur über den Fenstertitel oder Ordner erkennen
const BY_TITLE = [
  { exe: /^javaw?$/, title: /^Minecraft/i, game: 'Minecraft' },
  { exe: /^client-win64-shipping$/, path: /wuthering/i, game: 'Wuthering Waves' },
  { exe: /^fivem_.*gtaprocess$/, game: 'Grand Theft Auto V' },
];
// Keine Spiele (Tools aus Steam usw.)
const NOT_GAMES = new Set([431960, 228980, 250820, 993090, 629520, 1905180, 1325860, 365670, 431730, 1070560, 1391110, 1628350, 2180100]);
const NOT_GAME_DIRS = /^(wallpaper_engine|steamworks shared|steamvr|lossless scaling|soundpad|obs studio|vtube studio|blender|aseprite|steam controller configs|steamlinuxruntime.*|proton.*)$/i;

// ---- Steam: welches Spiel liegt in welchem Ordner? ----
const steamLibs = new Map(); // ...\steamapps → { at, dirs: Map(installdir lower → {appid, name}) }
function steamLib(lib) {
  const c = steamLibs.get(lib);
  if (c && Date.now() - c.at < 5 * 60000) return c.dirs;
  const dirs = new Map();
  try {
    for (const f of fs.readdirSync(lib)) {
      if (!/^appmanifest_\d+\.acf$/i.test(f)) continue;
      const t = fs.readFileSync(path.join(lib, f), 'utf8');
      const appid = Number(t.match(/"appid"\s+"(\d+)"/i)?.[1]);
      const name = t.match(/"name"\s+"([^"]+)"/i)?.[1];
      const dir = t.match(/"installdir"\s+"([^"]+)"/i)?.[1];
      if (appid && dir) dirs.set(dir.toLowerCase(), { appid, name: name || dir });
    }
  } catch {}
  steamLibs.set(lib, { at: Date.now(), dirs });
  return dirs;
}

// ---- Epic Games ----
let epic = { at: 0, list: [] };
function epicGames() {
  if (Date.now() - epic.at < 5 * 60000) return epic.list;
  const list = [];
  const dir = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests');
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.item')) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        if (j.InstallLocation && j.DisplayName && !/unreal engine/i.test(j.DisplayName)) list.push({ loc: j.InstallLocation.toLowerCase().replace(/[\\/]+$/, '') + '\\', name: j.DisplayName });
      } catch {}
    }
  } catch {}
  epic = { at: Date.now(), list };
  return list;
}

// Ein Prozess → Spiel (oder null)
function identify(p) {
  const exe = (p.name || '').toLowerCase();
  const file = (p.path || '').toLowerCase();
  const steam = file.match(/^(.*\\steamapps)\\common\\([^\\]+)\\/i);
  if (steam && !NOT_GAME_DIRS.test(steam[2])) {
    const hit = steamLib(steam[1]).get(steam[2].toLowerCase());
    if (hit && !NOT_GAMES.has(hit.appid)) return { name: EXE[exe] || hit.name, appid: hit.appid, exe };
  }
  if (EXE[exe]) return { name: EXE[exe], appid: null, exe };
  for (const r of BY_TITLE) {
    if (!r.exe.test(exe)) continue;
    if (r.title && !r.title.test(p.title || '')) continue;
    if (r.path && !r.path.test(file)) continue;
    return { name: r.game, appid: null, exe };
  }
  if (file) {
    const e = epicGames().find(g => file.startsWith(g.loc));
    if (e) return { name: e.name, appid: null, exe };
  }
  return null;
}

// Prozesse mit sichtbarem Fenster (Name | Pfad | Fenstertitel)
// Normalerweise über NyxProcs.exe: läuft dauerhaft und braucht pro Suchlauf nur ein paar Millisekunden.
// (Vorher wurde alle 20 s ein ganzes PowerShell gestartet – ~0,7 s Prozessorzeit, das ließ Spiel und Stream ruckeln.)
let helper = null;
function helperPath() {
  try {
    const { app } = require('electron');
    const p = app?.isPackaged ? path.join(process.resourcesPath, 'NyxProcs.exe') : path.join(__dirname, '..', 'native', 'NyxProcs.exe');
    return fs.existsSync(p) ? p : null;
  } catch { return null; }
}
let turn = Promise.resolve(); // immer nur eine Anfrage gleichzeitig
function scanWithHelper(cmd = 'scan') { return (turn = turn.then(() => askHelper(cmd), () => askHelper(cmd))); }
function askHelper(cmd) {
  const exe = helperPath();
  if (!exe) return Promise.resolve(null);
  if (!helper) {
    const cp = spawn(exe, [String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    helper = { cp, buf: '', wait: null };
    cp.stdout.setEncoding('utf8');
    cp.stdout.on('data', d => {
      const h = helper; if (!h || h.cp !== cp) return;
      h.buf += d;
      for (;;) {
        const m = /(^|\n)END\r?\n/.exec(h.buf);
        if (!m) break;
        const text = h.buf.slice(0, m.index);
        h.buf = h.buf.slice(m.index + m[0].length);
        const w = h.wait; h.wait = null; w?.(text);
      }
    });
    const gone = () => { if (helper?.cp === cp) { helper.wait?.(null); helper = null; } };
    cp.on('exit', gone); cp.on('error', gone);
  }
  const h = helper;
  return new Promise(resolve => {
    const t = setTimeout(() => { if (h.wait) { h.wait = null; resolve(null); } }, 5000);
    h.wait = text => { clearTimeout(t); resolve(text); };
    try { h.cp.stdin.write(cmd + '\n'); } catch { clearTimeout(t); h.wait = null; resolve(null); }
  });
}
function stopHelper() { const h = helper; helper = null; if (h) { try { h.cp.stdin.end(); } catch {} setTimeout(() => { try { h.cp.kill(); } catch {} }, 1000); } }
const parseLines = out => String(out || '').split(/\r?\n/).filter(Boolean).map(l => {
  const [name, p, ...t] = l.split('|');
  return { name, path: p, title: t.join('|') };
});

// Alle normalen Fenster (für „Play Game by Stream“)
async function listWindows() {
  const out = await scanWithHelper('windows');
  if (!timer) stopHelper(); // Spiel-Aktivität aus? Dann nicht im Hintergrund weiterlaufen lassen
  return String(out || '').split(/\r?\n/).filter(Boolean).map(l => {
    const [hwnd, pid, x, y, name, p, ...t] = l.split('|');
    return { hwnd, pid: Number(pid), x: Number(x), y: Number(y), name, path: p, title: t.join('|') };
  }).filter(w => /^\d+$/.test(w.hwnd));
}

// Ersatzweg, falls NyxProcs.exe fehlt
const PS = "$ErrorActionPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8;Get-Process | ?{$_.MainWindowHandle -ne 0} | %{$_.ProcessName+'|'+$_.Path+'|'+$_.MainWindowTitle}";
async function listProcesses() {
  const viaHelper = await scanWithHelper();
  if (viaHelper != null) return parseLines(viaHelper);
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS],
      { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
        if (err && !out) return resolve(null);
        resolve(parseLines(out));
      });
  });
}

async function detect() {
  const procs = await listProcesses();
  if (!procs) return undefined; // Fehler → nichts ändern
  for (const p of procs) {
    const g = identify(p);
    if (g) return g;
  }
  return null;
}

let timer = null, current = null, busy = false, sendFn = null;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    const g = await detect();
    if (g === undefined) return;
    if ((g?.name || null) !== (current?.name || null)) { current = g; sendFn?.(current); }
  } finally { busy = false; }
}
function start(send) {
  sendFn = send;
  if (timer) { send(current); return; }
  timer = setInterval(tick, 20000);
  tick();
}
function stop() { clearInterval(timer); timer = null; current = null; stopHelper(); }

module.exports = { start, stop, get: () => current, identify, detect, listWindows };
