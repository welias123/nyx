// Server wie bei Discord: Server-Leiste, Kanäle & Kategorien, Rollen, Einladungen, Mitgliederliste
import {
  db, doc, collection, getDoc, getDocFromServer, setDoc, updateDoc, deleteDoc, query, orderBy, limitToLast, onSnapshot,
  serverTimestamp, writeBatch, arrayUnion, arrayRemove, increment, Timestamp,
} from './firebase.js';
import { state, emit, on, pairId, runCleanup, setCleanup } from './state.js';
import { watchPresence, unwatchPresence, setChannelTyping, watchChannelTyping } from './presence.js';
import { renderMessages, messageAction, openEmojiPicker, isUnread, sendMessage, openPins } from './chat.js';
import { openProfile, mediaField } from './profile.js';
import { settings } from './settings-store.js';
import * as snd from './sounds.js';
import {
  $, el, esc, icon, toast, avatarHTML, presenceOf, PRESENCE, openModal, popover, confirmDialog,
  promptDialog, toMs, toDate, copyText, hashHue, logoSVG,
} from './ui.js';
import { desktop } from './desktop.js';
import { inviteUrl, parseInvite } from './links.js';
import { joinVoice, leaveVoice, voiceChannel, voiceUsersHTML, watchVoiceChannels, showVoiceRoom } from './voice.js';
import { activityOf, statusShort } from './activity.js';
import { attachVoiceRecorder } from './voicemsg.js';
import { attachFiles } from './files.js';

// ================= Rechte =================
export const PERMS = [
  { key: 'admin', label: 'Administrator', desc: 'Hat alle Rechte. Nur an Leute geben, denen du voll vertraust!', group: 'Allgemein', danger: true },
  { key: 'manageServer', label: 'Server verwalten', desc: 'Name, Bild, Banner & Beschreibung ändern, Einladungen verwalten.', group: 'Allgemein' },
  { key: 'manageRoles', label: 'Rollen verwalten', desc: 'Rollen erstellen, bearbeiten und an Mitglieder vergeben.', group: 'Allgemein' },
  { key: 'manageChannels', label: 'Kanäle verwalten', desc: 'Kanäle & Kategorien erstellen, bearbeiten, sortieren und löschen.', group: 'Allgemein' },
  { key: 'invite', label: 'Einladungen erstellen', desc: 'Neue Leute auf den Server einladen.', group: 'Mitglieder' },
  { key: 'changeNickname', label: 'Nickname ändern', desc: 'Den eigenen Nickname auf diesem Server ändern.', group: 'Mitglieder' },
  { key: 'manageNicknames', label: 'Nicknames verwalten', desc: 'Nicknames anderer Mitglieder ändern.', group: 'Mitglieder' },
  { key: 'kick', label: 'Mitglieder kicken', desc: 'Mitglieder entfernen – mit neuer Einladung können sie zurück.', group: 'Mitglieder' },
  { key: 'ban', label: 'Mitglieder bannen', desc: 'Mitglieder dauerhaft ausschließen.', group: 'Mitglieder' },
  { key: 'sendMessages', label: 'Nachrichten senden', desc: 'In Textkanälen schreiben.', group: 'Textkanäle' },
  { key: 'manageMessages', label: 'Nachrichten verwalten', desc: 'Nachrichten anderer löschen und den Slowmode ignorieren.', group: 'Textkanäle' },
  { key: 'mentionEveryone', label: '@everyone erwähnen', desc: 'Alle Mitglieder auf einmal anpingen.', group: 'Textkanäle' },
  { key: 'connect', label: 'Verbinden', desc: 'Sprachkanälen beitreten.', group: 'Sprachkanäle' },
  { key: 'speak', label: 'Sprechen', desc: 'In Sprachkanälen sprechen.', group: 'Sprachkanäle' },
  { key: 'stream', label: 'Video & Bildschirm teilen', desc: 'Kamera und Bildschirm in Sprachkanälen teilen.', group: 'Sprachkanäle' },
];
export const DEFAULT_EVERYONE = ['invite', 'changeNickname', 'sendMessages', 'connect', 'speak', 'stream'];
export const ROLE_COLORS = ['#a78bfa', '#d946ef', '#f472b6', '#f43f5e', '#fb923c', '#facc15', '#4ade80', '#2dd4bf', '#22d3ee', '#60a5fa', '#818cf8', '#99aab5'];

const me = () => state.user.uid;
export const memberOf = (sid, uid) => (uid === me() ? state.myMember.get(sid) : state.members.get(sid)?.get(uid));
export const profileOf = uid => (uid === me() ? state.me : state.friends.get(uid) || state.profiles.get(uid) || null);
export const sortedRoles = s => Object.entries(s?.roles || {}).map(([id, r]) => ({ id, ...r })).sort((a, b) => (b.pos || 0) - (a.pos || 0));
export const isOwner = (sid, uid = me()) => state.servers.get(sid)?.ownerId === uid;

export function can(sid, p) {
  const s = state.servers.get(sid);
  if (!s) return false;
  if (s.ownerId === me()) return true;
  const ev = s.everyone || [];
  if (ev.includes('admin') || ev.includes(p)) return true;
  const m = state.myMember.get(sid);
  return (m?.roles || []).some(r => { const ps = s.roles?.[r]?.perms || []; return ps.includes('admin') || ps.includes(p); });
}
export function computePermRoles(roles) {
  const out = {};
  for (const [id, r] of Object.entries(roles || {})) for (const p of r.perms || []) (out[p] ||= []).push(id);
  return out;
}
export function memberRoles(sid, uid) {
  const m = memberOf(sid, uid);
  return m ? sortedRoles(state.servers.get(sid)).filter(r => m.roles?.includes(r.id)) : [];
}
export const topColor = (sid, uid) => memberRoles(sid, uid).find(r => r.color)?.color || null;
export const nameIn = (sid, uid) => memberOf(sid, uid)?.nick || profileOf(uid)?.displayName || 'Unbekannt';
export function chanVisible(sid, c) {
  if (!c?.private || can(sid, 'manageChannels')) return true;
  const roles = state.myMember.get(sid)?.roles || [];
  return (c.allowRoles || []).some(r => roles.includes(r));
}
export const sanitizeChannel = (n, type) => (type === 'text'
  ? n.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '').replace(/-+/g, '-')
  : n.trim().replace(/\s+/g, ' ')).slice(0, 40);

// Profile von Leuten, die keine Freunde sind (einmal laden, dann aus dem Cache)
const loading = new Map();
export function ensureProfile(uid) {
  if (!uid || profileOf(uid)) return Promise.resolve(profileOf(uid));
  if (!loading.has(uid)) {
    loading.set(uid, getDoc(doc(db, 'users', uid)).then(s => {
      if (s.exists()) { state.profiles.set(uid, { uid, ...s.data() }); emit('profiles'); }
      return profileOf(uid);
    }).catch(() => null).finally(() => setTimeout(() => loading.delete(uid), 60000)));
  }
  return loading.get(uid);
}

// ================= Ungelesen & Erwähnungen =================
let readMap = {};
const READ_KEY = () => `nyx.cread.${me()}`;
function loadRead() { try { readMap = JSON.parse(localStorage.getItem(READ_KEY())) || {}; } catch { readMap = {}; } }
function saveRead() { localStorage.setItem(READ_KEY(), JSON.stringify(readMap)); }
export function markChannelRead(cid, sid = state.activeServer) {
  const c = state.channels.get(sid)?.get(cid);
  const ts = Math.max(Date.now(), toMs(c?.lastMessageAt) + 1);
  if (!channelUnread(sid, c)) return;
  readMap[cid] = ts; saveRead();
  emit('unread');
}
export function markServerRead(sid) {
  (state.channels.get(sid) || new Map()).forEach(c => { if (c.type === 'text') readMap[c.id] = Math.max(Date.now(), toMs(c.lastMessageAt) + 1); });
  saveRead(); emit('unread');
}
export function channelUnread(sid, c) {
  if (!c || c.type !== 'text' || !c.lastMessageAt || c.lastFrom === me() || !chanVisible(sid, c)) return false;
  const base = readMap[c.id] || toMs(state.myMember.get(sid)?.joinedAt);
  return toMs(c.lastMessageAt) > base;
}
const mentionRe = () => new RegExp(`(^|[\\s(])@(${state.me?.username?.replace(/\./g, '\\.') || '\u0000'}|everyone|here)\\b`, 'i');
export const mentionsMe = text => !!text && mentionRe().test(text);
export function serverUnread(sid) {
  let unread = false, mentions = 0;
  (state.channels.get(sid) || new Map()).forEach(c => {
    if (!channelUnread(sid, c)) return;
    unread = true;
    if (mentionsMe(c.lastText)) mentions++;
  });
  return { unread, mentions };
}
const notifKey = sid => `nyx.snotif.${sid}`;
export const notifMode = sid => localStorage.getItem(notifKey(sid)) || 'all';

function incomingChannelMsg(sid, c) {
  if (!chanVisible(sid, c)) return;
  const viewing = state.activeChannel === c.id && document.hasFocus() && !document.hidden;
  if (viewing) { markChannelRead(c.id, sid); return; }
  const mode = notifMode(sid);
  const mentioned = mentionsMe(c.lastText);
  if (mode === 'none' || (mode === 'mentions' && !mentioned) || state.myPresence === 'dnd') return;
  snd.message();
  const s = state.servers.get(sid);
  if (settings.desktopNotifs && (document.hidden || !document.hasFocus()) && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(`${nameIn(sid, c.lastFrom)} (#${c.name}, ${s?.name || 'Server'})`, { body: c.lastText || '', icon: 'assets/icon.png', silent: true });
    n.onclick = () => { desktop?.win.show(); window.focus(); openServer(sid, c.id); };
  }
  if (mentioned) desktop?.win.flash(true);
}

