// Gruppen-Chats & Gruppenanrufe (3–10 Leute, ohne eigenen Server)
// Gruppenanrufe nutzen dieselbe Technik wie die Sprachkanäle auf Servern (voice.js) mit dem Kanal "g_<gid>".
import {
  db, rtdb, ref, onValue, doc, collection, query, where, orderBy, limitToLast, onSnapshot, serverTimestamp, writeBatch, updateDoc, deleteDoc,
} from './firebase.js';
import { state, emit, on, runCleanup, setCleanup } from './state.js';
import { setChannelTyping, watchChannelTyping } from './presence.js';
import { renderMessages, messageAction, openEmojiPicker, openPins } from './chat.js';
import { profileOf, ensureProfile } from './servers.js';
import { joinVoice, leaveVoice, voiceChannel, attachGroupStage } from './voice.js';
import { currentPeer, inCall, moveCallToGroup } from './call.js';
import { openProfile } from './profile.js';
import { settings } from './settings-store.js';
import * as snd from './sounds.js';
import { $, el, esc, icon, toast, avatarHTML, toMs, openModal, confirmDialog, promptDialog } from './ui.js';
import { desktop } from './desktop.js';
import { attachVoiceRecorder } from './voicemsg.js';
import { attachFiles } from './files.js';

export const MAX_GROUP = 10;
const me = () => state.user?.uid;
state.groups = state.groups || new Map();
state.activeGroup = null;
const voiceParts = new Map(); // gid -> Map(uid -> Eintrag) – wer ist gerade im Gruppenanruf
const voiceSubs = new Map();
const rings = new Map();      // gid -> { box, timer, d } – klingelnder Gruppenanruf
const seenRing = new Map();
let groupsUnsub = null;
let readMap = {};
const READ_KEY = () => `nyx.gread.${me()}`;

// ================= Namen & Bilder =================
const person = uid => (uid === me() ? state.me : state.friends.get(uid) || profileOf(uid)) || null;
const pname = uid => person(uid)?.displayName || '…';
export function groupName(g) {
  if (!g) return 'Gruppe';
  if (g.name) return g.name;
  const others = (g.members || []).filter(u => u !== me());
  if (!others.length) return 'Nur du';
  const names = others.slice(0, 3).map(pname);
  return names.join(', ') + (others.length > 3 ? ` +${others.length - 3}` : '');
}
export function groupAvatarHTML(g, size = 34) {
  const others = (g?.members || []).filter(u => u !== me()).slice(0, 2);
  const a = person(others[0]) || { uid: others[0], displayName: '?' };
  const b = person(others[1]) || (others[1] ? { uid: others[1], displayName: '?' } : null);
  return `<span class="g-av" style="--s:${size}px">${avatarHTML(a, Math.round(size * .72))}${b ? avatarHTML(b, Math.round(size * .72)) : ''}<i class="g-badge">${icon('users')}</i></span>`;
}

// ================= Gruppen laden =================
export function startGroups() {
  try { readMap = JSON.parse(localStorage.getItem(READ_KEY())) || {}; } catch { readMap = {}; }
  let first = true;
  groupsUnsub = onSnapshot(query(collection(db, 'groups'), where('members', 'array-contains', me())), snap => {
    snap.docChanges().forEach(ch => {
      const gid = ch.doc.id;
      if (ch.type === 'removed') { state.groups.delete(gid); unwatchVoice(gid); stopRing(gid); return; }
      const d = ch.doc.data({ serverTimestamps: 'estimate' });
      const prev = state.groups.get(gid);
      state.groups.set(gid, d);
      (d.members || []).forEach(u => { if (u !== me() && !person(u)) ensureProfile(u); });
      watchVoice(gid);
      if (!first && d.lastFrom && d.lastFrom !== me() && toMs(d.lastMessageAt) > toMs(prev?.lastMessageAt)) incoming(gid, d);
      checkRing(gid, d, first);
    });
    first = false;
    emit('groups');
  }, err => console.warn('groups', err));
}
export function stopGroups() {
  groupsUnsub?.(); groupsUnsub = null;
  [...voiceSubs.keys()].forEach(unwatchVoice);
  [...rings.keys()].forEach(stopRing);
  state.groups.clear();
}

