// Sichere Brücke zwischen App-Oberfläche und Windows-Funktionen
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listen = (channel, cb) => {
  const fn = (e, data) => cb(data);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('nyx', {
  desktop: true,
  platform: process.platform,
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    maximize: () => ipcRenderer.send('win:maximize'),
    close: () => ipcRenderer.send('win:close'),
    show: () => ipcRenderer.send('win:show'),
    isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
    onMaximized: cb => listen('win:maximized', cb),
    flash: on => ipcRenderer.send('win:flash', on),
    badge: count => ipcRenderer.send('win:badge', count),
  },
  gpucap: { start: o => ipcRenderer.invoke('gpucap:start', o), stop: () => ipcRenderer.send('gpucap:stop') },
  startFlags: { get: () => ipcRenderer.invoke('flags:get'), set: (k, v) => ipcRenderer.invoke('flags:set', k, v), restart: () => ipcRenderer.send('app:restart') },
  streamlog: { write: s => ipcRenderer.send('streamlog:write', String(s)) },
  callAlive: note => ipcRenderer.send('call:alive', String(note || '')),
  activity: { start: () => ipcRenderer.send('activity:start'), stop: () => ipcRenderer.send('activity:stop'), on: cb => listen('activity:changed', cb) },
  nowPlaying: { start: () => ipcRenderer.send('media:start'), stop: () => ipcRenderer.send('media:stop'), on: cb => listen('media:now', cb) },
  remote: {
    start: o => ipcRenderer.invoke('remote:start', o),
    stop: () => ipcRenderer.send('remote:stop'),
    input: m => ipcRenderer.send('remote:input', m),
    viewing: on => ipcRenderer.send('remote:viewing', !!on),
    onStopped: cb => listen('remote:stopped', cb),
  },
  play: { // „Play Game by Stream“
    games: () => ipcRenderer.invoke('play:games'),
    focus: () => ipcRenderer.send('play:focus'),
    onGame: cb => listen('play:game', cb),
  },
  sysaudio: {
    start: o => ipcRenderer.invoke('sysaudio:start', o),
    stop: () => ipcRenderer.send('sysaudio:stop'),
    onData: cb => { const h = (e, d) => cb(d); ipcRenderer.on('sysaudio:data', h); return () => ipcRenderer.removeListener('sysaudio:data', h); },
  },
  screen: {
    sources: () => ipcRenderer.invoke('screen:sources'),
    select: src => ipcRenderer.invoke('screen:select', src),
  },
  onHotkey: cb => listen('hotkey', cb),
  autostart: {
    get: () => ipcRenderer.invoke('autostart:get'),
    set: on => ipcRenderer.invoke('autostart:set', on),
  },
  app: {
    version: () => ipcRenderer.invoke('app:version'),
    quit: () => ipcRenderer.send('app:quit'),
  },
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.send('update:install'),
    onStatus: cb => listen('update:status', cb),
  },
  files: { // große Dateien: direkt von diesem PC verschicken und direkt auf die Festplatte laden
    begin: (key, name, size) => ipcRenderer.invoke('files:begin', key, name, size),
    write: (key, data) => ipcRenderer.invoke('files:write', key, data),
    finish: key => ipcRenderer.invoke('files:finish', key),
    stop: key => ipcRenderer.invoke('files:stop', key),
    parts: () => ipcRenderer.invoke('files:parts'),
    show: key => ipcRenderer.invoke('files:show', key),
    awake: on => ipcRenderer.send('files:awake', !!on),
    share: (key, file) => { let p = ''; try { p = webUtils.getPathForFile(file); } catch {} return p ? ipcRenderer.invoke('files:share', key, p) : Promise.resolve(false); },
    size: key => ipcRenderer.invoke('files:size', key),
    unshare: key => ipcRenderer.send('files:unshare', key),
  },
  media: {
    search: (kind, q) => ipcRenderer.invoke('media:search', { kind, q }),
  },
  deeplink: {
    take: () => ipcRenderer.invoke('deeplink:take'),
    on: cb => listen('deeplink', cb),
  },
});
