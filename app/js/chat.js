// Direktnachrichten
import { db, doc, collection, query, where, orderBy, limitToLast, onSnapshot, serverTimestamp, writeBatch, deleteDoc, updateDoc, getDocs, arrayUnion, arrayRemove } from './firebase.js';
import { state, emit, on, pairId, runCleanup, setCleanup } from './state.js';
import { setTyping, watchTyping } from './presence.js';
import { profileCardHTML, bindProfileCard, openProfile } from './profile.js';
import { settings } from './settings-store.js';
import * as snd from './sounds.js';
import { $, el, esc, icon, toast, avatarHTML, presenceOf, PRESENCE, toDate, toMs, fmtTime, fmtDay, fmtStamp, sameDay, fmtDuration, popover, confirmDialog, openModal } from './ui.js';
import { desktop } from './desktop.js';
import { INVITE_LINK_RE } from './links.js';
import { attachVoiceRecorder, voiceHTML } from './voicemsg.js';
import { listenCardHTML } from './music.js';
import { attachFiles, filesHTML, dropFiles } from './files.js';

let chatsUnsub = null;
const READ_KEY = () => `nyx.read.${state.user.uid}`;
let readMap = {};

// ---------- Ungelesen ----------
function loadRead() { try { readMap = JSON.parse(localStorage.getItem(READ_KEY())) || {}; } catch { readMap = {}; } }
function markRead(pair) {
  const c = state.chats.get(pair);
  const ts = Math.max(Date.now(), toMs(c?.lastMessageAt) + 1);
  if ((readMap[pair] || 0) >= ts - 1000 && !isUnread(pair)) return;
  readMap[pair] = ts;
  localStorage.setItem(READ_KEY(), JSON.stringify(readMap));
  emit('chats');
}
export function isUnread(pair) {
  const c = state.chats.get(pair);
  if (!c || !c.lastFrom || c.lastFrom === state.user.uid) return false;
  return toMs(c.lastMessageAt) > (readMap[pair] || 0);
}
export function isTypingIn(pair, uid) {
  const t = state.typing.get(pair)?.[uid];
  return !!t && Date.now() - t < 7000;
}

export function startChatsListener() {
  loadRead();
  const me = state.user.uid;
  let first = true;
  chatsUnsub = onSnapshot(query(collection(db, 'chats'), where('members', 'array-contains', me)), snap => {
    snap.docChanges().forEach(ch => {
      const d = ch.doc.data({ serverTimestamps: 'estimate' });
      const prev = state.chats.get(ch.doc.id);
      state.chats.set(ch.doc.id, d);
      const isNew = !prev || toMs(d.lastMessageAt) > toMs(prev.lastMessageAt);
      if (!first && ch.type !== 'removed' && d.lastFrom && d.lastFrom !== me && isNew) incoming(ch.doc.id, d);
    });
    first = false;
    emit('chats');
  }, err => console.warn('chats', err));
}
export function stopChatsListener() { chatsUnsub?.(); chatsUnsub = null; }

function incoming(pair, d) {
  const from = state.friends.get(d.lastFrom);
  const viewing = currentPair === pair && document.hasFocus() && !document.hidden;
  if (viewing) { markRead(pair); return; }
  if (state.myPresence !== 'dnd') snd.message();
  if (settings.desktopNotifs && state.myPresence !== 'dnd' && (document.hidden || !document.hasFocus()) && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification(from?.displayName || 'Neue Nachricht', { body: d.lastText || '', icon: 'assets/icon.png', silent: true });
    n.onclick = () => { desktop?.win.show(); window.focus(); emit('openChat', d.lastFrom); };
  }
  desktop?.win.flash(true);
}

// ---------- Chat-Ansicht ----------
let currentPair = null;
let messages = [];

