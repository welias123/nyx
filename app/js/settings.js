// Einstellungen (Vollbild-Overlay wie bei Discord)
import { auth, sendPasswordResetEmail, sendEmailVerification, reload } from './firebase.js';
import { state } from './state.js';
import { settings, setSetting, DEFAULTS } from './settings-store.js';
import { RINGTONES, MESSAGE_TONES, previewRingtone, previewMessageTone, applySink } from './sounds.js';
import { RESOLUTIONS, FPS, qualityOf, nearestFps, uploadNeed, fpsAllowed } from './call.js';
import { mediaField, gamePicker, favoritesEditor, profileCardHTML, bindProfileCard, claimUsername, saveProfile, USERNAME_RE, BANNER_COLORS, isUsernameFree } from './profile.js';
import { el, esc, icon, toast, avatarHTML, copyText, debounce } from './ui.js';
import { getMic, closeMic } from './mic.js';
import { desktop } from './desktop.js';
import { myDetectedGame } from './activity.js';
import { on as onEvt } from './state.js';

// ---------- Farbthemen ----------
export const THEMES = {
  nebula: { name: 'Nebula', a: '#8b5cf6', b: '#d946ef', l: '#a78bfa', rgb: '139,92,246' },
  sakura: { name: 'Sakura', a: '#ec4899', b: '#a855f7', l: '#f472b6', rgb: '236,72,153' },
  inferno: { name: 'Inferno', a: '#ef4444', b: '#f97316', l: '#f87171', rgb: '239,68,68' },
  gold: { name: 'Gold', a: '#f59e0b', b: '#f97316', l: '#fbbf24', rgb: '245,158,11' },
  toxic: { name: 'Toxic', a: '#10b981', b: '#84cc16', l: '#34d399', rgb: '16,185,129' },
  frost: { name: 'Frost', a: '#06b6d4', b: '#8b5cf6', l: '#67e8f9', rgb: '6,182,212' },
  ocean: { name: 'Ocean', a: '#3b82f6', b: '#06b6d4', l: '#60a5fa', rgb: '59,130,246' },
  mono: { name: 'Mono', a: '#d4d4d8', b: '#71717a', l: '#fafafa', rgb: '212,212,216' },
};

export function applyAppearance() {
  const t = THEMES[settings.theme] || THEMES.nebula;
  const r = document.documentElement.style;
  r.setProperty('--accent', t.a); r.setProperty('--accent2', t.b);
  r.setProperty('--accent-l', t.l); r.setProperty('--accent-rgb', t.rgb);
  document.documentElement.classList.toggle('no-anim', !settings.animations);
  document.documentElement.classList.toggle('compact', !!settings.compact);
}

// ---------- Overlay ----------
const SECTIONS = [
  { group: 'Benutzereinstellungen' },
  { id: 'account', label: 'Mein Konto', ic: 'user' },
  { id: 'profile', label: 'Profil', ic: 'edit' },
  { group: 'App-Einstellungen' },
  { id: 'voice', label: 'Sprache & Video', ic: 'mic' },
  { id: 'stream', label: 'Streaming', ic: 'screen' },
  { id: 'sounds', label: 'Benachrichtigungen', ic: 'bell' },
  { id: 'activity', label: 'Spiel-Aktivität', ic: 'gamepad' },
  { id: 'appearance', label: 'Darstellung', ic: 'palette' },
  { id: 'keys', label: 'Tastenkürzel', ic: 'keyboard' },
  ...(desktop ? [{ id: 'app', label: 'Windows', ic: 'monitor' }] : []),
];

let open = null;

export function openSettings(section = 'account') {
  if (open) { open.go(section); return; }
  const ov = el(`<div class="settings-ov">
    <nav class="st-nav"><div class="st-nav-inner">
      ${SECTIONS.map(s => s.group ? `<div class="st-group">${s.group}</div>` : `<button class="st-link" data-s="${s.id}">${icon(s.ic)}<span>${s.label}</span></button>`).join('')}
      <div class="st-sep"></div>
      <button class="st-link danger" data-s="logout">${icon('logout')}<span>Abmelden</span></button>
      <div class="st-ver muted small" id="st-ver">Nyx</div>
    </div></nav>
    <section class="st-content"><div class="st-inner" id="st-inner"></div>
      <button class="st-close" title="Schließen (Esc)">${icon('x')}<small>ESC</small></button></section>
  </div>`);
  document.body.appendChild(ov);
  requestAnimationFrame(() => ov.classList.add('show'));
  desktop?.app.version().then(v => { ov.querySelector('#st-ver').textContent = `Nyx v${v}`; });

  let cleanup = null;
  const inner = ov.querySelector('#st-inner');
  function go(id) {
    if (id === 'logout') { close(); import('./main.js').then(m => m.logout()); return; }
    if (cleanup && cleanup() === false) return; // ungespeicherte Änderungen
    cleanup = null;
    ov.querySelectorAll('.st-link').forEach(b => b.classList.toggle('active', b.dataset.s === id));
    inner.innerHTML = ''; inner.classList.remove('enter'); void inner.offsetWidth; inner.classList.add('enter');
    inner.scrollTop = 0;
    cleanup = RENDER[id](inner) || null;
  }
  function close() {
    if (cleanup && cleanup() === false) return;
    cleanup = null;
    removeEventListener('keydown', onKey, true);
    ov.classList.remove('show');
    setTimeout(() => ov.remove(), 250);
    open = null;
  }
  const onKey = e => { if (e.key === 'Escape' && !document.querySelector('.modal-wrap') && !document.querySelector('.popover')) { e.stopPropagation(); close(); } };
  addEventListener('keydown', onKey, true);
  ov.querySelector('.st-close').addEventListener('click', close);
  ov.querySelector('.st-nav').addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (b) go(b.dataset.s); });
  open = { go, close };
  go(section);
}

