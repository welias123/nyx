// Nyx – Electron Hauptprozess (Fenster, Tray, Bildschirm-Auswahl, Hotkeys, Updates)
const {
  app, BrowserWindow, ipcMain, protocol, net, session, desktopCapturer, screen,
  Tray, Menu, nativeImage, shell, globalShortcut, Notification,
} = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const activity = require('./activity');
const remote = require('./remote');
const games = require('./games');
const { setupFiles, serveShared } = require('./files');

const APP_DIR = path.join(__dirname, '..', 'app');
const ICON = path.join(APP_DIR, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const TRAY_ICON = path.join(APP_DIR, 'assets', 'tray.png');

let win = null;
let tray = null;
let quitting = false;
let pendingSource = null; // vom Nutzer im eigenen Auswähler gewählte Quelle

// ---------- Einladungslinks nyx://invite/CODE (z. B. von der Website) ----------
let pendingLink = null;
function parseDeepLink(argv) {
  const url = (argv || []).find(a => typeof a === 'string' && /^nyx:\/\/invite\//i.test(a));
  const code = url?.match(/^nyx:\/\/invite\/([A-Za-z0-9]{4,16})/i)?.[1];
  return code ? { type: 'invite', code } : null;
}
function deliverLink(link) {
  if (!link) return;
  if (win && !win.webContents.isLoading()) win.webContents.send('deeplink', link);
  else pendingLink = link;
}

// ---------- Nur eine Instanz ----------
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.on('second-instance', (e, argv) => { showWindow(); deliverLink(parseDeepLink(argv)); });
pendingLink = parseDeepLink(process.argv);
if (app.isPackaged) app.setAsDefaultProtocolClient('nyx');

// Test-/Entwickler-Starts bekommen eine eigene ID, damit Windows sich nie das Electron-Icon für Nyx merkt
app.setAppUserModelId(app.isPackaged ? 'app.nyx.desktop' : 'app.nyx.desktop.dev');
// Für flüssiges Streaming: kein Drosseln, wenn das Fenster im Hintergrund ist
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
// (1.3.8 hatte hier die Bitratensteuerung an NVENC/AMF übergeben – damit ließ der Encoder aber Bilder aus
//  (44–56 statt 60 FPS). Chromiums eigene Steuerung liefert gleichmäßige 60 FPS, darum bleibt sie.)

// ---- Start-Einstellungen (wirken erst nach einem Neustart): userData/start-flags.json ----
const flagsFile = () => path.join(app.getPath('userData'), 'start-flags.json');
function readStartFlags() { try { return JSON.parse(fs.readFileSync(flagsFile(), 'utf8')) || {}; } catch { return {}; } }
const startFlags = readStartFlags();
// Streams von Freunden über den PROZESSOR dekodieren (Standard). Grund: Läuft nebenbei ein Spiel, ist die
// Grafikkarte voll und ihr Video-Dekoder kommt nicht hinterher -> Bilder werden weggeworfen, das Bild stockt
// und muss ständig neu angefordert werden. Gemessen mit Spiel-Last: Grafikkarte 9–47 von 60 Bildern, Prozessor 60 von 60.
if (!startFlags.hwDecode) app.commandLine.appendSwitch('disable-accelerated-video-decode');
// Feste Untergrenze für Video: Der Encoder bekommt nie weniger als 3,5 Mbit/s, auch wenn WebRTC nach einem kurzen
// Paketverlust die Bandbreite viel zu tief schätzt (gemessen fiel das Ziel sonst auf 0,1–0,8 Mbit/s -> pixelig, kaum Bilder).
// Getestet auf einer nachgebauten 8-Mbit/s-Leitung: ohne 2,2–2,7 Mbit/s Tiefstwert, mit Untergrenze nie unter 3,5.
// ForceSendPlayoutDelay: „Play Game by Stream“ zeigt jedes Bild sofort. Normale Streams handeln das nie aus (boostSdp in call.js).
// max_ms muss 0 sein: Steht dort mehr, schaltet Chromium beim Zuschauer eine Warteschlange ein, die fest mit 60 Bildern pro Sekunde rechnet
// (LowLatencyVideoRendererAlgorithm). Bei 120 FPS lagen darin bis zu 7 Bilder: 40 ms und mehr extra, Sprünge, und nie mehr als 60 FPS zu sehen.
app.commandLine.appendSwitch('force-fieldtrials', 'WebRTC-Video-MinVideoBitrate/Enabled,vp8_br:3500kbps,vp9_br:3500kbps,h264_br:3500kbps,av1_br:1500kbps/WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:0/WebRTC-FlexFEC-03-Advertised/Enabled/WebRTC-FlexFEC-03/Enabled/');

// AV1 von der Grafikkarte kodieren lassen (in Chromium noch aus). Viel besseres Bild bei gleicher Leitung; benutzt wird es nur, wenn es hier wirklich geht (codec.js).
app.commandLine.appendSwitch('enable-features', 'WebRtcAV1HWEncode');

// Eigenes Protokoll nyx:// – lädt die App-Dateien wie eine echte Webseite (für Module, IndexedDB usw.)
protocol.registerSchemesAsPrivileged([{
  scheme: 'nyx',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true },
}]);

function registerProtocol() {
  protocol.handle('nyx', req => {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith('/__shared/')) return serveShared(req); // Dateien, die von hier aus direkt an Freunde gehen
    let rel = decodeURIComponent(pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(APP_DIR, rel));
    if (!file.startsWith(APP_DIR)) return new Response('Forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

// ---------- Fenster ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: 940, minHeight: 600,
    frame: false,
    backgroundColor: '#09080d',
    show: false,
    icon: ICON,
    title: 'Nyx',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // Anrufe & Streams laufen weiter, wenn minimiert
      spellcheck: true,
    },
  });

  win.loadURL('nyx://app/index.html' + (process.env.NYX_EMULATOR ? '?emulator' : ''));
  win.once('ready-to-show', () => win.show());

  win.on('maximize', () => win.webContents.send('win:maximized', true));
  win.on('unmaximize', () => win.webContents.send('win:maximized', false));
  win.on('focus', () => win.flashFrame(false));

  // Schließen = in den Tray minimieren (wie Discord)
  win.on('close', e => {
    if (!quitting) { e.preventDefault(); win.hide(); }
  });

  // Links im Standard-Browser öffnen
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url.startsWith('nyx://app/')) return;
    e.preventDefault();
    const link = parseDeepLink([url]);
    if (link) deliverLink(link);
    else if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });

  // Seite neu geladen oder abgestürzt → es gibt keinen Anruf mehr, also auch keine Fernsteuerung
  win.webContents.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) remote.reset(); });
  win.webContents.on('render-process-gone', () => remote.reset());

  // DevTools mit Strg+Umschalt+I
  win.webContents.on('before-input-event', (e, input) => {
    if (remote.isViewing()) return; // Fernsteuerung: F5 & Co. gehören dem anderen PC
    if (input.type === 'keyDown' && input.control && input.shift && input.key.toLowerCase() === 'i') {
      win.webContents.toggleDevTools(); e.preventDefault();
    }
    if (input.type === 'keyDown' && input.key === 'F5') { win.webContents.reload(); e.preventDefault(); }
  });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

