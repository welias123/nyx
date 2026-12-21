import { configured, auth, db, onAuthStateChanged, doc, getDoc } from './firebase.js';
import { state } from './state.js';
import { renderAuth } from './auth.js';
import { renderOnboarding } from './profile.js';
import { mountMain, unmountMain } from './main.js';
import { initFx } from './fx.js';
import { applyAppearance } from './settings.js';
import { logoSVG, esc } from './ui.js';
import { initTitlebar } from './desktop.js';

applyAppearance();
initFx();
initTitlebar();

// Kaputte Bilder (z. B. abgelaufene GIF-Links) einfach ausblenden
document.addEventListener('error', e => {
  if (e.target?.tagName === 'IMG' && e.target.hasAttribute('data-hb')) e.target.remove();
}, true);
document.addEventListener('click', e => { if (e.target.closest('[data-reload]')) location.reload(); });

const root = document.getElementById('app');

function loader(text = 'Lade…') {
  root.innerHTML = `<div class="screen center"><div class="loader">
    <div class="loader-logo">${logoSVG(64)}</div><div class="loader-ring"></div><p>${esc(text)}</p></div></div>`;
}

function renderSetup() {
  root.innerHTML = `<div class="screen center"><div class="card setup-card glow-border">
    <div class="brand">${logoSVG(44)}<h1>Nyx</h1></div>
    <h2>Fast geschafft! 🚀</h2>
    <p class="muted">Die App ist noch nicht mit deinem (kostenlosen) Firebase-Projekt verbunden.</p>
    <ol class="setup-steps">
      <li>Firebase-Projekt erstellen (kostenlos, kein Server nötig)</li>
      <li>E-Mail-Login, Firestore und Realtime Database aktivieren</li>
      <li>Die Daten in <code>app/js/firebase-config.js</code> eintragen</li>
      <li>Auf GitHub hochladen – die <b>Nyx-Setup.exe</b> wird dort automatisch gebaut</li>
    </ol>
    <p class="muted small">Die genaue Schritt-für-Schritt-Anleitung steht in der Datei <b>README.md</b>.</p>
  </div></div>`;
}

function renderError(e) {
  root.innerHTML = `<div class="screen center"><div class="card setup-card glow-border">
    <div class="brand">${logoSVG(44)}<h1>Nyx</h1></div>
    <h2>Verbindung fehlgeschlagen 😕</h2>
    <p class="muted">${esc(e?.message || e)}</p>
    <p class="muted small">Häufige Ursache: Firestore ist noch nicht erstellt oder die Sicherheitsregeln aus <code>firestore.rules</code> wurden nicht veröffentlicht (README, Schritt 3).</p>
    <button class="btn primary" data-reload>Nochmal versuchen</button>
  </div></div>`;
}

if (!configured) {
  renderSetup();
} else {
  loader('Verbinde…');
  onAuthStateChanged(auth, async user => {
    await unmountMain();
    state.user = user;
    state.me = null;
    if (!user) { renderAuth(root); return; }
    loader('Lade dein Profil…');
    try {
      const snap = await getDoc(doc(db, 'users', user.uid));
      const p = snap.exists() ? { uid: user.uid, ...snap.data() } : null;
      if (!p || !p.onboarded) {
        renderOnboarding(root, p || {}, prof => mountMain(root, prof));
      } else {
        mountMain(root, p);
      }
    } catch (e) {
      console.error(e);
      renderError(e);
    }
  });
}
