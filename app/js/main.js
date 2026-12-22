// Hauptoberfläche: Seitenleiste, Nutzer-Panel, Navigation
import { auth, signOut, db, doc, onSnapshot } from './firebase.js';
import { state, on, emit, runCleanup, pairId } from './state.js';
import { startFriends, stopFriends, renderFriendsView } from './friends.js';
import { openChat, startChatsListener, stopChatsListener, isUnread, isTypingIn } from './chat.js';
import { startCallListener, stopCallListener, callState, toggleMute, toggleDeaf, currentPeer, hangupIfAny, renderVoicePanel, initCallHotkeys, incomingFrom, rejoinFor } from './call.js';
import { openSettings } from './settings.js';
import { startPresence, stopPresence, setMyPresence } from './presence.js';
import { openProfile } from './profile.js';
import { $, esc, icon, avatarHTML, PRESENCE, logoSVG, openModal, popover, promptDialog, toMs } from './ui.js';
import { desktop } from './desktop.js';
import { startServers, stopServers, mountServerUI, joinByCode, inviteMenuHTML, sendServerInvite } from './servers.js';
import { leaveVoice } from './voice.js';
import { startActivity, stopActivity, activityOf, statusShort } from './activity.js';
import { showMusic, stopMusic } from './music.js';
import { startFiles, stopFiles } from './files.js';
import { startGroups, stopGroups, openGroup, groupName, groupAvatarHTML, isGroupUnread, groupCallParts, inGroupCall, groupRinging, leaveGroup, joinGroupCall, addPeopleToGroup } from './groups.js';

let subs = [];
let mounted = false;