function watchVoice(gid) {
  if (!rtdb || voiceSubs.has(gid)) return;
  voiceSubs.set(gid, onValue(ref(rtdb, `voice/g_${gid}`), s => {
    const map = new Map(Object.entries(s.val() || {}).filter(([, e]) => e?.sid === gid));
    const before = voiceParts.get(gid);
    voiceParts.set(gid, map);
    map.forEach((e, u) => { if (u !== me() && !person(u)) ensureProfile(u); });
    // Klingeln erst beenden, wenn der Anruf wirklich vorbei ist (nicht, solange die anderen noch dazukommen)
    if (!map.size && before?.size) stopRing(gid);
    emit('groups');
  }, () => {}));
}
function unwatchVoice(gid) { voiceSubs.get(gid)?.(); voiceSubs.delete(gid); voiceParts.delete(gid); }
export const groupCallParts = gid => voiceParts.get(gid) || new Map();
export const inGroupCall = gid => voiceChannel()?.cid === `g_${gid}`;

// ================= Ungelesen & Benachrichtigungen =================
export function isGroupUnread(gid) {
  const g = state.groups.get(gid);
  if (!g?.lastFrom || g.lastFrom === me()) return false;
  return toMs(g.lastMessageAt) > (readMap[gid] || 0);
}
function markRead(gid) {
  const g = state.groups.get(gid);
  readMap[gid] = Math.max(Date.now(), toMs(g?.lastMessageAt) + 1);
  localStorage.setItem(READ_KEY(), JSON.stringify(readMap));
  emit('groups');
}
function incoming(gid, d) {
  const viewing = state.view === 'group' && state.activeGroup === gid && document.hasFocus() && !document.hidden;
  if (viewing) { markRead(gid); return; }
  if (state.myPresence === 'dnd') return;
  snd.message();
  if (settings.desktopNotifs && (document.hidden || !document.hasFocus()) && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(groupName(d), { body: `${pname(d.lastFrom)}: ${d.lastText || ''}`, icon: 'assets/icon.png', silent: true });
    n.onclick = () => { desktop?.win.show(); window.focus(); openGroup(gid); };
  }
  desktop?.win.flash(true);
}