// ---------- Bausteine ----------
const toggleRow = (key, title, desc = '') => `<label class="toggle-row"><span><b>${title}</b>${desc ? `<small class="muted">${desc}</small>` : ''}</span>
  <input type="checkbox" class="switch" data-set="${key}" ${settings[key] ? 'checked' : ''}></label>`;
const slider = (key, title, min, max, unit = '%') => `<div class="slider-row"><div class="sr-head"><b>${title}</b><span data-val="${key}">${settings[key]}${unit}</span></div>
  <input type="range" class="range" min="${min}" max="${max}" value="${settings[key]}" data-set="${key}" data-unit="${unit}"></div>`;

function bindSettings(root, onChange) {
  root.addEventListener('change', e => {
    const k = e.target.dataset.set; if (!k) return;
    const v = e.target.type === 'checkbox' ? e.target.checked : e.target.type === 'range' ? Number(e.target.value) : e.target.value;
    setSetting(k, v); onChange?.(k, v);
  });
  root.addEventListener('input', e => {
    const k = e.target.dataset.set; if (!k || e.target.type !== 'range') return;
    const lab = root.querySelector(`[data-val="${k}"]`); if (lab) lab.textContent = e.target.value + (e.target.dataset.unit || '');
    setSetting(k, Number(e.target.value)); onChange?.(k, Number(e.target.value));
  });
}