export function openChat(fid) {
  const f = state.friends.get(fid);
  if (!f) return toast('Ihr seid (noch) keine Freunde.', 'warn');
  runCleanup();
  const me = state.user.uid;
  const pair = pairId(me, fid);
  currentPair = pair;
  state.view = 'chat';
  state.activeChat = fid;
  messages = [];

  const main = $('#main');
  const showProfile = localStorage.getItem('nyx.showProfile') !== '0';
  main.innerHTML = `
    <div class="chat-wrap ${showProfile ? 'with-profile' : ''}">
      <div class="chat-col">
        <header class="main-head chat-head">
          <button class="icon-btn mobile-only" data-act="menu">${icon('menu')}</button>
          <div class="ch-who" data-act="profile">${avatarHTML(f, 30, { status: true })}<b>${esc(f.displayName)}</b><span class="ch-status"></span></div>
          <div class="mh-spacer"></div>
          <button class="icon-btn" data-act="call" title="Sprachanruf starten">${icon('phone')}</button>
          <button class="icon-btn" data-act="video" title="Videoanruf starten">${icon('video')}</button>
          <button class="icon-btn" data-act="pins" title="Angepinnte Nachrichten">${icon('pin')}</button>
          <button class="icon-btn" data-act="add-people" title="Freunde hinzufügen (Gruppe)">${icon('userPlus')}</button>
          <button class="icon-btn ${showProfile ? 'active' : ''}" data-act="toggle-profile" title="Profil anzeigen">${icon('panel')}</button>
        </header>
        <div id="ring-slot"></div>
        <div id="call-slot"></div>
        <div class="messages" id="messages">
          <div class="msg-intro">
            ${avatarHTML(f, 80)}
            <h2>${esc(f.displayName)}</h2>
            <p class="muted">@${esc(f.username)}</p>
            <p>Das ist der Anfang deiner Direktnachrichten mit <b>${esc(f.displayName)}</b>.</p>
          </div>
          <div id="msg-list"></div>
        </div>
        <div class="typing-line" id="typing-line"></div>
        <form class="composer" id="composer">
          <button type="button" class="icon-btn" data-act="emoji" title="Emoji">${icon('smile')}</button>
          <textarea id="msg-input" rows="1" maxlength="2000" placeholder="Nachricht an @${esc(f.username)}"></textarea>
          <button type="submit" class="send-btn" title="Senden">${icon('send')}</button>
        </form>
      </div>
      <aside class="profile-side" id="profile-side"></aside>
    </div>`;

  const msgBox = main.querySelector('#messages');
  const list = main.querySelector('#msg-list');
  const input = main.querySelector('#msg-input');
  const form = main.querySelector('#composer');
  attachVoiceRecorder(form, (t, x) => sendMessage(fid, t, x));
  attachFiles(form, { at: `chats/${pair}/messages`, send: (t, x) => sendMessage(fid, t, x) });
  const side = main.querySelector('#profile-side');
  bindProfileCard(side);

  const renderHeader = () => {
    const fr = state.friends.get(fid);
    if (!fr) return;
    main.querySelector('.ch-who').innerHTML = `${avatarHTML(fr, 30, { status: true })}<b>${esc(fr.displayName)}</b><span class="ch-status">${esc(fr.customStatus || PRESENCE[presenceOf(fid)].label)}</span>`;
    side.innerHTML = profileCardHTML(fr, { cls: 'side' });
  };
  renderHeader();

  // Nachrichten live laden
  const msgUnsub = onSnapshot(
    query(collection(db, 'chats', pair, 'messages'), orderBy('createdAt'), limitToLast(200)),
    snap => {
      const nearBottom = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight < 160;
      const firstLoad = !messages.length;
      messages = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }));
      list.innerHTML = renderMessages(messages);
      emit('msgs-rendered', list);
      if (firstLoad || nearBottom || messages.at(-1)?.from === me) msgBox.scrollTop = msgBox.scrollHeight;
      list.querySelectorAll('img.embed').forEach(img => img.addEventListener('load', () => { if (nearBottom || firstLoad) msgBox.scrollTop = msgBox.scrollHeight; }, { once: true }));
      if (document.hasFocus()) markRead(pair);
    },
    err => toast(`Nachrichten laden fehlgeschlagen: ${err.message}`, 'error'));

  // "schreibt…"
  const typingLine = main.querySelector('#typing-line');
  const typingUnsub = watchTyping(pair, val => {
    state.typing.set(pair, val);
    emit('typing');
    renderTyping();
  });
  function renderTyping() {
    const on = isTypingIn(pair, fid);
    typingLine.innerHTML = on ? `<span class="typing-dots"><i></i><i></i><i></i></span><b>${esc(state.friends.get(fid)?.displayName)}</b> schreibt…` : '';
  }
  const typingIv = setInterval(renderTyping, 2000);

  // Senden
  let lastTyping = 0;
  const autosize = () => { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 220) + 'px'; };
  input.addEventListener('input', () => {
    autosize();
    if (input.value.trim() && Date.now() - lastTyping > 3000) { lastTyping = Date.now(); setTyping(pair, true); }
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); form.requestSubmit(); }
    if (e.key === 'Escape' && form._reply) { form.querySelector('.reply-bar')?.remove(); form._reply = null; }
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const replyTo = form._reply;
    input.value = ''; autosize();
    form.querySelector('.reply-bar')?.remove(); form._reply = null;
    lastTyping = 0; setTyping(pair, false);
    try { await sendMessage(fid, text, replyTo ? { replyTo } : {}); }
    catch (err) { toast(`Senden fehlgeschlagen: ${err.message}`, 'error'); input.value = text; }
  });

  // Klicks (am Chat-Container, der bei jedem Chatwechsel neu entsteht)
  main.querySelector('.chat-wrap').addEventListener('click', async e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'menu') document.querySelector('.app-shell').classList.toggle('show-sidebar');
    if (act === 'call' || act === 'video') (await import('./call.js')).startCall(fid, act === 'video');
    if (act === 'profile') openProfile(fid, {});
    if (act === 'toggle-profile') {
      const w = main.querySelector('.chat-wrap');
      const onp = !w.classList.contains('with-profile');
      w.classList.toggle('with-profile', onp);
      e.target.closest('[data-act]').classList.toggle('active', onp);
      localStorage.setItem('nyx.showProfile', onp ? '1' : '0');
    }
    if (act === 'emoji') openEmojiPicker(e.target.closest('[data-act]'), input);
    if (act === 'pins') { openPins(e.target.closest('[data-act]'), collection(db, 'chats', pair, 'messages')); return; }
    if (act === 'add-people') { (await import('./groups.js')).addPeopleFromDM(fid, e.target.closest('[data-act]')); return; }
    if (await messageAction(e, { msgs: messages, msgRef: id => doc(db, 'chats', pair, 'messages', id), form, input, nameOf: uid => dmAuthor(uid).displayName })) return;
    const av = e.target.closest('[data-uid-av]'); if (av) openProfile(av.dataset.uidAv, {});
  });

  const onFocus = () => { if (currentPair === pair) markRead(pair); };
  addEventListener('focus', onFocus);
  const offs = [on('friends', renderHeader), on('presence', renderHeader)];

  // Unten "kleben" bleiben, wenn der Bereich kleiner wird (z. B. Anruf-Bühne erscheint)
  let stick = true;
  msgBox.addEventListener('scroll', () => { stick = msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight < 60; }, { passive: true });
  const ro = new ResizeObserver(() => { if (stick) msgBox.scrollTop = msgBox.scrollHeight; });
  ro.observe(msgBox);

  // Anruf-Bühne einhängen, falls gerade ein Anruf mit diesem Freund läuft
  import('./call.js').then(m => m.attachStage());

  // Klingelt gerade ein Anruf von diesem Freund (Fenster weggeklickt)? → Leiste oben zum Annehmen
  const ringSlot = main.querySelector('#ring-slot');
  const renderRing = () => import('./call.js').then(m => {
    const inc = m.incomingFrom(fid);
    const rj = !inc && m.rejoinFor(fid);
    clearInterval(ringSlot._t);
    if (rj) {
      const fr = state.friends.get(fid) || f;
      const left = () => Math.max(0, Math.ceil((rj.until - Date.now()) / 1000));
      ringSlot.dataset.id = 'rj:' + rj.id;
      ringSlot.innerHTML = `<div class="ring-banner rejoin">
        <div class="rb-av">${avatarHTML(fr, 46)}</div>
        <div class="rb-txt"><b>Der Anruf mit ${esc(fr.displayName)} läuft noch</b><span>Du kannst noch <b class="rj-left">${left()}</b> Sekunden lang wieder beitreten</span></div>
        <button class="btn primary sm shine" data-ring="rejoin">${icon('phone')} Beitreten</button>
      </div>`;
      ringSlot._t = setInterval(() => { const n = left(); const e = ringSlot.querySelector('.rj-left'); if (e) e.textContent = n; if (n <= 0) renderRing(); }, 1000);
      return;
    }
    if (!inc) { ringSlot.innerHTML = ''; delete ringSlot.dataset.id; return; }
    if (ringSlot.dataset.id === inc.id && ringSlot.firstChild) return;
    ringSlot.dataset.id = inc.id;
    const fr = state.friends.get(fid) || f;
    ringSlot.innerHTML = `<div class="ring-banner">
      <div class="rb-av">${avatarHTML(fr, 46)}<span class="call-ring r1"></span><span class="call-ring r2"></span></div>
      <div class="rb-txt"><b>${esc(fr.displayName)} ruft dich an…</b><span>${inc.video ? 'Videoanruf' : 'Sprachanruf'}</span></div>
      <button class="call-btn sm decline" data-ring="decline" title="Ablehnen">${icon('phone')}</button>
      <button class="call-btn sm accept" data-ring="accept" title="Annehmen">${icon('phone')}</button>
      <button class="call-btn sm accept video" data-ring="video" title="Mit Video annehmen">${icon('video')}</button>
    </div>`;
  });
  ringSlot.addEventListener('click', e => {
    const a = e.target.closest('[data-ring]')?.dataset.ring, id = ringSlot.dataset.id;
    if (a === 'rejoin') { import('./call.js').then(m => m.rejoinCall(fid)); return; }
    if (a && id) import('./call.js').then(m => m.handleIncoming(id, a));
  });
  renderRing();
  offs.push(on('incoming', renderRing));

  setCleanup(() => {
    msgUnsub(); typingUnsub(); clearInterval(typingIv); ro.disconnect();
    removeEventListener('focus', onFocus);
    offs.forEach(o => o());
    setTyping(pair, false);
    import('./call.js').then(m => m.detachStage());
    currentPair = null;
  });

  markRead(pair);
  emit('nav');
  setTimeout(() => input.focus(), 30);
}