// ================= Klingeln bei Gruppenanrufen =================
async function checkRing(gid, d, first) {
  const r = d.ring;
  const at = toMs(r?.at);
  if (!r || !at) return;
  if (first) { seenRing.set(gid, at); if (Date.now() - at > 40000) return; }
  else if (at <= (seenRing.get(gid) || 0)) return;
  seenRing.set(gid, at);
  if (r.by === me() || !(r.uids || []).includes(me()) || inGroupCall(gid)) return;
  if (Date.now() - at > 40000) return;
  if (first) { // Nyx wurde gerade erst geöffnet: nur klingeln, wenn wirklich noch jemand im Anruf ist
    for (let i = 0; i < 40 && !voiceParts.has(gid); i++) await new Promise(r => setTimeout(r, 100));
    if (!groupCallParts(gid).size || inGroupCall(gid)) return;
  }
  startRing(gid, d);
}
async function startRing(gid, d) {
  stopRing(gid);
  // Namen der anderen erst laden (auch von Leuten, die keine Freunde sind) – höchstens 1,5 s warten
  await Promise.race([Promise.all((d.members || []).filter(u => u !== me() && !person(u)).map(u => ensureProfile(u))), new Promise(r => setTimeout(r, 1500))]);
  if (rings.has(gid) || inGroupCall(gid)) return;
  const caller = person(d.ring.by) || { uid: d.ring.by, displayName: d.ring.name || 'Jemand' };
  const box = el(`<div class="incoming-call group">
    <div class="ic-card">
      <button class="ic-close" data-i="dismiss" title="Schließen – oben im Gruppen-Chat kannst du noch beitreten">${icon('x')}</button>
      <div class="ic-av">${groupAvatarHTML(d, 96)}<span class="call-ring r1"></span><span class="call-ring r2"></span><span class="call-ring r3"></span></div>
      <h3>${esc(groupName(d))}</h3>
      <p class="muted"><b>${esc(caller.displayName)}</b> holt dich in den Gruppenanruf…</p>
      <div class="ic-btns">
        <button class="call-btn decline" data-i="decline" title="Ablehnen">${icon('phone')}</button>
        <button class="call-btn accept" data-i="accept" title="Beitreten">${icon('phone')}</button>
      </div>
    </div></div>`);
  document.body.appendChild(box);
  requestAnimationFrame(() => box.classList.add('show'));
  const ring = { box, d, timer: setTimeout(() => stopRing(gid), 35000) };
  rings.set(gid, ring);
  if (state.myPresence !== 'dnd') snd.startRingtone();
  desktop?.win.flash(true);
  if (settings.desktopNotifs && (document.hidden || !document.hasFocus()) && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(`${groupName(d)}: Gruppenanruf`, { body: `${caller.displayName} holt dich dazu`, icon: 'assets/icon.png', silent: true });
    n.onclick = () => { desktop?.win.show(); window.focus(); };
  }
  box.addEventListener('click', e => {
    const a = e.target.closest('[data-i]')?.dataset.i;
    if (a === 'accept') { stopRing(gid); joinGroupCall(gid, { ring: false }); }
    if (a === 'decline' || a === 'dismiss' || e.target === box) { stopRing(gid); emit('groups'); }
  });
  emit('groups');
}
function stopRing(gid) {
  const r = rings.get(gid);
  if (!r) return;
  rings.delete(gid);
  clearTimeout(r.timer);
  r.box.classList.remove('show');
  setTimeout(() => r.box.remove(), 300);
  if (!rings.size) snd.stopRingtone();
}
export const groupRinging = gid => rings.has(gid);

// ================= Gruppenanruf =================
export async function joinGroupCall(gid, { ring = true } = {}) {
  const already = groupCallParts(gid).size > 0;
  stopRing(gid);
  const ok = await joinVoice(gid, `g_${gid}`, { group: { gid, title: () => groupName(state.groups.get(gid)) } });
  if (!ok) return false;
  const g = state.groups.get(gid);
  if (ring && !already && g) {
    // Alle anderen anklingeln + Hinweis im Chat
    const b = writeBatch(db);
    b.update(doc(db, 'groups', gid), { ring: { by: me(), name: state.me?.displayName || '', at: serverTimestamp(), uids: g.members.filter(u => u !== me()) } });
    b.set(doc(collection(db, 'groups', gid, 'messages')), { from: me(), text: '', type: 'gcall', createdAt: serverTimestamp() });
    b.commit().catch(e => console.warn('ring', e));
  }
  if (state.view !== 'group' || state.activeGroup !== gid) openGroup(gid);
  else emit('voice');
  return true;
}

