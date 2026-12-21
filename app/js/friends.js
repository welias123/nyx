// Freunde, Freundschaftsanfragen und die "Freunde"-Ansicht
import { db, doc, getDoc, setDoc, deleteDoc, collection, query, where, onSnapshot, writeBatch, serverTimestamp } from './firebase.js';
import { state, emit, on, pairId, setCleanup } from './state.js';
import { watchPresence, unwatchPresence } from './presence.js';
import { USERNAME_RE, openProfile } from './profile.js';
import * as snd from './sounds.js';
import { esc, icon, toast, avatarHTML, presenceOf, PRESENCE, confirmDialog, copyText, toDate, popover } from './ui.js';
import { desktop } from './desktop.js';
import { activityOf, elapsed, statusShort, musicOf } from './activity.js';

let unsubs = [];
const friendUnsubs = new Map();
const profileCache = new Map();

export function startFriends() {
  const me = state.user.uid;
  unsubs.push(onSnapshot(query(collection(db, 'friendships'), where('members', 'array-contains', me)), snap => {
    const ids = new Set(snap.docs.map(d => d.data().members.find(m => m !== me)).filter(Boolean));
    ids.forEach(id => {
      if (friendUnsubs.has(id)) return;
      friendUnsubs.set(id, onSnapshot(doc(db, 'users', id), s => {
        if (s.exists()) { state.friends.set(id, { uid: id, ...s.data() }); emit('friends'); }
      }, err => console.warn('friend profile', err)));
      watchPresence(id);
    });
    [...friendUnsubs.keys()].forEach(id => {
      if (ids.has(id)) return;
      friendUnsubs.get(id)(); friendUnsubs.delete(id);
      state.friends.delete(id); unwatchPresence(id);
    });
    state.friendIds = ids;
    emit('friends');
  }, err => toast(`Freunde laden fehlgeschlagen: ${err.message}`, 'error', 7000)));

  let first = true;
  unsubs.push(onSnapshot(query(collection(db, 'friendRequests'), where('to', '==', me)), snap => {
    if (!first) snap.docChanges().forEach(ch => {
      if (ch.type !== 'added') return;
      const r = ch.doc.data();
      snd.request();
      toast(`${r.fromName || r.fromUsername} hat dir eine Freundschaftsanfrage geschickt!`, 'info', 6000);
      desktop?.win.flash(true);
    });
    first = false;
    state.requestsIn = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    emit('requests');
  }));
  unsubs.push(onSnapshot(query(collection(db, 'friendRequests'), where('from', '==', me)), snap => {
    state.requestsOut = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    emit('requests');
  }));
}

export function stopFriends() {
  unsubs.forEach(u => u()); unsubs = [];
  friendUnsubs.forEach(u => u()); friendUnsubs.clear();
}

async function profileOf(uid) {
  if (state.friends.has(uid)) return state.friends.get(uid);
  if (profileCache.has(uid)) return profileCache.get(uid);
  try {
    const s = await getDoc(doc(db, 'users', uid));
    const p = s.exists() ? { uid, ...s.data() } : null;
    profileCache.set(uid, p); return p;
  } catch { return null; }
}

// ---------- Aktionen ----------
export async function sendFriendRequest(raw) {
  const me = state.user.uid;
  const uname = raw.trim().replace(/^@/, '').toLowerCase();
  if (!USERNAME_RE.test(uname)) throw new Error('Das ist kein gültiger Benutzername.');
  if (uname === state.me.username) throw new Error('Dich selbst kannst du nicht adden 😅');
  const s = await getDoc(doc(db, 'usernames', uname));
  if (!s.exists()) throw new Error(`Niemand heißt „${uname}“. Prüfe die Schreibweise.`);
  const to = s.data().uid;
  if (state.friendIds.has(to)) throw new Error('Ihr seid schon befreundet!');
  const incoming = state.requestsIn.find(r => r.from === to);
  if (incoming) { await acceptRequest(incoming); return 'accepted'; }
  if (state.requestsOut.some(r => r.to === to)) throw new Error('Du hast schon eine Anfrage geschickt.');
  const target = await profileOf(to);
  await setDoc(doc(db, 'friendRequests', `${me}_${to}`), {
    from: me, to,
    fromName: state.me.displayName, fromUsername: state.me.username,
    toName: target?.displayName || uname, toUsername: uname,
    createdAt: serverTimestamp(),
  });
  return 'sent';
}