// ---------- Abschnitte ----------
const RENDER = {
  account(root) {
    const me = state.me;
    root.innerHTML = `<h1>Mein Konto</h1>
      <div class="acc-card" style="--banner:${esc(me.bannerColor || '#8b5cf6')}">
        <div class="acc-banner">${me.bannerUrl ? `<img src="${esc(me.bannerUrl)}" alt="" data-hb>` : ''}</div>
        <div class="acc-top">${avatarHTML(me, 80, { status: true })}<div><h2>${esc(me.displayName)}</h2><span class="muted">@${esc(me.username)}</span></div>
          <button class="btn primary sm" data-go="profile">${icon('edit')} Profil bearbeiten</button></div>
        <div class="acc-rows">
          <div class="acc-row"><div><small>ANZEIGENAME</small><b>${esc(me.displayName)}</b></div></div>
          <div class="acc-row"><div><small>BENUTZERNAME</small><b>@${esc(me.username)}</b></div><button class="btn ghost sm" data-copy="${esc(me.username)}">${icon('copy')} Kopieren</button></div>
          <div class="acc-row"><div><small>E-MAIL</small><b>${esc(state.user.email)} <span class="mail-badge" id="mail-badge"></span></b></div><button class="btn ghost sm" id="mail-verify" hidden>${icon('send')} Bestätigungs-Mail senden</button></div>
        </div>
      </div>
      <h3>Passwort &amp; Sicherheit</h3>
      <p class="muted">Wir schicken dir einen Link per E-Mail, mit dem du ein neues Passwort festlegen kannst.</p>
      <button class="btn ghost" id="pw-reset">${icon('shield')} Passwort ändern</button>`;
    root.querySelector('[data-go]').onclick = () => open.go('profile');
    root.querySelector('[data-copy]').onclick = e => copyText(e.currentTarget.dataset.copy);
    // E-Mail bestätigt? (nach Klick auf den Link in der Willkommens-Mail)
    const badge = root.querySelector('#mail-badge'), vbtn = root.querySelector('#mail-verify');
    const showMail = () => {
      const ok = !!auth.currentUser?.emailVerified;
      badge.className = `mail-badge ${ok ? 'ok' : 'warn'}`;
      badge.textContent = ok ? '✓ Bestätigt' : 'Nicht bestätigt';
      vbtn.hidden = ok;
    };
    showMail();
    if (auth.currentUser && !auth.currentUser.emailVerified) reload(auth.currentUser).then(showMail).catch(() => {});
    vbtn.onclick = async () => {
      vbtn.disabled = true;
      try { await sendEmailVerification(auth.currentUser); toast(`Mail an ${state.user.email} gesendet – schau auch im Spam-Ordner nach.`, 'success', 5000); }
      catch (e) { toast(e.code === 'auth/too-many-requests' ? 'Zu viele Versuche – probier es in ein paar Minuten nochmal.' : e.message, 'error'); }
      setTimeout(() => { vbtn.disabled = false; }, 30000);
    };
    root.querySelector('#pw-reset').onclick = async () => {
      try { await sendPasswordResetEmail(auth, state.user.email); toast(`E-Mail an ${state.user.email} gesendet.`, 'success'); }
      catch (e) { toast(e.message, 'error'); }
    };
  },

  profile(root) {
    const orig = structuredClone({
      displayName: state.me.displayName || '', username: state.me.username || '', avatarUrl: state.me.avatarUrl || '',
      bannerUrl: state.me.bannerUrl || '', bannerColor: state.me.bannerColor || '#8b5cf6', bio: state.me.bio || '',
      customStatus: state.me.customStatus || '', games: state.me.games || [], favorites: state.me.favorites || { anime: [], movies: [], series: [] },
    });
    let data = structuredClone(orig);
    root.innerHTML = `<h1>Profil</h1>
      <div class="prof-grid">
        <div class="prof-form">
          <label class="field"><span>Anzeigename</span><input class="input" id="p-dn" maxlength="32" value="${esc(data.displayName)}"></label>
          <label class="field"><span>Benutzername</span><div class="prefix-input"><i>@</i><input class="input" id="p-un" maxlength="20" value="${esc(data.username)}" spellcheck="false"></div><small class="hint" id="p-un-hint"></small></label>
          <label class="field"><span>Status-Text</span><input class="input" id="p-cs" maxlength="60" placeholder="z. B. Zockt Valorant 🎮" value="${esc(data.customStatus)}"></label>
          <div class="field"><span>Profilbild <small class="muted">– Bild oder animiertes GIF</small></span></div><div id="p-av"></div>
          <div class="field"><span>Banner <small class="muted">– Bild oder animiertes GIF</small></span></div><div id="p-bn"></div>
          <div class="field"><span>Bannerfarbe</span><div class="swatches">${BANNER_COLORS.map(c => `<button type="button" class="swatch" data-c="${c}" style="background:${c}"></button>`).join('')}
            <label class="swatch custom" title="Eigene Farbe"><input type="color" value="${esc(data.bannerColor)}">${icon('palette')}</label></div></div>
          <label class="field"><span>Über mich <small class="muted" id="p-bio-c"></small></span><textarea class="input" id="p-bio" rows="4" maxlength="300">${esc(data.bio)}</textarea></label>
          <div class="field"><span>Top 3 Spiele</span></div><div id="p-games"></div>
          <div class="field"><span>Animes, Filme &amp; Serien</span></div><div id="p-favs"></div>
        </div>
        <div class="prof-preview"><div class="ob-preview-label">Vorschau</div><div id="p-card"></div></div>
      </div>
      <div class="save-bar" id="save-bar"><span>Achtung – du hast ungespeicherte Änderungen!</span>
        <button class="link-btn" id="p-reset">Zurücksetzen</button><button class="btn ok sm" id="p-save">Änderungen speichern</button></div>`;

    const card = root.querySelector('#p-card'); bindProfileCard(card);
    const bar = root.querySelector('#save-bar');
    const dirty = () => JSON.stringify(data) !== JSON.stringify(orig);
    const update = () => {
      card.innerHTML = profileCardHTML({ ...state.me, ...data }, { cls: 'preview', full: true });
      bar.classList.toggle('show', dirty());
      root.querySelectorAll('.swatch[data-c]').forEach(s => s.classList.toggle('active', s.dataset.c === data.bannerColor));
      root.querySelector('#p-bio-c').textContent = `${data.bio.length}/300`;
    };
    const bindInput = (id, key) => root.querySelector(id).addEventListener('input', e => { data[key] = e.target.value; update(); });
    bindInput('#p-dn', 'displayName'); bindInput('#p-cs', 'customStatus'); bindInput('#p-bio', 'bio');

    const un = root.querySelector('#p-un'), hint = root.querySelector('#p-un-hint');
    const check = debounce(async v => {
      if (v === orig.username) { hint.textContent = ''; return; }
      const free = await isUsernameFree(v).catch(() => true);
      if (un.value !== v) return;
      hint.textContent = free ? '✓ Verfügbar' : '✗ Schon vergeben'; hint.className = `hint ${free ? 'good' : 'bad'}`;
    }, 400);
    un.addEventListener('input', () => {
      un.value = un.value.toLowerCase().replace(/[^a-z0-9_.]/g, '');
      data.username = un.value; update();
      if (!USERNAME_RE.test(un.value)) { hint.textContent = '3–20 Zeichen: a–z, 0–9, _ und .'; hint.className = 'hint bad'; }
      else { hint.textContent = 'Prüfe…'; hint.className = 'hint'; check(un.value); }
    });

    const mount = () => {
      root.querySelector('#p-av').replaceChildren(mediaField({ kind: 'avatar', value: data.avatarUrl, onChange: v => { data.avatarUrl = v; update(); } }));
      root.querySelector('#p-bn').replaceChildren(mediaField({ kind: 'banner', value: data.bannerUrl, onChange: v => { data.bannerUrl = v; update(); } }));
      root.querySelector('#p-games').replaceChildren(gamePicker(data.games, g => { data.games = g; update(); }));
      root.querySelector('#p-favs').replaceChildren(favoritesEditor(data.favorites, f => { data.favorites = f; update(); }));
    };
    mount();
    root.querySelectorAll('.swatch[data-c]').forEach(s => s.addEventListener('click', () => { data.bannerColor = s.dataset.c; update(); }));
    root.querySelector('input[type=color]').addEventListener('input', e => { data.bannerColor = e.target.value; update(); });

    root.querySelector('#p-reset').onclick = () => {
      data = structuredClone(orig);
      root.querySelector('#p-dn').value = data.displayName; un.value = data.username; hint.textContent = '';
      root.querySelector('#p-cs').value = data.customStatus; root.querySelector('#p-bio').value = data.bio;
      mount(); update();
    };
    root.querySelector('#p-save').onclick = async e => {
      const btn = e.currentTarget;
      if (data.displayName.trim().length < 2) return toast('Anzeigename: mindestens 2 Zeichen.', 'warn');
      if (data.games.length !== 3) return toast(`Wähle genau 3 Spiele (${data.games.length}/3).`, 'warn');
      if (!USERNAME_RE.test(data.username)) return toast('Ungültiger Benutzername.', 'warn');
      btn.disabled = true;
      try {
        if (data.username !== orig.username) await claimUsername(data.username);
        const { username, ...rest } = data;
        await saveProfile({ ...rest, displayName: rest.displayName.trim(), bio: rest.bio.trim(), customStatus: rest.customStatus.trim() });
        Object.assign(orig, structuredClone(data));
        update();
        toast('Profil gespeichert!', 'success');
      } catch (err) { toast(err.code === 'taken' ? err.message : `Speichern fehlgeschlagen: ${err.message}`, 'error'); }
      finally { btn.disabled = false; }
    };
    update();
    return () => {
      if (!dirty()) return true;
      bar.classList.remove('shake'); void bar.offsetWidth; bar.classList.add('shake');
      return false;
    };
  },

  voice(root) {
    root.innerHTML = `<h1>Sprache &amp; Video</h1>
      <div class="two-col">
        <label class="field"><span>Eingabegerät (Mikrofon)</span><select class="input" data-set="inputDevice" id="dev-in"></select></label>
        <label class="field"><span>Ausgabegerät (Lautsprecher)</span><select class="input" data-set="outputDevice" id="dev-out"></select></label>
      </div>
      <div class="two-col">${slider('inputVolume', 'Eingabelautstärke', 0, 200)}${slider('outputVolume', 'Ausgabelautstärke', 0, 100)}</div>
      <div id="dev-perm"></div>
      <h3>Mikrofon-Test</h3>
      <p class="muted small">Sag etwas – der Balken zeigt, wie laut du ankommst.</p>
      <div class="mic-test"><button class="btn primary" id="mt-btn">${icon('mic')} Test starten</button>
        <div class="meter"><b id="mt-bar"></b></div>
        <label class="mini-toggle"><input type="checkbox" id="mt-loop"> Mich selbst hören</label></div>
      <h3>Eingabemodus</h3>
      <div class="radio-cards">
        <label class="rcard ${!settings.pushToTalk ? 'active' : ''}"><input type="radio" name="mode" value="voice" ${!settings.pushToTalk ? 'checked' : ''}><b>Sprachaktivierung</b><small>Mikro ist immer an</small></label>
        <label class="rcard ${settings.pushToTalk ? 'active' : ''}"><input type="radio" name="mode" value="ptt" ${settings.pushToTalk ? 'checked' : ''}><b>Push-to-Talk</b><small>Nur senden, solange die Taste gedrückt ist</small></label>
      </div>
      <div class="ptt-row" ${settings.pushToTalk ? '' : 'hidden'}><span>Taste:</span><button class="btn ghost kbd-btn" id="ptt-key">${esc(settings.pttLabel)}</button><small class="muted">Klicken und neue Taste drücken. (Funktioniert, solange Nyx im Vordergrund ist.)</small></div>
      <h3>Sprachverarbeitung</h3>
      <p class="muted small">Geräuschunterdrückung: Hör sie dir oben an, mit „Test starten“ und „Mich selbst hören“.</p>
      <div class="radio-cards three" id="noise">${[['off', 'Aus', 'Man hört alles'], ['normal', 'Normal', 'Weniger Rauschen, zum Beispiel vom Lüfter'], ['strong', 'Stark', 'Auch Tastatur und Klicken gehen weg']].map(([v, t, d]) =>
        `<label class="rcard ${settings.noiseMode === v ? 'active' : ''}"><input type="radio" name="noise" data-set="noiseMode" value="${v}" ${settings.noiseMode === v ? 'checked' : ''}><b>${t}</b><small>${d}</small></label>`).join('')}</div>
      ${toggleRow('cleanVoicemod', 'Voicemod &amp; Soundboard unverändert senden', 'Wenn Voicemod oder ein virtuelles Kabel als Mikrofon gewählt ist, schaltet Nyx dafür alle Filter ab')}
      ${toggleRow('echoCancellation', 'Echo-Unterdrückung', 'Verhindert, dass dein Freund sich selbst hört')}
      ${toggleRow('autoGain', 'Automatische Lautstärke', 'Gleicht leise und laute Stimme aus')}
      <h3>Kamera</h3>
      <label class="field"><span>Kamera</span><select class="input" data-set="videoDevice" id="dev-cam"></select></label>
      <div class="cam-test"><video id="cam-prev" autoplay playsinline muted class="mirror"></video><button class="btn ghost" id="cam-btn">${icon('video')} Kamera testen</button></div>`;

    bindSettings(root, k => {
      if (k === 'outputDevice') applySink();
      if (k === 'noiseMode') root.querySelectorAll('#noise .rcard').forEach(c => c.classList.toggle('active', c.querySelector('input').checked));
    });
    let test = null, testing = false, turn = 0, camStream = null;

    async function fillDevices() {
      const devs = await navigator.mediaDevices.enumerateDevices();
      const opts = (kind, key) => {
        const list = devs.filter(d => d.kind === kind);
        return `<option value="default">Standard</option>` + list.filter(d => d.deviceId !== 'default' && d.deviceId !== 'communications')
          .map((d, i) => `<option value="${esc(d.deviceId)}" ${settings[key] === d.deviceId ? 'selected' : ''}>${esc(d.label || `Gerät ${i + 1}`)}</option>`).join('');
      };
      root.querySelector('#dev-in').innerHTML = opts('audioinput', 'inputDevice');
      root.querySelector('#dev-out').innerHTML = opts('audiooutput', 'outputDevice');
      root.querySelector('#dev-cam').innerHTML = opts('videoinput', 'videoDevice');
      if (devs.some(d => !d.label)) {
        root.querySelector('#dev-perm').innerHTML = `<div class="note">${icon('shield')}<span>Gerätenamen werden erst nach Freigabe angezeigt.</span><button class="btn primary sm" id="perm-btn">Freigeben</button></div>`;
        root.querySelector('#perm-btn').onclick = async () => {
          try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach(t => t.stop()); root.querySelector('#dev-perm').innerHTML = ''; fillDevices(); }
          catch (e) { toast(e.message, 'error'); }
        };
      }
    }
    fillDevices();
    navigator.mediaDevices.addEventListener('devicechange', fillDevices);

    // Mikrofon-Test
    const btn = root.querySelector('#mt-btn'), bar = root.querySelector('#mt-bar'), loop = root.querySelector('#mt-loop');
    const stopTest = () => { testing = false; turn++; test?.stop(); test = null; btn.innerHTML = `${icon('mic')} Test starten`; };
    async function startTest() {
      stopTest();
      testing = true;
      const mine = turn, m = await getMic(), { ctx, gain, analyser: an } = m; // genau wie im Anruf
      if (mine !== turn) return closeMic(m); // inzwischen umgeschaltet oder gestoppt
      const out = ctx.createGain(); out.gain.value = loop.checked ? 1 : 0;
      gain.connect(out); out.connect(ctx.destination);
      if (ctx.setSinkId && settings.outputDevice !== 'default') ctx.setSinkId(settings.outputDevice).catch(() => {});
      const buf = new Uint8Array(an.fftSize);
      let raf;
      const tick = () => {
        an.getByteTimeDomainData(buf);
        let s = 0; for (const v of buf) { const x = (v - 128) / 128; s += x * x; }
        bar.style.width = Math.min(100, Math.sqrt(s / buf.length) * 400) + '%';
        gain.gain.value = settings.inputVolume / 100;
        raf = requestAnimationFrame(tick);
      };
      tick();
      test = { stop() { cancelAnimationFrame(raf); closeMic(m); bar.style.width = '0'; }, out };
      btn.innerHTML = `${icon('stop')} Test stoppen`;
    }
    btn.onclick = async () => {
      if (testing) return stopTest();
      try { await startTest(); } catch (e) { stopTest(); toast(`Mikrofon: ${e.message}`, 'error'); }
    };
    loop.onchange = () => { if (test) test.out.gain.value = loop.checked ? 1 : 0; };
    root.addEventListener('change', e => {
      if (testing && ['inputDevice', 'noiseMode', 'cleanVoicemod', 'echoCancellation', 'autoGain'].includes(e.target.dataset.set)) startTest().catch(stopTest);
    });

    // Eingabemodus
    root.querySelectorAll('input[name=mode]').forEach(r => r.addEventListener('change', () => {
      setSetting('pushToTalk', r.value === 'ptt');
      r.closest('.radio-cards').querySelectorAll('.rcard').forEach(c => c.classList.toggle('active', c.contains(r) ? r.checked : !r.checked));
      root.querySelector('.ptt-row').hidden = r.value !== 'ptt';
    }));
    const kb = root.querySelector('#ptt-key');
    kb.onclick = () => {
      kb.textContent = 'Taste drücken…'; kb.classList.add('listening');
      const h = e => {
        e.preventDefault(); e.stopPropagation();
        const label = e.key.length === 1 ? e.key.toUpperCase() : e.code.replace(/^Key|^Digit/, '');
        setSetting('pttKey', e.code); setSetting('pttLabel', label);
        kb.textContent = label; kb.classList.remove('listening');
        removeEventListener('keydown', h, true);
      };
      addEventListener('keydown', h, true);
    };

    // Kamera-Test
    const camBtn = root.querySelector('#cam-btn'), prev = root.querySelector('#cam-prev');
    camBtn.onclick = async () => {
      if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; prev.srcObject = null; camBtn.innerHTML = `${icon('video')} Kamera testen`; return; }
      try {
        const video = { width: 1280, height: 720 };
        if (settings.videoDevice !== 'default') video.deviceId = { exact: settings.videoDevice };
        camStream = await navigator.mediaDevices.getUserMedia({ video });
        prev.srcObject = camStream; camBtn.innerHTML = `${icon('videoOff')} Test beenden`;
      } catch (e) { toast(`Kamera: ${e.message}`, 'error'); }
    };

    return () => {
      stopTest(); camStream?.getTracks().forEach(t => t.stop());
      navigator.mediaDevices.removeEventListener('devicechange', fillDevices);
      return true;
    };
  },

  stream(root) {
    root.innerHTML = `<h1>Streaming</h1>
      <p class="muted">Standard-Qualität, wenn du deinen Bildschirm teilst. Du kannst sie auch direkt beim „Live gehen“ ändern.</p>
      <h3>Auflösung</h3>
      <div class="q-cards" id="s-res">${RESOLUTIONS.map(r => `<button class="q-card ${qualityOf().key === r.key ? 'active' : ''}" data-r="${r.key}"><b>${r.label}</b><small>${r.sub || `${r.w}×${r.h}`}</small></button>`).join('')}</div>
      <h3>Bildrate</h3>
      <div class="q-cards" id="s-fps">${FPS.map(f => `<button class="q-card ${qualityOf().fps === f ? 'active' : ''}" data-f="${f}"><b>${f} FPS</b><small>${{ 30: 'Spart Internet', 60: 'Flüssig – Standard', 120: 'Nur 1080p · ca. 15 Mbit/s Upload', 240: 'Maximum – braucht viel Upload' }[f]}</small></button>`).join('')}</div>
      <div class="note" id="s-info"></div>
      ${toggleRow('streamAudio', 'Ton übertragen', 'Spiel- &amp; PC-Sound mitsenden (bei ganzem Bildschirm)')}
      ${toggleRow('allowRemote', 'Fernsteuerung erlauben', 'Freunde, die deinem Bildschirm zuschauen, dürfen fragen, ob sie dir mit Maus und Tastatur helfen dürfen. Du musst es jedes Mal selbst bestätigen.')}
      ${toggleRow('showStats', 'Stream-Infos anzeigen', 'Auflösung, FPS und Bitrate unten im Stream')}
      <h3>Zuschauen</h3>
      <label class="toggle-row"><span><b>Streams über die Grafikkarte dekodieren</b><small class="muted">Aus (empfohlen): Streams deiner Freunde laufen flüssig, auch wenn du nebenbei zockst. Nur einschalten, wenn dein Prozessor sehr schwach ist.</small></span>
        <input type="checkbox" class="switch" id="s-hwdec" disabled></label>
      <div class="note" id="s-hwdec-note" hidden></div>
      <h3>Gut zu wissen</h3>
      <ul class="tips">
        <li>Für <b>1440p mit 60 FPS</b> brauchst du ungefähr <b>15 Mbit/s Upload</b>, für <b>1080p mit 60 FPS</b> etwa <b>9 Mbit/s</b> – und dein Freund genauso viel Download.</li>
        <li>Unten im Stream siehst du live, was wirklich ankommt (z. B. <code>2560×1440 · 60 FPS · 14.2 Mbit/s</code>). Steht dort „CPU am Limit“, stell auf 1080p.</li>
        <li>Beim Teilen wählst du einen ganzen <b>Bildschirm</b> (bei mehreren Monitoren frei wählbar, der Hauptbildschirm ist vorausgewählt) oder ein einzelnes <b>Fenster</b>, z. B. nur dein Spiel oder einen Browser-Tab.</li>
        <li>Mit „Ton übertragen“ nimmt Windows den <b>ganzen PC-Sound</b> auf. Dein Freund hört sich dabei evtl. leise selbst – dann den Ton aus- oder dessen Lautstärke im Stream runterdrehen.</li>
      </ul>`;
    bindSettings(root);
    const hw = root.querySelector('#s-hwdec'), hwNote = root.querySelector('#s-hwdec-note'), sf = window.nyx?.startFlags;
    if (sf) {
      const showNote = (saved, active) => {
        hwNote.hidden = !!saved.hwDecode === !!active.hwDecode;
        hwNote.innerHTML = `${icon('zap')}<span>Wird nach einem Neustart von Nyx aktiv.</span> <button class="btn ghost sm" id="s-restart">Jetzt neu starten</button>`;
        hwNote.querySelector('#s-restart').onclick = () => sf.restart();
      };
      sf.get().then(({ saved, active }) => { hw.checked = !!saved.hwDecode; hw.disabled = false; showNote(saved, active);
        hw.onchange = async () => { await sf.set('hwDecode', hw.checked); const r = await sf.get(); showNote(r.saved, r.active); };
      });
    }
    const info = root.querySelector('#s-info');
    const upd = () => { const q = qualityOf(); info.innerHTML = `${icon('zap')}<span>Aktuell: <b>${q.label}${q.sub ? ' (' + q.sub + ')' : ''} · ${q.fps} FPS</b> mit bis zu <b>${(q.br / 1e6).toFixed(0)} Mbit/s</b>. Dafür brauchst du ca. <b>${uploadNeed(q)} Mbit/s Upload</b>.</span>`; };
    const sync = (r, f) => { setSetting('streamRes', r); setSetting('streamFps', f); root.querySelectorAll('[data-r]').forEach(x => x.classList.toggle('active', x.dataset.r === r)); root.querySelectorAll('[data-f]').forEach(x => x.classList.toggle('active', Number(x.dataset.f) === f)); upd(); };
    // 120 FPS nur mit 1080p
    root.querySelector('#s-res').onclick = e => { const b = e.target.closest('[data-r]'); if (!b) return; const r = b.dataset.r, f = qualityOf().fps; sync(r, fpsAllowed(r, f) ? f : 60); };
    root.querySelector('#s-fps').onclick = e => { const b = e.target.closest('[data-f]'); if (!b) return; const f = Number(b.dataset.f), r = qualityOf().key; sync(fpsAllowed(r, f) ? r : '1080', f); };
    upd();
  },

  sounds(root) {
    root.innerHTML = `<h1>Benachrichtigungen</h1>
      <h3>Klingelton</h3>
      <p class="muted small">So klingt es, wenn dich jemand anruft. Klick auf ▶ zum Anhören.</p>
      <div class="ring-list">${Object.entries(RINGTONES).map(([id, r]) => `
        <div class="ring ${settings.ringtone === id ? 'active' : ''}" data-ring="${id}">
          <button class="round-btn play" data-play="${id}" title="Anhören">${icon('play')}</button>
          <div><b>${r.name}</b><small class="muted">${r.desc}</small></div>
          <span class="ring-check">${icon('check')}</span>
        </div>`).join('')}</div>
      ${slider('ringVolume', 'Klingelton-Lautstärke', 0, 100)}
      <h3>Sounds</h3>
      ${toggleRow('sounds', 'App-Sounds', 'Beitreten, Verlassen, Stummschalten, Stream…')}
      ${toggleRow('messageSound', 'Nachrichten-Sound', 'Kurzer Ton bei neuen Nachrichten')}
      <div class="ring-list mtone-list">${Object.entries(MESSAGE_TONES).map(([id, r]) => `
        <div class="ring ${settings.messageTone === id ? 'active' : ''}" data-mtone="${id}">
          <button class="round-btn play" data-mplay="${id}" title="Anhören">${icon('play')}</button>
          <div><b>${r.name}</b><small class="muted">${r.desc}</small></div>
          <span class="ring-check">${icon('check')}</span>
        </div>`).join('')}</div>
      <h3>Desktop-Benachrichtigungen</h3>
      ${toggleRow('desktopNotifs', 'Windows-Benachrichtigungen', 'Bei Nachrichten &amp; Anrufen, wenn Nyx im Hintergrund ist')}
      <p class="muted small">Tipp: Mit dem Status „Bitte nicht stören“ bist du komplett stumm.</p>`;
    bindSettings(root, async (k, v) => {
      if (k === 'desktopNotifs' && v && 'Notification' in window && Notification.permission !== 'granted') {
        const p = await Notification.requestPermission();
        if (p !== 'granted') { setSetting('desktopNotifs', false); root.querySelector('[data-set="desktopNotifs"]').checked = false; toast('Benachrichtigungen wurden blockiert.', 'warn'); }
      }
    });
    root.querySelector('.mtone-list').addEventListener('click', e => {
      const r = e.target.closest('[data-mtone]');
      if (!r) return;
      setSetting('messageTone', r.dataset.mtone);
      root.querySelectorAll('[data-mtone]').forEach(x => x.classList.toggle('active', x === r));
      previewMessageTone(r.dataset.mtone);
    });
    root.querySelector('.ring-list').addEventListener('click', e => {
      const play = e.target.closest('[data-play]');
      if (play) { previewRingtone(play.dataset.play); play.classList.add('pulse'); setTimeout(() => play.classList.remove('pulse'), 600); }
      const r = e.target.closest('[data-ring]');
      if (r) { setSetting('ringtone', r.dataset.ring); root.querySelectorAll('.ring').forEach(x => x.classList.toggle('active', x === r)); if (!play) previewRingtone(r.dataset.ring); }
    });
  },

  activity(root) {
    const draw = () => {
      const g = myDetectedGame();
      const box = root.querySelector('#act-now');
      if (box) box.innerHTML = g
        ? `<div class="act-card big"><div class="act-cover">${g.cover ? `<img src="${esc(g.cover)}" alt="" data-hb>` : ''}${icon('gamepad')}</div><div class="act-txt"><small>Gerade erkannt</small><b>${esc(g.name)}</b><small>${settings.shareActivity ? 'Deine Freunde sehen: „Spielt ' + esc(g.name) + '“' : 'Wird nicht angezeigt (ausgeschaltet)'}</small></div></div>`
        : `<div class="act-card big empty"><div class="act-cover">${icon('gamepad')}</div><div class="act-txt"><b>Kein Spiel erkannt</b><small>Starte ein Spiel – nach ein paar Sekunden steht es hier.</small></div></div>`;
    };
    root.innerHTML = `<h1>Spiel-Aktivität</h1>
      <p class="muted">Nyx erkennt automatisch, welches Spiel du gerade spielst, und zeigt es deinen Freunden – mit Cover, in der Freundesliste, im Profil und in Servern.</p>
      <div id="act-now"></div>
      ${toggleRow('shareActivity', 'Zeige, was ich spiele', 'Aus = niemand sieht dein Spiel. Im Status „Unsichtbar“ wird es auch nie gezeigt.')}
      <h3>🎵 Hört gerade</h3>
      ${toggleRow('shareMusic', 'Zeige, was ich höre', 'Spotify, YouTube im Browser, Apple Music, Deezer … und Nyx Music. Nyx liest nur Titel und Künstler aus Windows – kein Login nötig.')}
      <p class="muted small">Erkannt werden über 150 bekannte Spiele sowie alle Steam- und Epic-Spiele. Nyx schaut nur, welche Programme laufen – sonst nichts.</p>`;
    bindSettings(root, draw);
    draw();
    const off = onEvt('activity', draw);
    const iv = setInterval(draw, 5000);
    return () => { off(); clearInterval(iv); };
  },

  appearance(root) {
    root.innerHTML = `<h1>Darstellung</h1>
      <h3>Farbthema</h3>
      <div class="themes">${Object.entries(THEMES).map(([id, t]) => `
        <button class="theme ${settings.theme === id ? 'active' : ''}" data-theme="${id}" style="--a:${t.a};--b:${t.b}">
          <span class="th-prev"><i></i><i></i><i></i></span><b>${t.name}</b></button>`).join('')}</div>
      <h3>Effekte</h3>
      ${toggleRow('particles', 'Leuchtpartikel im Hintergrund', 'Schwebende, verbundene Lichtpunkte')}
      ${toggleRow('animations', 'Animationen', 'Übergänge, Glow und Bewegungen')}
      ${toggleRow('compact', 'Kompakter Chat', 'Mehr Nachrichten auf einmal sehen')}`;
    bindSettings(root, () => applyAppearance());
    root.querySelector('.themes').onclick = e => {
      const b = e.target.closest('[data-theme]'); if (!b) return;
      setSetting('theme', b.dataset.theme); applyAppearance();
      root.querySelectorAll('.theme').forEach(x => x.classList.toggle('active', x === b));
    };
  },

  keys(root) {
    const rows = [
      ['Strg', 'Umschalt', 'M', 'Mikrofon stumm / an', desktop ? 'überall – auch im Spiel' : ''],
      ['Strg', 'Umschalt', 'D', 'Taub schalten', desktop ? 'überall – auch im Spiel' : ''],
      [settings.pttLabel, null, null, 'Push-to-Talk (wenn aktiviert)', 'Nyx im Vordergrund'],
      ['Strg', 'K', null, 'Unterhaltung finden', ''],
      ['Strg', ',', null, 'Einstellungen öffnen', ''],
      ['Enter', null, null, 'Nachricht senden', 'Umschalt+Enter = neue Zeile'],
      ['Esc', null, null, 'Fenster / Einstellungen schließen', ''],
      ...(desktop ? [['Strg', 'Umschalt', 'I', 'Entwickler-Tools (bei Problemen)', '']] : []),
    ];
    root.innerHTML = `<h1>Tastenkürzel</h1><div class="keys">${rows.map(r => `
      <div class="key-row"><span class="kbds">${r.slice(0, 3).filter(Boolean).map(k => `<kbd>${esc(k)}</kbd>`).join('<i>+</i>')}</span>
        <span><b>${r[3]}</b>${r[4] ? `<small class="muted">${r[4]}</small>` : ''}</span></div>`).join('')}</div>
      <p class="muted small">Push-to-Talk-Taste änderst du unter „Sprache &amp; Video“.</p>`;
  },

  app(root) {
    root.innerHTML = `<h1>Windows</h1>
      <label class="toggle-row"><span><b>Mit Windows starten</b><small class="muted">Nyx startet beim Hochfahren leise im Tray</small></span><input type="checkbox" class="switch" id="autostart"></label>
      <h3>Updates</h3>
      <p class="muted">Nyx aktualisiert sich automatisch über GitHub. <span id="ver"></span></p>
      <button class="btn ghost" id="upd">${icon('sparkle')} Nach Updates suchen</button>
      <h3>Beenden</h3>
      <p class="muted small">Das X oben rechts schickt Nyx in den Tray (unten rechts neben der Uhr), damit du weiter Anrufe bekommst.</p>
      <button class="btn danger" id="quit">${icon('logout')} Nyx komplett beenden</button>`;
    const as = root.querySelector('#autostart');
    desktop.autostart.get().then(v => { as.checked = v; });
    as.onchange = () => desktop.autostart.set(as.checked);
    desktop.app.version().then(v => { root.querySelector('#ver').textContent = `Installierte Version: v${v}`; });
    root.querySelector('#upd').onclick = async () => {
      const r = await desktop.update.check();
      toast(r.status === 'dev' ? 'Updates gibt es nur in der installierten Version.' : 'Suche nach Updates…', 'info');
    };
    root.querySelector('#quit').onclick = () => desktop.app.quit();
  },
};
