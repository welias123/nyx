// Nyx – Fernsteuerung, Seite des PC-Besitzers.
// Ein Freund darf Maus und Tastatur nur benutzen, wenn der Besitzer es HIER erlaubt: in einem eigenen kleinen Fenster
// des Hauptprozesses, ganz ohne JavaScript. So kann nichts in der Chat-Oberfläche (Nachrichten, Links …) die Steuerung
// heimlich einschalten. Solange jemand steuert, bleibt der Balken mit „Beenden“ sichtbar; Strg+Alt+S beendet sofort.
// Zwei Arten: den ganzen Bildschirm steuern (Fernsteuerung) oder nur ein Spiel („Play Game by Stream“, s.game).
const { BrowserWindow, ipcMain, globalShortcut, screen, powerMonitor } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');

const STOP_KEY = 'Control+Alt+S';
const ASK_MS = 30000;    // so lange wartet die Frage auf eine Antwort, danach gilt „Nein“
const ARM_MS = 700;      // Klicks direkt nach dem Aufpoppen ignorieren (sonst erlaubt man es aus Versehen)
const RELEASE_MS = 3000; // so lange kein Lebenszeichen → gedrückte Tasten loslassen
const LOST_MS = 15000;   // so lange kein Lebenszeichen → Steuerung beenden

let S = null;        // laufende Frage oder Steuerung
let env = null;      // { getWin, helperExe, getGame }
let viewing = false; // ich steuere gerade selbst jemanden → F5 & Co. gehören dem anderen PC

// KeyboardEvent.code → [Scancode, erweitert]. Scancodes meinen die Position auf der Tastatur, wie eine echte Tastatur.
const SC = new Map(Object.entries({
  Escape: 1, Digit1: 2, Digit2: 3, Digit3: 4, Digit4: 5, Digit5: 6, Digit6: 7, Digit7: 8, Digit8: 9, Digit9: 10, Digit0: 11,
  Minus: 12, Equal: 13, Backspace: 14, Tab: 15, KeyQ: 16, KeyW: 17, KeyE: 18, KeyR: 19, KeyT: 20, KeyY: 21, KeyU: 22,
  KeyI: 23, KeyO: 24, KeyP: 25, BracketLeft: 26, BracketRight: 27, Enter: 28, ControlLeft: 29, KeyA: 30, KeyS: 31,
  KeyD: 32, KeyF: 33, KeyG: 34, KeyH: 35, KeyJ: 36, KeyK: 37, KeyL: 38, Semicolon: 39, Quote: 40, Backquote: 41,
  ShiftLeft: 42, Backslash: 43, KeyZ: 44, KeyX: 45, KeyC: 46, KeyV: 47, KeyB: 48, KeyN: 49, KeyM: 50, Comma: 51,
  Period: 52, Slash: 53, ShiftRight: 54, NumpadMultiply: 55, AltLeft: 56, Space: 57, CapsLock: 58,
  F1: 59, F2: 60, F3: 61, F4: 62, F5: 63, F6: 64, F7: 65, F8: 66, F9: 67, F10: 68, ScrollLock: 70,
  Numpad7: 71, Numpad8: 72, Numpad9: 73, NumpadSubtract: 74, Numpad4: 75, Numpad5: 76, Numpad6: 77, NumpadAdd: 78,
  Numpad1: 79, Numpad2: 80, Numpad3: 81, Numpad0: 82, NumpadDecimal: 83, IntlBackslash: 86, F11: 87, F12: 88,
}).map(([k, v]) => [k, [v, 0]]).concat(Object.entries({
  NumpadEnter: 28, ControlRight: 29, NumpadDivide: 53, PrintScreen: 55, AltRight: 56, NumLock: 69, Home: 71, ArrowUp: 72,
  PageUp: 73, ArrowLeft: 75, ArrowRight: 77, End: 79, ArrowDown: 80, PageDown: 81, Insert: 82, Delete: 83,
  MetaLeft: 91, MetaRight: 92, ContextMenu: 93,
}).map(([k, v]) => [k, [v, 1]])));

