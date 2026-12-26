// Mikrofon öffnen, für Anrufe, Lobbys, Sprachnachrichten und den Test in den Einstellungen.
//
// Geräuschunterdrückung (settings.noiseMode): „normal“ ist die eingebaute von Chromium, die filtert gleichmäßiges Rauschen wie Lüfter.
// „strong“ ist RNNoise (denoise-worklet.js), das auch Tastatur und Klicken erwischt. Alles läuft auf diesem PC, der Ton geht dafür nirgends hin.
import { settings, setSetting } from './settings-store.js';
import { icon, toast } from './ui.js';

const here = p => new URL(p, import.meta.url).href;
let wasm = null, warned = false;
async function newFilter(ctx) {
  wasm ||= fetch(here('../assets/rnnoise.wasm')).then(r => r.arrayBuffer()).then(b => WebAssembly.compile(b));
  const [mod] = await Promise.all([wasm, ctx.audioWorklet.addModule(here('./denoise-worklet.js'))]);
  const node = new AudioWorkletNode(ctx, 'nyx-denoise', { outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit', processorOptions: { wasm: mod } });
  await new Promise((ok, no) => {
    node.port.onmessage = ok;
    node.onprocessorerror = () => no(new Error('startet nicht'));
    setTimeout(() => no(new Error('antwortet nicht')), 3000);
  });
  return node;
}

// Voicemod und virtuelle Kabel mischen Stimme und Soundboard. Alle Filter hier sind nur für Sprache gemacht: Der Echo-Filter löscht die Sounds sogar,
// weil man sie selbst im Kopfhörer hört. Darum geht der Ton von dort unverändert raus. Rauschen filtert Voicemod selbst
const MIXER = /voicemod|voicemeeter|vb-audio|cable output/i;
let mixer = false;                 // kommt der Ton gerade aus so einem Programm?
export const cleanMic = () => mixer && settings.cleanVoicemod;
async function isMixer() {
  try { return MIXER.test((await navigator.mediaDevices.enumerateDevices()).find(d => d.kind === 'audioinput' && d.deviceId === settings.inputDevice)?.label || ''); }
  catch { return false; }
}

export async function getMic() {
  let ctx = null, filter = null;
  mixer = await isMixer();
  const clean = cleanMic();
  if (settings.noiseMode === 'strong' && !clean) {
    try { ctx = new AudioContext({ sampleRate: 48000 }); filter = await newFilter(ctx); }
    catch (e) { // dann eben die normale, Hauptsache man wird gehört
      console.warn('Geräuschfilter', e);
      wasm = null; ctx?.close().catch(() => {}); ctx = null;
      if (!warned) { warned = true; toast('Die starke Geräuschunterdrückung läuft auf diesem PC nicht. Nyx nimmt die normale.', 'warn', 6000); }
    }
  }
  const audio = clean ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } } : {
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseMode !== 'off' && !filter,
    autoGainControl: settings.autoGain,
    channelCount: 1,
  };
  if (settings.inputDevice !== 'default') audio.deviceId = { exact: settings.inputDevice };
  let raw;
  try {
    try { raw = await navigator.mediaDevices.getUserMedia({ audio }); }
    catch (e) {
      if (e.name === 'OverconstrainedError' || e.name === 'NotFoundError') raw = await navigator.mediaDevices.getUserMedia({ audio: true });
      else throw e;
    }
  } catch (e) { ctx?.close().catch(() => {}); throw e; }
  ctx ||= new AudioContext();
  const src = ctx.createMediaStreamSource(raw);
  const gain = ctx.createGain(); gain.gain.value = settings.inputVolume / 100;
  const analyser = ctx.createAnalyser(); analyser.fftSize = 512;
  const dest = ctx.createMediaStreamDestination();
  if (filter) {
    src.connect(filter); filter.connect(gain);
    filter.onprocessorerror = () => { src.disconnect(); src.connect(gain); }; // Filter abgestürzt → lieber mit Geräuschen als stumm
  } else src.connect(gain);
  gain.connect(analyser); gain.connect(dest);
  const track = dest.stream.getAudioTracks()[0];
  return { raw, ctx, gain, analyser, track, clean, on(v) { track.enabled = v; filter?.port.postMessage(v); } }; // stumm → der Filter rechnet auch nicht
}

export const closeMic = m => { m?.raw.getTracks().forEach(t => t.stop()); m?.ctx.close().catch(() => {}); };

// ---------- Knopf im Anruf ----------
const strong = () => settings.noiseMode === 'strong';
const word = () => (cleanMic() ? 'Aus, weil Voicemod läuft' : strong() ? 'Stark' : settings.noiseMode === 'off' ? 'Aus' : 'Normal');
export const noiseButton = () => `<button class="vp-btn ${strong() && !cleanMic() ? 'on' : ''}" data-v="noise" title="Geräuschunterdrückung: ${word()}. Klicken zum Umschalten">${icon('noise')}</button>`;
export function toggleNoise() {
  if (cleanMic()) {
    setSetting('noiseMode', 'strong'); setSetting('cleanVoicemod', false);
    return toast('Starke Geräuschunterdrückung an. Soundboard-Sounds klingen damit schlecht.', 'warn', 5000);
  }
  if (mixer) {
    setSetting('cleanVoicemod', true);
    return toast('Voicemod wird jetzt unverändert gesendet, Soundboard-Sounds klingen sauber.', 'info', 4000);
  }
  setSetting('noiseMode', strong() ? 'normal' : 'strong');
  toast(strong() ? 'Starke Geräuschunterdrückung an: Tastatur, Klicken und Lüfter werden rausgefiltert.' : 'Geräuschunterdrückung wieder auf Normal.', 'info', 4000);
}