export async function sendMessage(fid, text, extra = {}) {
  const me = state.user.uid;
  const pair = pairId(me, fid);
  const b = writeBatch(db);
  b.set(doc(collection(db, 'chats', pair, 'messages')), { from: me, text, createdAt: serverTimestamp(), ...extra });
  b.set(doc(db, 'chats', pair), {
    members: [me, fid].sort(), lastMessageAt: serverTimestamp(), lastFrom: me,
    lastText: extra.type === 'call' ? '📞 Anruf' : text.slice(0, 100),
  }, { merge: true });
  await b.commit();
}

export function sendCallLog(fid, { missed, duration }) {
  return sendMessage(fid, '', { type: 'call', missed: !!missed, duration: Math.round(duration || 0) }).catch(e => console.warn('call log', e));
}

// ---------- Darstellung ----------
const IMG_RE = /\.(gif|png|jpe?g|webp|avif)(\?[^\s]*)?$/i;
const IMG_HOSTS = /^https:\/\/(media\d*\.giphy\.com|i\.giphy\.com|media\.tenor\.com|c\.tenor\.com|i\.imgur\.com|cdn\.discordapp\.com|media\.discordapp\.net)\//i;
const YT_RE = /^https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})/i;
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u200d|\ufe0f|[\u{1F3FB}-\u{1F3FF}]|\s)+$/u;