export async function acceptRequest(r) {
  const me = state.user.uid;
  const members = [r.from, me].sort();
  const b = writeBatch(db);
  b.set(doc(db, 'friendships', pairId(r.from, me)), { members, since: serverTimestamp() });
  b.delete(doc(db, 'friendRequests', r.id));
  await b.commit();
  snd.join();
  toast(`Du und ${r.fromName} seid jetzt Freunde! 🎉`, 'success');
}

export async function deleteRequest(r) { await deleteDoc(doc(db, 'friendRequests', r.id)); }

export async function removeFriend(uid) {
  const f = state.friends.get(uid);
  const ok = await confirmDialog({ title: `${f?.displayName || 'Freund'} entfernen?`, text: 'Ihr könnt euch danach nicht mehr schreiben oder anrufen, bis ihr euch wieder addet.', ok: 'Entfernen', danger: true });
  if (!ok) return;
  await deleteDoc(doc(db, 'friendships', pairId(state.user.uid, uid)));
  toast('Freund entfernt.', 'info');
}

// ---------- Ansicht ----------
export function renderFriendsView(main) {
  main.innerHTML = `
    <header class="main-head">
      <button class="icon-btn mobile-only" data-act="menu">${icon('menu')}</button>
      <div class="mh-title">${icon('users')}<span>Freunde</span></div>
      <div class="mh-sep"></div>
      <nav class="tabs" id="f-tabs">
        <button data-tab="online">Online</button>
        <button data-tab="all">Alle</button>
        <button data-tab="pending">Ausstehend <b class="badge" id="pend-badge" hidden></b></button>
        <button data-tab="add" class="tab-add">Freund hinzufügen</button>
      </nav>
    </header>
    <div class="friends-layout">
      <div class="friends-body" id="friends-body"></div>
      <aside class="active-now" id="active-now"></aside>
    </div>`;

  const body = main.querySelector('#friends-body');
  const tabs = main.querySelector('#f-tabs');

  function setTab(t) {
    state.friendsTab = t;
    tabs.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
    render();
  }
  function render() {
    const n = state.requestsIn.length;
    const pb = main.querySelector('#pend-badge');
    pb.hidden = !n; pb.textContent = n;
    const t = state.friendsTab;
    renderActive(main.querySelector('#active-now'));
    if (t === 'add') return renderAdd(body);
    if (t === 'pending') return renderPending(body);
    renderList(body, t === 'online');
  }

  tabs.addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
  main.querySelector('[data-act="menu"]').addEventListener('click', () => document.querySelector('.app-shell').classList.toggle('show-sidebar'));

  body.addEventListener('click', async e => {
    const btn = e.target.closest('[data-a]');
    const row = e.target.closest('[data-uid]');
    try {
      if (btn) {
        e.stopPropagation();
        const a = btn.dataset.a, id = btn.dataset.id;
        if (a === 'msg') emit('openChat', id);
        if (a === 'call') { emit('openChat', id); (await import('./call.js')).startCall(id, false); }
        if (a === 'video') { emit('openChat', id); (await import('./call.js')).startCall(id, true); }
        if (a === 'remove') await removeFriend(id);
        if (a === 'accept') { btn.disabled = true; await acceptRequest(state.requestsIn.find(r => r.id === id)); }
        if (a === 'decline') { await deleteRequest(state.requestsIn.find(r => r.id === id)); toast('Anfrage abgelehnt.'); }
        if (a === 'cancel') { await deleteRequest(state.requestsOut.find(r => r.id === id)); toast('Anfrage zurückgezogen.'); }
        if (a === 'profile') openProfile(id, { msg: u => emit('openChat', u) });
        if (a === 'goadd') setTab('add');
        if (a === 'srvinv') {
          const { inviteMenuHTML, sendServerInvite } = await import('./servers.js');
          const html = inviteMenuHTML();
          if (!html) { toast('Du darfst auf keinem deiner Server Leute einladen.', 'warn'); return; }
          const { el: p, close } = popover(btn, html.replace('<div class="menu-sep"></div>', ''), { side: 'bottom', align: 'end' });
          p.addEventListener('click', ev => { const sid = ev.target.closest('[data-inv-srv]')?.dataset.invSrv; if (sid) { close(); sendServerInvite(sid, id); } });
        }
        return;
      }
      if (row) emit('openChat', row.dataset.uid);
    } catch (err) { toast(err.message, 'error'); }
  });

  const offs = [on('friends', render), on('presence', render), on('requests', render), on('tick', render)];
  setCleanup(() => offs.forEach(o => o()));
  setTab(state.friendsTab || 'online');
}