export function mountMain(root, profile) {
  mounted = true;
  state.me = profile;
  state.myPresence = localStorage.getItem('nyx.presence') || 'online';

  root.innerHTML = `
  <div class="app-shell">
    <nav class="rail" id="rail" aria-label="Server"></nav>
    <aside class="sidebar">
      <div class="sb-content" id="sb-home">
      <div class="sb-head">
        <div class="brand small">${logoSVG(28)}<span>Nyx</span></div>
        <button class="icon-btn sm" id="sb-add" title="Freund hinzufügen">${icon('userPlus')}</button>
      </div>
      <button class="sb-search" id="sb-search">${icon('search')}<span>Unterhaltung finden</span><kbd>Strg K</kbd></button>
      <nav class="sb-nav">
        <button class="sb-item" data-nav="friends">${icon('users')}<span>Freunde</span><b class="badge" id="req-badge" hidden></b></button>
        <button class="sb-item sb-music" data-nav="music">${icon('music')}<span>Nyx Music</span><i class="sb-new">NEU</i></button>
      </nav>
      <div class="sb-label"><span>Direktnachrichten</span></div>
      <div class="dm-list" id="dm-list"></div>
      </div>
      <div class="sb-content" id="sb-server" hidden></div>
      <div id="voice-panel"></div>
      <div class="user-panel" id="user-panel"></div>
    </aside>
    <main class="main" id="main"></main>
  </div>`;

  subs.push(onSnapshot(doc(db, 'users', state.user.uid), s => {
    if (!s.exists()) return;
    state.me = { uid: state.user.uid, ...s.data() };
    renderUserPanel(); emit('me');
  }));

  startPresence(state.user.uid);
  startActivity();
  startFriends();
  startChatsListener();
  startGroups();
  startCallListener();
  initCallHotkeys();
  startFiles();
  startServers();
  mountServerUI();

  // Einladungslinks (nyx://invite/CODE), mit denen Nyx gestartet oder geöffnet wurde
  if (desktop?.deeplink) {
    desktop.deeplink.take().then(l => { if (l?.type === 'invite') joinByCode(l.code, { ask: true }); }).catch(() => {});
    subs.push(desktop.deeplink.on(l => { if (l?.type === 'invite') joinByCode(l.code, { ask: true }); }));
  }

  subs.push(
    on('friends', renderDMList), on('presence', () => { renderDMList(); renderUserPanel(); }),
    on('chats', () => { renderDMList(); updateUnreadBadge(); }), on('typing', renderDMList),
    on('requests', renderBadges), on('call', () => { renderDMList(); renderUserPanel(); renderVoicePanel(); }), on('incoming', renderDMList),
    on('nav', () => { renderDMList(); document.querySelectorAll('.sb-item[data-nav]').forEach(b => b.classList.toggle('active', b.dataset.nav === state.view)); }), on('audio', renderUserPanel), on('me', renderDMList), on('groups', () => { renderDMList(); updateUnreadBadge(); }), on('voice', renderDMList), on('profiles', renderDMList), on('openChat', uid => openChat(uid)),
    on('showFriends', showFriends),
  );

  // Klicks in der Seitenleiste
  const sb = root.querySelector('.sidebar');
  sb.addEventListener('click', e => {
    const chat = e.target.closest('[data-chat]');
    if (chat) { openChat(chat.dataset.chat); closeMobile(); return; }
    const grp = e.target.closest('[data-group]');
    if (grp) { openGroup(grp.dataset.group); closeMobile(); return; }
    if (e.target.closest('[data-nav="friends"]')) { showFriends(); closeMobile(); return; }
    if (e.target.closest('[data-nav="music"]')) { showMusic(); closeMobile(); return; }
  });
  sb.addEventListener('contextmenu', e => {
    const grp = e.target.closest('[data-group]');
    if (grp) {
      e.preventDefault();
      const gid = grp.dataset.group;
      const { el: p, close } = popover(grp, `
        <button class="menu-item" data-g="open">${icon('message')} Öffnen</button>
        <button class="menu-item" data-g="call">${icon('phone')} ${groupCallParts(gid).size ? 'Anruf beitreten' : 'Gruppenanruf starten'}</button>
        <button class="menu-item" data-g="add">${icon('userPlus')} Freunde hinzufügen</button>
        <button class="menu-item danger" data-g="leave">${icon('logout')} Gruppe verlassen</button>`, { side: 'bottom' });
      p.addEventListener('click', ev => {
        const g = ev.target.closest('[data-g]')?.dataset.g; if (!g) return; close();
        if (g === 'open') openGroup(gid);
        if (g === 'call') joinGroupCall(gid);
        if (g === 'add') addPeopleToGroup(gid);
        if (g === 'leave') leaveGroup(gid);
      });
      return;
    }
    const chat = e.target.closest('[data-chat]');
    if (!chat) return;
    e.preventDefault();
    const uid = chat.dataset.chat;
    const { el: p, close } = popover(chat, `
      <button class="menu-item" data-m="profile">${icon('user')} Profil ansehen</button>
      <button class="menu-item" data-m="call">${icon('phone')} Anrufen</button>
      <button class="menu-item" data-m="video">${icon('video')} Videoanruf</button>
      ${inviteMenuHTML()}`, { side: 'bottom' });
    p.addEventListener('click', async ev => {
      const inv = ev.target.closest('[data-inv-srv]')?.dataset.invSrv;
      if (inv) { close(); sendServerInvite(inv, uid); return; }
      const m = ev.target.closest('[data-m]')?.dataset.m; if (!m) return; close();
      const { startCall } = await import('./call.js');
      if (m === 'profile') openProfile(uid, profileActions);
      if (m === 'call') { openChat(uid); startCall(uid, false); }
      if (m === 'video') { openChat(uid); startCall(uid, true); }
    });
  });
  root.querySelector('#sb-add').addEventListener('click', () => { state.friendsTab = 'add'; showFriends(); });
  root.querySelector('#sb-search').addEventListener('click', openQuickSwitcher);

  const onKey = e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openQuickSwitcher(); }
    if ((e.ctrlKey || e.metaKey) && e.key === ',') { e.preventDefault(); openSettings(); }
  };
  addEventListener('keydown', onKey);
  subs.push(() => removeEventListener('keydown', onKey));

  const tick = setInterval(() => emit('tick'), 30000);
  subs.push(() => clearInterval(tick));

  renderUserPanel();
  renderDMList();
  renderBadges();
  showFriends();
}

export const profileActions = {
  msg: uid => openChat(uid),
  call: async uid => { openChat(uid); (await import('./call.js')).startCall(uid, false); },
  edit: () => openSettings('profile'),
};

export function showFriends() {
  runCleanup();
  state.view = 'friends';
  state.activeChat = null;
  state.activeGroup = null;
  renderFriendsView($('#main'));
  emit('nav');
}

function closeMobile() { $('.app-shell')?.classList.remove('show-sidebar'); }

export async function unmountMain() {
  if (!mounted) return;
  mounted = false;
  await hangupIfAny();
  await leaveVoice(true);
  stopMusic();
  runCleanup();
  stopServers();
  subs.forEach(u => { try { u(); } catch {} }); subs = [];
  stopFriends(); stopChatsListener(); stopCallListener(); stopGroups(); stopFiles();
  await stopActivity();
  await stopPresence();
  state.friends.clear(); state.friendIds = new Set(); state.chats.clear();
  state.requestsIn = []; state.requestsOut = []; state.activeChat = null;
  desktop?.win.badge(0);
}

export async function logout() {
  await unmountMain();
  await signOut(auth);
}