function createTray() {
  const img = nativeImage.createFromPath(TRAY_ICON);
  tray = new Tray(img.isEmpty() ? nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }) : img);
  tray.setToolTip('Nyx');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Nyx öffnen', click: showWindow },
    { type: 'separator' },
    { label: 'Mikrofon stumm/an', click: () => win?.webContents.send('hotkey', 'mute') },
    { label: 'Taub schalten', click: () => win?.webContents.send('hotkey', 'deafen') },
    { type: 'separator' },
    { label: 'Beenden', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

// ---------- Rechte (Mikrofon, Kamera, Benachrichtigungen, Bildschirm) ----------
function setupPermissions() {
  const ses = session.defaultSession;
  const allowed = new Set(['media', 'notifications', 'display-capture', 'fullscreen', 'clipboard-sanitized-write', 'clipboard-read', 'speaker-selection',
    'pointerLock', 'keyboardLock']); // Maus und Esc-Taste beim Spielen auf dem PC eines Freundes
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(allowed.has(perm)));
  ses.setPermissionCheckHandler((wc, perm) => allowed.has(perm));

  // Fallback für getDisplayMedia(): nimmt die Quelle, die im Nyx-Auswähler gewählt wurde
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] });
      const wanted = pendingSource && sources.find(s => s.id === pendingSource.id);
      const src = wanted || sources.find(s => s.display_id === String(screen.getPrimaryDisplay().id)) || sources[0];
      const audio = pendingSource?.audio && process.platform === 'win32' ? 'loopback' : undefined;
      pendingSource = null;
      callback(audio ? { video: src, audio } : { video: src });
    } catch (e) {
      console.error(e);
      callback({});
    }
  });
}

