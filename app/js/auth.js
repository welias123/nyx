import { auth, createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, sendEmailVerification } from './firebase.js';
import { welcomeMailReady } from './welcome-mail.js';
import { esc, icon, toast, logoSVG } from './ui.js';

const ERR = {
  'auth/invalid-email': 'Ungültige E-Mail-Adresse.',
  'auth/email-already-in-use': 'Diese E-Mail ist schon registriert. Melde dich an!',
  'auth/weak-password': 'Passwort zu schwach – mindestens 6 Zeichen.',
  'auth/invalid-credential': 'E-Mail oder Passwort ist falsch.',
  'auth/invalid-login-credentials': 'E-Mail oder Passwort ist falsch.',
  'auth/wrong-password': 'Falsches Passwort.',
  'auth/user-not-found': 'Kein Konto mit dieser E-Mail gefunden.',
  'auth/too-many-requests': 'Zu viele Versuche. Warte kurz und versuch es nochmal.',
  'auth/network-request-failed': 'Keine Internetverbindung.',
  'auth/operation-not-allowed': 'E-Mail-Login ist in Firebase noch nicht aktiviert (README, Schritt 2).',
  'auth/unauthorized-domain': 'Diese Webseite ist in Firebase nicht freigegeben (README: "Autorisierte Domains").',
};
export const authError = e => ERR[e?.code] || e?.message || 'Unbekannter Fehler';

export function renderAuth(root) {
  let mode = 'login';
  root.innerHTML = `
  <div class="screen auth-screen">
    <div class="auth-hero">
      <div class="brand big">${logoSVG(72)}<h1>Nyx</h1></div>
      <p class="hero-line">Zocken. Quatschen. <span class="grad-text">Streamen in 2K/60.</span></p>
      <ul class="hero-feats">
        <li>${icon('phone')} Sprach- &amp; Videoanrufe</li>
        <li>${icon('screen')} Bildschirm teilen bis 1440p · 60 FPS</li>
        <li>${icon('sparkle')} Animierte Avatare &amp; Banner – gratis</li>
      </ul>
    </div>
    <div class="auth-card glow-border">
      <div class="seg" id="auth-seg">
        <button type="button" data-m="login" class="active">Anmelden</button>
        <button type="button" data-m="register">Registrieren</button>
        <i class="seg-ind"></i>
      </div>
      <h2 class="auth-title">Willkommen zurück!</h2>
      <p class="muted auth-sub">Schön, dass du wieder da bist.</p>
      <form id="auth-form" novalidate>
        <label class="field"><span>E-Mail</span>
          <input class="input" type="email" name="email" required autocomplete="email" placeholder="du@beispiel.de"></label>
        <label class="field"><span>Passwort</span>
          <input class="input" type="password" name="pw" required minlength="6" autocomplete="current-password" placeholder="••••••••"></label>
        <label class="field reg-only"><span>Passwort wiederholen</span>
          <input class="input" type="password" name="pw2" minlength="6" autocomplete="new-password" placeholder="••••••••"></label>
        <div class="form-err" id="auth-err"></div>
        <button class="btn primary big shine" type="submit" id="auth-submit"><span>Anmelden</span></button>
        <button type="button" class="link-btn login-only" id="forgot">Passwort vergessen?</button>
      </form>
    </div>
  </div>`;

  const card = root.querySelector('.auth-card');
  const form = root.querySelector('#auth-form');
  const err = root.querySelector('#auth-err');
  const submit = root.querySelector('#auth-submit');

  function setMode(m) {
    mode = m;
    card.classList.toggle('register', m === 'register');
    root.querySelectorAll('#auth-seg button').forEach(b => b.classList.toggle('active', b.dataset.m === m));
    root.querySelector('.auth-title').textContent = m === 'login' ? 'Willkommen zurück!' : 'Konto erstellen';
    root.querySelector('.auth-sub').textContent = m === 'login' ? 'Schön, dass du wieder da bist.' : 'Dauert nur 30 Sekunden – versprochen.';
    submit.querySelector('span').textContent = m === 'login' ? 'Anmelden' : 'Konto erstellen';
    form.pw.autocomplete = m === 'login' ? 'current-password' : 'new-password';
    err.textContent = '';
  }
  root.querySelectorAll('#auth-seg button').forEach(b => b.addEventListener('click', () => setMode(b.dataset.m)));

  form.addEventListener('submit', async e => {
    e.preventDefault();
    err.textContent = '';
    const email = form.email.value.trim();
    const pw = form.pw.value;
    if (!email || !pw) { err.textContent = 'Bitte E-Mail und Passwort eingeben.'; return; }
    if (mode === 'register') {
      if (pw.length < 6) { err.textContent = 'Passwort: mindestens 6 Zeichen.'; return; }
      if (pw !== form.pw2.value) { err.textContent = 'Die Passwörter stimmen nicht überein.'; return; }
    }
    submit.disabled = true; submit.classList.add('loading');
    try {
      if (mode === 'login') await signInWithEmailAndPassword(auth, email, pw);
      else {
        const cred = await createUserWithEmailAndPassword(auth, email, pw);
        // Willkommens-Mail (mit Bestätigungs-Link) – kommt von "Nyx"
        if (!welcomeMailReady()) sendEmailVerification(cred.user)
          .then(() => toast(`Willkommen bei Nyx! 📬 Wir haben dir eine Mail an ${email} geschickt.`, 'success', 6000))
          .catch(() => {});
      }
      // weiter geht's automatisch über onAuthStateChanged
    } catch (ex) {
      err.textContent = authError(ex);
      card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
    } finally {
      submit.disabled = false; submit.classList.remove('loading');
    }
  });

  root.querySelector('#forgot').addEventListener('click', async () => {
    const email = form.email.value.trim();
    if (!email) { err.textContent = 'Gib zuerst oben deine E-Mail ein.'; return; }
    try {
      await sendPasswordResetEmail(auth, email);
      toast(`Link zum Zurücksetzen an ${email} gesendet.`, 'success');
    } catch (ex) { err.textContent = authError(ex); }
  });
}
