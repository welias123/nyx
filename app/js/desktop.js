// Desktop-spezifische Teile (Titelleiste, Update-Hinweis). Im Browser passiert hier nichts.
import { icon, logoSVG, el, toast } from './ui.js';

export const desktop = window.nyx?.desktop ? window.nyx : null;

export function initTitlebar() {
  const bar = document.getElementById('titlebar');
  if (!desktop) { bar.remove(); return; }
  document.body.classList.add('is-desktop');
  bar.innerHTML = `
    <div class="tb-drag"><span class="tb-logo">${logoSVG(16)}</span><span class="tb-title">Nyx</span></div>
    <div class="tb-btns">
      <button class="tb-btn" data-w="min" title="Minimieren"><svg viewBox="0 0 12 12"><path d="M2 6h8" stroke="currentColor" stroke-width="1.2"/></svg></button>
      <button class="tb-btn" data-w="max" title="Maximieren"><svg viewBox="0 0 12 12"><rect x="2.5" y="2.5" width="7" height="7" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/></svg></button>
      <button class="tb-btn close" data-w="close" title="In den Tray minimieren"><svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.2"/></svg></button>
    </div>`;
  bar.addEventListener('click', e => {
    const w = e.target.closest('[data-w]')?.dataset.w;
    if (w === 'min') desktop.win.minimize();
    if (w === 'max') desktop.win.maximize();
    if (w === 'close') desktop.win.close();
  });
  bar.querySelector('.tb-drag').addEventListener('dblclick', () => desktop.win.maximize());
  const setMax = m => document.body.classList.toggle('maximized', !!m);
  desktop.win.isMaximized().then(setMax);
  desktop.win.onMaximized(setMax);

  // Update-Hinweise
  desktop.update.onStatus(({ status, version }) => {
    if (status === 'available') toast(`Update ${version || ''} wird heruntergeladen…`, 'info');
    if (status === 'ready') autoRestartForUpdate(version);
  });
}

// Automatisch aktualisieren: Ist ein Update fertig geladen, startet Nyx nach 10 Sekunden von selbst neu
// (still installiert, danach öffnet sich Nyx wieder). Nie mitten im Anruf, in der Lobby oder beim Streamen –
// dann wartet es, bis man raus ist. „Später“ verschiebt um 30 Minuten.
let pendingUpdate = null;
async function isBusy() {
  const [{ inCall }, { inVoice }] = await Promise.all([import('./call.js'), import('./voice.js')]);
  return inCall() || inVoice();
}
export function autoRestartForUpdate(version, install = () => desktop.update.install(), busy = isBusy, countdown = 10) {
  if (pendingUpdate) return;
  const v = version ? ` ${version}` : '';
  const b = el(`<div class="update-banner">${icon('sparkle')}<span class="ub-txt"></span>
    <button class="btn primary sm ub-now">Jetzt neu starten</button><button class="btn ghost sm ub-later">Später</button></div>`);
  const txt = b.querySelector('.ub-txt');
  let left = countdown, done = false;
  const stop = () => { clearInterval(pendingUpdate?.timer); b.remove(); };
  const go = () => { if (done) return; done = true; stop(); txt.textContent = 'Update wird installiert…'; install(); };
  b.querySelector('.ub-now').addEventListener('click', go);
  b.querySelector('.ub-later').addEventListener('click', () => {
    stop(); pendingUpdate = null;
    setTimeout(() => autoRestartForUpdate(version, install, busy, countdown), 30 * 60 * 1000);
  });
  const tick = async () => {
    if (done) return;
    if (await busy().catch(() => false)) { left = countdown; txt.textContent = `Update${v} ist bereit – Nyx startet automatisch neu, sobald du aufgelegt hast.`; return; }
    if (left <= 0) return go();
    txt.textContent = `Update${v} wird installiert – Nyx startet in ${left} s neu`;
    left--;
  };
  pendingUpdate = { version, timer: setInterval(tick, 1000) };
  document.body.appendChild(b);
  tick();
}