// ---------- IPC ----------
// ---------- Bildschirm über die Grafikkarte aufnehmen (wie Discord/OBS) ----------
// NyxCapture.exe holt das Bild per DXGI direkt aus der GPU, die Grafikkarte verkleinert es.
// Die fertigen Bilder gehen über einen lokalen Mini-Server (nur 127.0.0.1, geheimer Link) an Nyx.
let gpuCap = null;
const helperExe = name => app.isPackaged ? path.join(process.resourcesPath, name) : path.join(__dirname, '..', 'native', name);
// Während gestreamt wird: Nyx (Hauptprozess, Fenster, Grafikprozess) bekommt beim Prozessor Vorrang vor
// dem Spiel. Danach wieder normal. Den Vorrang auf der Grafikkarte setzt NyxCapture.exe (und nimmt ihn zurück).
const nyxPids = wc => [process.pid, wc?.getOSProcessId?.(), ...app.getAppMetrics().filter(m => m.type === 'GPU').map(m => m.pid)].filter(p => p > 0);
let boostedPids = [];
function setNyxPriority(pids, on) {
  for (const p of pids) { try { os.setPriority(p, on ? os.constants.priority.PRIORITY_ABOVE_NORMAL : os.constants.priority.PRIORITY_NORMAL); } catch {} }
}
function stopGpuCap() {
  const g = gpuCap; gpuCap = null;
  if (!g) return;
  setNyxPriority(boostedPids, false); boostedPids = [];
  try { g.cp.stdin.end(); } catch {} // NyxCapture setzt dann den Grafik-Vorrang zurück und beendet sich
  const t = setTimeout(() => { try { g.cp.kill(); } catch {} }, 1500);
  g.cp.once('exit', () => clearTimeout(t));
  try { g.server.close(); } catch {}
}
// ---- Stream-Protokoll: %APPDATA%\Nyx\stream-log.txt (bleibt auf diesem PC) ----
let logChecks = 0, lastStream = 0;
function appendStreamLog(s, stream = true) {
  if (stream) lastStream = Date.now(); // kommt jede Sekunde, solange gestreamt, zugeschaut oder gespielt wird
  if (typeof s !== 'string' || !s || s.length > 50000) return;
  const f = path.join(app.getPath('userData'), 'stream-log.txt');
  if (++logChecks % 30 === 1) { try { if (fs.statSync(f).size > 3e6) fs.renameSync(f, f.replace(/\.txt$/, '-alt.txt')); } catch {} }
  fs.appendFile(f, s + '\n', () => {});
}