function emptyState(ic, title, text, action = '') {
  return `<div class="empty"><div class="empty-art">${icon(ic)}</div><h3>${title}</h3><p class="muted">${text}</p>${action}</div>`;
}

function renderList(body, onlineOnly) {
  let list = [...state.friends.values()];
  if (onlineOnly) list = list.filter(f => presenceOf(f.uid) !== 'offline');
  list.sort((a, b) => (a.displayName || '').localeCompare(b.displayName || ''));
  if (!list.length) {
    body.innerHTML = onlineOnly
      ? emptyState('moon', 'Gerade ist niemand online', 'Deine Freunde schlafen wohl noch… oder zocken ohne dich.', `<button class="btn primary" data-a="goadd">${icon('userPlus')} Freund hinzufügen</button>`)
      : emptyState('users', 'Noch keine Freunde', 'Füge deine Kollegen über ihren Benutzernamen hinzu.', `<button class="btn primary" data-a="goadd">${icon('userPlus')} Freund hinzufügen</button>`);
    return;
  }
  body.innerHTML = `<div class="list-label">${onlineOnly ? 'Online' : 'Alle Freunde'} — ${list.length}</div>
    <div class="f-list">${list.map(f => {
      const st = presenceOf(f.uid);
      return `<div class="f-row" data-uid="${f.uid}">
        ${avatarHTML(f, 40, { status: true })}
        <div class="f-txt"><b>${esc(f.displayName)}</b> <span class="f-user">@${esc(f.username)}</span>
          <small>${statusShort(f) || esc(f.customStatus || PRESENCE[st].label)}</small></div>
        <div class="f-actions">
          <button class="round-btn" data-a="msg" data-id="${f.uid}" title="Nachricht">${icon('message')}</button>
          <button class="round-btn" data-a="call" data-id="${f.uid}" title="Anrufen">${icon('phone')}</button>
          <button class="round-btn" data-a="video" data-id="${f.uid}" title="Videoanruf">${icon('video')}</button>
          <button class="round-btn" data-a="profile" data-id="${f.uid}" title="Profil">${icon('user')}</button>
          ${state.serverOrder.length ? `<button class="round-btn" data-a="srvinv" data-id="${f.uid}" title="Zum Server einladen">${icon('userPlus')}</button>` : ''}
          <button class="round-btn danger" data-a="remove" data-id="${f.uid}" title="Freund entfernen">${icon('userX')}</button>
        </div></div>`;
    }).join('')}</div>`;
}

function renderPending(body) {
  const inc = state.requestsIn, out = state.requestsOut;
  if (!inc.length && !out.length) {
    body.innerHTML = emptyState('inbox', 'Keine offenen Anfragen', 'Hier landen Freundschaftsanfragen, die du bekommst oder verschickst.');
    return;
  }
  const row = (r, incoming) => {
    const name = incoming ? r.fromName : r.toName;
    const user = incoming ? r.fromUsername : r.toUsername;
    const uid = incoming ? r.from : r.to;
    const when = toDate(r.createdAt);
    return `<div class="f-row req ${incoming ? 'incoming' : ''}">
      ${avatarHTML(state.friends.get(uid) || profileCache.get(uid) || { uid, displayName: name }, 40)}
      <div class="f-txt"><b>${esc(name)}</b> <span class="f-user">@${esc(user)}</span>
        <small>${incoming ? 'Möchte dein Freund sein' : 'Anfrage gesendet'}${when ? ' · ' + when.toLocaleDateString('de-DE') : ''}</small></div>
      <div class="f-actions show">
        ${incoming
          ? `<button class="round-btn ok" data-a="accept" data-id="${r.id}" title="Annehmen">${icon('check')}</button>
             <button class="round-btn danger" data-a="decline" data-id="${r.id}" title="Ablehnen">${icon('x')}</button>`
          : `<button class="round-btn danger" data-a="cancel" data-id="${r.id}" title="Zurückziehen">${icon('x')}</button>`}
      </div></div>`;
  };
  body.innerHTML = `
    ${inc.length ? `<div class="list-label">Eingehend — ${inc.length}</div><div class="f-list">${inc.map(r => row(r, true)).join('')}</div>` : ''}
    ${out.length ? `<div class="list-label">Gesendet — ${out.length}</div><div class="f-list">${out.map(r => row(r, false)).join('')}</div>` : ''}`;
  // Profilbilder nachladen
  [...inc.map(r => r.from), ...out.map(r => r.to)].forEach(uid => {
    if (!profileCache.has(uid) && !state.friends.has(uid)) profileOf(uid).then(p => p && renderPending(body));
  });
}