// ================= Freunde auswählen =================
function pickFriends({ title, exclude = [], max, ok = 'Hinzufügen', hint = '' }) {
  return new Promise(resolve => {
    let result = null;
    const friends = [...state.friends.values()].filter(f => !exclude.includes(f.uid)).sort((a, b) => (a.displayName || '').localeCompare(b.displayName || ''));
    const chosen = new Set();
    const { el: m, close } = openModal(`
      <div class="modal-head"><h3>${esc(title)}</h3><p class="muted small">${hint || `Du kannst noch <b>${max}</b> ${max === 1 ? 'Person' : 'Personen'} hinzufügen.`}</p></div>
      <div class="modal-body">
        <input class="input" placeholder="Freunde suchen…" data-q>
        <div class="pick-chips" data-chips></div>
        <div class="pick-list" data-list></div>
      </div>
      <div class="modal-foot"><button class="btn ghost" data-close>Abbrechen</button><button class="btn primary shine" data-ok disabled>${esc(ok)}</button></div>`,
      { cls: 'sm pick-modal', onClose: () => resolve(result) });
    const list = m.querySelector('[data-list]'), chips = m.querySelector('[data-chips]'), qi = m.querySelector('[data-q]'), okb = m.querySelector('[data-ok]');
    const draw = () => {
      const q = qi.value.trim().toLowerCase();
      const shown = friends.filter(f => !q || (f.displayName || '').toLowerCase().includes(q) || (f.username || '').includes(q));
      list.innerHTML = shown.length ? shown.map(f => `<label class="pick-row ${chosen.has(f.uid) ? 'on' : ''} ${!chosen.has(f.uid) && chosen.size >= max ? 'full' : ''}">
          ${avatarHTML(f, 34, { status: true })}<span class="pr-txt"><b>${esc(f.displayName)}</b><small>@${esc(f.username || '')}</small></span>
          <input type="checkbox" data-uid="${f.uid}" ${chosen.has(f.uid) ? 'checked' : ''} ${!chosen.has(f.uid) && chosen.size >= max ? 'disabled' : ''}><i class="pr-check">${icon('check')}</i></label>`).join('')
        : `<div class="pick-empty muted">${friends.length ? 'Niemand gefunden.' : 'Alle deine Freunde sind schon drin.'}</div>`;
      chips.innerHTML = [...chosen].map(u => `<span class="pick-chip">${esc(pname(u))}<button type="button" data-un="${u}">${icon('x')}</button></span>`).join('');
      okb.disabled = !chosen.size;
      okb.textContent = chosen.size ? `${ok} (${chosen.size})` : ok;
    };
    draw();
    qi.addEventListener('input', draw);
    m.addEventListener('change', e => { const u = e.target.dataset.uid; if (!u) return; e.target.checked ? chosen.add(u) : chosen.delete(u); draw(); });
    m.addEventListener('click', e => { const u = e.target.closest('[data-un]')?.dataset.un; if (u) { chosen.delete(u); draw(); } });
    okb.onclick = () => { result = [...chosen]; close(); };
    setTimeout(() => qi.focus(), 60);
  });
}

// "+" in einer Direktnachricht: neue Gruppe mit diesem Freund + ausgewählten Leuten.
// Läuft gerade ein Anruf mit ihm, wandert der Anruf direkt in die Gruppe – niemand muss neu anrufen.
export async function addPeopleFromDM(fid) {
  const inCallWith = inCall() && currentPeer() === fid;
  const picked = await pickFriends({
    title: 'Freunde hinzufügen', exclude: [fid], max: MAX_GROUP - 2, ok: inCallWith ? 'Zum Anruf hinzufügen' : 'Gruppe erstellen',
    hint: inCallWith ? `Die Leute werden direkt in euren Anruf geholt – du und ${esc(pname(fid))} müsst nicht neu anrufen.` : `Es wird eine Gruppe mit dir, <b>${esc(pname(fid))}</b> und den Ausgewählten erstellt.`,
  });
  if (!picked?.length) return;
  const members = [me(), fid, ...picked];
  const gref = doc(collection(db, 'groups'));
  const gid = gref.id;
  const names = Object.fromEntries(members.map(u => [u, pname(u)]));
  const b = writeBatch(db);
  b.set(gref, {
    members, owner: me(), name: null, createdAt: serverTimestamp(),
    lastMessageAt: serverTimestamp(), lastFrom: me(), lastText: 'hat die Gruppe erstellt',
    ...(inCallWith ? { ring: { by: me(), name: state.me?.displayName || '', at: serverTimestamp(), uids: picked } } : {}),
  });
  b.set(doc(collection(db, 'groups', gid, 'messages')), { from: me(), text: '', type: 'gcreate', uids: [fid, ...picked], names, createdAt: serverTimestamp() });
  try { await b.commit(); }
  catch (e) { toast(`Gruppe erstellen fehlgeschlagen: ${e.message}`, 'error'); return; }
  if (inCallWith && inCall() && currentPeer() === fid) {
    await moveCallToGroup(gid);
    await joinGroupCall(gid, { ring: false });
    toast(`${picked.length === 1 ? pname(picked[0]) + ' wird' : picked.length + ' Leute werden'} in den Anruf geholt 📞`, 'success');
  } else {
    openGroup(gid);
    toast('Gruppe erstellt 🎉', 'success');
  }
}