// Nachricht vom Steuernden → Zeile für NyxInput.exe. Alles Unbekannte wird verworfen.
function toCmd(s, m) {
  const r = s.rect;
  switch (m.k) {
    case 'm': {
      const x = Number(m.x), y = Number(m.y);
      if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
      return `m ${r.x + Math.min(r.width - 1, Math.floor(x * r.width))} ${r.y + Math.min(r.height - 1, Math.floor(y * r.height))}`;
    }
    case 'd': case 'u': return [0, 1, 2, 3, 4].includes(m.b) ? `${m.k} ${m.b}` : null;
    case 'w': case 'h': {
      const d = Math.max(-1200, Math.min(1200, Math.round(Number(m.d))));
      return d ? `${m.k} ${d}` : null;
    }
    case 'k': { const sc = SC.get(m.c); return sc ? `k ${sc[0]} ${sc[1]} ${m.d ? 1 : 0}` : null; }
    case 'r': return 'r';
    default: return null; // 'p' = nur ein Lebenszeichen
  }
}
// „Play Game by Stream“: Bewegungen (v) und Zeiger-Positionen im Spielbild (c). Positionen auf dem ganzen
// Bildschirm gibt es hier nicht – NyxInput.exe lässt sowieso nur Eingaben durch, solange das Spiel vorne ist.
function toGameCmd(s, m) {
  if (m.k === 'v') {
    const step = v => Math.max(-4000, Math.min(4000, Math.trunc(Number(v)) || 0)), x = step(m.x), y = step(m.y);
    return x || y ? `v ${x} ${y}` : null;
  }
  if (m.k === 'c') {
    const [e, x, y] = [m.e, m.x, m.y].map(v => Math.trunc(Number(v)));
    if (!(e >= 0 && e < 1e9 && x >= 0 && x <= 65535 && y >= 0 && y <= 65535)) return null;
    dodge(s, x, y);
    return `p ${e} ${x} ${y}`;
  }
  return m.k === 'm' ? null : toCmd(s, m);
}
// Der Balken liegt über dem Spiel: Zeigt der Freund dorthin, rutscht er zur Seite, sonst käme man da nie dran
function dodge(s, x, y) {
  const v = s.view, b = s.barRect;
  if (!v || !b) return;
  const px = v.x + x * v.w / 65535, py = v.y + y * v.h / 65535;
  if (px < b.x - 10 || px > b.x + b.width + 10 || py < b.y - 10 || py > b.y + b.height + 10) return;
  s.side = !s.side;
  place(s);
}
// Zeile von NyxInput.exe (Zeiger, Spiel vorne/hinten …) → an Nyx, das schickt es dem Freund
function fromGame(s, line) {
  if (S !== s) return;
  if (line === 'x') return stop('closed');
  if (line.startsWith('s ')) { const [x, y, w, h] = line.slice(2).split(' ').map(Number); s.view = { x, y, w, h }; }
  const w = env.getWin();
  if (w && !w.isDestroyed()) w.webContents.send('play:game', line);
}
const write = (s, line) => { try { if (s.proc?.stdin.writable) s.proc.stdin.write(line + '\n'); } catch {} };

// ---------- Fragen / starten / beenden ----------
function start(o) {
  if (S) return { ok: false, why: 'busy' };
  const game = o?.game ? env.getGame(o.game) : null;
  if (o?.game && !game) return { ok: false, why: 'nogame' };
  const { x, y } = game || { x: Number(o?.pt?.x), y: Number(o?.pt?.y) };
  if (!Number.isFinite(x) || !Number.isFinite(y)) return { ok: false, why: 'noscreen' };
  if (!fs.existsSync(env.helperExe('NyxInput.exe'))) return { ok: false, why: 'missing' };
  const display = screen.getDisplayNearestPoint(screen.screenToDipPoint({ x: Math.round(x), y: Math.round(y) }));
  const s = S = {
    on: false, offer: !!o.offer, display, game,
    name: String(o.name || 'Ein Freund').slice(0, 40), tag: String(o.tag || '').slice(0, 32),
    rect: screen.dipToScreenRect(null, display.bounds), shownAt: Infinity,
  };
  return new Promise(resolve => {
    s.resolve = resolve;
    s.timer = setTimeout(() => stop('timeout'), ASK_MS);
    draw(s);
  });
}