export function formatText(raw, { mentions } = {}) {
  let s = esc(raw);
  const codes = [];
  s = s.replace(/```(?:\w+\n)?([\s\S]+?)```/g, (_, c) => { codes.push(`<pre class="code">${c}</pre>`); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(`<code>${c}</code>`); return `\u0000${codes.length - 1}\u0000`; });
  s = s.replace(/(https?:\/\/[^\s<]+[^\s<.,!?)])/g, u => { codes.push(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`); return `\u0000${codes.length - 1}\u0000`; });
  if (mentions) {
    s = s.replace(/(^|[\s(])@(everyone|here|[a-z0-9_.]{3,20})\b/g, (all, pre, name) => {
      const m = mentions(name);
      if (!m) return all;
      codes.push(`<span class="mention ${m.me ? 'me' : ''}" ${m.uid ? `data-uid-av="${esc(m.uid)}"` : ''}>@${esc(m.label)}</span>`);
      return `${pre}\u0000${codes.length - 1}\u0000`;
    });
  }
  s = s.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/__(.+?)__/g, '<u>$1</u>')
    .replace(/(^|[^*])\*(?!\s)([^*\n]+?)\*/g, '$1<i>$2</i>')
    .replace(/~~(.+?)~~/g, '<s>$1</s>')
    .replace(/\|\|(.+?)\|\|/g, '<span class="spoiler">$1</span>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => codes[i]);
}

export function embedsFor(raw) {
  const urls = raw.match(/https?:\/\/[^\s<]+/g) || [];
  return urls.slice(0, 4).map(u => {
    const inv = u.match(INVITE_LINK_RE);
    if (inv) return `<div class="invite-embed" data-invite="${inv[1]}"><div class="ie-icon">${icon('shield')}</div><div class="ie-txt"><small>Du wurdest zu einem Server eingeladen</small><b>Lade Einladung…</b></div><button type="button" class="btn primary sm" data-join-invite="${inv[1]}">Beitreten</button></div>`;
    const yt = u.match(YT_RE);
    if (yt) return `<div class="embed-yt"><iframe src="https://www.youtube-nocookie.com/embed/${yt[1]}" allow="encrypted-media; picture-in-picture; fullscreen" allowfullscreen loading="lazy"></iframe></div>`;
    if (IMG_RE.test(u) || IMG_HOSTS.test(u)) return `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer"><img class="embed" src="${esc(u)}" alt="" loading="lazy" data-hb></a>`;
    return '';
  }).join('');
}

const dmAuthor = uid => (uid === state.user.uid ? state.me : state.friends.get(uid)) || { uid, displayName: 'Unbekannt' };
const dmMentions = name => {
  if (name === state.me?.username) return { uid: state.user.uid, label: state.me.displayName, me: true };
  const f = [...state.friends.values()].find(x => x.username === name);
  return f ? { uid: f.uid, label: f.displayName } : null;
};