function renderAdd(body) {
  if (body.querySelector('.add-friend')) return; // nicht neu rendern, während man tippt
  body.innerHTML = `
    <div class="add-friend">
      <h2>Freund hinzufügen</h2>
      <p class="muted">Gib den Benutzernamen deines Freundes ein – er bekommt dann eine Anfrage, die er annehmen oder ablehnen kann.</p>
      <form class="add-row" id="add-form">
        <span class="at">@</span>
        <input class="input" id="add-input" placeholder="benutzername" maxlength="21" autocomplete="off" spellcheck="false">
        <button class="btn primary shine" type="submit">Freundschaftsanfrage senden</button>
      </form>
      <div class="add-msg" id="add-msg"></div>
      <div class="my-tag">
        <span class="muted">Dein Benutzername zum Teilen:</span>
        <b>@${esc(state.me.username)}</b>
        <button class="btn ghost sm" type="button" id="copy-tag">${icon('copy')} Kopieren</button>
      </div>
      <div class="add-art">${avatarHTML(state.me, 96)}<div class="orbit"><span></span><span></span><span></span></div></div>
    </div>`;
  const form = body.querySelector('#add-form');
  const inp = body.querySelector('#add-input');
  const msg = body.querySelector('#add-msg');
  inp.addEventListener('input', () => {
    inp.value = inp.value.toLowerCase().replace(/[^a-z0-9_.@]/g, '');
    msg.textContent = ''; msg.className = 'add-msg'; form.classList.remove('good', 'bad');
  });
  body.querySelector('#copy-tag').addEventListener('click', () => copyText(state.me.username));
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const v = inp.value.trim();
    if (!v) return;
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      const res = await sendFriendRequest(v);
      msg.textContent = res === 'accepted' ? `Ihr seid jetzt Freunde!` : `Erfolg! Deine Freundschaftsanfrage an @${v.replace(/^@/, '')} wurde gesendet.`;
      msg.className = 'add-msg good'; form.classList.add('good'); form.classList.remove('bad');
      inp.value = '';
      snd.request();
    } catch (err) {
      msg.textContent = err.message; msg.className = 'add-msg bad';
      form.classList.add('bad'); form.classList.remove('good');
      snd.errorSnd();
    } finally { btn.disabled = false; }
  });
  setTimeout(() => inp.focus(), 50);
}

function renderActive(box) {
  if (!box) return;
  const online = [...state.friends.values()].filter(f => presenceOf(f.uid) !== 'offline');
  box.innerHTML = `<h3>Gerade aktiv</h3>${online.length
    ? online.map(f => { const a = activityOf(f); return `<div class="an-card ${a ? 'playing' : ''}" data-uid="${f.uid}">${avatarHTML(f, 36, { status: true })}<div><b>${esc(f.displayName)}</b><small>${statusShort(f) || esc(f.customStatus || PRESENCE[presenceOf(f.uid)].label)}</small></div>${a ? `<div class="an-game">${a.cover ? `<img src="${esc(a.cover)}" alt="" loading="lazy" data-hb>` : ''}<span>${esc(a.name)}</span><small>${elapsed(a)}</small></div>` : musicOf(f) ? `<div class="an-game an-music">${musicOf(f).cover ? `<img src="${esc(musicOf(f).cover)}" alt="" loading="lazy" data-hb>` : ''}<span>${esc(musicOf(f).title)}</span><small>${esc(musicOf(f).artist || '')}</small></div>` : ''}</div>`; }).join('')
    : `<div class="an-empty"><b>Hier ist es gerade still…</b><p class="muted small">Wenn Freunde online sind, siehst du sie hier.</p></div>`}`;
  box.onclick = e => { const c = e.target.closest('[data-uid]'); if (c) emit('openChat', c.dataset.uid); };
}