function allow(s) {
  let p;
  const args = [String(process.pid)];
  if (s.game) args.push(s.game.id);
  try { p = spawn(env.helperExe('NyxInput.exe'), args, { stdio: ['pipe', s.game ? 'pipe' : 'ignore', 'ignore'], windowsHide: true }); }
  catch { return stop('missing'); }
  const died = () => { if (S === s) stop('helper'); };
  p.on('error', died); p.on('exit', died); p.stdin.on('error', () => {});
  if (s.game) {
    let rest = '';
    p.stdout.setEncoding('latin1');
    p.stdout.on('data', d => { const l = (rest + d).split('\n'); rest = l.pop(); l.forEach(x => fromGame(s, x.trim())); });
  }
  clearTimeout(s.timer);
  // Beim Anbieten muss der andere erst noch annehmen, darum darf es dort länger still sein
  Object.assign(s, { on: true, proc: p, last: Date.now() + (s.game ? 50000 : s.offer ? 40000 : 5000) });
  s.hotkey = globalShortcut.register(STOP_KEY, () => stop('owner'));
  s.watch = setInterval(() => {
    const still = Date.now() - s.last;
    if (still > LOST_MS) stop('lost');
    else if (still > RELEASE_MS) write(s, 'r');
  }, 1000);
  draw(s);
  s.resolve({ ok: true, hotkey: s.hotkey });
}

function stop(why) {
  const s = S;
  if (!s) return;
  S = null;
  clearTimeout(s.timer); clearInterval(s.watch);
  if (s.hotkey) globalShortcut.unregister(STOP_KEY);
  if (s.proc) {
    // Sauber beenden: erst alles loslassen, dann schließt sich das Programm selbst
    try { s.proc.stdin.end('r\n'); } catch {}
    setTimeout(() => { try { s.proc.kill(); } catch {} }, 1500);
  }
  try { s.bar?.destroy(); } catch {}
  if (!s.on) { s.resolve({ ok: false, why }); return; }
  const w = env.getWin();
  if (w && !w.isDestroyed()) w.webContents.send('remote:stopped', why);
}

