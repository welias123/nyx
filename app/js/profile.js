import { db, auth, signOut, doc, getDoc, updateDoc, runTransaction, serverTimestamp } from './firebase.js';
import { state, emit } from './state.js';
import { GAMES, findGame, gameCover } from './games.js';
import { esc, icon, toast, avatarHTML, openModal, presenceOf, PRESENCE, hashHue, logoSVG, debounce, toDate, el } from './ui.js';
import { desktop } from './desktop.js';
import { activityCardHTML } from './activity.js';
import { welcomeMailReady, sendWelcomeMail } from './welcome-mail.js';

export const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
export const BANNER_COLORS = ['#8b5cf6', '#d946ef', '#ec4899', '#ef4444', '#f97316', '#f59e0b', '#22c55e', '#14b8a6', '#06b6d4', '#3b82f6', '#6366f1', '#27272a'];
export const FAV_CATS = [
  { key: 'anime', label: 'Animes', ph: 'z. B. One Piece, Jujutsu Kaisen…' },
  { key: 'movies', label: 'Filme', ph: 'z. B. Interstellar, John Wick…' },
  { key: 'series', label: 'Serien', ph: 'z. B. Breaking Bad, Arcane…' },
];

// ================= Daten =================
export async function claimUsername(username, extra = {}) {
  const uid = state.user.uid;
  const uname = username.toLowerCase();
  await runTransaction(db, async tx => {
    const nameRef = doc(db, 'usernames', uname);
    const userRef = doc(db, 'users', uid);
    const nameSnap = await tx.get(nameRef);
    const userSnap = await tx.get(userRef);
    if (nameSnap.exists() && nameSnap.data().uid !== uid) throw Object.assign(new Error('Dieser Benutzername ist schon vergeben.'), { code: 'taken' });
    const old = userSnap.exists() ? userSnap.data().username : null;
    if (old && old !== uname) tx.delete(doc(db, 'usernames', old));
    if (!nameSnap.exists()) tx.set(nameRef, { uid });
    tx.set(userRef, { uid, username: uname, ...extra }, { merge: true });
  });
}

export async function isUsernameFree(uname) {
  const s = await getDoc(doc(db, 'usernames', uname));
  return !s.exists() || s.data().uid === state.user.uid;
}

export async function saveProfile(patch) {
  await updateDoc(doc(db, 'users', state.user.uid), patch);
}

// ================= Bilder =================
const PAGE_LINK = /(tenor\.com\/(view|[a-z]{2}\/view)|giphy\.com\/gifs|pinterest\.[a-z.]+\/pin|imgur\.com\/(a|gallery)\/)/i;

function readFile(file) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
}
async function fileToDataUrl(file, max) {
  if (file.type === 'image/gif') {
    if (file.size > 380 * 1024) throw new Error('Das GIF ist zu groß (max. 380 KB). Füge stattdessen einfach einen Link aus dem Internet ein.');
    return readFile(file);
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Bild konnte nicht gelesen werden.')); i.src = url; });
    const sc = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let out = c.toDataURL('image/webp', 0.86);
    if (!out.startsWith('data:image/webp')) out = c.toDataURL('image/jpeg', 0.86);
    return out;
  } finally { URL.revokeObjectURL(url); }
}

