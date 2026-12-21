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
    if (status === 'ready') showUpdateBanner(version);
  });
}

function showUpdateBanner(version) {
  if (document.querySelector('.update-banner')) return;
  const b = el(`<div class="update-banner">${icon('sparkle')}<span>Update ${version || ''} ist bereit!</span>
    <button class="btn primary sm">Jetzt neu starten</button><button class="icon-btn sm" title="Später">${icon('x')}</button></div>`);
  b.querySelector('.btn').addEventListener('click', () => desktop.update.install());
  b.querySelector('.icon-btn').addEventListener('click', () => b.remove());
  document.body.appendChild(b);
}