// ================= Live-Daten =================
const L = { list: null, per: new Map(), offs: [] };
const active = { sid: null, unsubs: [], watched: new Set(), profileSubs: new Map() };

export function startServers() {
  loadRead();
  L.list = onSnapshot(doc(db, 'userServers', me()), s => {
    const list = s.exists() ? (s.data().list || []) : [];
    state.serverOrder = list;
    for (const sid of list) if (!L.per.has(sid)) subscribeServer(sid);
    for (const sid of [...L.per.keys()]) if (!list.includes(sid)) dropServer(sid);
    emit('servers');
  }, err => console.warn('userServers', err));
  document.addEventListener('click', onGlobalClick);
  L.offs.push(
    on('msgs-rendered', hydrateInvites),
    on('nav', onNav),
    ...['servers', 'unread', 'chats', 'requests', 'nav', 'badges'].map(e => on(e, scheduleRail)),
    ...['servers', 'channels', 'server', 'unread', 'voice', 'members', 'profiles', 'presence', 'me'].map(e => on(e, scheduleSidebar)),
  );
  renderRail();
}

export function stopServers() {
  L.list?.(); L.list = null;
  [...L.per.keys()].forEach(dropServer);
  stopActive();
  L.offs.forEach(o => o()); L.offs = [];
  document.removeEventListener('click', onGlobalClick);
  state.servers.clear(); state.channels.clear(); state.myMember.clear(); state.members.clear(); state.profiles.clear();
  state.serverOrder = []; state.activeServer = null; state.activeChannel = null;
}