// "+" in einer Gruppe: Leute dazuholen (im Anruf werden sie direkt angeklingelt)
export async function addPeopleToGroup(gid) {
  const g = state.groups.get(gid);
  if (!g) return;
  const free = MAX_GROUP - g.members.length;
  if (free <= 0) return toast(`Eine Gruppe kann höchstens ${MAX_GROUP} Leute haben.`, 'warn');
  const callOn = inGroupCall(gid);
  const picked = await pickFriends({ title: `Zu „${groupName(g)}“ hinzufügen`, exclude: g.members, max: free, ok: callOn ? 'Zum Anruf holen' : 'Hinzufügen',
    hint: callOn ? 'Die Leute werden direkt in den laufenden Anruf geholt.' : '' });
  if (!picked?.length) return;
  const cur = state.groups.get(gid);
  const b = writeBatch(db);
  b.update(doc(db, 'groups', gid), {
    members: [...cur.members, ...picked.filter(u => !cur.members.includes(u))],
    ...(callOn ? { ring: { by: me(), name: state.me?.displayName || '', at: serverTimestamp(), uids: picked } } : {}),
  });
  b.set(doc(collection(db, 'groups', gid, 'messages')), { from: me(), text: '', type: 'gadd', uids: picked, names: Object.fromEntries(picked.map(u => [u, pname(u)])), createdAt: serverTimestamp() });
  try { await b.commit(); toast(callOn ? 'Wird in den Anruf geholt 📞' : 'Hinzugefügt ✅', 'success'); }
  catch (e) { toast(`Hinzufügen fehlgeschlagen: ${e.message}`, 'error'); }
}

export async function leaveGroup(gid) {
  const g = state.groups.get(gid);
  if (!g) return;
  if (!await confirmDialog({ title: `„${groupName(g)}“ verlassen?`, text: 'Du bekommst keine Nachrichten mehr aus dieser Gruppe. Jemand kann dich später wieder hinzufügen.', ok: 'Verlassen', danger: true })) return;
  if (inGroupCall(gid)) await leaveVoice();
  const rest = g.members.filter(u => u !== me());
  try {
    if (!rest.length) await deleteDoc(doc(db, 'groups', gid));
    else {
      const b = writeBatch(db);
      b.set(doc(collection(db, 'groups', gid, 'messages')), { from: me(), text: '', type: 'gleave', createdAt: serverTimestamp() });
      b.update(doc(db, 'groups', gid), { members: rest, owner: g.owner === me() ? rest[0] : g.owner });
      await b.commit();
    }
    if (state.activeGroup === gid) emit('showFriends');
    toast('Gruppe verlassen', 'info');
  } catch (e) { toast(`Verlassen fehlgeschlagen: ${e.message}`, 'error'); }
}

async function renameGroup(gid) {
  const g = state.groups.get(gid);
  const v = await promptDialog({ title: 'Gruppe umbenennen', value: g?.name || '', placeholder: groupName(g), ok: 'Speichern', max: 50 });
  if (v === null || v === undefined) return;
  const name = v.trim() || null;
  if (name === (g?.name || null)) return;
  const b = writeBatch(db);
  b.update(doc(db, 'groups', gid), { name });
  if (name) b.set(doc(collection(db, 'groups', gid, 'messages')), { from: me(), text: name, type: 'gname', createdAt: serverTimestamp() });
  b.commit().catch(e => toast(e.message, 'error'));
}

