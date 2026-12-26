import { state } from './state.js';
import { MAX_VOL } from './loud.js';

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];

export function esc(s = '') {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

// ---------- Icons (Linien-Icons) ----------
const SLASH = '<line x1="2" y1="2" x2="22" y2="22"/>';
const I = {
  noise: '<path d="M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3"/>',
  mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" x2="12" y1="19" y2="22"/>',
  headphones: '<path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
  video: '<path d="m16 13 5.2 3.5a.5.5 0 0 0 .8-.4V7.9a.5.5 0 0 0-.8-.4L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  screen: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/><path d="m9 10 3-3 3 3M12 7v6"/>',
  monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/>',
  phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  userPlus: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>',
  userX: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="m17 8 5 5M22 8l-5 5"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" x2="9" y1="12" y2="12"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  palette: '<circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.7 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1a1.6 1.6 0 0 1 1.7-1.7h2c3 0 5.5-2.5 5.5-5.5C22 6 17.5 2 12 2z"/>',
  keyboard: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M8 12h.01M12 12h.01M16 12h.01M7 16h10"/>',
  maximize: '<path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>',
  volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  trash: '<path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  gamepad: '<line x1="6" x2="10" y1="12" y2="12"/><line x1="8" x2="8" y1="10" y2="14"/><line x1="15" x2="15.01" y1="13" y2="13"/><line x1="18" x2="18.01" y1="11" y2="11"/><rect width="20" height="12" x="2" y="6" rx="2"/>',
  film: '<rect width="20" height="20" x="2" y="2" rx="2.18"/><path d="M7 2v20M17 2v20M2 12h20M2 7h5M2 17h5M17 17h5M17 7h5"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4M10 9H8M16 13H8M16 17H8"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  skipBack: '<polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/>',
  skipForward: '<polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/>',
  shuffle: '<path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  pointer: '<path d="M4.04 4.69a.5.5 0 0 1 .65-.65l16 6.5a.5.5 0 0 1-.06.95l-6.12 1.58a2 2 0 0 0-1.44 1.44l-1.58 6.12a.5.5 0 0 1-.95.06z"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  live: '<circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  sparkle: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
  menu: '<line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="18" y2="18"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M15 3v18"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  minus: '<circle cx="12" cy="12" r="10"/><path d="M8 12h8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  reply: '<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
  pin: '<path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/>',
  smilePlus: '<path d="M22 11v1a10 10 0 1 1-9-10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/><path d="M16 5h6"/><path d="M19 2v6"/>',
  hash: '<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>',
  speaker: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>',
  crown: '<path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7zm3 16h14"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  hammer: '<path d="m15 12-8.5 8.5c-.83.83-2.17.83-3 0 0 0 0 0 0 0a2.12 2.12 0 0 1 0-3L12 9"/><path d="M17.64 15 22 10.64"/><path d="m20.91 11.7-1.25-1.25c-.6-.6-.93-1.4-.93-2.25v-.86L16.01 4.6a5.56 5.56 0 0 0-3.94-1.64H9l.92.82A6.18 6.18 0 0 1 12 8.4v1.56l2 2h2.47l2.26 1.91"/>',
  door: '<path d="M13 4h3a2 2 0 0 1 2 2v14"/><path d="M2 20h3"/><path d="M13 20h9"/><path d="M10 12v.01"/><path d="M13 4.56v16.1a.6.6 0 0 1-.8.56L5 18.4V5.8a1 1 0 0 1 .7-.95l6.5-2.2a.6.6 0 0 1 .8.56z"/>',
  compass: '<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>',
  folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/>',
  at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  tag: '<path d="M12.59 2.59A2 2 0 0 0 11.17 2H4a2 2 0 0 0-2 2v7.17a2 2 0 0 0 .59 1.42l8.7 8.7a2.43 2.43 0 0 0 3.42 0l6.58-6.58a2.43 2.43 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>',
  eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  arrowUp: '<path d="m18 15-6-6-6 6"/>',
  grip: '<circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/>',
};
I.micOff = I.mic + SLASH;
I.headphonesOff = I.headphones + SLASH;
I.videoOff = I.video + SLASH;
I.screenOff = I.monitor + SLASH;

export function icon(name, cls = '') {
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name] || ''}</svg>`;
}

let logoN = 0;
export function logoSVG(size = 32) {
  const id = `lg${++logoN}`;
  return `<svg class="logo" width="${size}" height="${size}" viewBox="0 0 64 64" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="var(--accent-l)"/><stop offset="1" stop-color="var(--accent2)"/></linearGradient></defs>
    <path d="M38 8a24 24 0 1 0 18 39A19 19 0 0 1 38 8z" fill="url(#${id})"/>
    <path class="logo-star" d="M46 13l1.8 5 5 1.8-5 1.8L46 26.6l-1.8-5-5-1.8 5-1.8z" fill="#fff"/></svg>`;
}

// ---------- Toasts ----------
export function toast(msg, type = 'info', ms = 3800) {
  const root = document.getElementById('toasts');
  if (!root) return;
  const ic = { error: 'x', success: 'check', warn: 'bell', info: 'sparkle' }[type] || 'sparkle';
  const t = el(`<div class="toast t-${type}"><span class="t-ic">${icon(ic)}</span><span class="t-msg">${esc(msg)}</span></div>`);
  root.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  const kill = () => { t.classList.remove('show'); setTimeout(() => t.remove(), 350); };
  t.addEventListener('click', kill);
  setTimeout(kill, ms);
}

// ---------- Modals ----------
export function openModal(content, { cls = '', onClose, dismissable = true } = {}) {
  const root = document.getElementById('modal-root');
  const wrap = el(`<div class="modal-wrap"><div class="modal ${cls}" role="dialog" aria-modal="true"></div></div>`);
  const m = wrap.firstElementChild;
  if (typeof content === 'string') m.innerHTML = content; else m.appendChild(content);
  root.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('show'));
  let closed = false;
  const close = () => {
    if (closed) return; closed = true;
    wrap.classList.remove('show');
    document.removeEventListener('keydown', onKey, true);
    setTimeout(() => wrap.remove(), 260);
    onClose?.();
  };
  const onKey = e => {
    if (e.key === 'Escape' && dismissable && root.lastElementChild === wrap) { e.stopPropagation(); close(); }
  };
  document.addEventListener('keydown', onKey, true);
  wrap.addEventListener('mousedown', e => { if (e.target === wrap && dismissable) close(); });
  m.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); });
  return { el: m, close };
}

export function confirmDialog({ title, text, ok = 'OK', danger = false }) {
  return new Promise(resolve => {
    let result = false;
    const { el: m, close } = openModal(`
      <div class="modal-head"><h3>${esc(title)}</h3></div>
      <div class="modal-body"><p class="muted">${esc(text)}</p></div>
      <div class="modal-foot">
        <button class="btn ghost" data-close>Abbrechen</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-ok>${esc(ok)}</button>
      </div>`, { cls: 'sm', onClose: () => resolve(result) });
    m.querySelector('[data-ok]').addEventListener('click', () => { result = true; close(); });
  });
}

export function promptDialog({ title, text = '', value = '', placeholder = '', ok = 'Speichern', max = 100 }) {
  return new Promise(resolve => {
    let result = null;
    const { el: m, close } = openModal(`
      <div class="modal-head"><h3>${esc(title)}</h3></div>
      <div class="modal-body">${text ? `<p class="muted">${esc(text)}</p>` : ''}
        <input class="input" maxlength="${max}" placeholder="${esc(placeholder)}" value="${esc(value)}"></div>
      <div class="modal-foot"><button class="btn ghost" data-close>Abbrechen</button><button class="btn primary" data-ok>${esc(ok)}</button></div>`,
      { cls: 'sm', onClose: () => resolve(result) });
    const inp = m.querySelector('input');
    setTimeout(() => inp.focus(), 50);
    const done = () => { result = inp.value.trim(); close(); };
    m.querySelector('[data-ok]').addEventListener('click', done);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') done(); });
  });
}

// ---------- Popover-Menü ----------
export function popover(anchor, html, { align = 'start', side = 'top', cls = '' } = {}) {
  document.querySelectorAll('.popover').forEach(p => p._close?.());
  const p = el(`<div class="popover ${cls}">${html}</div>`);
  document.body.appendChild(p);
  const r = anchor.getBoundingClientRect();
  const pr = p.getBoundingClientRect();
  let top = side === 'top' ? r.top - pr.height - 8 : r.bottom + 8;
  if (top < 8) top = r.bottom + 8;
  if (top + pr.height > innerHeight - 8) top = innerHeight - pr.height - 8;
  let left = align === 'end' ? r.right - pr.width : r.left;
  left = Math.max(8, Math.min(left, innerWidth - pr.width - 8));
  p.style.top = `${top}px`; p.style.left = `${left}px`;
  requestAnimationFrame(() => p.classList.add('show'));
  const onDown = e => { if (!p.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  function close() {
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey);
    p.classList.remove('show'); setTimeout(() => p.remove(), 160);
  }
  p._close = close;
  setTimeout(() => { document.addEventListener('mousedown', onDown, true); document.addEventListener('keydown', onKey); });
  return { el: p, close };
}

// ---------- Avatare & Präsenz ----------
export function hashHue(str = '') {
  let h = 0; for (const c of str) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % 360;
}
export function colorFor(id = '') {
  const h = hashHue(id);
  return `linear-gradient(135deg, hsl(${h} 75% 58%), hsl(${(h + 50) % 360} 80% 48%))`;
}
export function initials(name = '?') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '?') + (parts[1]?.[0] || '')).toUpperCase();
}

export const PRESENCE = {
  online: { label: 'Online' },
  idle: { label: 'Abwesend' },
  dnd: { label: 'Bitte nicht stören' },
  invisible: { label: 'Unsichtbar' },
  offline: { label: 'Offline' },
};

export function presenceOf(uid) {
  if (!uid) return 'offline';
  if (uid === state.user?.uid) return state.myPresence === 'invisible' ? 'offline' : (state.myPresence || 'online');
  return state.presence.get(uid) || 'offline';
}

export function avatarHTML(p, size = 40, { status = false, cls = '' } = {}) {
  const src = p?.avatarUrl;
  const st = status ? presenceOf(p?.uid) : null;
  return `<div class="avatar ${cls}" style="--s:${size}px">
    <span class="avatar-fallback" style="background:${colorFor(p?.uid || p?.username || '')}">${esc(initials(p?.displayName || p?.username))}</span>
    ${src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async" data-hb>` : ''}
    ${st ? `<i class="status-dot st-${st}" title="${PRESENCE[st]?.label || ''}"></i>` : ''}
  </div>`;
}

// ---------- Zeit ----------
export function toDate(ts) {
  if (!ts) return null;
  if (ts.toDate) return ts.toDate();
  if (ts instanceof Date) return ts;
  if (typeof ts === 'number') return new Date(ts);
  if (ts.seconds) return new Date(ts.seconds * 1000);
  return null;
}
export const toMs = ts => toDate(ts)?.getTime() || 0;
export const fmtTime = d => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
export function sameDay(a, b) { return a.toDateString() === b.toDateString(); }
export function fmtDay(d) {
  const now = new Date();
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, now)) return 'Heute';
  if (sameDay(d, y)) return 'Gestern';
  return d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' });
}
export function fmtStamp(d) {
  const day = fmtDay(d);
  return (day === 'Heute' || day === 'Gestern') ? `${day} um ${fmtTime(d)}` : `${d.toLocaleDateString('de-DE')} ${fmtTime(d)}`;
}
export function fmtDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = n => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function debounce(fn, ms = 300) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Kopiert!', 'success', 1800); }
  catch { toast('Kopieren nicht möglich', 'error'); }
}

// ---------- Lautstärke pro Person (wird pro Freund gespeichert, gilt in Anrufen und Sprachkanälen) ----------
export const userVolPct = uid => Math.max(0, Math.min(MAX_VOL, Number(localStorage.getItem(`nyx.uvol.${uid}`) ?? 100)));
export function setUserVolPct(uid, pct) { localStorage.setItem(`nyx.uvol.${uid}`, String(pct)); }

// Rechtsklick-Menü mit Regler. evt = das contextmenu-Event (Menü erscheint an der Maus)
export function volumeMenu(evt, { uid, name, onChange }) {
  evt.preventDefault();
  const at = { getBoundingClientRect: () => new DOMRect(evt.clientX, evt.clientY, 0, 0), contains: () => false };
  const v = userVolPct(uid);
  const { el: p } = popover(at, `<div class="uvol-pop">
      <div class="uvol-head">${icon('volume')}<b>Lautstärke von ${esc(name)}</b></div>
      <div class="uvol-row"><input type="range" min="0" max="${MAX_VOL}" step="5" value="${v}" list="uvol-marks"><datalist id="uvol-marks"><option value="100"></option></datalist><span class="uvol-val">${v}%</span></div>
      <button class="btn ghost sm" type="button" data-uvol-reset>Zurück auf 100%</button>
    </div>`, { side: 'bottom', cls: 'uvol' });
  const range = p.querySelector('input'), val = p.querySelector('.uvol-val');
  const apply = pct => { setUserVolPct(uid, pct); range.value = pct; val.textContent = `${pct}%`; val.classList.toggle('loud', pct > 100); onChange?.(pct); };
  val.classList.toggle('loud', v > 100);
  range.addEventListener('input', () => apply(Number(range.value)));
  p.querySelector('[data-uvol-reset]').addEventListener('click', () => apply(100));
}

// ---------- 1.3.1: Chat neben dem Stream (wie bei Discord) ----------
// Beim Streamen rückt der Chat rechts neben den Stream – auch im Vollbild. Der Knopf blendet ihn ein/aus.
const SIDE_KEY = 'nyx.sideChat';
export const sideChatOn = () => localStorage.getItem(SIDE_KEY) !== '0';
const applySideChat = () => document.body.classList.toggle('nsc', !sideChatOn());
applySideChat();
export function toggleSideChat() {
  localStorage.setItem(SIDE_KEY, sideChatOn() ? '0' : '1');
  applySideChat();
}
// Vollbild für Anrufe: Ist der Anruf in einem Chat, wird die ganze Chat-Spalte (Stream + Chat) zum Vollbild.
// So bleiben Chat, Emoji-Auswahl, Menüs und Hinweise sichtbar. Sonst (Server-Sprachkanal) wie bisher.
export function callFullscreen(stageEl, fallback) {
  if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); return; }
  const col = stageEl?.closest('.chat-col');
  if (!col) { (fallback || stageEl)?.requestFullscreen?.().catch(() => {}); return; }
  col.classList.add('fs-col');
  document.documentElement.requestFullscreen().catch(() => col.classList.remove('fs-col'));
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) document.querySelectorAll('.fs-col').forEach(c => c.classList.remove('fs-col'));
});