function subscribeServer(sid) {
  const unsubs = [];
  L.per.set(sid, unsubs);
  let firstCh = true;
  const denied = why => err => { if (err.code === 'permission-denied') maybeGone(sid, why); else console.warn('server', err); };
  unsubs.push(onSnapshot(doc(db, 'servers', sid), s => {
    if (!s.exists()) { if (!s.metadata.fromCache && !s.metadata.hasPendingWrites) maybeGone(sid, 'deleted'); return; }
    state.servers.set(sid, { id: sid, ...s.data() });
    emit('servers'); if (state.activeServer === sid) emit('server');
  }, denied('removed')));
  unsubs.push(onSnapshot(doc(db, 'servers', sid, 'members', me()), s => {
    if (!s.exists()) { if (!s.metadata.fromCache && state.myMember.has(sid)) maybeGone(sid, 'removed'); return; }
    state.myMember.set(sid, s.data({ serverTimestamps: 'estimate' }));
    emit('servers'); if (state.activeServer === sid) emit('server');
  }, denied('removed')));
  unsubs.push(onSnapshot(collection(db, 'servers', sid, 'channels'), snap => {
    const prev = state.channels.get(sid) || new Map();
    const map = new Map();
    snap.docs.forEach(d => map.set(d.id, { id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
    state.channels.set(sid, map);
    if (!firstCh) snap.docChanges().forEach(ch => {
      if (ch.type !== 'modified') return;
      const c = map.get(ch.doc.id), p = prev.get(ch.doc.id);
      if (c?.lastFrom && c.lastFrom !== me() && toMs(c.lastMessageAt) > toMs(p?.lastMessageAt) + 1) incomingChannelMsg(sid, c);
    });
    firstCh = false;
    emit('servers'); if (state.activeServer === sid) emit('channels');
  }, denied('removed')));
}

// "Keine Berechtigung" kann auch nur heißen, dass das Erstellen/Beitreten gerade erst gespeichert wird.
// Deshalb kurz warten und direkt beim Server nachfragen, ob man wirklich nicht mehr Mitglied ist.
const verifying = new Map();
function maybeGone(sid, why) {
  if (verifying.has(sid) || !L.per.has(sid)) return;
  const tries = (verifying.get(`n:${sid}`) || 0) + 1;
  verifying.set(sid, true); verifying.set(`n:${sid}`, tries);
  setTimeout(async () => {
    let gone;
    try { gone = !(await getDocFromServer(doc(db, 'servers', sid, 'members', me()))).exists(); }
    catch (e) { gone = e.code === 'permission-denied' ? true : null; }
    verifying.delete(sid);
    if (!L.per.has(sid)) return;
    if (gone) { verifying.delete(`n:${sid}`); serverGone(sid, why); return; }
    if (tries > 4) return; // offline o. Ä. – nichts löschen
    // doch noch Mitglied → Verbindungen neu aufbauen
    const wasActive = active.sid === sid;
    dropServer(sid);
    if (state.serverOrder.includes(sid)) {
      subscribeServer(sid);
      if (wasActive && state.activeServer === sid) startActive(sid); // Mitgliederliste wieder starten
    }
    emit('servers');
  }, Math.min(800 * tries, 4000));
}

function dropServer(sid) {
  L.per.get(sid)?.forEach(u => { try { u(); } catch {} });
  L.per.delete(sid);
  state.servers.delete(sid); state.channels.delete(sid); state.myMember.delete(sid);
  if (active.sid === sid) stopActive();
}

function serverGone(sid, why) {
  if (!L.per.has(sid)) return;
  const name = state.servers.get(sid)?.name;
  dropServer(sid);
  updateDoc(doc(db, 'userServers', me()), { list: arrayRemove(sid) }).catch(() => {});
  if (voiceChannel()?.sid === sid) leaveVoice();
  if (name) toast(why === 'deleted' ? `Der Server „${name}“ wurde gelöscht.` : `Du bist nicht mehr Mitglied von „${name}“.`, 'info', 6000);
  if (state.activeServer === sid) emit('showFriends');
  emit('servers');
}

// Daten für den gerade geöffneten Server: Mitglieder, deren Profile & Online-Status, Sprachkanäle
function startActive(sid) {
  if (active.sid === sid) return;
  stopActive();
  active.sid = sid;
  listenMembers(sid, 0);
  active.unsubs.push(watchVoiceChannels(sid));
}
function listenMembers(sid, attempt) {
  active.unsubs.push(onSnapshot(collection(db, 'servers', sid, 'members'), snap => {
    const map = new Map();
    snap.docs.forEach(d => map.set(d.id, d.data({ serverTimestamps: 'estimate' })));
    state.members.set(sid, map);
    for (const uid of map.keys()) {
      if (uid === me() || active.watched.has(uid)) continue;
      active.watched.add(uid);
      watchPresence(uid, 'srv');
      if (!state.friends.has(uid)) active.profileSubs.set(uid, onSnapshot(doc(db, 'users', uid), s => {
        if (s.exists()) { state.profiles.set(uid, { uid, ...s.data() }); emit('profiles'); }
      }, () => {}));
    }
    for (const uid of [...active.watched]) if (!map.has(uid)) {
      active.watched.delete(uid); unwatchPresence(uid, 'srv');
      active.profileSubs.get(uid)?.(); active.profileSubs.delete(uid);
    }
    emit('members');
  }, err => {
    // direkt nach dem Erstellen/Beitreten ist die Mitgliedschaft evtl. noch nicht gespeichert → kurz danach nochmal
    if (err.code === 'permission-denied' && active.sid === sid && attempt < 6) setTimeout(() => { if (active.sid === sid) listenMembers(sid, attempt + 1); }, 700 * (attempt + 1));
    else console.warn('members', err);
  }));
}
function stopActive() {
  active.unsubs.forEach(u => { try { u?.(); } catch {} });
  active.watched.forEach(uid => unwatchPresence(uid, 'srv'));
  active.profileSubs.forEach(u => u());
  if (active.sid) state.members.delete(active.sid);
  active.unsubs = []; active.watched.clear(); active.profileSubs.clear(); active.sid = null;
}

function onNav() {
  if (state.view !== 'server' && state.activeServer) {
    state.activeServer = null; state.activeChannel = null;
    stopActive();
  }
  const home = $('#sb-home'), srv = $('#sb-server');
  if (home) home.hidden = state.view === 'server';
  if (srv) srv.hidden = state.view !== 'server';
}

// ================= Server-Leiste (links) =================
let railRaf = 0;
const scheduleRail = () => { cancelAnimationFrame(railRaf); railRaf = requestAnimationFrame(renderRail); };
export function serverIconHTML(s, size = 48) {
  const ini = (s?.name || '?').split(/\s+/).filter(Boolean).map(w => [...w][0]).join('').slice(0, 3);
  const h = hashHue(s?.id || s?.name || '');
  return `<span class="srv-ic" style="--s:${size}px;--h:${h}">${s?.icon ? `<img src="${esc(s.icon)}" alt="" data-hb>` : ''}<span>${esc(ini)}</span></span>`;
}
export function renderRail() {
  const box = $('#rail');
  if (!box || !state.user) return;
  let dm = 0;
  state.friends.forEach((f, uid) => { if (isUnread(pairId(me(), uid))) dm++; });
  const homeBadge = dm + state.requestsIn.length;
  const list = state.serverOrder.filter(sid => state.servers.has(sid));
  box.innerHTML = `
    <div class="rail-item ${!state.activeServer ? 'active' : ''}">
      <span class="rail-pill"></span>
      <button class="rail-btn home" data-home data-tip="Direktnachrichten">${logoSVG(30)}</button>
      ${homeBadge ? `<b class="rail-badge">${homeBadge > 99 ? '99+' : homeBadge}</b>` : ''}
    </div>
    <div class="rail-sep"></div>
    <div class="rail-list">${list.map(sid => {
      const s = state.servers.get(sid);
      const { unread, mentions } = serverUnread(sid);
      const inVoice = voiceChannel()?.sid === sid;
      return `<div class="rail-item ${state.activeServer === sid ? 'active' : ''} ${unread ? 'unread' : ''}" draggable="true" data-sid="${sid}">
        <span class="rail-pill"></span>
        <button class="rail-btn srv" data-srv="${sid}" data-tip="${esc(s.name)}">${serverIconHTML(s)}</button>
        ${mentions ? `<b class="rail-badge">${mentions}</b>` : ''}
        ${inVoice ? `<i class="rail-voice">${icon('speaker')}</i>` : ''}
      </div>`;
    }).join('')}
      <div class="rail-item"><button class="rail-btn add" data-rail="add" data-tip="Server erstellen">${icon('plus')}</button></div>
      <div class="rail-item"><button class="rail-btn add" data-rail="join" data-tip="Server beitreten">${icon('compass')}</button></div>
    </div>`;
}

function bindRail() {
  const box = $('#rail');
  if (!box || box._bound) return;
  box._bound = true;
  box.addEventListener('click', e => {
    if (e.target.closest('[data-home]')) { emit('showFriends'); return; }
    const sid = e.target.closest('[data-srv]')?.dataset.srv;
    if (sid) { openServer(sid); return; }
    const a = e.target.closest('[data-rail]')?.dataset.rail;
    if (a === 'add') openCreateServer();
    if (a === 'join') openJoinDialog();
  });
  box.addEventListener('contextmenu', e => {
    const b = e.target.closest('[data-srv]');
    if (!b) return;
    e.preventDefault();
    serverMenu(b, b.dataset.srv, { side: 'right' });
  });
  // Tooltips
  let tip = null;
  box.addEventListener('mouseover', e => {
    const b = e.target.closest('[data-tip]');
    if (!b) return;
    tip?.remove();
    tip = el(`<div class="rail-tip">${esc(b.dataset.tip)}</div>`);
    document.body.append(tip);
    const r = b.getBoundingClientRect();
    tip.style.top = `${r.top + r.height / 2}px`; tip.style.left = `${r.right + 14}px`;
  });
  box.addEventListener('mouseout', e => { if (e.target.closest('[data-tip]') && !e.relatedTarget?.closest?.('[data-tip]')) { tip?.remove(); tip = null; } });
  box.addEventListener('scroll', () => { tip?.remove(); tip = null; }, true);
  // Server per Drag & Drop sortieren
  let drag = null;
  box.addEventListener('dragstart', e => { drag = e.target.closest('[data-sid]')?.dataset.sid; e.dataTransfer.effectAllowed = 'move'; tip?.remove(); });
  box.addEventListener('dragover', e => { const t = e.target.closest('[data-sid]'); if (drag && t) { e.preventDefault(); box.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target')); t.classList.add('drop-target'); } });
  box.addEventListener('dragend', () => { drag = null; box.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target')); });
  box.addEventListener('drop', e => {
    const t = e.target.closest('[data-sid]')?.dataset.sid;
    if (!drag || !t || t === drag) return;
    e.preventDefault();
    const list = state.serverOrder.filter(x => x !== drag);
    list.splice(list.indexOf(t) + (state.serverOrder.indexOf(drag) < state.serverOrder.indexOf(t) ? 1 : 0), 0, drag);
    state.serverOrder = list; renderRail();
    setDoc(doc(db, 'userServers', me()), { list }, { merge: true }).catch(err => toast(err.message, 'error'));
  });
}

// ================= Server öffnen & Kanalliste =================
export function openServer(sid, cid) {
  if (!state.servers.has(sid)) return;
  const chans = [...(state.channels.get(sid)?.values() || [])].filter(c => chanVisible(sid, c));
  const pick = (cid && state.channels.get(sid)?.get(cid))
    || chans.find(c => c.id === localStorage.getItem(`nyx.lastch.${sid}`))
    || chans.find(c => c.id === state.servers.get(sid).systemChannel)
    || orderedChannels(sid).find(c => c.type === 'text')
    || null;
  state.view = 'server';
  state.activeServer = sid;
  startActive(sid);
  if (pick?.type === 'voice') openVoiceChannel(sid, pick.id);
  else openTextChannel(sid, pick?.id || null);
}

// Reihenfolge wie bei Discord: Kanäle ohne Kategorie oben, dann Kategorien; Text vor Sprache
export function orderedChannels(sid) {
  const all = [...(state.channels.get(sid)?.values() || [])].filter(c => chanVisible(sid, c));
  const byPos = (a, b) => (a.type === 'voice') - (b.type === 'voice') || (a.pos || 0) - (b.pos || 0) || a.name.localeCompare(b.name);
  const cats = all.filter(c => c.type === 'category').sort((a, b) => (a.pos || 0) - (b.pos || 0));
  const out = all.filter(c => c.type !== 'category' && (!c.parent || !cats.some(k => k.id === c.parent))).sort(byPos);
  for (const k of cats) out.push(k, ...all.filter(c => c.parent === k.id && c.type !== 'category').sort(byPos));
  return out;
}

let sbRaf = 0;
const scheduleSidebar = () => { cancelAnimationFrame(sbRaf); sbRaf = requestAnimationFrame(renderServerSidebar); };
const collapsed = () => { try { return new Set(JSON.parse(localStorage.getItem('nyx.collapsed')) || []); } catch { return new Set(); } };

function renderServerSidebar() {
  const box = $('#sb-server');
  const sid = state.activeServer;
  if (!box || !sid || state.view !== 'server') return;
  const s = state.servers.get(sid);
  if (!s) return;
  const col = collapsed();
  const manage = can(sid, 'manageChannels');
  const vc = voiceChannel();
  let cat = null;
  const rows = orderedChannels(sid).map(c => {
    if (c.type === 'category') {
      cat = c.id;
      return `<div class="ch-cat ${col.has(c.id) ? 'closed' : ''}" data-cat="${c.id}">
        <button class="ch-cat-head" data-toggle-cat="${c.id}">${icon('chevronDown')}<span>${esc(c.name)}</span></button>
        ${manage ? `<button class="ch-cat-add" data-add-in="${c.id}" title="Kanal erstellen">${icon('plus')}</button>` : ''}
      </div>`;
    }
    const hidden = c.parent && col.has(c.parent) && state.activeChannel !== c.id && !(c.type === 'voice' && vc?.cid === c.id);
    if (hidden) return '';
    const unread = channelUnread(sid, c);
    const mention = unread && mentionsMe(c.lastText);
    const users = c.type === 'voice' ? voiceUsersHTML(sid, c.id) : '';
    return `<div class="ch-row">
      <button class="ch-item ${state.activeChannel === c.id ? 'active' : ''} ${unread ? 'unread' : ''} ${vc?.cid === c.id ? 'connected' : ''}" data-ch="${c.id}" data-type="${c.type}">
        ${icon(c.type === 'voice' ? 'speaker' : 'hash')}<span class="ch-name">${esc(c.name)}</span>
        ${c.private ? `<i class="ch-lock" title="Privater Kanal">${icon('lock')}</i>` : ''}
        ${mention ? '<b class="ch-badge">@</b>' : ''}
        <span class="ch-tools">
          ${can(sid, 'invite') ? `<i data-ch-act="invite" title="Leute einladen">${icon('userPlus')}</i>` : ''}
          ${manage ? `<i data-ch-act="edit" title="Kanal bearbeiten">${icon('settings')}</i>` : ''}
        </span>
      </button>${users}</div>`;
  }).join('');
  const prevScroll = box.querySelector('.ch-list')?.scrollTop || 0;
  box.innerHTML = `
    <button class="srv-head ${s.banner ? 'has-banner' : ''}" data-srv-menu>
      ${s.banner ? `<span class="srv-banner"><img src="${esc(s.banner)}" alt="" data-hb></span>` : ''}
      <span class="srv-title">${isOwner(sid) ? `<i class="crown" title="Du bist Besitzer">${icon('crown')}</i>` : ''}<b>${esc(s.name)}</b>${icon('chevronDown')}</span>
    </button>
    <div class="ch-list">${rows || `<div class="dm-empty">${icon('hash')}<p>Noch keine Kanäle${manage ? ' – erstelle einen mit dem Menü oben.' : '.'}</p></div>`}</div>`;
  box.querySelector('.ch-list').scrollTop = prevScroll;
}

function bindServerSidebar() {
  const box = $('#sb-server');
  if (!box || box._bound) return;
  box._bound = true;
  box.addEventListener('click', e => {
    const sid = state.activeServer;
    if (!sid) return;
    if (e.target.closest('[data-srv-menu]')) { serverMenu(e.target.closest('[data-srv-menu]'), sid, { side: 'bottom' }); return; }
    const tc = e.target.closest('[data-toggle-cat]')?.dataset.toggleCat;
    if (tc) {
      const c = collapsed(); c.has(tc) ? c.delete(tc) : c.add(tc);
      localStorage.setItem('nyx.collapsed', JSON.stringify([...c])); renderServerSidebar(); return;
    }
    const addIn = e.target.closest('[data-add-in]')?.dataset.addIn;
    if (addIn) { import('./server-settings.js').then(m => m.createChannelDialog(sid, { parent: addIn })); return; }
    const vu = e.target.closest('[data-vuser]');
    if (vu) { openMemberProfile(sid, vu.dataset.vuser); return; }
    const item = e.target.closest('[data-ch]');
    if (!item) return;
    const cid = item.dataset.ch;
    const act = e.target.closest('[data-ch-act]')?.dataset.chAct;
    if (act === 'invite') { openInviteDialog(sid); return; }
    if (act === 'edit') { import('./server-settings.js').then(m => m.openChannelSettings(sid, cid)); return; }
    if (item.dataset.type === 'voice') openVoiceChannel(sid, cid);
    else openTextChannel(sid, cid);
    $('.app-shell')?.classList.remove('show-sidebar');
  });
  box.addEventListener('contextmenu', e => {
    const item = e.target.closest('[data-ch]');
    const sid = state.activeServer;
    if (!item || !sid) return;
    e.preventDefault();
    channelMenu(item, sid, item.dataset.ch);
  });
}

function channelMenu(anchor, sid, cid) {
  const c = state.channels.get(sid)?.get(cid);
  if (!c) return;
  const manage = can(sid, 'manageChannels');
  const { el: p, close } = popover(anchor, `
    ${c.type === 'text' ? `<button class="menu-item" data-m="read">${icon('check')} Als gelesen markieren</button>` : ''}
    ${can(sid, 'invite') ? `<button class="menu-item" data-m="invite">${icon('userPlus')} Leute einladen</button>` : ''}
    ${manage ? `<div class="menu-sep"></div>
      <button class="menu-item" data-m="edit">${icon('settings')} Kanal bearbeiten</button>
      <button class="menu-item" data-m="up">${icon('arrowUp')} Nach oben</button>
      <button class="menu-item" data-m="down">${icon('chevronDown')} Nach unten</button>
      <button class="menu-item danger" data-m="del">${icon('trash')} Kanal löschen</button>` : ''}`, { side: 'bottom' });
  p.addEventListener('click', async e => {
    const m = e.target.closest('[data-m]')?.dataset.m; if (!m) return; close();
    const ss = await import('./server-settings.js');
    if (m === 'read') markChannelRead(cid, sid);
    if (m === 'invite') openInviteDialog(sid);
    if (m === 'edit') ss.openChannelSettings(sid, cid);
    if (m === 'up' || m === 'down') ss.moveChannel(sid, cid, m === 'up' ? -1 : 1);
    if (m === 'del') ss.deleteChannel(sid, cid);
  });
}

export function serverMenu(anchor, sid, { side = 'bottom' } = {}) {
  const s = state.servers.get(sid);
  if (!s) return;
  const mode = notifMode(sid);
  const anySettings = ['manageServer', 'manageRoles', 'kick', 'ban'].some(p => can(sid, p));
  const { el: p, close } = popover(anchor, `
    <div class="menu-title">${esc(s.name)}</div>
    ${can(sid, 'invite') ? `<button class="menu-item accent" data-m="invite">${icon('userPlus')} Leute einladen</button>` : ''}
    ${anySettings ? `<button class="menu-item" data-m="settings">${icon('settings')} Servereinstellungen</button>` : ''}
    ${can(sid, 'manageChannels') ? `<button class="menu-item" data-m="channel">${icon('plus')} Kanal erstellen</button>
      <button class="menu-item" data-m="category">${icon('folder')} Kategorie erstellen</button>` : ''}
    ${can(sid, 'changeNickname') ? `<button class="menu-item" data-m="nick">${icon('edit')} Server-Profil (Nickname)</button>` : ''}
    <div class="menu-sep"></div>
    <div class="menu-label">${icon('bell')} Benachrichtigungen</div>
    ${[['all', 'Alle Nachrichten'], ['mentions', 'Nur @Erwähnungen'], ['none', 'Nichts']].map(([k, l]) =>
      `<button class="menu-item ${mode === k ? 'active' : ''}" data-notif="${k}"><i class="radio ${mode === k ? 'on' : ''}"></i>${l}</button>`).join('')}
    <button class="menu-item" data-m="read">${icon('check')} Alles als gelesen markieren</button>
    ${!isOwner(sid) ? `<div class="menu-sep"></div><button class="menu-item danger" data-m="leave">${icon('door')} Server verlassen</button>` : ''}`,
  { side, cls: 'srv-menu' });
  p.addEventListener('click', async e => {
    const n = e.target.closest('[data-notif]')?.dataset.notif;
    if (n) { localStorage.setItem(notifKey(sid), n); close(); toast('Benachrichtigungen gespeichert', 'success', 1600); return; }
    const m = e.target.closest('[data-m]')?.dataset.m; if (!m) return; close();
    if (m === 'invite') openInviteDialog(sid);
    if (m === 'settings') (await import('./server-settings.js')).openServerSettings(sid);
    if (m === 'channel') (await import('./server-settings.js')).createChannelDialog(sid, {});
    if (m === 'category') (await import('./server-settings.js')).createChannelDialog(sid, { type: 'category' });
    if (m === 'nick') editNickname(sid, me());
    if (m === 'read') markServerRead(sid);
    if (m === 'leave') leaveServer(sid);
  });
}

// ================= Textkanal =================
let channelMsgs = [];
export function openTextChannel(sid, cid) {
  runCleanup();
  const s = state.servers.get(sid);
  const c = cid ? state.channels.get(sid)?.get(cid) : null;
  state.view = 'server'; state.activeServer = sid; state.activeChannel = c?.id || null;
  const main = $('#main');
  if (!c) {
    main.innerHTML = `<header class="main-head"><button class="icon-btn mobile-only" data-act="menu">${icon('menu')}</button><div class="mh-title">${esc(s?.name || '')}</div></header>
      <div class="empty-state">${icon('hash')}<h3>Kein Textkanal</h3><p class="muted">${can(sid, 'manageChannels') ? 'Erstelle über das Server-Menü einen Kanal.' : 'Hier gibt es noch keine Kanäle, die du sehen kannst.'}</p></div>`;
    main.querySelector('[data-act="menu"]').onclick = () => $('.app-shell').classList.toggle('show-sidebar');
    emit('nav');
    return;
  }
  localStorage.setItem(`nyx.lastch.${sid}`, c.id);
  channelMsgs = [];
  const showMembers = localStorage.getItem('nyx.showMembers') !== '0';
  const canSend = can(sid, 'sendMessages');
  main.innerHTML = `
    <div class="chat-wrap ${showMembers ? 'with-profile' : ''}">
      <div class="chat-col">
        <header class="main-head chat-head">
          <button class="icon-btn mobile-only" data-act="menu">${icon('menu')}</button>
          <div class="mh-title">${icon('hash')}<span>${esc(c.name)}</span></div>
          <div class="ch-topic" title="${esc(c.topic || '')}">${esc(c.topic || '')}</div>
          <div class="mh-spacer"></div>
          ${c.slowmode ? `<span class="slow-pill" title="Slowmode">⏱ ${c.slowmode}s</span>` : ''}
          ${can(sid, 'invite') ? `<button class="icon-btn" data-act="invite" title="Leute einladen">${icon('userPlus')}</button>` : ''}
          <button class="icon-btn" data-act="pins" title="Angepinnte Nachrichten">${icon('pin')}</button>
          <button class="icon-btn ${showMembers ? 'active' : ''}" data-act="toggle-members" title="Mitgliederliste">${icon('users')}</button>
        </header>
        <div class="messages" id="messages">
          <div class="msg-intro channel-intro">
            <div class="intro-hash">${icon('hash')}</div>
            <h2>Willkommen in #${esc(c.name)}!</h2>
            <p class="muted">Das ist der Anfang des Kanals #${esc(c.name)} auf <b>${esc(s.name)}</b>.</p>
          </div>
          <div id="msg-list"></div>
        </div>
        <div class="typing-line" id="typing-line"></div>
        <form class="composer ${canSend ? '' : 'locked'}" id="composer">
          <button type="button" class="icon-btn" data-act="emoji" title="Emoji" ${canSend ? '' : 'disabled'}>${icon('smile')}</button>
          <textarea id="msg-input" rows="1" maxlength="2000" ${canSend ? '' : 'disabled'} placeholder="${canSend ? `Nachricht an #${esc(c.name)}` : 'Du darfst in diesem Kanal nicht schreiben.'}"></textarea>
          <button type="submit" class="send-btn" title="Senden" ${canSend ? '' : 'disabled'}>${icon('send')}</button>
        </form>
      </div>
      <aside class="profile-side member-side" id="member-side"></aside>
    </div>`;

  const msgBox = main.querySelector('#messages');
  const list = main.querySelector('#msg-list');
  const input = main.querySelector('#msg-input');
  const form = main.querySelector('#composer');
  if (canSend) attachVoiceRecorder(form, (t, x) => sendChannelMessage(sid, c.id, t, x));
  const side = main.querySelector('#member-side');
  const typingLine = main.querySelector('#typing-line');
  const opts = {
    authorOf: uid => profileOf(uid) || { uid, displayName: '…' },
    nameOf: a => nameIn(sid, a.uid),
    colorOf: uid => topColor(sid, uid),
    canDelete: m => m.from === me() || can(sid, 'manageMessages'),
    canPin: () => can(sid, 'manageMessages'),
    isMentioned: text => mentionsMe(text),
    mentions: name => {
      if (name === 'everyone' || name === 'here') return { label: name, me: true };
      const uid = [...(state.members.get(sid)?.keys() || [])].find(u => profileOf(u)?.username === name) || (state.me.username === name ? me() : null);
      return uid ? { uid, label: nameIn(sid, uid), me: uid === me() } : null;
    },
  };

  let renderQueued = false;
  const renderMsgs = (forceBottom = false) => {
    const nearBottom = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight < 160;
    list.innerHTML = renderMessages(channelMsgs, opts);
    emit('msgs-rendered', list);
    if (forceBottom || nearBottom) msgBox.scrollTop = msgBox.scrollHeight;
    list.querySelectorAll('img.embed').forEach(img => img.addEventListener('load', () => { if (nearBottom || forceBottom) msgBox.scrollTop = msgBox.scrollHeight; }, { once: true }));
  };
  const rerender = () => { if (renderQueued) return; renderQueued = true; requestAnimationFrame(() => { renderQueued = false; renderMsgs(); }); };

  let msgStop = null, msgDead = false;
  const listenMsgs = attempt => {
    msgStop = onSnapshot(
      query(collection(db, 'servers', sid, 'channels', c.id, 'messages'), orderBy('createdAt'), limitToLast(150)),
      snap => {
        const first = !channelMsgs.length;
        channelMsgs = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
        [...new Set(channelMsgs.map(m => m.from))].forEach(uid => { if (!profileOf(uid)) ensureProfile(uid); });
        renderMsgs(first || channelMsgs.at(-1)?.from === me());
        if (document.hasFocus()) markChannelRead(c.id, sid);
      },
      err => {
        // gleich nach dem Erstellen/Beitreten evtl. noch keine Berechtigung → nochmal versuchen
        if (err.code === 'permission-denied' && attempt < 6 && !msgDead) setTimeout(() => { if (!msgDead) listenMsgs(attempt + 1); }, 700 * (attempt + 1));
        else list.innerHTML = `<p class="bad pad">Nachrichten laden fehlgeschlagen: ${esc(err.message)}</p>`;
      });
  };
  listenMsgs(0);
  const msgUnsub = () => { msgDead = true; msgStop?.(); };

  // Mitgliederliste
  const renderMembers = () => { side.innerHTML = memberListHTML(sid); };
  renderMembers();
  side.addEventListener('click', e => { const u = e.target.closest('[data-member]')?.dataset.member; if (u) openMemberProfile(sid, u); });
  side.addEventListener('contextmenu', e => { const b = e.target.closest('[data-member]'); if (!b) return; e.preventDefault(); memberMenu(b, sid, b.dataset.member); });

  // "schreibt…"
  let typing = {};
  const renderTyping = () => {
    const now = Date.now();
    const who = Object.entries(typing).filter(([u, t]) => u !== me() && now - t < 7000).map(([u]) => nameIn(sid, u));
    typingLine.innerHTML = who.length ? `<span class="typing-dots"><i></i><i></i><i></i></span><b>${esc(who.slice(0, 3).join(', '))}</b> ${who.length > 1 ? 'schreiben' : 'schreibt'}…` : '';
  };
  const typingUnsub = watchChannelTyping(c.id, v => { typing = v; renderTyping(); });
  const typingIv = setInterval(renderTyping, 2000);

  // Schreiben
  let lastTyping = 0, lastSent = 0;
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 220) + 'px'; };
  const mentionPop = bindMentionAutocomplete(input, sid);
  input.addEventListener('input', () => {
    autosize();
    if (input.value.trim() && Date.now() - lastTyping > 3000) { lastTyping = Date.now(); setChannelTyping(c.id, true); }
  });
  input.addEventListener('keydown', e => {
    if (mentionPop.open()) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    if (e.key === 'Escape' && form._reply) { form.querySelector('.reply-bar')?.remove(); form._reply = null; }
  });
  const maySend = () => {
    const cur = state.channels.get(sid)?.get(c.id) || c;
    if (!cur.slowmode || can(sid, 'manageMessages') || Date.now() - lastSent >= cur.slowmode * 1000) return true;
    toast(`Slowmode: Du kannst in ${Math.ceil((cur.slowmode * 1000 - (Date.now() - lastSent)) / 1000)} s wieder schreiben.`, 'warn');
    return false;
  };
  const tidy = t => (can(sid, 'mentionEveryone') ? t : t.replace(/@(everyone|here)\b/g, '@\u200b$1'));
  if (canSend) attachFiles(form, { at: `servers/${sid}/channels/${c.id}/messages`, gate: maySend, tidy, send: async (t, x) => { await sendChannelMessage(sid, c.id, t, x); lastSent = Date.now(); } });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    let text = input.value.trim();
    if (!text || !canSend || !maySend()) return;
    text = tidy(text);
    const replyTo = form._reply;
    input.value = ''; autosize();
    form.querySelector('.reply-bar')?.remove(); form._reply = null;
    lastTyping = 0; setChannelTyping(c.id, false);
    try { await sendChannelMessage(sid, c.id, text, replyTo ? { replyTo } : {}); lastSent = Date.now(); }
    catch (err) { toast(`Senden fehlgeschlagen: ${err.message}`, 'error'); input.value = text; }
  });

  main.querySelector('.chat-wrap').addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'menu') { $('.app-shell').classList.toggle('show-sidebar'); return; }
    if (act === 'invite') { openInviteDialog(sid); return; }
    if (act === 'emoji') { openEmojiPicker(e.target.closest('[data-act]'), input); return; }
    if (act === 'toggle-members') {
      const w = main.querySelector('.chat-wrap');
      const onp = !w.classList.contains('with-profile');
      w.classList.toggle('with-profile', onp);
      e.target.closest('[data-act]').classList.toggle('active', onp);
      localStorage.setItem('nyx.showMembers', onp ? '1' : '0');
      return;
    }
    if (e.target.closest('[data-act="pins"]')) { openPins(e.target.closest('[data-act]'), collection(db, 'servers', sid, 'channels', c.id, 'messages'), opts); return; }
    if (await messageAction(e, { msgs: channelMsgs, msgRef: id => doc(db, 'servers', sid, 'channels', c.id, 'messages', id), form, input, nameOf: uid => nameIn(sid, uid) })) return;
    const av = e.target.closest('[data-uid-av]');
    if (av && !e.target.closest('#member-side')) openMemberProfile(sid, av.dataset.uidAv);
  });

  const onFocus = () => { if (state.activeChannel === c.id) markChannelRead(c.id, sid); };
  addEventListener('focus', onFocus);
  let stick = true;
  msgBox.addEventListener('scroll', () => { stick = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight < 60; }, { passive: true });
  const ro = new ResizeObserver(() => { if (stick) msgBox.scrollTop = msgBox.scrollHeight; });
  ro.observe(msgBox);

  const offs = [
    on('members', () => { renderMembers(); rerender(); }),
    on('profiles', () => { renderMembers(); rerender(); }),
    on('presence', renderMembers),
    on('server', () => { renderMembers(); rerender(); }),
    on('channels', () => {
      const now = state.channels.get(sid)?.get(c.id);
      if (!now || !chanVisible(sid, now)) { openServer(sid); return; }
      if (now.name !== c.name || now.topic !== c.topic || now.slowmode !== c.slowmode) openTextChannel(sid, c.id);
    }),
  ];

  setCleanup(() => {
    msgUnsub(); typingUnsub(); clearInterval(typingIv); ro.disconnect(); mentionPop.destroy();
    removeEventListener('focus', onFocus);
    offs.forEach(o => o());
    setChannelTyping(c.id, false);
    if (state.activeChannel === c.id) state.activeChannel = null;
  });

  markChannelRead(c.id, sid);
  emit('nav');
  setTimeout(() => input.focus(), 30);
}

export async function sendChannelMessage(sid, cid, text, extra = {}) {
  const b = writeBatch(db);
  b.set(doc(collection(db, 'servers', sid, 'channels', cid, 'messages')), { from: me(), text, createdAt: serverTimestamp(), ...extra });
  b.update(doc(db, 'servers', sid, 'channels', cid), { lastMessageAt: serverTimestamp(), lastFrom: me(), lastText: (text || (extra.type === 'join' ? '👋 ist beigetreten' : '')).slice(0, 100) });
  await b.commit();
}

// @-Erwähnungen beim Tippen vorschlagen
function bindMentionAutocomplete(input, sid) {
  const pop = el('<div class="mention-pop" hidden></div>');
  input.closest('.composer').append(pop);
  let items = [], sel = 0, range = null;
  const hide = () => { pop.hidden = true; items = []; };
  const render = () => {
    pop.hidden = !items.length;
    pop.innerHTML = `<div class="mp-head">Mitglieder</div>` + items.map((it, i) => `<button type="button" class="mp-item ${i === sel ? 'sel' : ''}" data-i="${i}">
      ${it.uid ? avatarHTML(profileOf(it.uid), 24) : `<span class="mp-at">@</span>`}<b>${esc(it.label)}</b><small>${esc(it.sub)}</small></button>`).join('');
  };
  const update = () => {
    const pos = input.selectionStart;
    const m = input.value.slice(0, pos).match(/(?:^|\s)@([\p{L}\p{N}_.]{0,20})$/u);
    if (!m) return hide();
    const q = m[1].toLowerCase();
    range = [pos - m[1].length - 1, pos];
    const mem = [...(state.members.get(sid)?.keys() || [])]
      .map(uid => ({ uid, p: profileOf(uid) }))
      .filter(x => x.p?.username && x.uid !== me() && (x.p.username.includes(q) || x.p.displayName?.toLowerCase().includes(q) || memberOf(sid, x.uid)?.nick?.toLowerCase().includes(q)))
      .slice(0, 8)
      .map(x => ({ uid: x.uid, ins: x.p.username, label: nameIn(sid, x.uid), sub: '@' + x.p.username }));
    if (can(sid, 'mentionEveryone')) for (const k of ['everyone', 'here']) if (k.startsWith(q)) mem.push({ ins: k, label: '@' + k, sub: k === 'everyone' ? 'Alle Mitglieder' : 'Alle, die online sind' });
    items = mem; sel = 0; render();
  };
  const insert = it => {
    input.value = input.value.slice(0, range[0]) + '@' + it.ins + ' ' + input.value.slice(range[1]);
    const p = range[0] + it.ins.length + 2;
    input.selectionStart = input.selectionEnd = p;
    hide(); input.focus(); input.dispatchEvent(new Event('input'));
  };
  const onKey = e => {
    if (pop.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; render(); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insert(items[sel]); }
    else if (e.key === 'Escape') { e.preventDefault(); hide(); }
  };
  input.addEventListener('keydown', onKey);
  input.addEventListener('input', update);
  input.addEventListener('click', update);
  input.addEventListener('blur', () => setTimeout(hide, 150));
  pop.addEventListener('mousedown', e => e.preventDefault());
  pop.addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b) insert(items[Number(b.dataset.i)]); });
  return { open: () => !pop.hidden, destroy: () => pop.remove() };
}

// ================= Mitgliederliste =================
function memberListHTML(sid) {
  const s = state.servers.get(sid);
  const members = state.members.get(sid);
  if (!s || !members) return '<div class="ml-loading"><div class="loader-ring sm"></div></div>';
  const roles = sortedRoles(s).filter(r => r.hoist);
  const groups = new Map(roles.map(r => [r.id, []]));
  const online = [], offline = [];
  for (const uid of members.keys()) {
    const st = presenceOf(uid);
    if (st === 'offline') { offline.push(uid); continue; }
    const top = memberRoles(sid, uid).find(r => r.hoist);
    (top ? groups.get(top.id) : online).push(uid);
  }
  const sortFn = (a, b) => nameIn(sid, a).localeCompare(nameIn(sid, b));
  const row = uid => {
    const p = profileOf(uid) || { uid, displayName: '…' };
    const st = presenceOf(uid);
    const color = topColor(sid, uid);
    const vc = voiceChannel();
    return `<button class="ml-item ${st === 'offline' ? 'off' : ''}" data-member="${uid}">
      ${avatarHTML(p, 34, { status: true })}
      <span class="ml-txt"><span class="ml-name" ${color ? `style="color:${color}"` : ''}>${esc(nameIn(sid, uid))}${s.ownerId === uid ? `<i class="crown" title="Server-Besitzer">${icon('crown')}</i>` : ''}</span>
        ${statusShort(p) ? `<span class="ml-sub playing">${statusShort(p)}</span>` : p.customStatus && st !== 'offline' ? `<span class="ml-sub">${esc(p.customStatus)}</span>` : ''}</span>
    </button>`;
  };
  let html = '';
  for (const r of roles) {
    const list = groups.get(r.id);
    if (list.length) html += `<div class="ml-group">${esc(r.name)} — ${list.length}</div>${list.sort(sortFn).map(row).join('')}`;
  }
  if (online.length) html += `<div class="ml-group">Online — ${online.length}</div>${online.sort(sortFn).map(row).join('')}`;
  if (offline.length) html += `<div class="ml-group">Offline — ${offline.length}</div>${offline.sort(sortFn).map(row).join('')}`;
  return `<div class="member-list">${html}</div>`;
}

export function openMemberProfile(sid, uid) {
  const s = state.servers.get(sid);
  const roles = memberRoles(sid, uid).map(r => ({ name: r.name, color: r.color }));
  openProfile(uid, {}, { server: s ? { name: s.name, roles, nick: memberOf(sid, uid)?.nick } : null });
}

export function memberMenu(anchor, sid, uid) {
  const isMe = uid === me();
  const owner = isOwner(sid, uid);
  const s = state.servers.get(sid);
  const mm = memberOf(sid, uid);
  const roles = sortedRoles(s);
  const canRoles = can(sid, 'manageRoles') && roles.length;
  const { el: p, close } = popover(anchor, `
    <div class="menu-title">${esc(nameIn(sid, uid))}</div>
    <button class="menu-item" data-m="profile">${icon('user')} Profil ansehen</button>
    ${!isMe && state.friends.has(uid) ? `<button class="menu-item" data-m="msg">${icon('message')} Nachricht schreiben</button>` : ''}
    ${(isMe && can(sid, 'changeNickname')) || (!isMe && can(sid, 'manageNicknames')) ? `<button class="menu-item" data-m="nick">${icon('edit')} Nickname ändern</button>` : ''}
    ${canRoles ? `<div class="menu-sep"></div><div class="menu-label">${icon('tag')} Rollen</div>
      ${roles.map(r => `<button class="menu-item" data-role="${r.id}"><i class="check ${mm?.roles?.includes(r.id) ? 'on' : ''}" style="--c:${esc(r.color || '#99aab5')}">${icon('check')}</i>${esc(r.name)}</button>`).join('')}` : ''}
    ${!isMe && !owner && (can(sid, 'kick') || can(sid, 'ban')) ? '<div class="menu-sep"></div>' : ''}
    ${!isMe && !owner && can(sid, 'kick') ? `<button class="menu-item danger" data-m="kick">${icon('userX')} ${esc(nameIn(sid, uid))} kicken</button>` : ''}
    ${!isMe && !owner && can(sid, 'ban') ? `<button class="menu-item danger" data-m="ban">${icon('hammer')} ${esc(nameIn(sid, uid))} bannen</button>` : ''}`,
  { side: 'bottom', align: 'end', cls: 'member-menu' });
  p.addEventListener('click', async e => {
    const rid = e.target.closest('[data-role]')?.dataset.role;
    if (rid) {
      const has = memberOf(sid, uid)?.roles?.includes(rid);
      const chk = e.target.closest('[data-role]').querySelector('.check');
      chk.classList.toggle('on', !has);
      updateDoc(doc(db, 'servers', sid, 'members', uid), { roles: has ? arrayRemove(rid) : arrayUnion(rid) }).catch(err => toast(err.message, 'error'));
      return;
    }
    const m = e.target.closest('[data-m]')?.dataset.m; if (!m) return; close();
    if (m === 'profile') openMemberProfile(sid, uid);
    if (m === 'msg') emit('openChat', uid);
    if (m === 'nick') editNickname(sid, uid);
    if (m === 'kick') kickMember(sid, uid);
    if (m === 'ban') banMember(sid, uid);
  });
}

async function editNickname(sid, uid) {
  const cur = memberOf(sid, uid)?.nick || '';
  const v = await promptDialog({ title: uid === me() ? 'Dein Nickname auf diesem Server' : `Nickname von ${profileOf(uid)?.displayName || ''}`, text: 'Leer lassen, um den normalen Namen zu benutzen.', value: cur, placeholder: profileOf(uid)?.displayName || '', max: 32 });
  if (v === null) return;
  updateDoc(doc(db, 'servers', sid, 'members', uid), { nick: v || null }).then(() => toast('Nickname gespeichert', 'success')).catch(err => toast(err.message, 'error'));
}

export async function kickMember(sid, uid) {
  const n = nameIn(sid, uid);
  if (!await confirmDialog({ title: `${n} kicken?`, text: `${n} wird vom Server entfernt, kann aber mit einer neuen Einladung zurückkommen.`, ok: 'Kicken', danger: true })) return;
  try { await deleteDoc(doc(db, 'servers', sid, 'members', uid)); toast(`${n} wurde gekickt.`, 'success'); }
  catch (err) { toast(`Kicken fehlgeschlagen: ${err.message}`, 'error'); }
}

export async function banMember(sid, uid) {
  const n = nameIn(sid, uid);
  const reason = await promptDialog({ title: `${n} bannen?`, text: `${n} wird entfernt und kann nicht mehr beitreten, bis du den Bann aufhebst. Grund (optional):`, placeholder: 'z. B. Spam', ok: 'Bannen', max: 200 });
  if (reason === null) return;
  try {
    const b = writeBatch(db);
    b.set(doc(db, 'servers', sid, 'bans', uid), { uid, by: me(), reason, at: serverTimestamp(), name: profileOf(uid)?.displayName || '', username: profileOf(uid)?.username || '' });
    b.delete(doc(db, 'servers', sid, 'members', uid));
    await b.commit();
    toast(`${n} wurde gebannt.`, 'success');
  } catch (err) { toast(`Bannen fehlgeschlagen: ${err.message}`, 'error'); }
}

export async function leaveServer(sid) {
  const s = state.servers.get(sid);
  if (!s || isOwner(sid)) return;
  if (!await confirmDialog({ title: `„${s.name}“ verlassen?`, text: 'Du kannst nur mit einer neuen Einladung zurückkommen.', ok: 'Server verlassen', danger: true })) return;
  try {
    if (voiceChannel()?.sid === sid) await leaveVoice();
    const b = writeBatch(db);
    b.delete(doc(db, 'servers', sid, 'members', me()));
    b.set(doc(db, 'userServers', me()), { list: arrayRemove(sid) }, { merge: true });
    await b.commit();
    if (state.activeServer === sid) emit('showFriends');
    toast(`Du hast „${s.name}“ verlassen.`, 'info');
  } catch (err) { toast(`Verlassen fehlgeschlagen: ${err.message}`, 'error'); }
}

// ================= Sprachkanal öffnen =================
async function openVoiceChannel(sid, cid) {
  const c = state.channels.get(sid)?.get(cid);
  if (!c) return;
  const vc = voiceChannel();
  if (vc?.cid !== cid) {
    if (!can(sid, 'connect')) return toast('Du darfst diesem Sprachkanal nicht beitreten.', 'warn');
    const ok = await joinVoice(sid, cid);
    if (!ok) return;
  }
  runCleanup();
  state.view = 'server'; state.activeServer = sid; state.activeChannel = cid;
  startActive(sid);
  showVoiceRoom($('#main'));
  emit('nav');
}
export { openVoiceChannel };

// ================= Server erstellen =================
const TEMPLATES = [
  { key: 'gaming', label: 'Gaming', ic: 'gamepad', text: ['allgemein', 'clips-und-highlights', 'memes'], voice: ['Lobby', 'Zocken 1', 'Zocken 2'] },
  { key: 'friends', label: 'Freunde', ic: 'users', text: ['allgemein', 'fotos', 'pläne'], voice: ['Chillen', 'Zocken'] },
  { key: 'study', label: 'Lerngruppe', ic: 'edit', text: ['allgemein', 'hausaufgaben', 'links'], voice: ['Lernraum', 'Pause'] },
  { key: 'custom', label: 'Eigener Server', ic: 'sparkle', text: ['allgemein'], voice: ['Lobby'] },
];

export function openCreateServer() {
  let tpl = TEMPLATES[0], iconVal = '';
  const { el: m, close } = openModal(`
    <div class="cs-step" data-step="1">
      <div class="modal-head center"><h3>Erstelle deinen Server</h3><button class="icon-btn sm" data-close>${icon('x')}</button></div>
      <div class="modal-body"><p class="muted center">Dein Server ist der Ort, an dem du mit deinen Freunden abhängst. Wähle eine Vorlage – du kannst später alles ändern.</p>
        <div class="tpl-list">${TEMPLATES.map(t => `<button class="tpl" data-tpl="${t.key}"><span class="tpl-ic">${icon(t.ic)}</span><b>${t.label}</b><small>${t.text.length} Text · ${t.voice.length} Sprache</small>${icon('chevronDown', 'tpl-arrow')}</button>`).join('')}</div>
        <div class="cs-join"><p>Du hast schon eine Einladung?</p><button class="btn ghost" data-a="join">${icon('compass')} Einem Server beitreten</button></div>
      </div>
    </div>
    <div class="cs-step" data-step="2" hidden>
      <div class="modal-head center"><h3>Gib deinem Server ein Gesicht</h3><button class="icon-btn sm" data-close>${icon('x')}</button></div>
      <div class="modal-body">
        <p class="muted center">Name und Bild kannst du jederzeit ändern. Animierte GIFs gehen auch!</p>
        <div class="cs-icon" id="cs-icon"></div>
        <label class="field"><span>Servername</span><input class="input" id="cs-name" maxlength="50"></label>
      </div>
      <div class="modal-foot"><button class="btn ghost" data-a="back">Zurück</button><button class="btn primary shine" data-a="create">${icon('sparkle')} Erstellen</button></div>
    </div>`, { cls: 'create-server' });
  const name = m.querySelector('#cs-name');
  name.value = `Server von ${state.me.displayName}`.slice(0, 50);
  m.querySelector('#cs-icon').append(mediaField({ kind: 'avatar', value: '', onChange: v => { iconVal = v; } }));
  const step = n => m.querySelectorAll('.cs-step').forEach(s => { s.hidden = s.dataset.step !== String(n); });
  m.addEventListener('click', async e => {
    const t = e.target.closest('[data-tpl]')?.dataset.tpl;
    if (t) { tpl = TEMPLATES.find(x => x.key === t); step(2); setTimeout(() => { name.focus(); name.select(); }, 50); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'join') { close(); openJoinDialog(); }
    if (a === 'back') step(1);
    if (a === 'create') {
      const n = name.value.trim();
      if (!n) { name.focus(); return toast('Gib deinem Server einen Namen.', 'warn'); }
      const btn = e.target.closest('[data-a]'); btn.disabled = true;
      try { const sid = await createServer({ name: n, icon: iconVal || null, tpl }); close(); toast(`„${n}“ ist bereit! 🎉`, 'success'); waitForServer(sid).then(() => openServer(sid)); }
      catch (err) { console.error(err); toast(`Erstellen fehlgeschlagen: ${err.message}`, 'error'); btn.disabled = false; }
    }
  });
  name.addEventListener('keydown', e => { if (e.key === 'Enter') m.querySelector('[data-a="create"]').click(); });
}

export async function createServer({ name, icon: ic, tpl }) {
  const sref = doc(collection(db, 'servers'));
  const sid = sref.id;
  const b = writeBatch(db);
  const ch = () => doc(collection(db, 'servers', sid, 'channels'));
  const catT = ch(), catV = ch();
  const texts = tpl.text.map(() => ch());
  b.set(sref, {
    name, icon: ic, banner: null, description: '', ownerId: me(), createdAt: serverTimestamp(),
    roles: {}, permRoles: {}, everyone: DEFAULT_EVERYONE, systemChannel: texts[0].id,
  });
  b.set(doc(db, 'servers', sid, 'members', me()), { uid: me(), roles: [], joinedAt: serverTimestamp(), nick: null });
  b.set(catT, { name: 'Textkanäle', type: 'category', parent: null, pos: 0 });
  b.set(catV, { name: 'Sprachkanäle', type: 'category', parent: null, pos: 1 });
  tpl.text.forEach((n, i) => b.set(texts[i], { name: n, type: 'text', parent: catT.id, pos: i, topic: i === 0 ? 'Hier wird gequatscht 💬' : '', slowmode: 0, private: false, allowRoles: [] }));
  tpl.voice.forEach((n, i) => b.set(ch(), { name: n, type: 'voice', parent: catV.id, pos: i, userLimit: 0, bitrate: 96, private: false, allowRoles: [] }));
  b.set(doc(db, 'userServers', me()), { list: arrayUnion(sid) }, { merge: true });
  await b.commit();
  return sid;
}

function waitForServer(sid, ms = 8000) {
  if (state.servers.has(sid) && state.channels.has(sid) && state.myMember.has(sid)) return Promise.resolve();
  return new Promise(res => {
    const t = setTimeout(done, ms);
    const off = on('servers', () => { if (state.servers.has(sid) && state.channels.has(sid) && state.myMember.has(sid)) done(); });
    function done() { clearTimeout(t); off(); res(); }
  });
}

// ================= Beitreten =================
export function openJoinDialog(prefill = '') {
  const { el: m, close } = openModal(`
    <div class="modal-head center"><h3>Einem Server beitreten</h3><button class="icon-btn sm" data-close>${icon('x')}</button></div>
    <div class="modal-body">
      <p class="muted center">Gib unten einen Einladungslink oder Code ein.</p>
      <label class="field"><span>Einladungslink</span><input class="input" id="jn" placeholder="https://welias123.github.io/nyx/invite/#hTKzmak" value="${esc(prefill)}"></label>
      <p class="small muted">So sehen Einladungen aus: <code>hTKzmak</code>, <code>…/nyx/invite/#hTKzmak</code></p>
    </div>
    <div class="modal-foot"><button class="btn ghost" data-close>Abbrechen</button><button class="btn primary" data-a="go">Server beitreten</button></div>`, { cls: 'sm' });
  const inp = m.querySelector('#jn');
  setTimeout(() => inp.focus(), 50);
  const go = () => { const c = parseInvite(inp.value); if (!c) return toast('Das ist kein gültiger Einladungslink.', 'warn'); close(); joinByCode(c); };
  m.querySelector('[data-a="go"]').onclick = go;
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
}

// ask = true nur für Links von außen (Website / nyx://). In Nyx selbst (Einladung im Chat,
// eingefügter Link) wird wie bei Discord direkt beigetreten – ohne extra Fenster.
export async function joinByCode(raw, { ask = false, btn = null } = {}) {
  const code = parseInvite(raw);
  if (!code) return toast('Das ist kein gültiger Einladungslink.', 'warn');
  let inv;
  try {
    const s = await getDoc(doc(db, 'invites', code));
    if (!s.exists()) throw new Error('missing');
    inv = s.data();
  } catch { return toast('Diese Einladung ist ungültig oder wurde gelöscht.', 'error', 5000); }
  if (state.servers.has(inv.serverId)) { openServer(inv.serverId); return; }
  const expired = inv.expiresAt && toMs(inv.expiresAt) < Date.now();
  const used = inv.maxUses > 0 && inv.uses >= inv.maxUses;
  if (!ask) {
    if (expired || used) return toast('Diese Einladung ist leider abgelaufen.', 'warn', 5000);
    const label = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = 'Trete bei…'; }
    const ok = await joinWithInvite(code, inv);
    if (btn) { btn.disabled = false; btn.textContent = ok ? 'Öffnen' : label; if (ok) btn.classList.replace('primary', 'ghost'); }
    return;
  }
  const { el: m, close } = openModal(`
    <div class="join-preview">
      ${serverIconHTML({ id: inv.serverId, name: inv.serverName, icon: inv.serverIcon }, 84)}
      <p class="muted">${expired || used ? 'Diese Einladung ist leider abgelaufen' : 'Du wurdest eingeladen auf'}</p>
      <h2>${esc(inv.serverName)}</h2>
      ${expired || used ? '' : `<button class="btn primary shine big" data-a="join">${icon('userPlus')} Beitreten</button>`}
      <button class="btn ghost" data-close>${expired || used ? 'Schließen' : 'Nicht jetzt'}</button>
    </div>`, { cls: 'sm join-modal' });
  m.querySelector('[data-a="join"]')?.addEventListener('click', async e => {
    e.currentTarget.disabled = true;
    await joinWithInvite(code, inv, close);
    close();
  });
}

async function joinWithInvite(code, inv, beforeOpen) {
  try {
    const sid = inv.serverId;
    const b = writeBatch(db);
    b.set(doc(db, 'servers', sid, 'members', me()), { uid: me(), roles: [], joinedAt: serverTimestamp(), nick: null, via: code });
    b.update(doc(db, 'invites', code), { uses: increment(1) });
    b.set(doc(db, 'userServers', me()), { list: arrayUnion(sid) }, { merge: true });
    await b.commit();
    beforeOpen?.();
    await waitForServer(sid);
    const sys = state.servers.get(sid)?.systemChannel;
    if (sys && state.channels.get(sid)?.has(sys)) sendChannelMessage(sid, sys, '', { type: 'join' }).catch(() => {});
    snd.join();
    openServer(sid);
    toast(`Willkommen auf „${inv.serverName}“! 🎉`, 'success');
    return true;
  } catch (err) {
    console.warn(err);
    toast(err.code === 'permission-denied' ? 'Beitreten nicht möglich – die Einladung ist abgelaufen oder du wurdest gebannt.' : `Beitreten fehlgeschlagen: ${err.message}`, 'error', 6000);
    return false;
  }
}

// ================= Einladen =================
const EXPIRY = [[30 * 60e3, '30 Minuten'], [3600e3, '1 Stunde'], [6 * 3600e3, '6 Stunden'], [12 * 3600e3, '12 Stunden'], [86400e3, '1 Tag'], [7 * 86400e3, '7 Tage'], [0, 'Nie']];
const USES = [0, 1, 5, 10, 25, 50, 100];
const randCode = () => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'; const r = crypto.getRandomValues(new Uint8Array(8)); return [...r].map(x => a[x % a.length]).join(''); };

export async function createInvite(sid, { expiresIn = 7 * 86400e3, maxUses = 0 } = {}) {
  const s = state.servers.get(sid);
  const code = randCode();
  const expiresAt = expiresIn ? Timestamp.fromMillis(Date.now() + expiresIn) : null;
  const iconSmall = s.icon && (s.icon.startsWith('https://') || s.icon.length < 120000) ? s.icon : null;
  const b = writeBatch(db);
  b.set(doc(db, 'invites', code), { serverId: sid, serverName: s.name, serverIcon: iconSmall, createdBy: me(), createdAt: serverTimestamp(), expiresAt, maxUses, uses: 0 });
  b.set(doc(db, 'servers', sid, 'invites', code), { code, createdBy: me(), createdAt: serverTimestamp(), expiresAt, maxUses });
  await b.commit();
  localStorage.setItem(`nyx.inv.${sid}`, JSON.stringify({ code, exp: expiresAt ? expiresAt.toMillis() : 0, maxUses }));
  return code;
}

// Gültigen Link wiederverwenden (oder neuen für 7 Tage erstellen)
async function shareCode(sid) {
  const saved = JSON.parse(localStorage.getItem(`nyx.inv.${sid}`) || 'null');
  if (saved && (!saved.exp || saved.exp > Date.now() + 3600e3) && !saved.maxUses) {
    const live = await getDoc(doc(db, 'invites', saved.code)).catch(() => null);
    if (live?.exists()) return saved.code;
  }
  return createInvite(sid);
}

// Schickt die Einladung als ganz normale Chat-Nachricht an einen Freund
export async function sendServerInvite(sid, uid) {
  const s = state.servers.get(sid), f = state.friends.get(uid);
  if (!s || !f) return false;
  try {
    const code = await shareCode(sid);
    await sendMessage(uid, inviteUrl(code));
    toast(`Einladung zu „${s.name}“ an ${f.displayName} geschickt ✓`, 'success', 2600);
    return true;
  } catch (err) { toast(`Einladung senden fehlgeschlagen: ${err.message}`, 'error'); return false; }
}

// Liste "Zum Server einladen" für das Rechtsklick-Menü eines Freundes
export function inviteMenuHTML() {
  const list = state.serverOrder.map(id => state.servers.get(id)).filter(s => s && can(s.id, 'invite'));
  if (!list.length) return '';
  return `<div class="menu-sep"></div><div class="menu-label">${icon('userPlus')} Zum Server einladen</div>`
    + list.map(s => `<button class="menu-item" data-inv-srv="${s.id}">${serverIconHTML(s, 20)} ${esc(s.name)}</button>`).join('');
}

export function openInviteDialog(sid) {
  const s = state.servers.get(sid);
  if (!s) return;
  let exp = 7 * 86400e3, uses = 0, code = null;
  const { el: m } = openModal(`
    <div class="modal-head"><h3>Freunde zu ${esc(s.name)} einladen</h3><button class="icon-btn sm" data-close>${icon('x')}</button></div>
    <div class="modal-body">
      <div class="search-box">${icon('search')}<input class="input" id="iv-q" placeholder="Nach Freunden suchen"></div>
      <div class="iv-friends" id="iv-friends"></div>
      <div class="iv-label">Oder kopiere den Link und schick ihn selbst</div>
      <div class="input-row"><input class="input" id="iv-link" readonly value="Erstelle Link…"><button class="btn primary" data-a="copy">${icon('copy')} Kopieren</button></div>
      <details class="iv-opts"><summary>${icon('settings')} Link-Einstellungen</summary>
        <div class="iv-grid">
          <label class="field"><span>Läuft ab nach</span><select class="input" id="iv-exp">${EXPIRY.map(([v, l]) => `<option value="${v}" ${v === exp ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <label class="field"><span>Max. Nutzungen</span><select class="input" id="iv-uses">${USES.map(v => `<option value="${v}">${v || 'Unbegrenzt'}</option>`).join('')}</select></label>
        </div>
        <button class="btn ghost sm" data-a="new">${icon('link')} Neuen Link erstellen</button>
      </details>
      <p class="small muted" id="iv-info"></p>
    </div>`, { cls: 'invite-modal' });
  const link = m.querySelector('#iv-link');
  const info = m.querySelector('#iv-info');
  const setInfo = () => { info.textContent = `Der Link läuft ${exp ? `in ${EXPIRY.find(x => x[0] === exp)?.[1]} ab` : 'nie ab'}${uses ? ` und kann ${uses}× benutzt werden` : ''}. Wer ihn öffnet, kann Nyx herunterladen und direkt beitreten.`; };
  const ensure = async (fresh = false) => {
    try {
      const saved = JSON.parse(localStorage.getItem(`nyx.inv.${sid}`) || 'null');
      if (!fresh && saved && (!saved.exp || saved.exp > Date.now() + 3600e3) && !saved.maxUses) {
        const live = await getDoc(doc(db, 'invites', saved.code)).catch(() => null);
        if (live?.exists()) { code = saved.code; link.value = inviteUrl(code); return code; }
      }
      link.value = 'Erstelle Link…';
      code = fresh || exp !== 7 * 86400e3 || uses ? await createInvite(sid, { expiresIn: exp, maxUses: uses }) : await shareCode(sid);
      link.value = inviteUrl(code);
      return code;
    } catch (err) { link.value = 'Fehler'; toast(`Einladung erstellen fehlgeschlagen: ${err.message}`, 'error'); return null; }
  };
  setInfo();
  const ready = ensure();
  const renderFriends = () => {
    const q = m.querySelector('#iv-q').value.trim().toLowerCase();
    const members = state.members.get(sid);
    const list = [...state.friends.values()].filter(f => !q || f.displayName?.toLowerCase().includes(q) || f.username?.includes(q));
    m.querySelector('#iv-friends').innerHTML = list.map(f => {
      const inSrv = members?.has(f.uid);
      return `<div class="iv-friend">${avatarHTML(f, 32, { status: true })}<span><b>${esc(f.displayName)}</b><small>@${esc(f.username)}</small></span>
        <button class="btn ${inSrv ? 'ghost' : 'primary'} sm" data-inv="${f.uid}" ${inSrv ? 'disabled' : ''}>${inSrv ? 'Schon dabei' : 'Einladen'}</button></div>`;
    }).join('') || '<p class="muted small pad">Keine Freunde gefunden.</p>';
  };
  renderFriends();
  m.querySelector('#iv-q').addEventListener('input', renderFriends);
  m.querySelector('#iv-exp').addEventListener('change', e => { exp = Number(e.target.value); setInfo(); });
  m.querySelector('#iv-uses').addEventListener('change', e => { uses = Number(e.target.value); setInfo(); });
  m.addEventListener('click', async e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'copy') { await ready; if (code) copyText(inviteUrl(code)); }
    if (a === 'new') { await ensure(true); toast('Neuer Link erstellt', 'success', 1600); }
    const uid = e.target.closest('[data-inv]')?.dataset.inv;
    if (uid) {
      const b = e.target.closest('[data-inv]');
      b.disabled = true; b.textContent = 'Sende…';
      await ready;
      if (!code) { b.disabled = false; b.textContent = 'Einladen'; return; }
      try { await sendMessage(uid, inviteUrl(code)); b.textContent = 'Gesendet ✓'; b.classList.replace('primary', 'ghost'); }
      catch (err) { toast(err.message, 'error'); b.disabled = false; b.textContent = 'Einladen'; }
    }
  });
}

// Einladungs-Karten in Nachrichten mit Server-Name & Bild füllen
const invCache = new Map();
async function hydrateInvites(root) {
  for (const box of root.querySelectorAll('.invite-embed[data-invite]:not(.ready)')) {
    const code = box.dataset.invite;
    box.classList.add('ready');
    if (!invCache.has(code)) invCache.set(code, getDoc(doc(db, 'invites', code)).then(s => (s.exists() ? s.data() : null)).catch(() => null));
    const inv = await invCache.get(code);
    const txt = box.querySelector('.ie-txt');
    const btn = box.querySelector('[data-join-invite]');
    if (!inv) { txt.innerHTML = '<small>Einladung</small><b>Ungültige Einladung</b>'; btn.remove(); box.classList.add('bad'); continue; }
    box.querySelector('.ie-icon').innerHTML = serverIconHTML({ id: inv.serverId, name: inv.serverName, icon: inv.serverIcon }, 48);
    const expired = (inv.expiresAt && toMs(inv.expiresAt) < Date.now()) || (inv.maxUses > 0 && inv.uses >= inv.maxUses);
    const joined = state.servers.has(inv.serverId);
    txt.innerHTML = `<small>${expired ? 'Einladung abgelaufen' : 'Du wurdest eingeladen auf'}</small><b>${esc(inv.serverName)}</b>`;
    if (expired) btn.remove();
    else if (joined) { btn.textContent = 'Öffnen'; btn.classList.replace('primary', 'ghost'); }
  }
}

function onGlobalClick(e) {
  const btn = e.target.closest('[data-join-invite]');
  if (btn) { e.preventDefault(); if (!btn.disabled) joinByCode(btn.dataset.joinInvite, { btn }); }
}

// Wird von main.js aufgerufen
export function mountServerUI() { bindRail(); bindServerSidebar(); renderRail(); }
