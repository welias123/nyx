// =========================================================
//  Einladungsseite: …/invite/#CODE  oder  …/invite/?c=CODE
//  Öffnet nyx://invite/CODE in der Desktop-App.
// =========================================================
import { PROTOCOL } from './config.js';

const CODE_RE = /^[A-Za-z0-9]{4,16}$/;
const $ = s => document.querySelector(s);

const okBox = $('[data-invite-ok]');
const errBox = $('[data-invite-error]');
const errMsg = $('[data-invite-error-msg]');
const codeEl = $('[data-invite-code]');
const openBtn = $('[data-open-app]');
const hint = $('[data-open-hint]');
const copyBtn = $('[data-copy-code]');

// Firefox zeigt bei unbekannten Protokollen sonst eine Fehlerseite → dort per unsichtbarem iframe versuchen
const isFirefox = /firefox\//i.test(navigator.userAgent);

function readCode() {
  let raw = location.hash.replace(/^#\/?/, '');
  if (!raw) {
    try { raw = new URLSearchParams(location.search).get('c') || ''; } catch { raw = ''; }
  }
  try { raw = decodeURIComponent(raw); } catch { /* kaputt kodiert → bleibt ungültig */ }
  return raw.trim().replace(/\/+$/, '');
}

let hintTimer = 0;
function tryOpen(url) {
  clearTimeout(hintTimer);
  if (hint) hint.hidden = true;
  if (isFirefox) {
    const f = document.createElement('iframe');
    f.hidden = true;
    f.src = url;
    document.body.appendChild(f);
    setTimeout(() => f.remove(), 3000);
  } else {
    location.href = url;
  }
  hintTimer = setTimeout(() => { if (hint) hint.hidden = false; }, 2200);
}

function render(auto) {
  const code = readCode();
  const ok = CODE_RE.test(code);
  if (okBox) okBox.hidden = !ok;
  if (errBox) errBox.hidden = ok;

  if (!ok) {
    if (errMsg) {
      errMsg.textContent = code
        ? 'Dieser Einladungscode sieht nicht richtig aus. Frag am besten nach einem neuen Einladungslink.'
        : 'In diesem Link fehlt der Einladungscode. Frag am besten nach einem neuen Einladungslink.';
    }
    document.title = 'Ungültige Einladung · Nyx';
    return;
  }

  const url = `${PROTOCOL}://invite/${code}`;
  if (codeEl) codeEl.textContent = code;
  if (openBtn) openBtn.href = url;
  document.title = `Einladung zu einem Server · Nyx`;
  if (auto) tryOpen(url);
}

openBtn?.addEventListener('click', e => {
  const url = openBtn.getAttribute('href');
  if (!url || !url.startsWith(`${PROTOCOL}://`)) { e.preventDefault(); return; }
  e.preventDefault();
  tryOpen(url);
});

copyBtn?.addEventListener('click', async () => {
  const code = codeEl?.textContent || '';
  if (!code) return;
  const label = copyBtn.querySelector('span');
  try {
    await navigator.clipboard.writeText(code);
    if (label) label.textContent = 'Kopiert!';
  } catch {
    if (label) label.textContent = 'Nicht möglich';
  }
  copyBtn.classList.add('done');
  setTimeout(() => { if (label) label.textContent = 'Kopieren'; copyBtn.classList.remove('done'); }, 1800);
});

addEventListener('hashchange', () => render(false));
render(true);