// ================= Gruppen-Ansicht =================
function waitForGroup(gid, ms = 6000) {
  if (state.groups.has(gid)) return Promise.resolve(true);
  return new Promise(res => {
    const off = on('groups', () => { if (state.groups.has(gid)) { off(); clearTimeout(t); res(true); } });
    const t = setTimeout(() => { off(); res(false); }, ms);
  });
}

export async function openGroup(gid) {
  if (!state.groups.has(gid)) {
    $('#main').innerHTML = '<div class="empty-state"><div class="loader-ring"></div></div>';
    if (!await waitForGroup(gid)) { toast('Gruppe nicht gefunden.', 'warn'); emit('showFriends'); return; }
  }
  runCleanup();
  state.view = 'group';
  state.activeGroup = gid;
  state.activeChat = null;
  let msgs = [];
  const main = $('#main');
  const showSide = localStorage.getItem('nyx.showGroupMembers') !== '0';
  main.innerHTML = `
    <div class="chat-wrap group-chat ${showSide ? 'with-profile' : ''}">
      <div class="chat-col">
        <header class="main-head chat-head">
          <button class="icon-btn mobile-only" data-act="menu">${icon('menu')}</button>
          <div class="ch-who g-who" data-act="rename" title="Gruppe umbenennen"></div>
          <div class="mh-spacer"></div>
          <button class="icon-btn" data-act="gcall" title="Gruppenanruf starten">${icon('phone')}</button>
          <button class="icon-btn" data-act="pins" title="Angepinnte Nachrichten">${icon('pin')}</button>
          <button class="icon-btn" data-act="add" title="Freunde hinzufügen">${icon('userPlus')}</button>
          <button class="icon-btn ${showSide ? 'active' : ''}" data-act="toggle-side" title="Mitglieder">${icon('users')}</button>
        </header>
        <div class="gcall-slot" id="gcall-slot"></div>
        <div class="messages" id="messages">
          <div class="msg-intro g-intro"></div>
          <div id="msg-list"></div>
        </div>
        <div class="typing-line" id="typing-line"></div>
        <form class="composer" id="composer">
          <button type="button" class="icon-btn" data-act="emoji" title="Emoji">${icon('smile')}</button>
          <textarea id="msg-input" rows="1" maxlength="2000"></textarea>
          <button type="submit" class="send-btn" title="Senden">${icon('send')}</button>
        </form>
      </div>
      <aside class="profile-side g-side" id="g-side"></aside>
    </div>`;
  const msgBox = main.querySelector('#messages'), list = main.querySelector('#msg-list'), input = main.querySelector('#msg-input');
  const form = main.querySelector('#composer'), side = main.querySelector('#g-side'), slot = main.querySelector('#gcall-slot');
  const colRef = collection(db, 'groups', gid, 'messages');
  const G = () => state.groups.get(gid);

  const opts = {
    authorOf: uid => person(uid) || { uid, displayName: '…' },
    nameOf: a => a.displayName,
    mentions: name => {
      const uid = (G()?.members || []).find(u => person(u)?.username === name);
      return uid ? { uid, label: pname(uid), me: uid === me() } : null;
    },
    isMentioned: text => !!state.me?.username && text.includes('@' + state.me.username),
    canPin: () => true,
  };

  const renderHead = () => {
    const g = G();
    if (!g) return;
    main.querySelector('.g-who').innerHTML = `${groupAvatarHTML(g, 30)}<b>${esc(groupName(g))}</b><span class="ch-status">${g.members.length} Mitglieder</span>`;
    main.querySelector('.g-intro').innerHTML = `${groupAvatarHTML(g, 80)}<h2>${esc(groupName(g))}</h2><p>Willkommen in der Gruppe! Hier schreibt ihr zu ${g.members.length}. Mit ${icon('phone')} startest du einen Gruppenanruf, mit ${icon('userPlus')} holst du weitere Freunde dazu.</p>`;
    input.placeholder = `Nachricht an ${groupName(g)}`;
    const callOn = groupCallParts(gid);
    side.innerHTML = `<div class="g-members"><div class="ml-group">Mitglieder — ${g.members.length}</div>${g.members.map(u => {
      const p = person(u) || { uid: u, displayName: '…' };
      const inc = callOn.has(u);
      return `<button class="ml-item" data-member="${u}">${avatarHTML(p, 34, { status: true })}<span class="ml-txt"><span class="ml-name">${esc(p.displayName)}${g.owner === u ? `<i class="crown" title="Gruppen-Ersteller">${icon('crown')}</i>` : ''}</span>${inc ? `<span class="ml-sub playing">${icon('speaker')} im Anruf</span>` : p.customStatus ? `<span class="ml-sub">${esc(p.customStatus)}</span>` : ''}</span></button>`;
    }).join('')}
      <div class="g-side-btns">
        <button class="btn ghost sm" data-act="add">${icon('userPlus')} Freunde hinzufügen</button>
        <button class="btn ghost sm" data-act="rename">${icon('edit')} Umbenennen</button>
        <button class="btn danger sm" data-act="leave">${icon('logout')} Gruppe verlassen</button>
      </div></div>`;
  };

  // Anruf-Bereich: eigene Bühne, "läuft gerade – beitreten" oder nichts
  const renderCall = () => {
    if (attachGroupStage(slot, gid)) { slot.classList.add('on'); return; }
    slot.classList.remove('on');
    const parts = groupCallParts(gid);
    if (!parts.size) { slot.innerHTML = ''; return; }
    const ringing = groupRinging(gid);
    slot.innerHTML = `<div class="ring-banner gcall ${ringing ? '' : 'rejoin'}">
      <div class="rb-av gc-avs">${[...parts.keys()].slice(0, 4).map(u => avatarHTML(person(u) || { uid: u, displayName: parts.get(u)?.name || '?' }, 34)).join('')}</div>
      <div class="rb-txt"><b>${ringing ? 'Du wirst in den Gruppenanruf geholt…' : 'Gruppenanruf läuft'}</b><span>${[...parts.keys()].map(u => esc(person(u)?.displayName || parts.get(u)?.name || '…')).join(', ')}</span></div>
      <button class="btn primary sm shine" data-act="join-call">${icon('phone')} Beitreten</button>
    </div>`;
  };

  const renderMsgs = () => {
    const nearBottom = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight < 160;
    const firstLoad = !list.childElementCount;
    list.innerHTML = renderMessages(msgs, opts);
    emit('msgs-rendered', list);
    if (firstLoad || nearBottom || msgs.at(-1)?.from === me()) msgBox.scrollTop = msgBox.scrollHeight;
  };

  const msgUnsub = onSnapshot(query(colRef, orderBy('createdAt'), limitToLast(200)), snap => {
    msgs = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
    msgs.forEach(m => { if (m.from && !person(m.from)) ensureProfile(m.from); });
    renderMsgs();
    if (document.hasFocus()) markRead(gid);
  }, err => toast(`Nachrichten laden fehlgeschlagen: ${err.message}`, 'error'));

  // "schreibt…"
  const typingLine = main.querySelector('#typing-line');
  let typing = {};
  const typingUnsub = watchChannelTyping(`g_${gid}`, v => { typing = v; renderTyping(); });
  const renderTyping = () => {
    const who = Object.entries(typing).filter(([u, t]) => u !== me() && Date.now() - t < 7000).map(([u]) => pname(u));
    typingLine.innerHTML = who.length ? `<span class="typing-dots"><i></i><i></i><i></i></span><b>${esc(who.slice(0, 3).join(', '))}</b> ${who.length === 1 ? 'schreibt' : 'schreiben'}…` : '';
  };
  const typingIv = setInterval(renderTyping, 2000);

  let lastTyping = 0;
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 220) + 'px'; };
  input.addEventListener('input', () => {
    autosize();
    if (input.value.trim() && Date.now() - lastTyping > 3000) { lastTyping = Date.now(); setChannelTyping(`g_${gid}`, true); }
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    if (e.key === 'Escape' && form._reply) { form.querySelector('.reply-bar')?.remove(); form._reply = null; }
  });
  const post = (t, x) => {
    const b = writeBatch(db);
    b.set(doc(colRef), { from: me(), text: t, createdAt: serverTimestamp(), ...x });
    b.update(doc(db, 'groups', gid), { lastMessageAt: serverTimestamp(), lastFrom: me(), lastText: t.slice(0, 100) });
    return b.commit();
  };
  attachVoiceRecorder(form, post);
  attachFiles(form, { at: `groups/${gid}/messages`, send: post });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const replyTo = form._reply;
    input.value = ''; autosize();
    form.querySelector('.reply-bar')?.remove(); form._reply = null;
    lastTyping = 0; setChannelTyping(`g_${gid}`, false);
    const b = writeBatch(db);
    b.set(doc(colRef), { from: me(), text, createdAt: serverTimestamp(), ...(replyTo ? { replyTo } : {}) });
    b.update(doc(db, 'groups', gid), { lastMessageAt: serverTimestamp(), lastFrom: me(), lastText: text.slice(0, 100) });
    try { await b.commit(); } catch (err) { toast(`Senden fehlgeschlagen: ${err.message}`, 'error'); input.value = text; }
  });

  main.querySelector('.chat-wrap').addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'menu') document.querySelector('.app-shell').classList.toggle('show-sidebar');
    if (act === 'gcall') { if (inGroupCall(gid)) toast('Du bist schon im Gruppenanruf.', 'info'); else joinGroupCall(gid); return; }
    if (act === 'join-call') { joinGroupCall(gid, { ring: false }); return; }
    if (act === 'add') { addPeopleToGroup(gid); return; }
    if (act === 'rename') { renameGroup(gid); return; }
    if (act === 'leave') { leaveGroup(gid); return; }
    if (act === 'pins') { openPins(e.target.closest('[data-act]'), colRef, opts); return; }
    if (act === 'toggle-side') {
      const w = main.querySelector('.chat-wrap');
      const onp = !w.classList.contains('with-profile');
      w.classList.toggle('with-profile', onp);
      e.target.closest('[data-act]').classList.toggle('active', onp);
      localStorage.setItem('nyx.showGroupMembers', onp ? '1' : '0');
      return;
    }
    if (act === 'emoji') { openEmojiPicker(e.target.closest('[data-act]'), input); return; }
    if (await messageAction(e, { msgs, msgRef: id => doc(colRef, id), form, input, nameOf: uid => pname(uid) })) return;
    const mem = e.target.closest('[data-member]')?.dataset.member;
    if (mem) { openProfile(mem, {}); return; }
    const av = e.target.closest('[data-uid-av]'); if (av) openProfile(av.dataset.uidAv, {});
  });

  const onFocus = () => { if (state.activeGroup === gid) markRead(gid); };
  addEventListener('focus', onFocus);
  let stick = true;
  msgBox.addEventListener('scroll', () => { stick = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight < 60; }, { passive: true });
  const ro = new ResizeObserver(() => { if (stick) msgBox.scrollTop = msgBox.scrollHeight; });
  ro.observe(msgBox);

  const offs = [
    on('groups', () => { if (!G()) { emit('showFriends'); return; } renderHead(); renderCall(); }),
    on('profiles', () => { renderHead(); renderMsgs(); }), on('friends', renderHead), on('presence', renderHead),
    on('voice', () => { renderCall(); renderHead(); }),
  ];
  setCleanup(() => {
    msgUnsub(); typingUnsub(); clearInterval(typingIv); ro.disconnect();
    removeEventListener('focus', onFocus);
    offs.forEach(o => o());
    setChannelTyping(`g_${gid}`, false);
    if (slot.firstElementChild?.classList.contains('voice-room')) slot.firstElementChild.remove();
    if (state.activeGroup === gid) state.activeGroup = null;
  });

  renderHead(); renderCall();
  markRead(gid);
  emit('nav');
  setTimeout(() => input.focus(), 30);
}