// ---- Im Anruf: das WLAN ruhig halten (native/NyxWlan.cs), damit der Ping nicht springt ----
// Die App meldet sich jede Sekunde, solange sie mit jemandem verbunden ist. Bleibt das aus, ist der Anruf vorbei.
let wlan = null, wlanEnd = null; // wlan: false = in diesem Anruf schon versucht
function callAlive(note) {
  if (note) appendStreamLog(`${new Date().toLocaleTimeString('de-DE')} ${note}`, false);
  clearTimeout(wlanEnd); wlanEnd = setTimeout(stopWlan, 15_000);
  if (wlan !== null) return;
  wlan = false;
  const exe = helperExe('NyxWlan.exe');
  if (!fs.existsSync(exe)) return;
  try {
    const cp = spawn(exe, [String(process.pid)], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    cp.on('error', () => {}); cp.stdin.on('error', () => {});
    cp.stdout.on('data', d => { for (const l of String(d).split(/\r?\n/)) if (/^WLAN /.test(l)) appendStreamLog(`${new Date().toLocaleTimeString('de-DE')} ${l.slice(0, 40)}`, false); });
    wlan = cp;
  } catch {}
}
function stopWlan() { clearTimeout(wlanEnd); if (wlan) wlan.stdin.end(); wlan = null; } // es beendet sich dann selbst, Windows stellt das WLAN zurück

function startGpuCap(o, wc) {
  stopGpuCap();
  const exe = helperExe('NyxCapture.exe');
  if (!fs.existsSync(exe)) return Promise.resolve({ error: 'NyxCapture.exe fehlt' });
  return new Promise(resolve => {
    let done = false, err = '';
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const gpuPids = app.getAppMetrics().filter(m => m.type === 'GPU').map(m => m.pid);
    const args = [String(process.pid), String(Math.round(o.x)), String(Math.round(o.y)), String(o.h | 0), String(o.fps | 0), o.cursor === false ? '0' : '1', gpuPids.join(',') || '0'];
    if (o.game) args.push(o.game); // „Play Game by Stream“: nur das Fenster dieses Spiels
    const cp = spawn(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const token = crypto.randomBytes(16).toString('hex');
    const server = http.createServer((req, res) => {
      if (req.url !== '/' + token || gpuCap?.cp !== cp || gpuCap.taken) { res.writeHead(404); res.end(); return; }
      gpuCap.taken = true;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
      cp.stdout.pipe(res);
      res.on('close', () => { if (gpuCap?.cp === cp) stopGpuCap(); });
    });
    gpuCap = { cp, server, taken: false };
    cp.stderr.on('data', d => {
      err += d;
      // Wechselt die Aufnahme den Weg (NyxCapture.Quick.cs), steht das im Stream-Protokoll
      for (const l of String(d).split(/\r?\n/)) if (/^(WEG|LANGSAM|NEU) /.test(l)) appendStreamLog(`${new Date().toLocaleTimeString('de-DE')} Aufnahme ${l.slice(0, 200)}`);
      const m = /OK (\d+) (\d+) (\d+)/.exec(err);
      if (m && !done) server.listen(0, '127.0.0.1', () => {
        if (gpuCap?.cp === cp) { boostedPids = nyxPids(wc); setNyxPriority(boostedPids, true); }
        finish({ url: `http://127.0.0.1:${server.address().port}/${token}`, w: +m[1], h: +m[2], hz: +m[3], prio: (/PRIO (.*)/.exec(err) || [])[1] || '' });
      });
      else if (/FEHLER/.test(err)) finish({ error: err.trim() });
    });
    cp.on('error', e => { finish({ error: String(e) }); if (gpuCap?.cp === cp) stopGpuCap(); });
    cp.on('exit', () => { finish({ error: err.trim() || 'beendet' }); if (gpuCap?.cp === cp) stopGpuCap(); });
    setTimeout(() => { if (!done) { finish({ error: 'Zeitüberschreitung' }); if (gpuCap?.cp === cp) stopGpuCap(); } }, 5000);
  });
}

// ---------- PC-Ton ohne Nyx (kein Echo der eigenen Stimme im Stream) ----------
// NyxAudio.exe nimmt den ganzen PC-Sound auf, aber ohne alles, was Nyx selbst abspielt.
let sysAudio = null;
const sysAudioExe = () => app.isPackaged ? path.join(process.resourcesPath, 'NyxAudio.exe') : path.join(__dirname, '..', 'native', 'NyxAudio.exe');
function stopSysAudio() {
  const p = sysAudio; sysAudio = null;
  if (!p) return;
  try { p.stdin.end(); } catch {}
  try { p.kill(); } catch {}
}
function startSysAudio(wc, gamePid = 0) {
  stopSysAudio();
  const exe = sysAudioExe();
  if (process.platform !== 'win32' || !fs.existsSync(exe)) return Promise.resolve(false);
  return new Promise(resolve => {
    let done = false, rest = null;
    const finish = ok => { if (done) return; done = true; if (!ok) stopSysAudio(); resolve(ok); };
    const p = spawn(exe, gamePid ? [String(process.pid), String(gamePid)] : [String(process.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    sysAudio = p;
    p.stderr.on('data', d => { const s = d.toString(); if (s.includes('OK')) finish(true); else if (s.includes('FEHLER')) { console.warn('NyxAudio:', s.trim()); finish(false); } });
    p.stdout.on('data', d => {
      if (sysAudio !== p || wc.isDestroyed()) return;
      const b = rest ? Buffer.concat([rest, d]) : d;
      const n = b.length - (b.length % 4); // nur ganze Stereo-Samples weitergeben
      rest = n < b.length ? Buffer.from(b.subarray(n)) : null;
      if (n) wc.send('sysaudio:data', b.subarray(0, n));
    });
    p.on('error', () => finish(false));
    p.on('exit', () => { if (sysAudio === p) sysAudio = null; finish(false); });
    setTimeout(() => finish(false), 4000);
  });
}

function setupIpc() {
  // game: true = nur das Spiel, für das der Besitzer gerade „Erlauben“ geklickt hat (welches, weiß nur der Hauptprozess)
  ipcMain.handle('sysaudio:start', (e, o) => { const g = o?.game && remote.game(); return o?.game && !g ? false : startSysAudio(e.sender, g?.pid); });
  ipcMain.handle('gpucap:start', (e, o) => {
    if (!o?.game) return startGpuCap({ ...o, game: null }, e.sender);
    const g = remote.game();
    return g ? startGpuCap({ x: 0, y: 0, h: 1080, fps: o.fps === 120 ? 120 : 60, cursor: false, game: g.id }, e.sender) : { error: 'kein Spiel erlaubt' };
  });
  ipcMain.handle('play:games', () => games.list());
  ipcMain.on('gpucap:stop', () => stopGpuCap());
  ipcMain.on('streamlog:write', (e, s) => appendStreamLog(s));
  ipcMain.on('call:alive', (e, note) => callAlive(typeof note === 'string' ? note.slice(0, 2000) : ''));
  ipcMain.handle('flags:get', () => ({ saved: readStartFlags(), active: startFlags }));
  ipcMain.handle('flags:set', (e, k, v) => {
    if (!['hwDecode'].includes(k)) return false;
    const f = readStartFlags(); f[k] = !!v;
    try { fs.writeFileSync(flagsFile(), JSON.stringify(f)); return true; } catch { return false; }
  });
  ipcMain.on('app:restart', () => { app.relaunch(); app.quit(); });
  ipcMain.on('activity:start', e => { const wc = e.sender; activity.start(g => { if (!wc.isDestroyed()) wc.send('activity:changed', g); }); });
  ipcMain.on('activity:stop', () => activity.stop());
  remote.setup({ getWin: () => win, helperExe, getGame: games.get });
  ipcMain.on('media:start', e => startMedia(e.sender));
  ipcMain.on('media:stop', () => stopMedia());
  ipcMain.on('sysaudio:stop', () => stopSysAudio());
  ipcMain.on('win:minimize', () => win?.minimize());
  ipcMain.on('win:maximize', () => { if (!win) return; win.isMaximized() ? win.unmaximize() : win.maximize(); });
  ipcMain.on('win:close', () => win?.close());
  ipcMain.handle('win:isMaximized', () => !!win?.isMaximized());
  ipcMain.on('win:flash', (e, on) => { if (win && !win.isFocused()) win.flashFrame(!!on); });
  ipcMain.on('win:show', () => showWindow());
  ipcMain.on('win:badge', (e, count) => {
    if (!win) return;
    win.setOverlayIcon(count > 0 ? nativeImage.createFromPath(path.join(APP_DIR, 'assets', 'badge.png')) : null, count > 0 ? `${count} ungelesen` : '');
  });

  // Alle Bildschirme & Fenster für den eigenen Auswähler
  ipcMain.handle('screen:sources', async () => {
    const displays = screen.getAllDisplays();
    const primaryId = String(screen.getPrimaryDisplay().id);
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'], thumbnailSize: { width: 480, height: 270 }, fetchWindowIcons: true,
    });
    let screenNo = 0;
    return sources
      .filter(s => !s.name.startsWith('Nyx') || s.id.startsWith('screen'))
      .map(s => {
        const isScreen = s.id.startsWith('screen');
        const d = isScreen ? displays.find(x => String(x.id) === s.display_id) : null;
        if (isScreen) screenNo++;
        return {
          id: s.id,
          type: isScreen ? 'screen' : 'window',
          name: isScreen ? `Bildschirm ${screenNo}` : s.name,
          primary: isScreen && s.display_id === primaryId,
          width: d ? Math.round(d.size.width * d.scaleFactor) : null,
          height: d ? Math.round(d.size.height * d.scaleFactor) : null,
          hz: d?.displayFrequency || null,
          pt: d ? screen.dipToScreenPoint({ x: d.bounds.x + Math.floor(d.bounds.width / 2), y: d.bounds.y + Math.floor(d.bounds.height / 2) }) : null,
          thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL(),
          icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
        };
      })
      .sort((a, b) => (a.type === b.type ? (b.primary - a.primary) : a.type === 'screen' ? -1 : 1));
  });
  ipcMain.handle('screen:select', (e, src) => { pendingSource = src; return true; });

  // Autostart
  ipcMain.handle('autostart:get', () => app.getLoginItemSettings().openAtLogin);
  ipcMain.handle('autostart:set', (e, on) => { app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] }); return !!on; });

  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.on('app:quit', () => { quitting = true; app.quit(); });

  // Einladungslink, mit dem Nyx gestartet wurde (App holt ihn ab, sobald sie bereit ist)
  ipcMain.handle('deeplink:take', () => { const l = pendingLink; pendingLink = null; return l; });

  // Cover-Suche für Animes, Filme & Serien
  ipcMain.handle('media:search', async (e, { kind, q } = {}) => {
    if (!MEDIA[kind] || typeof q !== 'string') return [];
    q = q.trim().slice(0, 60);
    if (q.length < 2) return [];
    try {
      const list = await MEDIA[kind](q);
      return list.filter(x => x?.t).slice(0, 8).map(x => ({
        t: String(x.t).slice(0, 80),
        c: /^https:\/\//.test(x.c || '') ? x.c : null,
        y: x.y ? String(x.y).slice(0, 4) : null,
      }));
    } catch (err) { console.warn('media search', kind, err.message); return []; }
  });

  // Updates
  ipcMain.handle('update:check', () => checkUpdates(true));
  ipcMain.on('update:install', () => {
    quitting = true;
    try { require('electron-updater').autoUpdater.quitAndInstall(); } catch { app.quit(); }
  });
}