// Gemeinsame Nachrichten-Darstellung für Direktnachrichten UND Server-Kanäle
export function renderMessages(msgs, {
  authorOf = dmAuthor, nameOf = a => a.displayName, colorOf = () => null,
  mentions = dmMentions, canDelete = m => m.from === state.user.uid, isMentioned = () => false, canPin = () => true,
} = {}) {
  const who = uid => nameOf(authorOf(uid)) || 'Unbekannt';
  const me = state.user.uid;
  let out = '';
  let prev = null;
  for (const m of msgs) {
    const d = toDate(m.createdAt) || new Date();
    if (!prev || !sameDay(prev.d, d)) out += `<div class="day-sep"><span>${fmtDay(d)}</span></div>`;
    const author = authorOf(m.from);
    const name = esc(nameOf(author) || 'Unbekannt');
    if (m.type === 'call') {
      const caller = m.from === me ? 'Du hast' : `${name} hat`;
      out += `<div class="msg system ${m.missed ? 'missed' : ''}"><span class="sys-ic">${icon('phone')}</span>
        <span>${m.missed ? `${caller} angerufen – <b>verpasster Anruf</b>` : `${caller} einen Anruf gestartet, der <b>${fmtDuration(m.duration)}</b> gedauert hat.`}</span>
        <time>${fmtStamp(d)}</time></div>`;
      prev = { from: null, d };
      continue;
    }
    if (m.type && m.type.startsWith('g')) {
      out += systemLineHTML(m, name, d);
      prev = { from: null, d };
      continue;
    }
    if (m.type === 'join') {
      out += `<div class="msg system join"><span class="sys-ic">${icon('userPlus')}</span>
        <span><b data-uid-av="${esc(m.from)}">${name}</b> ist dem Server beigetreten. Willkommen! 🎉</span><time>${fmtStamp(d)}</time></div>`;
      prev = { from: null, d };
      continue;
    }
    const reply = m.replyTo?.id ? m.replyTo : null;
    const grouped = !reply && prev && prev.from === m.from && d - prev.d < 7 * 60000;
    const text = m.text || '';
    const onlyLink = /^https?:\/\/\S+$/.test(text.trim()) && (IMG_RE.test(text.trim()) || IMG_HOSTS.test(text.trim()));
    const jumbo = EMOJI_ONLY.test(text) && [...text.replace(/\s/g, '')].length <= 12;
    const color = colorOf(m.from);
    const mentioned = m.from !== me && isMentioned(text, m);
    let replyHTML = '';
    if (reply) {
      const ra = authorOf(reply.from);
      replyHTML = `<button class="msg-reply" data-jump="${esc(reply.id)}">${avatarHTML(ra, 16)}<b style="${colorOf(reply.from) ? `color:${colorOf(reply.from)}` : ''}">${esc(nameOf(ra) || 'Unbekannt')}</b><span>${esc((reply.text || '').slice(0, 120)) || '<i>Anhang</i>'}</span></button>`;
    }
    out += `<div class="msg ${grouped ? 'grouped' : ''} ${m.from === me ? 'mine' : ''} ${mentioned ? 'mentioned' : ''} ${reply ? 'has-reply' : ''} ${m.pinned ? 'pinned' : ''}" data-id="${m.id}">
      ${replyHTML}
      ${grouped ? `<time class="side-time">${fmtTime(d)}</time>` : `<button class="msg-av" data-uid-av="${esc(author.uid)}">${avatarHTML(author, 40)}</button>`}
      <div class="msg-body">
        ${grouped ? '' : `<div class="msg-meta"><b data-uid-av="${esc(author.uid)}" ${color ? `style="color:${color}"` : ''}>${name}</b><time>${fmtStamp(d)}</time>${m.pinned ? `<span class="pin-tag">${icon('pin')} Angepinnt</span>` : ''}</div>`}
        ${m.voice?.data ? voiceHTML(m) : m.listen?.host ? listenCardHTML(m) : `${onlyLink || (m.files && !m.cap) ? '' : `<div class="msg-text ${jumbo ? 'jumbo' : ''}">${formatText(text, { mentions })}${m.editedAt ? '<small class="edited">(bearbeitet)</small>' : ''}</div>`}
        ${embedsFor(text)}${m.files ? filesHTML(m, nameOf(author) || 'Unbekannt') : ''}`}
        ${reactionsHTML(m, who)}
      </div>
      <div class="msg-tools">
        ${QUICK.slice(0, 3).map(q => `<button class="icon-btn sm qr" data-quick="${q}" title="Mit ${q} reagieren">${q}</button>`).join('')}
        <button class="icon-btn sm" data-act="react-msg" title="Reaktion hinzufügen">${icon('smilePlus')}</button>
        <button class="icon-btn sm" data-act="reply-msg" title="Antworten">${icon('reply')}</button>
        ${canPin(m) ? `<button class="icon-btn sm ${m.pinned ? 'on' : ''}" data-act="pin-msg" title="${m.pinned ? 'Nicht mehr anpinnen' : 'Anpinnen'}">${icon('pin')}</button>` : ''}
        ${m.from === me && !m.voice && !m.listen && !(m.files && !m.cap) ? `<button class="icon-btn sm" data-act="edit-msg" title="Bearbeiten">${icon('edit')}</button>` : ''}
        ${canDelete(m) ? `<button class="icon-btn sm danger" data-act="del-msg" title="Löschen">${icon('trash')}</button>` : ''}
      </div>
    </div>`;
    prev = { from: m.from, d };
  }
  return out;
}