// ---------- Rendering ----------
function renderBadges() {
  const n = state.requestsIn.length;
  const b = $('#req-badge');
  if (b) { b.hidden = !n; b.textContent = n; }
  emit('badges');
}

function updateUnreadBadge() {
  let n = 0;
  state.friends.forEach((f, uid) => { if (isUnread(pairId(state.user.uid, uid))) n++; });
  state.groups?.forEach((g, gid) => { if (isGroupUnread(gid)) n++; });
  document.title = n ? `(${n}) Nyx` : 'Nyx';
  desktop?.win.badge(n);
}

function renderDMList() {
  const box = $('#dm-list');
  if (!box) return;
  const me = state.user.uid;
  const friends = [...state.friends.values()].sort((a, b) => {
    const ca = state.chats.get(pairId(me, a.uid)), cb = state.chats.get(pairId(me, b.uid));
    return (toMs(cb?.lastMessageAt) - toMs(ca?.lastMessageAt)) || (a.displayName || '').localeCompare(b.displayName || '');
  });
  const groups = [...(state.groups?.entries() || [])].map(([gid, g]) => ({ gid, g, t: toMs(g.lastMessageAt) || toMs(g.createdAt) }));
  if (!friends.length && !groups.length) {
    box.innerHTML = `<div class="dm-empty">${icon('users')}<p>Noch keine Freunde.<br>Füge jemanden über den Benutzernamen hinzu!</p></div>`;
    return;
  }
  const inCallWith = currentPeer();
  const items = [...friends.map(f => ({ f, t: toMs(state.chats.get(pairId(me, f.uid))?.lastMessageAt) })), ...groups].sort((a, b) => b.t - a.t);
  box.innerHTML = items.map(({ f, gid, g }) => {
    if (gid) return groupItemHTML(gid, g);
    const pair = pairId(me, f.uid);
    const unread = isUnread(pair);
    const typing = isTypingIn(pair, f.uid);
    const ringing = incomingFrom(f.uid);
    const sub = ringing ? `${icon('phone')} Ruft dich an…`
      : typing ? '<span class="typing-dots"><i></i><i></i><i></i></span> schreibt…'
      : inCallWith === f.uid ? `${icon('phone')} Im Anruf`
      : rejoinFor(f.uid) ? `${icon('phone')} Anruf läuft noch – beitreten`
      : statusShort(f) ? statusShort(f)
      : esc(f.customStatus || '');
    return `<button class="dm-item ${state.activeChat === f.uid ? 'active' : ''} ${unread ? 'unread' : ''} ${ringing ? 'ringing' : ''}" data-chat="${f.uid}">
      ${avatarHTML(f, 34, { status: true })}
      <span class="dm-txt"><span class="dm-name">${esc(f.displayName)}</span>${sub ? `<span class="dm-sub ${ringing ? 'ringing-sub' : typing || inCallWith === f.uid ? 'accent' : ''} ${!ringing && !typing && inCallWith !== f.uid && activityOf(f) ? 'playing' : ''}">${sub}</span>` : ''}</span>
      ${unread ? '<span class="dm-dot"></span>' : ''}
    </button>`;
  }).join('');
}

function groupItemHTML(gid, g) {
  const unread = isGroupUnread(gid);
  const parts = groupCallParts(gid);
  const ringing = groupRinging(gid);
  const sub = ringing ? `${icon('phone')} Holt dich in den Anruf…`
    : inGroupCall(gid) ? `${icon('phone')} Im Gruppenanruf`
    : parts.size ? `${icon('speaker')} Anruf läuft · ${parts.size}`
    : `${g.members.length} Mitglieder`;
  return `<button class="dm-item group ${state.view === 'group' && state.activeGroup === gid ? 'active' : ''} ${unread ? 'unread' : ''} ${ringing ? 'ringing' : ''}" data-group="${gid}">
    ${groupAvatarHTML(g, 34)}
    <span class="dm-txt"><span class="dm-name">${esc(groupName(g))}</span><span class="dm-sub ${ringing ? 'ringing-sub' : parts.size ? 'accent' : ''}">${sub}</span></span>
    ${unread ? '<span class="dm-dot"></span>' : ''}
  </button>`;
}