// ---------- Cover-Suche (kostenlose Quellen ohne Schlüssel) ----------
const UA = 'Nyx-Desktop/1.0 (cover search)';
async function getJSON(url, opts = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 7000);
  try {
    const r = await net.fetch(url, { ...opts, headers: { 'User-Agent': UA, Accept: 'application/json', ...(opts.headers || {}) }, signal: ctl.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}
const MEDIA = {
  // Animes: AniList
  anime: async q => {
    const query = 'query($q:String){Page(perPage:8){media(search:$q,type:ANIME,isAdult:false,sort:SEARCH_MATCH){title{romaji english} coverImage{large} seasonYear}}}';
    const d = await getJSON('https://graphql.anilist.co', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables: { q } }) });
    return (d?.data?.Page?.media || []).map(m => ({ t: m.title?.english || m.title?.romaji, c: m.coverImage?.large, y: m.seasonYear }));
  },
  // Serien: TVmaze
  series: async q => {
    const d = await getJSON(`https://api.tvmaze.com/search/shows?q=${encodeURIComponent(q)}`);
    return (d || []).map(x => ({ t: x.show?.name, c: (x.show?.image?.medium || '').replace(/^http:/, 'https:'), y: x.show?.premiered }));
  },
  // Filme: Wikipedia (Filmplakate)
  movies: async q => {
    const url = 'https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=search'
      + `&gsrsearch=${encodeURIComponent(q + ' film')}&gsrlimit=12&prop=pageimages%7Cdescription&piprop=thumbnail&pithumbsize=300&pilicense=any`;
    const d = await getJSON(url);
    return (d?.query?.pages || [])
      .filter(p => /\bfilm\b/i.test(p.description || '') && !/actor|actress|director|soundtrack|series/i.test(p.description || ''))
      .sort((a, b) => a.index - b.index)
      .map(p => ({
        t: p.title.replace(/\s*\((?:\d{4}\s+)?(?:[A-Za-z-]+\s+)?film\)$/i, ''),
        c: p.thumbnail && p.thumbnail.height > p.thumbnail.width ? p.thumbnail.source : null,
        y: (p.description || '').match(/\b(19|20)\d{2}\b/)?.[0],
      }));
  },
};