// ---------- Antworten & Bearbeiten (für DMs und Kanäle) ----------
// Gibt true zurück, wenn der Klick eine Nachrichten-Aktion war
export async function messageAction(e, { msgs, msgRef, form, input, nameOf }) {
  const sp = e.target.closest('.spoiler');
  if (sp) { sp.classList.add('shown'); return true; }
  const jump = e.target.closest('[data-jump]')?.dataset.jump;
  if (jump) {
    const t = document.querySelector(`.msg[data-id="${CSS.escape(jump)}"]`);
    if (!t) { toast('Die Nachricht ist zu alt oder wurde gelöscht.', 'info'); return true; }
    t.scrollIntoView({ block: 'center', behavior: 'smooth' });
    t.classList.remove('flash'); void t.offsetWidth; t.classList.add('flash');
    return true;
  }
  const act = e.target.closest('[data-act]')?.dataset.act;
  const id = e.target.closest('[data-id]')?.dataset.id;
  const m = id && msgs.find(x => x.id === id);
  const rx = e.target.closest('[data-react],[data-quick]');
  if (m && rx) { toggleReaction(msgRef(id), m, rx.dataset.react || rx.dataset.quick); return true; }
  if (m && act === 'react-msg') { openReactPicker(e.target.closest('[data-act]'), em => toggleReaction(msgRef(id), m, em)); return true; }
  if (m && act === 'pin-msg') {
    updateDoc(msgRef(id), { pinned: !m.pinned, pinnedBy: state.user.uid, pinnedAt: serverTimestamp() })
      .then(() => toast(m.pinned ? 'Nachricht gelöst' : '📌 Nachricht angepinnt', 'success'))
      .catch(err => toast(`Anpinnen fehlgeschlagen: ${err.message}`, 'error'));
    return true;
  }
  if (!m || !['reply-msg', 'edit-msg', 'del-msg'].includes(act)) return false;
  if (act === 'reply-msg') replyBar(form, input, m, nameOf(m.from) || 'Unbekannt');
  if (act === 'edit-msg') {
    const v = await editMessageDialog(m.text || '');
    if (v && v !== m.text) updateDoc(msgRef(id), { text: v, editedAt: serverTimestamp() }).catch(err => toast(`Bearbeiten fehlgeschlagen: ${err.message}`, 'error'));
  }
  if (act === 'del-msg' && await confirmDialog({ title: 'Nachricht löschen?', text: 'Das kann nicht rückgängig gemacht werden.', ok: 'Löschen', danger: true }))
    deleteDoc(msgRef(id)).then(() => dropFiles(m, msgRef(id).parent.path)).catch(err => toast(err.message, 'error'));
  return true;
}

