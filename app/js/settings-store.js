// Lokale Einstellungen (pro Gerät) – gespeichert im Browser
const KEY = 'nyx.settings.v1';

export const DEFAULTS = {
  // Sprache & Video
  inputDevice: 'default',
  outputDevice: 'default',
  videoDevice: 'default',
  inputVolume: 100,
  outputVolume: 100,
  noiseMode: 'normal',   // Geräuschunterdrückung: off, normal oder strong (mic.js)
  cleanVoicemod: true,   // Voicemod und Soundboards unverändert senden (mic.js)
  echoCancellation: true,
  autoGain: true,
  pushToTalk: false,
  pttKey: 'KeyV',
  pttLabel: 'V',
  // Streaming
  streamRes: '1440',
  streamFps: 60,
  streamAudio: true,
  showStats: true,
  allowRemote: true, // Freunde dürfen fragen, ob sie meinen PC steuern dürfen
  playSens: 100,     // „Play Game by Stream“: Maus-Geschwindigkeit und Lautstärke beim Spielen (in %)
  playVol: 100,
  playFps: 60,       // 60 oder 120 Bilder pro Sekunde (sucht der aus, auf dessen PC das Spiel läuft)
  // Sounds
  sounds: true,
  messageSound: true,
  ringtone: 'nyx',
  messageTone: 'nyx',
  ringVolume: 80,
  desktopNotifs: true,
  // Darstellung
  theme: 'nebula',
  particles: true,
  animations: true,
  compact: false,
  // Privatsphäre
  shareActivity: true,
  shareMusic: true,
};

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY)) || {};
    // Einmalig für ältere Versionen: neuen Klingelton + Windows-Benachrichtigungen aktivieren
    if (Object.keys(saved).length && !('messageTone' in saved)) {
      if (saved.ringtone === 'neon') saved.ringtone = 'nyx';
      saved.desktopNotifs = true;
    }
    if (saved.noiseSuppression === false && !saved.noiseMode) saved.noiseMode = 'off'; // bis 1.8.4 gab es nur an oder aus
    return { ...DEFAULTS, ...saved };
  }
  catch { return { ...DEFAULTS }; }
}

export const settings = load();
const subs = new Set();

export function setSetting(key, value) {
  settings[key] = value;
  localStorage.setItem(KEY, JSON.stringify(settings));
  subs.forEach(fn => { try { fn(key, value); } catch (e) { console.error(e); } });
}

export function onSetting(fn) { subs.add(fn); return () => subs.delete(fn); }