function renderUserPanel() {
  const box = $('#user-panel');
  if (!box || !state.me) return;
  const me = state.me;
  const p = state.myPresence;
  box.innerHTML = `
    <button class="up-me" id="up-me" title="Status &amp; Profil">
      ${avatarHTML(me, 34, { status: true })}
      <span class="up-names"><b>${esc(me.displayName)}</b><small>${statusShort(me) && p !== 'invisible' ? statusShort(me).replace(/<\/?b>/g, '') : esc(me.customStatus || PRESENCE[p]?.label || '')}</small></span>
    </button>
    <div class="up-btns">
      <button class="icon-btn ${callState.muted ? 'off' : ''}" id="up-mic" title="${callState.muted ? 'Stummschaltung aufheben' : 'Stummschalten'} (Strg+Umschalt+M)">${icon(callState.muted ? 'micOff' : 'mic')}</button>
      <button class="icon-btn ${callState.deaf ? 'off' : ''}" id="up-deaf" title="${callState.deaf ? 'Ton an' : 'Taub schalten'} (Strg+Umschalt+D)">${icon(callState.deaf ? 'headphonesOff' : 'headphones')}</button>
      <button class="icon-btn spin-hover" id="up-settings" title="Einstellungen (Strg+,)">${icon('settings')}</button>
    </div>`;
  box.querySelector('#up-mic').onclick = toggleMute;
  box.querySelector('#up-deaf').onclick = toggleDeaf;
  box.querySelector('#up-settings').onclick = () => openSettings();
  box.querySelector('#up-me').onclick = e => openStatusMenu(e.currentTarget);
}

function openStatusMenu(anchor) {
  const items = ['online', 'idle', 'dnd', 'invisible'].map(k => `
    <button class="menu-item ${state.myPresence === k ? 'active' : ''}" data-p="${k}"><i class="status-dot inline st-${k === 'invisible' ? 'offline' : k}"></i>${PRESENCE[k].label}</button>`).join('');
  const { el: p, close } = popover(anchor, `
    <div class="menu-head">${avatarHTML(state.me, 40, { status: true })}<div><b>${esc(state.me.displayName)}</b><small>@${esc(state.me.username)}</small></div></div>
    ${items}
    <div class="menu-sep"></div>
    <button class="menu-item" data-a="cstatus">${icon('smile')} Status-Text festlegen</button>
    <button class="menu-item" data-a="profile">${icon('user')} Mein Profil ansehen</button>
    <button class="menu-item" data-a="edit">${icon('edit')} Profil bearbeiten</button>
    <div class="menu-sep"></div>
    <button class="menu-item danger" data-a="logout">${icon('logout')} Abmelden</button>`, { cls: 'status-menu' });
  p.addEventListener('click', async e => {
    const pr = e.target.closest('[data-p]')?.dataset.p;
    if (pr) { setMyPresence(pr); close(); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    close();
    if (a === 'logout') logout();
    if (a === 'edit') openSettings('profile');
    if (a === 'profile') openProfile(state.user.uid, profileActions);
    if (a === 'cstatus') {
      const v = await promptDialog({ title: 'Status-Text', text: 'Was machst du gerade? Alle Freunde sehen das.', value: state.me.customStatus || '', placeholder: 'z. B. Zockt Valorant 🎮', max: 60 });
      if (v !== null) {
        const { saveProfile } = await import('./profile.js');
        saveProfile({ customStatus: v }).catch(err => console.error(err));
      }
    }
  });
}

function openQuickSwitcher() {
  const { el: m, close } = openModal(`
    <div class="qs"><div class="search-box big">${icon('search')}<input class="input" placeholder="Wohin willst du? Freund suchen…"></div>
    <div class="qs-list"></div><p class="qs-hint muted small">↑ ↓ auswählen · Enter öffnen · Esc schließen</p></div>`, { cls: 'qs-modal' });
  const inp = m.querySelector('input');
  const list = m.querySelector('.qs-list');
  let sel = 0, items = [];
  const render = () => {
    const q = inp.value.trim().toLowerCase();
    items = [...state.friends.values()].filter(f => !q || f.displayName?.toLowerCase().includes(q) || f.username?.includes(q));
    sel = Math.min(sel, Math.max(0, items.length - 1));
    list.innerHTML = items.map((f, i) => `<button class="qs-item ${i === sel ? 'sel' : ''}" data-u="${f.uid}">${avatarHTML(f, 28, { status: true })}<b>${esc(f.displayName)}</b><small>@${esc(f.username)}</small></button>`).join('')
      || '<p class="muted pad">Keine Freunde gefunden.</p>';
  };
  inp.addEventListener('input', () => { sel = 0; render(); });
  inp.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { sel = Math.min(items.length - 1, sel + 1); render(); e.preventDefault(); }
    if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); render(); e.preventDefault(); }
    if (e.key === 'Enter' && items[sel]) { close(); openChat(items[sel].uid); }
  });
  list.addEventListener('click', e => { const b = e.target.closest('[data-u]'); if (b) { close(); openChat(b.dataset.u); } });
  render();
  setTimeout(() => inp.focus(), 40);
}