export function mediaField({ kind, value = '', onChange }) {
  let val = value;
  const isAv = kind === 'avatar';
  const root = el(`<div class="media-field mf-${kind}">
    <div class="mf-preview"></div>
    <div class="mf-controls">
      <div class="input-row">
        <input class="input" type="url" placeholder="${isAv ? 'Link zu Bild oder GIF einfügen…' : 'Link zu Banner-Bild oder GIF einfügen…'}">
        <button type="button" class="btn ghost sm mf-upload">${icon('upload')}<span>Hochladen</span></button>
        <input type="file" accept="image/*" hidden>
      </div>
      <div class="mf-hint">${icon('sparkle')} <span>Animiert geht auch – gratis! Such auf <b>tenor.com</b> oder <b>giphy.com</b> ein GIF → <b>Rechtsklick → „Bildadresse kopieren“</b> → hier einfügen.</span></div>
      <div class="mf-err"></div>
      <button type="button" class="link-btn mf-clear">Entfernen</button>
    </div></div>`);
  const prev = root.querySelector('.mf-preview');
  const url = root.querySelector('input[type=url]');
  const file = root.querySelector('input[type=file]');
  const err = root.querySelector('.mf-err');
  const clear = root.querySelector('.mf-clear');

  function render() {
    prev.innerHTML = val ? `<img src="${esc(val)}" alt="">` : `<div class="mf-empty">${icon(isAv ? 'user' : 'image')}</div>`;
    const img = prev.querySelector('img');
    if (img) img.onerror = () => {
      err.textContent = PAGE_LINK.test(val)
        ? 'Das ist ein Link zur Webseite, nicht zum Bild. Rechtsklick auf das GIF → „Bildadresse kopieren“.'
        : 'Bild konnte nicht geladen werden. Ist der Link richtig?';
      prev.innerHTML = `<div class="mf-empty bad">${icon('x')}</div>`;
    };
    if (!val.startsWith('data:')) url.value = val;
    clear.hidden = !val;
  }
  function set(v) { val = v; err.textContent = ''; render(); onChange?.(v); }

  url.addEventListener('input', debounce(() => {
    const v = url.value.trim();
    if (v && !/^https?:\/\//i.test(v)) { err.textContent = 'Der Link muss mit https:// anfangen.'; return; }
    if (v && PAGE_LINK.test(v)) { err.textContent = 'Das ist ein Link zur Webseite, nicht zum Bild. Rechtsklick auf das GIF → „Bildadresse kopieren“.'; }
    set(v);
  }, 400));
  root.querySelector('.mf-upload').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files[0]; file.value = '';
    if (!f) return;
    try { set(await fileToDataUrl(f, isAv ? 256 : 960)); url.value = ''; }
    catch (e) { err.textContent = e.message; }
  });
  clear.addEventListener('click', () => { url.value = ''; set(''); });
  render();
  return root;
}

// ================= Spiele =================
export function gameTile(name) {
  const cover = gameCover(name);
  const h = hashHue(name);
  return `<div class="game-tile" style="--g1:hsl(${h} 70% 45%);--g2:hsl(${(h + 60) % 360} 80% 30%)">
    ${cover ? `<img src="${esc(cover)}" alt="" loading="lazy" data-hb>` : ''}
    <span class="gt-name">${esc(name)}</span></div>`;
}

export function gamePicker(selected, onChange) {
  let sel = [...(selected || [])].slice(0, 3);
  const root = el(`<div class="game-picker">
    <div class="gp-slots"></div>
    <div class="search-box">${icon('search')}<input class="input" placeholder="Spiel suchen… (z. B. Valorant, Minecraft, GTA)"></div>
    <div class="gp-grid"></div></div>`);
  const slots = root.querySelector('.gp-slots');
  const grid = root.querySelector('.gp-grid');
  const input = root.querySelector('input');

  function renderSlots() {
    slots.innerHTML = [0, 1, 2].map(i => {
      const g = sel[i];
      return g
        ? `<div class="gp-slot filled">${gameTile(g)}<span class="gp-rank">#${i + 1}</span><button type="button" class="gp-remove" data-rm="${i}" title="Entfernen">${icon('x')}</button></div>`
        : `<div class="gp-slot empty"><b>#${i + 1}</b><small>Spiel wählen</small></div>`;
    }).join('');
  }
  function renderGrid() {
    const q = input.value.trim().toLowerCase();
    const list = (q ? GAMES.filter(g => g.name.toLowerCase().includes(q)) : GAMES).slice(0, 60);
    const raw = input.value.trim();
    const custom = q && !GAMES.some(g => g.name.toLowerCase() === q)
      ? `<button type="button" class="gp-card custom" data-g="${esc(raw)}"><div class="game-tile custom-tile">${icon('plus')}<span class="gt-name">„${esc(raw)}“ hinzufügen</span></div></button>` : '';
    grid.innerHTML = list.map(g => `<button type="button" class="gp-card ${sel.includes(g.name) ? 'selected' : ''}" data-g="${esc(g.name)}">
      ${gameTile(g.name)}<span class="gp-check">${icon('check')}</span></button>`).join('') + custom
      || '<p class="muted">Nichts gefunden.</p>';
  }
  function toggle(name) {
    const i = sel.indexOf(name);
    if (i >= 0) sel.splice(i, 1);
    else if (sel.length >= 3) { toast('Maximal 3 Spiele – entferne zuerst eins.', 'warn'); return; }
    else sel.push(name.slice(0, 60));
    renderSlots(); renderGrid(); onChange?.([...sel]);
  }
  root.addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]');
    if (rm) { sel.splice(Number(rm.dataset.rm), 1); renderSlots(); renderGrid(); onChange?.([...sel]); return; }
    const c = e.target.closest('[data-g]');
    if (c) { toggle(c.dataset.g); if (c.classList.contains('custom')) input.value = ''; renderGrid(); }
  });
  input.addEventListener('input', renderGrid);
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); grid.querySelector('[data-g]')?.click(); } });
  renderSlots(); renderGrid();
  return root;
}