// ---------- Globale Hotkeys (funktionieren auch im Spiel) ----------
function setupHotkeys() {
  const map = { 'CommandOrControl+Shift+M': 'mute', 'CommandOrControl+Shift+D': 'deafen' };
  for (const [acc, action] of Object.entries(map)) {
    try { globalShortcut.register(acc, () => win?.webContents.send('hotkey', action)); } catch {}
  }
}

// ---------- Auto-Update über GitHub Releases ----------
let updaterReady = false;
function checkUpdates(manual = false) {
  if (!app.isPackaged) return { status: 'dev' };
  try {
    const { autoUpdater } = require('electron-updater');
    if (!updaterReady) {
      updaterReady = true;
      autoUpdater.autoDownload = true;
      const send = (status, info) => win?.webContents.send('update:status', { status, version: info?.version });
      autoUpdater.on('update-available', i => send('available', i));
      autoUpdater.on('update-not-available', i => send('none', i));
      autoUpdater.on('update-downloaded', i => send('ready', i));
      autoUpdater.on('error', err => { console.warn('updater', err?.message); send('error'); });
    }
    autoUpdater.checkForUpdates().catch(() => {});
    return { status: 'checking' };
  } catch (e) {
    return { status: 'error', message: e.message };
  }
}

// ---------- Start ----------
// Ohne "Electron" im User-Agent – manche Seiten (z. B. Nintendo, Minecraft) blockieren sonst ihre Cover-Bilder
app.userAgentFallback = app.userAgentFallback.replace(/\s(Electron|nyx)\/\S+/gi, '');