// ---------- Frage-Fenster und Balken ----------
const esc = t => t.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
function html(s) {
  const name = esc(s.name), who = s.tag ? `${name} (@${esc(s.tag)})` : name; // @Name dazu: Anzeigenamen kann jeder frei wählen
  const g = s.game && esc(s.game.name);
  const body = s.game ? (s.on
    ? `<div class="bar"><i class="dot"></i><b>${name}</b><span class="g">spielt ${g}</span>
        <a class="no" href="https://nyx.invalid/nein">Beenden${s.hotkey ? '<kbd>Strg+Alt+S</kbd>' : ''}</a></div>`
    : `<div class="ask"><h1><b>${name}</b> auf deinem PC spielen lassen?</h1>
        <p>${who} sieht und steuert nur <b>${g}</b>, nicht den Rest deines PCs. Du kannst es jederzeit beenden.</p>
        ${s.game.ac ? `<p class="warn">Achtung: ${g} hat einen Anti-Cheat (${esc(s.game.ac)}). Fremde Steuerung kann dort blockiert werden oder zu einer Sperre führen.</p>` : ''}
        <div class="btns"><a class="no" href="https://nyx.invalid/nein">Abbrechen</a><a class="yes" href="https://nyx.invalid/ja">Erlauben</a></div>
        <div class="time"></div></div>`)
    : s.on
    ? `<div class="bar"><i class="dot"></i><b>${name}</b><span>kann deinen PC steuern</span>
        <a class="no" href="https://nyx.invalid/nein">Beenden${s.hotkey ? '<kbd>Strg+Alt+S</kbd>' : ''}</a></div>`
    : `<div class="ask"><h1>${s.offer ? `<b>${name}</b> deinen PC steuern lassen?` : `<b>${name}</b> möchte deinen PC steuern`}</h1>
        <p>${who} kann dann deine Maus und Tastatur benutzen. Erlaube das nur Leuten, denen du vertraust. Du kannst es jederzeit beenden.</p>
        <div class="btns"><a class="no" href="https://nyx.invalid/nein">${s.offer ? 'Abbrechen' : 'Ablehnen'}</a><a class="yes" href="https://nyx.invalid/ja">Erlauben</a></div>
        <div class="time"></div></div>`;
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Nyx</title><style>
*{box-sizing:border-box;margin:0;cursor:default;user-select:none;-webkit-user-select:none;-webkit-user-drag:none}
html,body{height:100%;background:transparent;overflow:hidden;color:#f4f1ff;font:14px/1.45 'Segoe UI Variable Text','Segoe UI',sans-serif}
body{padding:10px;-webkit-app-region:drag}
.ask,.bar{position:relative;height:100%;background:linear-gradient(135deg,#1d1430,#120e1c 60%);border:1px solid rgba(168,85,247,.65);box-shadow:0 6px 22px rgba(0,0,0,.6),0 0 14px rgba(168,85,247,.45);overflow:hidden}
.ask{border-radius:18px;padding:18px 20px;animation:in .25s ease-out}
.bar{border-radius:999px;display:flex;align-items:center;gap:8px;padding:0 6px 0 16px;white-space:nowrap}
.bar b{max-width:170px;overflow:hidden;text-overflow:ellipsis}
h1{font-size:18px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
h1 b{color:#d8b4fe}
p{margin-top:4px;color:#b6b0c9;font-size:13px}
span{color:#cfc9e2}
.g{max-width:150px;overflow:hidden;text-overflow:ellipsis}
.warn{color:#fbbf6b}
.btns{position:absolute;right:20px;bottom:18px;display:flex;gap:10px}
a{-webkit-app-region:no-drag;display:flex;align-items:center;gap:8px;color:#fff;text-decoration:none;font-weight:600;cursor:pointer}
.btns a{padding:9px 20px;border-radius:11px;animation:arm .7s steps(1,end)}
.btns .no{background:rgba(255,255,255,.1)}.btns .no:hover{background:rgba(255,255,255,.18)}
.yes{background:linear-gradient(135deg,#8b5cf6,#d946ef)}.yes:hover{filter:brightness(1.12)}
.bar .no{margin-left:auto;padding:6px 14px;border-radius:999px;background:#e5484d}.bar .no:hover{background:#f2555a}
kbd{font:600 11px 'Segoe UI';padding:1px 6px;border-radius:5px;background:rgba(0,0,0,.28)}
.dot{width:9px;height:9px;border-radius:50%;background:#ff5a5f;box-shadow:0 0 10px #ff5a5f;animation:pulse 1.2s infinite}
.time{position:absolute;left:0;bottom:0;height:3px;width:100%;background:linear-gradient(90deg,#8b5cf6,#d946ef);transform-origin:left;animation:time ${ASK_MS}ms linear forwards}
@keyframes time{to{transform:scaleX(0)}}@keyframes pulse{50%{opacity:.35}}@keyframes arm{from{opacity:.4}to{opacity:1}}@keyframes in{from{opacity:0;transform:translateY(-14px)}}
</style>${body}`;
}

function draw(s) {
  s.size = s.on ? [500, 64] : [540, s.game?.ac ? 232 : 190];
  const [w, h] = s.size, b = s.display.bounds;
  s.shownAt = Infinity;
  const old = s.bar;
  s.bar = null; // zuerst austragen: 'closed' vom alten Fenster darf die Steuerung nicht beenden
  try { old?.destroy(); } catch {}
  const bar = s.bar = new BrowserWindow({
    x: Math.round(b.x + (b.width - w) / 2), y: b.y + 6, width: w, height: h,
    frame: false, transparent: true, hasShadow: false, show: false, title: 'Nyx Fernsteuerung',
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, alwaysOnTop: true,
    focusable: false, // nimmt dem Spiel/Programm nicht den Fokus weg; Enter/Leertaste kann nichts aus Versehen erlauben
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, backgroundThrottling: false },
  });
  bar.setAlwaysOnTop(true, 'screen-saver');
  if (s.game && s.on) { bar.setContentProtection(true); place(s); } // im Stream unsichtbar, stört den Freund nicht
  bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  bar.webContents.on('will-navigate', (e, url) => {
    e.preventDefault();
    if (S !== s || s.bar !== bar || Date.now() - s.shownAt < (s.on ? 0 : ARM_MS)) return;
    if (!s.on && url === 'https://nyx.invalid/ja') allow(s);
    else if (url === 'https://nyx.invalid/nein') stop(s.on ? 'owner' : 'declined');
  });
  // Der Balken muss immer da sein: Verschwindet er (z. B. Alt+F4), endet auch die Steuerung
  bar.on('closed', () => { if (S === s && s.bar === bar) stop(s.on ? 'owner' : 'declined'); });
  bar.webContents.on('render-process-gone', () => { if (S === s && s.bar === bar) stop('helper'); });
  bar.once('ready-to-show', () => { if (S === s && s.bar === bar) { bar.showInactive(); s.shownAt = Date.now(); } });
  bar.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html(s))).catch(() => {});
}

// Balken im Spiel-Modus: oben in der Mitte oder (wenn der Freund genau dort klicken will) weiter links
function place(s) {
  const b = s.display.bounds, [w, h] = s.size;
  const r = { x: Math.round(b.x + (b.width - w) * (s.side ? 0.12 : 0.5)), y: b.y + 6, width: w, height: h };
  try { s.bar.setBounds(r); s.barRect = screen.dipToScreenRect(null, r); } catch {}
}

// ---------- Anschluss an den Hauptprozess ----------
function setup(e) {
  env = e;
  const mine = ev => ev.sender === env.getWin()?.webContents; // nur das Nyx-Fenster selbst darf das
  ipcMain.handle('remote:start', (ev, o) => (mine(ev) ? start(o) : { ok: false }));
  ipcMain.on('remote:stop', ev => { if (mine(ev)) stop('nyx'); });
  ipcMain.on('remote:viewing', (ev, on) => { if (mine(ev)) viewing = !!on; });
  ipcMain.on('remote:input', (ev, m) => {
    const s = S;
    if (!s?.on || !mine(ev) || !m || typeof m !== 'object') return;
    s.last = Math.max(s.last, Date.now());
    const cmd = s.game ? toGameCmd(s, m) : toCmd(s, m);
    if (cmd) write(s, cmd);
  });
  ipcMain.on('play:focus', ev => { if (mine(ev) && S?.on && S.game) write(S, 'a'); }); // Spiel nach vorne holen
  screen.on('display-metrics-changed', (ev, d) => {
    if (S && d.id === S.display.id) { S.display = d; S.rect = screen.dipToScreenRect(null, d.bounds); }
  });
  screen.on('display-removed', (ev, d) => { if (S && d.id === S.display.id) stop('noscreen'); });
  powerMonitor.on('lock-screen', () => stop('lock'));
}
// Nyx neu geladen/abgestürzt: dann gibt es keinen Anruf mehr → alles aus
function reset() { viewing = false; stop('nyx'); }

module.exports = { setup, stop, reset, isViewing: () => viewing, game: () => (S?.on && S.game) || null };