// ================= Animes / Filme / Serien (mit Covern) =================
// Einträge sind {t: Titel, c: Cover-URL}; ältere Profile haben nur Text → wird hier vereinheitlicht
export const favOf = v => (typeof v === 'string' ? { t: v, c: null } : { t: String(v?.t || ''), c: v?.c || null });

function favCover(f, cls = '') {
  const hue = hashHue(f.t || '?');
  return `<div class="fav-cover ${cls}" style="--h:${hue}">
    <span>${esc((f.t || '?').trim().charAt(0).toUpperCase())}</span>
    ${f.c ? `<img src="${esc(f.c)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-hb>` : ''}
  </div>`;
}

export function favoritesEditor(favs, onChange) {
  const data = Object.fromEntries(FAV_CATS.map(c => [c.key, (favs?.[c.key] || []).map(favOf)]));
  const root = el(`<div class="fav-editor">${FAV_CATS.map(c => `
    <div class="fav-cat" data-cat="${c.key}">
      <div class="fav-head">${icon('film')}<b>${c.label}</b><small class="muted">optional</small></div>
      <div class="fav-items"></div>
      <div class="fav-search">
        <input class="input" maxlength="60" placeholder="${c.ph}">
        <div class="fav-sugg" hidden></div>
      </div>
    </div>`).join('')}</div>`);

  function render(cat) {
    root.querySelector(`[data-cat="${cat}"] .fav-items`).innerHTML = data[cat].map((f, i) => `
      <div class="fav-item" title="${esc(f.t)}">${favCover(f)}<span class="fav-title">${esc(f.t)}</span>
        <button type="button" class="fav-del" data-del="${i}" aria-label="Entfernen">${icon('x')}</button></div>`).join('');
  }
  const changed = cat => { render(cat); onChange?.(structuredClone(data)); };

  root.querySelectorAll('.fav-cat').forEach(box => {
    const cat = box.dataset.cat;
    const inp = box.querySelector('input');
    const sugg = box.querySelector('.fav-sugg');
    let results = [], seq = 0, active = 0;

    const add = f => {
      if (!f?.t) return;
      if (data[cat].length >= 12) return toast('Maximal 12 Einträge pro Kategorie.', 'warn');
      if (!data[cat].some(x => x.t.toLowerCase() === f.t.toLowerCase())) data[cat].push({ t: f.t.slice(0, 80), c: f.c || null });
      inp.value = ''; results = []; sugg.hidden = true;
      changed(cat);
    };
    const showSugg = () => {
      sugg.hidden = !results.length;
      sugg.innerHTML = results.map((r, i) => `<button type="button" class="fav-opt ${i === active ? 'active' : ''}" data-i="${i}">
        ${favCover(r, 'sm')}<span><b>${esc(r.t)}</b>${r.y ? `<small class="muted">${esc(r.y)}</small>` : ''}</span></button>`).join('');
    };
    const search = debounce(async q => {
      const my = ++seq;
      if (!desktop?.media || q.length < 2) { results = []; showSugg(); return; }
      sugg.hidden = false;
      sugg.innerHTML = '<div class="fav-loading muted small">Suche Cover…</div>';
      const r = await desktop.media.search(cat, q).catch(() => []);
      if (my !== seq || inp.value.trim() !== q) return;
      results = r; active = 0; showSugg();
      if (!r.length) { sugg.hidden = false; sugg.innerHTML = '<div class="fav-loading muted small">Nichts gefunden – mit Enter trotzdem hinzufügen</div>'; }
    }, 350);

    inp.addEventListener('input', () => search(inp.value.trim()));
    inp.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!results.length) return;
        e.preventDefault();
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
        showSugg();
      } else if (e.key === 'Escape') { sugg.hidden = true; }
      else if (e.key === 'Enter') {
        e.preventDefault();
        const v = inp.value.trim();
        if (!v) return;
        add(results[active] || { t: v });
      }
    });
    inp.addEventListener('blur', () => setTimeout(() => { sugg.hidden = true; }, 180));
    inp.addEventListener('focus', () => { if (results.length) showSugg(); });
    sugg.addEventListener('mousedown', e => e.preventDefault()); // Fokus im Feld lassen
    sugg.addEventListener('click', e => {
      const b = e.target.closest('[data-i]');
      if (b) add(results[Number(b.dataset.i)]);
    });
    box.addEventListener('click', e => {
      const b = e.target.closest('[data-del]');
      if (!b) return;
      data[cat].splice(Number(b.dataset.del), 1); changed(cat);
    });
    render(cat);
  });
  return root;
}

// ================= Profilkarte =================
// full: alles untereinander statt in Tabs (für die Vorschau beim Bearbeiten)
export function profileCardHTML(p, { cls = '', avatarSize = 88, full = false } = {}) {
  p = p || {};
  const favs = p.favorites || {};
  const hasFavs = FAV_CATS.some(c => favs[c.key]?.length);
  const st = presenceOf(p.uid);
  const since = toDate(p.createdAt);
  const bioHTML = p.bio ? `<div class="pc-sec"><h4>Über mich</h4><p class="pc-bio">${esc(p.bio)}</p></div>` : '';
  const gamesHTML = `<div class="pc-sec"><h4>${icon('gamepad')} Top 3 Spiele</h4>
          <div class="pc-games">${(p.games || []).map((g, i) => `<div class="pc-game">${gameTile(g)}<span class="gp-rank">#${i + 1}</span></div>`).join('') || '<span class="muted small">Noch keine Spiele gewählt</span>'}</div>
        </div>`;
  const favsHTML = FAV_CATS.filter(c => favs[c.key]?.length).map(c => `<div class="pc-sec"><h4>${icon('film')} ${c.label}</h4>
          <div class="pc-favs">${favs[c.key].map(favOf).map(f => `<div class="pc-fav" title="${esc(f.t)}">${favCover(f)}<span>${esc(f.t)}</span></div>`).join('')}</div></div>`).join('');
  const sinceHTML = since ? `<div class="pc-sec"><h4>Mitglied seit</h4><p class="small muted">${since.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: 'numeric' })}</p></div>` : '';
  const content = full
    ? `<div class="pc-pane pc-full">${bioHTML}${gamesHTML}${favsHTML}${sinceHTML}</div>`
    : `<div class="pc-tabs">
        <button type="button" class="active" data-pt="about">Über mich</button>
        ${hasFavs ? '<button type="button" data-pt="favs">Animes, Filme &amp; Serien</button>' : ''}
      </div>
      <div class="pc-pane" data-pane="about">${bioHTML}${gamesHTML}${sinceHTML}</div>
      ${hasFavs ? `<div class="pc-pane" data-pane="favs" hidden>${favsHTML}</div>` : ''}`;
  return `<div class="pcard ${cls}" style="--banner:${esc(p.bannerColor || '#8b5cf6')}">
    <div class="pc-banner">${p.bannerUrl ? `<img src="${esc(p.bannerUrl)}" alt="" data-hb>` : ''}</div>
    <div class="pc-head">
      <div class="pc-avatar">${avatarHTML(p, avatarSize, { status: !!p.uid })}</div>
    </div>
    <div class="pc-body">
      <div class="pc-names">
        <h3>${esc(p.displayName || 'Dein Name')}</h3>
        <div class="pc-user">@${esc(p.username || 'benutzername')}</div>
        ${p.customStatus ? `<div class="pc-cstatus">${esc(p.customStatus)}</div>` : (p.uid ? `<div class="pc-cstatus dim">${PRESENCE[st]?.label || ''}</div>` : '')}
      </div>
      ${p.uid ? activityCardHTML(p) : ''}
      ${content}
    </div></div>`;
}

export function bindProfileCard(container) {
  container.addEventListener('click', e => {
    const b = e.target.closest('[data-pt]');
    if (!b) return;
    const card = b.closest('.pcard');
    card.querySelectorAll('[data-pt]').forEach(x => x.classList.toggle('active', x === b));
    card.querySelectorAll('[data-pane]').forEach(p => { p.hidden = p.dataset.pane !== b.dataset.pt; });
  });
}

// server: { name, roles: [{name, color}], nick } – zeigt Server-Rollen im Profil
export async function openProfile(uid, actions = {}, { server } = {}) {
  let p = uid === state.user.uid ? state.me : state.friends.get(uid);
  if (!p) {
    const s = await getDoc(doc(db, 'users', uid));
    if (!s.exists()) return toast('Profil nicht gefunden', 'error');
    p = { uid, ...s.data() };
  }
  const isMe = uid === state.user.uid;
  const isFriend = state.friends.has(uid);
  const pending = state.requestsOut.some(r => r.to === uid) || state.requestsIn.some(r => r.from === uid);
  const srvHTML = server ? `<div class="pc-server">
      <h4>${icon('shield')} ${esc(server.name)}${server.nick ? ` · Nickname: <b>${esc(server.nick)}</b>` : ''}</h4>
      <div class="role-chips">${server.roles.length ? server.roles.map(r => `<span class="role-chip"><i style="background:${esc(r.color || '#99aab5')}"></i>${esc(r.name)}</span>`).join('') : '<span class="muted small">Keine Rollen</span>'}</div>
    </div>` : '';
  const { el: m, close } = openModal(`
    ${profileCardHTML(p, { cls: 'in-modal', avatarSize: 104 })}
    ${srvHTML}
    <div class="pc-actions">
      ${isFriend ? `<button class="btn primary" data-a="msg">${icon('message')} Nachricht</button>
        <button class="btn ghost" data-a="call">${icon('phone')} Anrufen</button>` : ''}
      ${!isMe && !isFriend ? `<button class="btn primary" data-a="add" ${pending ? 'disabled' : ''}>${icon('userPlus')} ${pending ? 'Anfrage ausstehend' : 'Freund hinzufügen'}</button>` : ''}
      ${isMe ? `<button class="btn primary" data-a="edit">${icon('edit')} Profil bearbeiten</button>` : ''}
    </div>`, { cls: 'profile-modal' });
  bindProfileCard(m);
  const defaults = {
    msg: id => emit('openChat', id),
    call: async id => { emit('openChat', id); (await import('./call.js')).startCall(id, false); },
    edit: async () => (await import('./settings.js')).openSettings('profile'),
    add: async () => {
      try { await (await import('./friends.js')).sendFriendRequest(p.username); toast(`Freundschaftsanfrage an @${p.username} gesendet!`, 'success'); }
      catch (err) { toast(err.message, 'error'); }
    },
  };
  m.addEventListener('click', e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    close();
    (actions[a] || defaults[a])?.(uid);
  });
}

// ================= Onboarding (Profil einrichten) =================
export function renderOnboarding(root, existing, onDone) {
  const data = {
    uid: state.user.uid,
    displayName: existing.displayName || '',
    username: existing.username || '',
    avatarUrl: existing.avatarUrl || '',
    bannerUrl: existing.bannerUrl || '',
    bannerColor: existing.bannerColor || '#8b5cf6',
    games: existing.games || [],
    bio: existing.bio || '',
    favorites: existing.favorites || { anime: [], movies: [], series: [] },
  };
  let claimed = !!existing.username;
  let step = 0;
  const STEPS = [
    { t: 'Wer bist du?', s: 'Wähle deinen Namen und deinen Benutzernamen.' },
    { t: 'Dein Look', s: 'Profilbild und Banner – auch animiert, komplett gratis.' },
    { t: 'Deine Top 3 Spiele', s: 'Was zockst du am liebsten? Wähle genau 3.' },
    { t: 'Über dich', s: 'Bio, Animes & Filme – kannst du auch später machen.' },
  ];

  root.innerHTML = `<div class="screen onboarding">
    <div class="ob-card glow-border">
      <div class="ob-top">
        <div class="brand small">${logoSVG(28)}<span>Nyx</span></div>
        <button class="link-btn" id="ob-logout">${icon('logout')} Abmelden</button>
      </div>
      <div class="ob-progress">${STEPS.map((s, i) => `<div class="ob-dot" data-i="${i}"><i>${i + 1}</i><span>${s.t}</span></div>`).join('')}<div class="ob-bar"><b></b></div></div>
      <div class="ob-head"><h2></h2><p class="muted"></p></div>
      <div class="ob-content"></div>
      <div class="ob-actions">
        <button class="btn ghost" id="ob-back">Zurück</button>
        <button class="btn primary shine" id="ob-next"><span>Weiter</span></button>
      </div>
    </div>
    <aside class="ob-preview"><div class="ob-preview-label">Vorschau – so sehen dich andere</div><div id="ob-card"></div></aside>
  </div>`;

  const content = root.querySelector('.ob-content');
  const next = root.querySelector('#ob-next');
  const back = root.querySelector('#ob-back');
  const previewBox = root.querySelector('#ob-card');
  bindProfileCard(previewBox);
  const preview = () => { previewBox.innerHTML = profileCardHTML({ ...data, uid: null }, { cls: 'preview', full: true }); };

  root.querySelector('#ob-logout').addEventListener('click', () => signOut(auth));

  function go(i) {
    step = i;
    root.querySelectorAll('.ob-dot').forEach(d => {
      const n = Number(d.dataset.i);
      d.classList.toggle('done', n < step); d.classList.toggle('active', n === step);
    });
    root.querySelector('.ob-bar b').style.width = `${(step / (STEPS.length - 1)) * 100}%`;
    root.querySelector('.ob-head h2').textContent = STEPS[step].t;
    root.querySelector('.ob-head p').textContent = STEPS[step].s;
    back.style.visibility = step === 0 ? 'hidden' : 'visible';
    next.querySelector('span').textContent = step === STEPS.length - 1 ? 'Fertig – los geht’s!' : 'Weiter';
    content.innerHTML = '';
    content.classList.remove('enter'); void content.offsetWidth; content.classList.add('enter');
    [stepName, stepLook, stepGames, stepAbout][step]();
    preview();
  }

  let unameState = { ok: claimed, msg: '' };
  function stepName() {
    content.append(el(`<div class="ob-form">
      <label class="field"><span>Anzeigename</span>
        <input class="input" id="ob-dn" maxlength="32" placeholder="So sehen dich alle, z. B. Maxi" value="${esc(data.displayName)}"></label>
      <label class="field"><span>Benutzername <small class="muted">– damit dich Freunde adden können</small></span>
        <div class="prefix-input"><i>@</i><input class="input" id="ob-un" maxlength="20" placeholder="maxi_99" value="${esc(data.username)}" autocomplete="off" spellcheck="false"></div>
        <small class="hint" id="ob-un-hint">3–20 Zeichen: Kleinbuchstaben, Zahlen, _ und .</small></label>
    </div>`));
    const dn = content.querySelector('#ob-dn');
    const un = content.querySelector('#ob-un');
    const hint = content.querySelector('#ob-un-hint');
    dn.addEventListener('input', () => {
      data.displayName = dn.value;
      if (!un.dataset.touched && !claimed) {
        un.value = dn.value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '_').replace(/[^a-z0-9_.]/g, '').slice(0, 20);
        un.dispatchEvent(new Event('input'));
      }
      preview();
    });
    const check = debounce(async v => {
      if (!USERNAME_RE.test(v)) return;
      try {
        const free = await isUsernameFree(v);
        if (un.value.toLowerCase() !== v) return;
        unameState = { ok: free, msg: free ? '✓ Verfügbar!' : '✗ Schon vergeben – probier einen anderen.' };
      } catch { unameState = { ok: true, msg: '' }; }
      hint.textContent = unameState.msg || hint.textContent;
      hint.className = `hint ${unameState.ok ? 'good' : 'bad'}`;
    }, 450);
    un.addEventListener('input', e => {
      if (e.isTrusted) un.dataset.touched = '1';
      const v = un.value.toLowerCase().replace(/[^a-z0-9_.]/g, '');
      if (v !== un.value) un.value = v;
      data.username = v; preview();
      if (!USERNAME_RE.test(v)) {
        unameState = { ok: false, msg: '' };
        hint.textContent = '3–20 Zeichen: Kleinbuchstaben, Zahlen, _ und .'; hint.className = 'hint';
      } else { hint.textContent = 'Prüfe…'; hint.className = 'hint'; check(v); }
    });
    setTimeout(() => dn.focus(), 60);
  }

  function stepLook() {
    const wrap = el(`<div class="ob-form">
      <div class="field"><span>Profilbild</span></div>
      <div id="ob-av"></div>
      <div class="field"><span>Banner</span></div>
      <div id="ob-bn"></div>
      <div class="field"><span>Bannerfarbe <small class="muted">(wenn kein Bild)</small></span>
        <div class="swatches">${BANNER_COLORS.map(c => `<button type="button" class="swatch ${c === data.bannerColor ? 'active' : ''}" data-c="${c}" style="background:${c}"></button>`).join('')}
          <label class="swatch custom" title="Eigene Farbe"><input type="color" value="${esc(data.bannerColor)}">${icon('palette')}</label></div></div>
    </div>`);
    wrap.querySelector('#ob-av').append(mediaField({ kind: 'avatar', value: data.avatarUrl, onChange: v => { data.avatarUrl = v; preview(); } }));
    wrap.querySelector('#ob-bn').append(mediaField({ kind: 'banner', value: data.bannerUrl, onChange: v => { data.bannerUrl = v; preview(); } }));
    const setColor = c => { data.bannerColor = c; wrap.querySelectorAll('.swatch').forEach(s => s.classList.toggle('active', s.dataset.c === c)); preview(); };
    wrap.querySelectorAll('[data-c]').forEach(s => s.addEventListener('click', () => setColor(s.dataset.c)));
    wrap.querySelector('input[type=color]').addEventListener('input', e => setColor(e.target.value));
    content.append(wrap);
  }

  function stepGames() {
    content.append(gamePicker(data.games, g => { data.games = g; preview(); }));
  }

  function stepAbout() {
    const wrap = el(`<div class="ob-form">
      <label class="field"><span>Über mich <small class="muted" id="bio-count"></small></span>
        <textarea class="input" id="ob-bio" rows="4" maxlength="300" placeholder="Erzähl was über dich… Was zockst du, was magst du?">${esc(data.bio)}</textarea></label>
      <div class="field"><span>Animes, Filme &amp; Serien <small class="muted">– optional, bekommt einen eigenen Tab im Profil</small></span></div>
      <div id="ob-favs"></div></div>`);
    const bio = wrap.querySelector('#ob-bio');
    const cnt = wrap.querySelector('#bio-count');
    const upd = () => { data.bio = bio.value; cnt.textContent = `${bio.value.length}/300`; preview(); };
    bio.addEventListener('input', upd); upd();
    wrap.querySelector('#ob-favs').append(favoritesEditor(data.favorites, f => { data.favorites = f; preview(); }));
    content.append(wrap);
  }

  back.addEventListener('click', () => step > 0 && go(step - 1));
  next.addEventListener('click', async () => {
    try {
      next.disabled = true;
      if (step === 0) {
        data.displayName = data.displayName.trim();
        if (data.displayName.length < 2) return toast('Dein Anzeigename braucht mindestens 2 Zeichen.', 'warn');
        if (!USERNAME_RE.test(data.username)) return toast('Benutzername: 3–20 Zeichen (a–z, 0–9, _ und .)', 'warn');
        await claimUsername(data.username, {
          displayName: data.displayName,
          onboarded: false,
          ...(existing.createdAt ? {} : { createdAt: serverTimestamp() }),
        });
        claimed = true;
        existing.createdAt = existing.createdAt || true;
      }
      if (step === 2 && data.games.length !== 3) return toast(`Wähle genau 3 Spiele (${data.games.length}/3).`, 'warn');
      if (step < STEPS.length - 1) return go(step + 1);
      // Fertig
      await saveProfile({
        displayName: data.displayName, avatarUrl: data.avatarUrl, bannerUrl: data.bannerUrl, bannerColor: data.bannerColor,
        games: data.games, bio: data.bio.trim(), favorites: data.favorites, onboarded: true,
      });
      toast('Profil fertig! Willkommen bei Nyx 🎉', 'success');
      const wKey = `nyx.welcomeMail.${state.user.uid}`;
      if (welcomeMailReady() && !localStorage.getItem(wKey)) {
        const to = state.user.email;
        sendWelcomeMail({ email: to, displayName: data.displayName, username: data.username })
          .then(() => { localStorage.setItem(wKey, '1'); toast(`📬 Deine Willkommens-Mail ist unterwegs an ${to}`, 'success', 6000); })
          .catch(e => console.warn('Willkommens-Mail fehlgeschlagen:', e));
      }
      const s = await getDoc(doc(db, 'users', state.user.uid));
      onDone({ uid: state.user.uid, ...s.data() });
    } catch (e) {
      console.error(e);
      toast(e.code === 'taken' ? e.message : `Speichern fehlgeschlagen: ${e.message}`, 'error', 6000);
    } finally { next.disabled = false; }
  });

  go(0);
}