// ---------- Reaktionen ----------
export const QUICK = ['👍', '😂', '🔥', '❤️', '😮', '😢', '💀', '🎉'];
function reactionsHTML(m, who) {
  const me = state.user.uid;
  const map = new Map();
  for (const [uid, list] of Object.entries(m.reactions || {})) {
    if (!Array.isArray(list)) continue;
    for (const e of list) { if (!map.has(e)) map.set(e, []); map.get(e).push(uid); }
  }
  if (!map.size) return '';
  return `<div class="reacts">${[...map].map(([e, uids]) => `<button type="button" class="react ${uids.includes(me) ? 'mine' : ''}" data-react="${esc(e)}" title="${esc(uids.map(who).join(', '))}"><span>${esc(e)}</span><b>${uids.length}</b></button>`).join('')}<button type="button" class="react add" data-act="react-msg" title="Reaktion hinzufügen">${icon('smilePlus')}</button></div>`;
}
export function toggleReaction(ref, m, emoji) {
  const me = state.user.uid;
  const mine = m.reactions?.[me] || [];
  if (!mine.includes(emoji) && mine.length >= 10) return toast('Maximal 10 Reaktionen pro Nachricht.', 'warn');
  return updateDoc(ref, { [`reactions.${me}`]: mine.includes(emoji) ? arrayRemove(emoji) : arrayUnion(emoji) })
    .catch(err => toast(`Reaktion fehlgeschlagen: ${err.message}`, 'error'));
}
export function openReactPicker(anchor, pick) {
  const { el: p, close } = popover(anchor, `<div class="emoji-picker react-picker"><div class="rp-quick">${QUICK.map(e => `<button type="button" data-e="${e}">${e}</button>`).join('')}</div>${Object.entries(EMOJIS).map(([k, v]) =>
    `<div class="ep-cat">${k}</div><div class="ep-grid">${v.split(' ').map(e => `<button type="button" data-e="${e}">${e}</button>`).join('')}</div>`).join('')}</div>`, { side: 'top', align: 'end', cls: 'emoji-pop' });
  p.addEventListener('click', e => { const b = e.target.closest('[data-e]'); if (!b) return; pick(b.dataset.e); if (!e.shiftKey) close(); });
}

// ---------- Angepinnte Nachrichten ----------
export async function openPins(anchor, colRef, { authorOf = dmAuthor, nameOf = a => a.displayName, canPin = () => true } = {}) {
  const { el: p, close } = popover(anchor, `<div class="pins-pop"><div class="pins-head">${icon('pin')}<b>Angepinnte Nachrichten</b></div><div class="pins-list"><div class="pins-empty muted small">Lade…</div></div></div>`, { side: 'bottom', align: 'end', cls: 'pins-popover' });
  const box = p.querySelector('.pins-list');
  let list = [];
  try {
    const snap = await getDocs(query(colRef, where('pinned', '==', true)));
    list = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => toMs(b.pinnedAt) - toMs(a.pinnedAt));
  } catch (err) { box.innerHTML = `<div class="pins-empty muted small">Konnte nicht laden: ${esc(err.message)}</div>`; return; }
  const draw = () => {
    box.innerHTML = list.length ? list.map(m => {
      const a = authorOf(m.from);
      return `<div class="pin-item" data-pin="${esc(m.id)}">${avatarHTML(a, 32)}<div class="pi-body"><div class="pi-meta"><b>${esc(nameOf(a) || 'Unbekannt')}</b><time>${fmtStamp(toDate(m.createdAt) || new Date())}</time></div><div class="pi-text">${formatText(m.text || '') || '<i>Anhang</i>'}</div></div>
        ${canPin(m) ? `<button class="icon-btn sm" data-unpin="${esc(m.id)}" title="Nicht mehr anpinnen">${icon('x')}</button>` : ''}</div>`;
    }).join('') : `<div class="pins-empty">${icon('pin')}<b>Noch nichts angepinnt</b><small class="muted">Fahr über eine Nachricht und klick auf die Nadel, um sie hier zu speichern.</small></div>`;
  };
  draw();
  p.addEventListener('click', e => {
    const un = e.target.closest('[data-unpin]')?.dataset.unpin;
    if (un) {
      e.stopPropagation();
      updateDoc(doc(colRef, un), { pinned: false, pinnedBy: state.user.uid, pinnedAt: serverTimestamp() }).catch(err => toast(err.message, 'error'));
      list = list.filter(x => x.id !== un); draw();
      return;
    }
    const id = e.target.closest('[data-pin]')?.dataset.pin;
    if (!id) return;
    const t = document.querySelector(`.msg[data-id="${CSS.escape(id)}"]`);
    if (!t) { toast('Die Nachricht ist zu alt, um dorthin zu springen.', 'info'); return; }
    close();
    t.scrollIntoView({ block: 'center', behavior: 'smooth' });
    t.classList.remove('flash'); void t.offsetWidth; t.classList.add('flash');
  });
}