app.whenReady().then(() => {
  registerProtocol();
  setupPermissions();
  setupIpc();
  setupFiles();
  createWindow();
  createTray();
  setupHotkeys();
  if (process.argv.includes('--hidden')) win.once('ready-to-show', () => win.hide());
  // Alle 30 Minuten nach Updates schauen. Ein Update hat über 100 MB: Mitten im Stream würde es die Leitung verstopfen, dann erst danach laden
  const autoUpdate = () => {
    const busy = Date.now() - lastStream < 30_000;
    if (!busy) checkUpdates(false);
    setTimeout(autoUpdate, busy ? 60_000 : 30 * 60_000);
  };
  setTimeout(autoUpdate, 8000);
});

app.on('before-quit', () => { quitting = true; });
// ---------- „Hört gerade“: NyxMedia.exe liest aus Windows, welches Lied läuft (Spotify, YouTube, Apple Music …) ----------
let mediaProc = null, mediaWc = null;
function startMedia(wc) {
  mediaWc = wc;
  if (mediaProc) return;
  const exe = helperExe('NyxMedia.exe');
  if (!fs.existsSync(exe)) return;
  let cp;
  try { cp = spawn(exe, [String(process.pid)], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); } catch { return; }
  mediaProc = cp;
  const dec = new (require('string_decoder').StringDecoder)('utf8');
  let buf = '';
  cp.stdout.on('data', d => {
    buf += dec.write(d);
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      try { const j = JSON.parse(line); if (mediaWc && !mediaWc.isDestroyed()) mediaWc.send('media:now', j.none ? null : j); } catch {}
    }
  });
  cp.on('exit', () => { if (mediaProc === cp) mediaProc = null; });
}
function stopMedia() { try { mediaProc?.kill(); } catch {} mediaProc = null; }

app.on('will-quit', () => { globalShortcut.unregisterAll(); stopSysAudio(); stopGpuCap(); stopWlan(); activity.stop(); stopMedia(); remote.stop('quit'); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