// Systemzeilen in Gruppen (erstellt, hinzugefügt, verlassen, Anruf)
function systemLineHTML(m, name, d) {
  const by = `<b data-uid-av="${esc(m.from)}">${name}</b>`;
  const nm = u => u === state.user.uid ? (m.type === 'gcreate' ? 'dir' : 'dich') : (state.friends.get(u) || state.profiles.get(u))?.displayName || m.names?.[u] || 'Unbekannt';
  const others = (m.uids || []).map(u => `<b>${esc(nm(u))}</b>`).join(', ');
  const txt = m.type === 'gcreate' ? `${by} hat die Gruppe erstellt${others ? ` mit ${others}` : ''}.`
    : m.type === 'gadd' ? `${by} hat ${others} zur Gruppe hinzugefügt.`
    : m.type === 'gleave' ? `${by} hat die Gruppe verlassen.`
    : m.type === 'gname' ? `${by} hat die Gruppe in <b>${esc(m.text || '')}</b> umbenannt.`
    : m.type === 'gcall' ? `${by} hat einen Gruppenanruf gestartet.`
    : esc(m.text || '');
  const ic = m.type === 'gleave' ? 'logout' : m.type === 'gcall' ? 'phone' : m.type === 'gname' ? 'edit' : 'userPlus';
  return `<div class="msg system ${m.type === 'gleave' ? 'missed' : 'join'}"><span class="sys-ic">${icon(ic)}</span><span>${txt}</span><time>${fmtStamp(d)}</time></div>`;
}

export function replyBar(composer, input, msg, author) {
  composer.querySelector('.reply-bar')?.remove();
  if (!msg) return null;
  const bar = el(`<div class="reply-bar">${icon('reply')}<span>Antwort an <b>${esc(author)}</b></span><button type="button" class="icon-btn sm" title="Abbrechen">${icon('x')}</button></div>`);
  composer.prepend(bar);
  bar.querySelector('button').onclick = () => { bar.remove(); composer._reply = null; };
  composer._reply = { id: msg.id, from: msg.from, text: (msg.text || '').slice(0, 140) };
  input.focus();
  return bar;
}

export function editMessageDialog(text) {
  return new Promise(resolve => {
    let result = null;
    const { el: m, close } = openModal(`
      <div class="modal-head"><h3>Nachricht bearbeiten</h3></div>
      <div class="modal-body"><textarea class="input" rows="4" maxlength="2000"></textarea>
        <p class="muted small">Enter zum Speichern · Umschalt+Enter für neue Zeile</p></div>
      <div class="modal-foot"><button class="btn ghost" data-close>Abbrechen</button><button class="btn primary" data-ok>Speichern</button></div>`,
      { cls: 'sm', onClose: () => resolve(result) });
    const ta = m.querySelector('textarea');
    ta.value = text;
    setTimeout(() => { ta.focus(); ta.selectionStart = ta.selectionEnd = ta.value.length; }, 50);
    const done = () => { const v = ta.value.trim(); if (v) { result = v; close(); } };
    m.querySelector('[data-ok]').onclick = done;
    ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); done(); } });
  });
}

// ---------- Emojis ----------
const EMOJIS = {
  'Smileys': '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 😉 😊 😇 🥰 😍 🤩 😘 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 😮‍💨 🤥 😌 😔 😪 🤤 😴 😷 🤒 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 ☠️ 💩 🤡 👹 👺 👻 👽 👾 🤖',
  'Gesten': '👋 🤚 ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 💪 🫡 🫶',
  'Herzen': '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 🔥 ✨ ⭐ 🌟 💫 💥 💯',
  'Gaming': '🎮 🕹️ 👾 🏆 🥇 🎯 🎲 ♟️ 🧩 ⚔️ 🛡️ 🏹 💣 🔫 🚀 🛸 🏎️ ⚽ 🏀 🎧 🎤 📺 💻 🖥️ ⌨️ 🖱️',
  'Essen': '🍕 🍔 🍟 🌭 🌮 🌯 🍜 🍣 🍱 🍩 🍪 🎂 🍫 🍿 🥤 🧋 ☕ 🍺 🍻 🥂',
  'Sonstiges': '👀 🧠 💤 💬 💭 🗿 🎉 🎊 🎁 📌 ✅ ❌ ⚠️ ❓ ❗ 💡 🔔 🎵 🎶 🌙 ☀️ 🌈 ⚡ ❄️ 🌊 🐐 🦄 🐱 🐶 🦊 🐸',
};
export function openEmojiPicker(anchor, input) {
  const { el: p, close } = popover(anchor, `<div class="emoji-picker">${Object.entries(EMOJIS).map(([k, v]) =>
    `<div class="ep-cat">${k}</div><div class="ep-grid">${v.split(' ').map(e => `<button type="button" data-e="${e}">${e}</button>`).join('')}</div>`).join('')}</div>`, { side: 'top', cls: 'emoji-pop' });
  p.addEventListener('click', e => {
    const b = e.target.closest('[data-e]'); if (!b) return;
    const s = input.selectionStart ?? input.value.length, en = input.selectionEnd ?? s;
    input.value = input.value.slice(0, s) + b.dataset.e + input.value.slice(en);
    input.focus(); input.selectionStart = input.selectionEnd = s + b.dataset.e.length;
    input.dispatchEvent(new Event('input'));
    if (!e.shiftKey) close();
  });
}
