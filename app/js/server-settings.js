// Servereinstellungen (Übersicht, Rollen, Mitglieder, Einladungen, Banns) + Kanal-Einstellungen
import { db, doc, collection, getDoc, getDocs, updateDoc, deleteDoc, writeBatch, serverTimestamp, arrayRemove, arrayUnion } from './firebase.js';
import { state, emit, on } from './state.js';
import {
  PERMS, ROLE_COLORS, can, isOwner, sortedRoles, computePermRoles, memberRoles, memberOf, profileOf, nameIn, topColor,
  orderedChannels, sanitizeChannel, openServer, memberMenu, serverIconHTML, kickMember, banMember, openInviteDialog,
} from './servers.js';
import { mediaField } from './profile.js';
import { inviteUrl } from './links.js';
import { el, esc, icon, toast, avatarHTML, openModal, popover, confirmDialog, toDate, toMs, copyText } from './ui.js';

const me = () => state.user.uid;
const rid = () => Math.random().toString(36).slice(2, 10);

// ================= Servereinstellungen (Vollbild wie bei Discord) =================
let open = null;
export function openServerSettings(sid, section) {
  if (state.activeServer !== sid) openServer(sid);
  const s = state.servers.get(sid);
  if (!s) return;
  const SECTIONS = [
    { group: s.name },
    can(sid, 'manageServer') && { id: 'overview', label: 'Übersicht', ic: 'settings' },
    can(sid, 'manageRoles') && { id: 'roles', label: 'Rollen', ic: 'tag' },
    { group: 'Mitgliederverwaltung' },
    { id: 'members', label: 'Mitglieder', ic: 'users' },
    can(sid, 'manageServer') && { id: 'invites', label: 'Einladungen', ic: 'link' },
    can(sid, 'ban') && { id: 'bans', label: 'Banns', ic: 'hammer' },
  ].filter(Boolean);
  section ||= SECTIONS.find(x => x.id)?.id || 'members';
  if (open) { open.close(); }
  const ov = el(`<div class="settings-ov srv-settings">
    <nav class="st-nav"><div class="st-nav-inner">
      ${SECTIONS.map(x => x.group ? `<div class="st-group">${esc(x.group)}</div>` : `<button class="st-link" data-s="${x.id}">${icon(x.ic)}<span>${x.label}</span></button>`).join('')}
      ${isOwner(sid) ? `<div class="st-sep"></div><button class="st-link danger" data-s="delete">${icon('trash')}<span>Server löschen</span></button>` : ''}
    </div></nav>
    <section class="st-content"><div class="st-inner" id="st-inner"></div>
      <button class="st-close" title="Schließen (Esc)">${icon('x')}<small>ESC</small></button></section>
  </div>`);
  document.body.appendChild(ov);
  requestAnimationFrame(() => ov.classList.add('show'));
  const inner = ov.querySelector('#st-inner');
  let cleanup = null;
  const offs = [on('servers', () => { if (!state.servers.has(sid)) close(); })];
  function go(id) {
    if (id === 'delete') { deleteServer(sid, close); return; }
    if (cleanup && cleanup() === false) return;
    cleanup = null;
    ov.querySelectorAll('.st-link').forEach(b => b.classList.toggle('active', b.dataset.s === id));
    inner.innerHTML = ''; inner.classList.remove('enter'); void inner.offsetWidth; inner.classList.add('enter');
    cleanup = PAGES[id](inner, sid) || null;
  }
  function close() {
    if (cleanup && cleanup() === false) return;
    cleanup = null;
    offs.forEach(o => o());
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

// "Ungespeicherte Änderungen"-Leiste wie bei Discord
function saveBar(root, { isDirty, onSave, onReset }) {
  const bar = el(`<div class="save-bar"><span>Achtung – du hast ungespeicherte Änderungen!</span>
    <button class="link-btn" data-sb="reset">Zurücksetzen</button><button class="btn ok sm" data-sb="save">Änderungen speichern</button></div>`);
  root.append(bar);
  let saving = false;
  const update = () => bar.classList.toggle('show', isDirty());
  bar.addEventListener('click', async e => {
    const a = e.target.closest('[data-sb]')?.dataset.sb;
    if (a === 'reset') { onReset(); update(); }
    if (a === 'save') {
      const b = e.target.closest('button'); b.disabled = true; saving = true;
      try { await onSave(); toast('Gespeichert!', 'success', 1600); } catch (err) { toast(`Speichern fehlgeschlagen: ${err.message}`, 'error'); }
      saving = false; b.disabled = false; update();
    }
  });
  const guard = () => { if (saving || !isDirty()) return true; bar.classList.remove('shake'); void bar.offsetWidth; bar.classList.add('shake'); return false; };
  return { update, guard };
}

const PAGES = {
  // ---------- Übersicht ----------
  overview(root, sid) {
    const s = state.servers.get(sid);
    const orig = { name: s.name, icon: s.icon || '', banner: s.banner || '', description: s.description || '', systemChannel: s.systemChannel || '' };
    let data = { ...orig };
    const texts = orderedChannels(sid).filter(c => c.type === 'text');
    root.innerHTML = `<h1>Server-Übersicht</h1>
      <div class="ov-grid">
        <div>
          <label class="field"><span>Servername</span><input class="input" id="o-name" maxlength="50"></label>
          <div class="field"><span>Serverbild <small class="muted">– Bild oder animiertes GIF</small></span></div><div id="o-icon"></div>
          <div class="field"><span>Banner <small class="muted">– wird oben in der Kanalliste angezeigt</small></span></div><div id="o-banner"></div>
          <label class="field"><span>Beschreibung</span><textarea class="input" id="o-desc" rows="3" maxlength="300" placeholder="Worum geht's auf deinem Server?"></textarea></label>
          <label class="field"><span>Kanal für Willkommensnachrichten</span><select class="input" id="o-sys">
            <option value="">Keine Willkommensnachrichten</option>${texts.map(c => `<option value="${c.id}">#${esc(c.name)}</option>`).join('')}</select>
            <small class="hint">Hier erscheint eine Nachricht, wenn jemand neu beitritt.</small></label>
        </div>
        <div class="ov-preview"><div class="ob-preview-label">Vorschau</div><div id="o-prev"></div></div>
      </div>`;
    const prev = root.querySelector('#o-prev');
    const sb = saveBar(root, {
      isDirty: () => JSON.stringify(data) !== JSON.stringify(orig),
      onReset: () => { data = { ...orig }; fill(); },
      onSave: async () => {
        if (!data.name.trim()) throw new Error('Der Server braucht einen Namen.');
        await updateDoc(doc(db, 'servers', sid), { name: data.name.trim(), icon: data.icon || null, banner: data.banner || null, description: data.description, systemChannel: data.systemChannel || null });
        Object.assign(orig, data);
      },
    });
    const render = () => {
      prev.innerHTML = `<div class="srv-card">${data.banner ? `<div class="sc-banner"><img src="${esc(data.banner)}" alt="" data-hb></div>` : '<div class="sc-banner empty"></div>'}
        <div class="sc-body">${serverIconHTML({ id: sid, name: data.name, icon: data.icon }, 64)}<b>${esc(data.name || 'Server')}</b>
        <p class="muted small">${esc(data.description || 'Keine Beschreibung')}</p>
        <small class="muted">${state.members.get(sid)?.size || '?'} Mitglieder</small></div></div>`;
      sb.update();
    };
    const fill = () => {
      root.querySelector('#o-name').value = data.name;
      root.querySelector('#o-desc').value = data.description;
      root.querySelector('#o-sys').value = data.systemChannel;
      root.querySelector('#o-icon').replaceChildren(mediaField({ kind: 'avatar', value: data.icon, onChange: v => { data.icon = v; render(); } }));
      root.querySelector('#o-banner').replaceChildren(mediaField({ kind: 'banner', value: data.banner, onChange: v => { data.banner = v; render(); } }));
      render();
    };
    root.querySelector('#o-name').addEventListener('input', e => { data.name = e.target.value; render(); });
    root.querySelector('#o-desc').addEventListener('input', e => { data.description = e.target.value; render(); });
    root.querySelector('#o-sys').addEventListener('change', e => { data.systemChannel = e.target.value; render(); });
    fill();
    return sb.guard;
  },

  // ---------- Rollen ----------
  roles(root, sid) {
    const s = state.servers.get(sid);
    const snapshot = () => ({ roles: sortedRoles(s).map(r => ({ ...r, perms: [...(r.perms || [])] })), everyone: [...(s.everyone || [])] });
    let orig = JSON.stringify(snapshot());
    let data = snapshot();
    let sel = data.roles[0]?.id || 'everyone';
    const owner = isOwner(sid);
    root.innerHTML = `<h1>Rollen</h1><p class="muted">Mit Rollen gibst du Mitgliedern Farben, Rechte und eine eigene Gruppe in der Mitgliederliste. Die oberste Rolle bestimmt die Namensfarbe.</p>
      <div class="roles-layout"><div class="roles-list" id="r-list"></div><div class="role-edit" id="r-edit"></div></div>`;
    const list = root.querySelector('#r-list');
    const edit = root.querySelector('#r-edit');
    const counts = () => { const c = {}; state.members.get(sid)?.forEach(m => (m.roles || []).forEach(r => { c[r] = (c[r] || 0) + 1; })); return c; };
    const sb = saveBar(root, {
      isDirty: () => JSON.stringify(data) !== orig,
      onReset: () => { data = JSON.parse(orig); if (!data.roles.some(r => r.id === sel)) sel = 'everyone'; render(); },
      onSave: async () => {
        if (data.roles.some(r => !r.name.trim())) throw new Error('Jede Rolle braucht einen Namen.');
        const roles = {};
        data.roles.forEach((r, i) => { roles[r.id] = { name: r.name.trim().slice(0, 32), color: r.color || null, perms: r.perms, hoist: !!r.hoist, pos: data.roles.length - i }; });
        const permRoles = computePermRoles(roles);
        if (!owner) { // nur der Besitzer darf Administrator-Rechte vergeben
          permRoles.admin = s.permRoles?.admin || [];
          for (const [id, r] of Object.entries(roles)) r.perms = r.perms.filter(p => p !== 'admin' || permRoles.admin.includes(id));
        }
        const everyone = data.everyone.filter(p => p !== 'admin');
        await updateDoc(doc(db, 'servers', sid), { roles, permRoles, everyone });
        // Rollen, die es nicht mehr gibt, bei Mitgliedern entfernen
        const gone = Object.keys(s.roles || {}).filter(id => !roles[id]);
        if (gone.length) {
          const b = writeBatch(db); let n = 0;
          state.members.get(sid)?.forEach((m, uid) => { if (m.roles?.some(r => gone.includes(r))) { b.update(doc(db, 'servers', sid, 'members', uid), { roles: arrayRemove(...gone) }); n++; } });
          if (n) await b.commit();
        }
        orig = JSON.stringify(data);
      },
    });
    function renderList() {
      const c = counts();
      list.innerHTML = `<button class="btn primary sm" data-a="add">${icon('plus')} Rolle erstellen</button>
        ${data.roles.map((r, i) => `<div class="role-item ${sel === r.id ? 'active' : ''}" data-r="${r.id}">
          <i class="role-dot" style="background:${esc(r.color || '#99aab5')}"></i><span>${esc(r.name || 'Neue Rolle')}</span><small>${c[r.id] || 0} ${icon('user')}</small>
          <span class="ri-move"><button data-mv="-1" ${i === 0 ? 'disabled' : ''} title="Höher">${icon('arrowUp')}</button><button data-mv="1" ${i === data.roles.length - 1 ? 'disabled' : ''} title="Tiefer">${icon('chevronDown')}</button></span></div>`).join('')}
        <div class="role-item everyone ${sel === 'everyone' ? 'active' : ''}" data-r="everyone"><i class="role-dot" style="background:#99aab5"></i><span>@everyone</span><small>Alle</small></div>`;
    }
    function renderEdit() {
      const isEv = sel === 'everyone';
      const r = isEv ? null : data.roles.find(x => x.id === sel);
      const perms = isEv ? data.everyone : r?.perms || [];
      if (!isEv && !r) { edit.innerHTML = ''; return; }
      const groups = [...new Set(PERMS.map(p => p.group))];
      edit.innerHTML = `
        ${isEv ? `<h3>@everyone</h3><p class="muted small">Grundrechte für alle Mitglieder. Rollen können weitere Rechte geben.</p>` : `
          <label class="field"><span>Rollenname</span><input class="input" id="re-name" maxlength="32" value="${esc(r.name)}"></label>
          <div class="field"><span>Rollenfarbe</span><div class="swatches">${ROLE_COLORS.map(c => `<button type="button" class="swatch ${r.color === c ? 'active' : ''}" data-c="${c}" style="background:${c}"></button>`).join('')}
            <label class="swatch custom" title="Eigene Farbe"><input type="color" id="re-color" value="${esc(r.color || '#99aab5')}">${icon('palette')}</label></div></div>
          <label class="toggle-row"><span><b>Getrennt anzeigen</b><small class="muted">Mitglieder mit dieser Rolle stehen in einer eigenen Gruppe in der Mitgliederliste.</small></span>
            <input type="checkbox" class="switch" id="re-hoist" ${r.hoist ? 'checked' : ''}></label>`}
        ${groups.map(g => `<div class="perm-group">${esc(g)}</div>${PERMS.filter(p => p.group === g).map(p => {
          const locked = p.key === 'admin' && (!owner || isEv);
          return `<label class="toggle-row ${p.danger ? 'danger' : ''} ${locked ? 'locked' : ''}"><span><b>${esc(p.label)}</b>${p.desc ? `<small class="muted">${esc(p.desc)}</small>` : ''}${locked && !isEv ? '<small class="muted">Nur der Server-Besitzer kann das vergeben.</small>' : ''}</span>
            <input type="checkbox" class="switch" data-perm="${p.key}" ${perms.includes(p.key) ? 'checked' : ''} ${locked ? 'disabled' : ''}></label>`;
        }).join('')}`).join('')}
        ${isEv ? '' : `<button class="btn danger sm" data-a="del-role">${icon('trash')} Rolle löschen</button>`}`;
    }
    function render() { renderList(); renderEdit(); sb.update(); }
    list.addEventListener('click', e => {
      const mv = e.target.closest('[data-mv]');
      if (mv) {
        e.stopPropagation();
        const id = mv.closest('[data-r]').dataset.r;
        const i = data.roles.findIndex(r => r.id === id), j = i + Number(mv.dataset.mv);
        if (j < 0 || j >= data.roles.length) return;
        [data.roles[i], data.roles[j]] = [data.roles[j], data.roles[i]];
        render(); return;
      }
      if (e.target.closest('[data-a="add"]')) {
        const id = rid();
        data.roles.push({ id, name: 'Neue Rolle', color: ROLE_COLORS[data.roles.length % ROLE_COLORS.length], perms: [], hoist: false });
        sel = id; render();
        setTimeout(() => { const n = edit.querySelector('#re-name'); n?.focus(); n?.select(); }, 30);
        return;
      }
      const r = e.target.closest('[data-r]')?.dataset.r;
      if (r) { sel = r; render(); }
    });
    edit.addEventListener('input', e => {
      const r = data.roles.find(x => x.id === sel);
      if (e.target.id === 're-name' && r) { r.name = e.target.value; renderList(); sb.update(); }
      if (e.target.id === 're-color' && r) { r.color = e.target.value; render(); }
    });
    edit.addEventListener('change', e => {
      const r = data.roles.find(x => x.id === sel);
      if (e.target.id === 're-hoist' && r) { r.hoist = e.target.checked; sb.update(); }
      const p = e.target.dataset.perm;
      if (p) {
        const arr = sel === 'everyone' ? data.everyone : r.perms;
        const i = arr.indexOf(p);
        if (e.target.checked && i < 0) arr.push(p); if (!e.target.checked && i >= 0) arr.splice(i, 1);
        sb.update();
      }
    });
    edit.addEventListener('click', async e => {
      const c = e.target.closest('[data-c]')?.dataset.c;
      const r = data.roles.find(x => x.id === sel);
      if (c && r) { r.color = c; render(); }
      if (e.target.closest('[data-a="del-role"]') && r && await confirmDialog({ title: `Rolle „${r.name}“ löschen?`, text: 'Alle Mitglieder verlieren diese Rolle. Erst beim Speichern endgültig.', ok: 'Löschen', danger: true })) {
        data.roles = data.roles.filter(x => x.id !== sel); sel = data.roles[0]?.id || 'everyone'; render();
      }
    });
    render();
    const off = on('members', renderList);
    return () => { const ok = sb.guard(); if (ok) off(); return ok; };
  },

  // ---------- Mitglieder ----------
  members(root, sid) {
    root.innerHTML = `<h1>Mitglieder</h1>
      <div class="mem-tools"><div class="search-box">${icon('search')}<input class="input" id="m-q" placeholder="Mitglieder suchen"></div><span class="muted small" id="m-count"></span></div>
      <div class="mem-table" id="m-table"></div>`;
    const table = root.querySelector('#m-table');
    const render = () => {
      const s = state.servers.get(sid);
      const q = root.querySelector('#m-q').value.trim().toLowerCase();
      const all = [...(state.members.get(sid)?.entries() || [])];
      const rows = all.filter(([uid]) => {
        const p = profileOf(uid);
        return !q || nameIn(sid, uid).toLowerCase().includes(q) || p?.username?.includes(q);
      }).sort((a, b) => toMs(a[1].joinedAt) - toMs(b[1].joinedAt));
      root.querySelector('#m-count').textContent = `${all.length} Mitglieder`;
      table.innerHTML = rows.map(([uid, m]) => {
        const p = profileOf(uid) || { uid, displayName: '…' };
        const roles = memberRoles(sid, uid);
        const color = topColor(sid, uid);
        return `<div class="mem-row">
          ${avatarHTML(p, 38, { status: true })}
          <div class="mem-name"><b ${color ? `style="color:${color}"` : ''}>${esc(nameIn(sid, uid))}${s.ownerId === uid ? `<i class="crown">${icon('crown')}</i>` : ''}</b><small>@${esc(p.username || '')}</small></div>
          <div class="mem-joined small muted">${toDate(m.joinedAt)?.toLocaleDateString('de-DE') || ''}</div>
          <div class="role-chips">${roles.map(r => `<span class="role-chip"><i style="background:${esc(r.color || '#99aab5')}"></i>${esc(r.name)}${can(sid, 'manageRoles') ? `<button data-rm-role="${r.id}" data-u="${uid}" title="Entfernen">${icon('x')}</button>` : ''}</span>`).join('')}
            ${can(sid, 'manageRoles') && sortedRoles(s).length ? `<button class="role-add" data-add-role="${uid}" title="Rolle hinzufügen">${icon('plus')}</button>` : ''}</div>
          <button class="icon-btn sm" data-more="${uid}" title="Mehr">${icon('more')}</button>
        </div>`;
      }).join('') || '<p class="muted pad">Niemand gefunden.</p>';
    };
    root.querySelector('#m-q').addEventListener('input', render);
    table.addEventListener('click', e => {
      const rm = e.target.closest('[data-rm-role]');
      if (rm) { updateDoc(doc(db, 'servers', sid, 'members', rm.dataset.u), { roles: arrayRemove(rm.dataset.rmRole) }).catch(err => toast(err.message, 'error')); return; }
      const add = e.target.closest('[data-add-role]');
      if (add) {
        const uid = add.dataset.addRole;
        const have = memberOf(sid, uid)?.roles || [];
        const roles = sortedRoles(state.servers.get(sid)).filter(r => !have.includes(r.id));
        if (!roles.length) return toast('Hat schon alle Rollen.', 'info');
        const { el: p, close } = popover(add, roles.map(r => `<button class="menu-item" data-r="${r.id}"><i class="role-dot" style="background:${esc(r.color || '#99aab5')}"></i>${esc(r.name)}</button>`).join(''), { side: 'bottom' });
        p.addEventListener('click', ev => { const r = ev.target.closest('[data-r]')?.dataset.r; if (!r) return; close(); updateDoc(doc(db, 'servers', sid, 'members', uid), { roles: arrayUnion(r) }).catch(err => toast(err.message, 'error')); });
        return;
      }
      const more = e.target.closest('[data-more]');
      if (more) {
        const uid = more.dataset.more;
        if (isOwner(sid) && uid !== me()) {
          const { el: p, close } = popover(more, `<button class="menu-item" data-x="menu">${icon('more')} Mitglied-Menü</button>
            <button class="menu-item danger" data-x="owner">${icon('crown')} Besitz übertragen</button>`, { side: 'bottom', align: 'end' });
          p.addEventListener('click', async ev => {
            const x = ev.target.closest('[data-x]')?.dataset.x; if (!x) return; close();
            if (x === 'menu') memberMenu(more, sid, uid);
            if (x === 'owner' && await confirmDialog({ title: 'Besitz übertragen?', text: `${nameIn(sid, uid)} wird Besitzer von „${state.servers.get(sid).name}“. Du verlierst die Besitzer-Rechte – das kann nur der neue Besitzer rückgängig machen.`, ok: 'Übertragen', danger: true }))
              updateDoc(doc(db, 'servers', sid), { ownerId: uid }).then(() => toast('Besitz übertragen.', 'success')).catch(err => toast(err.message, 'error'));
          });
        } else memberMenu(more, sid, uid);
      }
    });
    render();
    const offs = ['members', 'profiles', 'presence', 'server'].map(ev => on(ev, render));
    return () => { offs.forEach(o => o()); return true; };
  },

  // ---------- Einladungen ----------
  invites(root, sid) {
    root.innerHTML = `<h1>Einladungen</h1><p class="muted">Alle aktiven Einladungslinks dieses Servers.</p>
      <div class="inv-head"><button class="btn primary sm" data-a="new">${icon('link')} Einladung erstellen</button></div>
      <div class="inv-table" id="i-table"><div class="loader-ring sm"></div></div>`;
    const table = root.querySelector('#i-table');
    const load = async () => {
      try {
        const snap = await getDocs(collection(db, 'servers', sid, 'invites'));
        const rows = await Promise.all(snap.docs.map(async d => {
          const top = await getDoc(doc(db, 'invites', d.id)).catch(() => null);
          return { code: d.id, ...d.data(), uses: top?.exists() ? top.data().uses : '–', alive: !!top?.exists() };
        }));
        rows.sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt));
        table.innerHTML = rows.length ? `<div class="inv-row head"><span>Erstellt von</span><span>Code</span><span>Nutzungen</span><span>Läuft ab</span><span></span></div>` + rows.map(r => {
          const expired = r.expiresAt && toMs(r.expiresAt) < Date.now();
          const p = profileOf(r.createdBy);
          return `<div class="inv-row ${expired || !r.alive ? 'dead' : ''}">
            <span class="inv-by">${avatarHTML(p || { uid: r.createdBy }, 24)}${esc(p ? nameIn(sid, r.createdBy) : '…')}</span>
            <span><code>${esc(r.code)}</code></span>
            <span>${r.uses}${r.maxUses ? ` / ${r.maxUses}` : ''}</span>
            <span>${expired ? 'Abgelaufen' : r.expiresAt ? toDate(r.expiresAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : 'Nie'}</span>
            <span class="inv-acts"><button class="icon-btn sm" data-copy="${esc(r.code)}" title="Link kopieren">${icon('copy')}</button><button class="icon-btn sm danger" data-del="${esc(r.code)}" title="Löschen">${icon('trash')}</button></span>
          </div>`;
        }).join('') : '<p class="muted pad">Noch keine Einladungen.</p>';
      } catch (err) { table.innerHTML = `<p class="bad pad">Laden fehlgeschlagen: ${esc(err.message)}</p>`; }
    };
    root.addEventListener('click', async e => {
      if (e.target.closest('[data-a="new"]')) { openInviteDialog(sid); setTimeout(load, 1500); }
      const c = e.target.closest('[data-copy]')?.dataset.copy; if (c) copyText(inviteUrl(c));
      const d = e.target.closest('[data-del]')?.dataset.del;
      if (d && await confirmDialog({ title: 'Einladung löschen?', text: `Der Link mit dem Code ${d} funktioniert danach nicht mehr.`, ok: 'Löschen', danger: true })) {
        const b = writeBatch(db);
        b.delete(doc(db, 'invites', d)); b.delete(doc(db, 'servers', sid, 'invites', d));
        b.commit().then(load).catch(err => toast(err.message, 'error'));
        if (JSON.parse(localStorage.getItem(`nyx.inv.${sid}`) || 'null')?.code === d) localStorage.removeItem(`nyx.inv.${sid}`);
      }
    });
    load();
  },

  // ---------- Banns ----------
  bans(root, sid) {
    root.innerHTML = `<h1>Banns</h1><p class="muted">Gebannte Leute können dem Server nicht mehr beitreten.</p><div id="b-list"><div class="loader-ring sm"></div></div>`;
    const box = root.querySelector('#b-list');
    const load = async () => {
      try {
        const snap = await getDocs(collection(db, 'servers', sid, 'bans'));
        box.innerHTML = snap.docs.map(d => {
          const b = d.data();
          return `<div class="ban-row">${avatarHTML({ uid: d.id, displayName: b.name }, 36)}<div><b>${esc(b.name || 'Unbekannt')}</b> <small class="muted">@${esc(b.username || '')}</small>
            <p class="small muted">${b.reason ? `Grund: ${esc(b.reason)}` : 'Kein Grund angegeben'} · ${toDate(b.at)?.toLocaleDateString('de-DE') || ''}</p></div>
            <button class="btn ghost sm" data-unban="${d.id}">Bann aufheben</button></div>`;
        }).join('') || `<div class="empty-state small">${icon('hammer')}<p class="muted">Niemand ist gebannt. 😇</p></div>`;
      } catch (err) { box.innerHTML = `<p class="bad pad">Laden fehlgeschlagen: ${esc(err.message)}</p>`; }
    };
    box.addEventListener('click', e => {
      const u = e.target.closest('[data-unban]')?.dataset.unban;
      if (u) deleteDoc(doc(db, 'servers', sid, 'bans', u)).then(() => { toast('Bann aufgehoben', 'success'); load(); }).catch(err => toast(err.message, 'error'));
    });
    load();
  },
};

// ================= Server löschen =================
async function deleteServer(sid, closeSettings) {
  const s = state.servers.get(sid);
  if (!s || !isOwner(sid)) return;
  const { el: m, close } = openModal(`
    <div class="modal-head"><h3>„${esc(s.name)}“ löschen</h3></div>
    <div class="modal-body"><p class="warn-box">${icon('trash')} Das kann <b>nicht</b> rückgängig gemacht werden. Alle Kanäle, Rollen und Mitglieder sind danach weg.</p>
      <label class="field"><span>Gib zur Bestätigung den Servernamen ein</span><input class="input" id="del-n" placeholder="${esc(s.name)}"></label></div>
    <div class="modal-foot"><button class="btn ghost" data-close>Abbrechen</button><button class="btn danger" data-ok disabled>Server löschen</button></div>`, { cls: 'sm' });
  const inp = m.querySelector('#del-n'), ok = m.querySelector('[data-ok]');
  inp.addEventListener('input', () => { ok.disabled = inp.value.trim() !== s.name.trim(); });
  ok.addEventListener('click', async () => {
    ok.disabled = true; ok.textContent = 'Lösche…';
    try {
      const [mem, ch, inv] = await Promise.all(['members', 'channels', 'invites'].map(c => getDocs(collection(db, 'servers', sid, c))));
      const b = writeBatch(db);
      inv.docs.forEach(d => { b.delete(doc(db, 'invites', d.id)); b.delete(d.ref); });
      ch.docs.forEach(d => b.delete(d.ref));
      mem.docs.forEach(d => b.delete(d.ref));
      b.delete(doc(db, 'servers', sid));
      b.set(doc(db, 'userServers', me()), { list: arrayRemove(sid) }, { merge: true });
      await b.commit();
      close(); closeSettings?.();
      emit('showFriends');
      toast(`„${s.name}“ wurde gelöscht.`, 'info');
    } catch (err) { toast(`Löschen fehlgeschlagen: ${err.message}`, 'error'); ok.disabled = false; ok.textContent = 'Server löschen'; }
  });
  setTimeout(() => inp.focus(), 50);
}

// ================= Kanäle =================
function siblings(sid, c) {
  const all = [...(state.channels.get(sid)?.values() || [])];
  if (c.type === 'category') return all.filter(x => x.type === 'category').sort((a, b) => (a.pos || 0) - (b.pos || 0));
  const voice = c.type === 'voice';
  return all.filter(x => x.type !== 'category' && (x.type === 'voice') === voice && (x.parent || null) === (c.parent || null)).sort((a, b) => (a.pos || 0) - (b.pos || 0));
}

export function createChannelDialog(sid, { type = 'text', parent = null } = {}) {
  const cats = orderedChannels(sid).filter(c => c.type === 'category');
  const isCat = type === 'category';
  const roles = sortedRoles(state.servers.get(sid));
  let kind = isCat ? 'category' : type;
  const { el: m, close } = openModal(`
    <div class="modal-head"><h3>${isCat ? 'Kategorie erstellen' : 'Kanal erstellen'}</h3><button class="icon-btn sm" data-close>${icon('x')}</button></div>
    <div class="modal-body">
      ${isCat ? '' : `<div class="field"><span>Kanaltyp</span></div>
        <div class="ch-types">
          <label class="ch-type"><input type="radio" name="ct" value="text" ${kind === 'text' ? 'checked' : ''}><span class="ct-ic">${icon('hash')}</span><span><b>Text</b><small>Nachrichten, Bilder, GIFs, Links</small></span></label>
          <label class="ch-type"><input type="radio" name="ct" value="voice" ${kind === 'voice' ? 'checked' : ''}><span class="ct-ic">${icon('speaker')}</span><span><b>Sprache</b><small>Zusammen reden, Video & Bildschirm teilen</small></span></label>
        </div>`}
      <label class="field"><span>${isCat ? 'Kategoriename' : 'Kanalname'}</span><div class="prefix-input"><i id="cc-ic">${icon(isCat ? 'folder' : kind === 'voice' ? 'speaker' : 'hash')}</i><input class="input" id="cc-name" maxlength="40" placeholder="${isCat ? 'Neue Kategorie' : 'neuer-kanal'}"></div></label>
      ${isCat || !cats.length ? '' : `<label class="field"><span>Kategorie</span><select class="input" id="cc-parent"><option value="">Keine Kategorie</option>${cats.map(c => `<option value="${c.id}" ${c.id === parent ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>`}
      ${isCat ? '' : `<label class="toggle-row"><span><b>${icon('lock')} Privater Kanal</b><small class="muted">Nur ausgewählte Rollen (und Admins) sehen diesen Kanal.</small></span><input type="checkbox" class="switch" id="cc-priv"></label>
        <div class="priv-roles" id="cc-roles" hidden>${roles.length ? roles.map(r => `<label class="role-check"><input type="checkbox" value="${r.id}"><i class="role-dot" style="background:${esc(r.color || '#99aab5')}"></i>${esc(r.name)}</label>`).join('') : '<p class="small muted">Erstelle zuerst Rollen in den Servereinstellungen.</p>'}</div>`}
    </div>
    <div class="modal-foot"><button class="btn ghost" data-close>Abbrechen</button><button class="btn primary" data-a="ok">Erstellen</button></div>`, { cls: 'sm' });
  const name = m.querySelector('#cc-name');
  setTimeout(() => name.focus(), 50);
  m.addEventListener('change', e => {
    if (e.target.name === 'ct') { kind = e.target.value; m.querySelector('#cc-ic').innerHTML = icon(kind === 'voice' ? 'speaker' : 'hash'); name.placeholder = kind === 'voice' ? 'Neuer Sprachkanal' : 'neuer-kanal'; }
    if (e.target.id === 'cc-priv') m.querySelector('#cc-roles').hidden = !e.target.checked;
  });
  name.addEventListener('input', () => { if (kind === 'text') { const p = name.selectionStart; name.value = name.value.toLowerCase().replace(/\s/g, '-'); name.selectionStart = name.selectionEnd = p; } });
  const create = async () => {
    const n = sanitizeChannel(name.value || name.placeholder, kind === 'category' ? 'cat' : kind);
    if (!n) return toast('Gib einen Namen ein.', 'warn');
    const par = isCat ? null : (m.querySelector('#cc-parent')?.value || null);
    const priv = !!m.querySelector('#cc-priv')?.checked;
    const allowRoles = priv ? [...m.querySelectorAll('#cc-roles input:checked')].map(x => x.value) : [];
    const sib = siblings(sid, { type: kind, parent: par });
    const pos = sib.length ? Math.max(...sib.map(x => x.pos || 0)) + 1 : 0;
    const data = { name: n, type: kind, parent: par, pos };
    if (kind === 'text') Object.assign(data, { topic: '', slowmode: 0, private: priv, allowRoles });
    if (kind === 'voice') Object.assign(data, { userLimit: 0, bitrate: 96, private: priv, allowRoles });
    try {
      const ref = doc(collection(db, 'servers', sid, 'channels'));
      const { setDoc } = await import('./firebase.js');
      await setDoc(ref, data);
      close();
      toast(`${kind === 'category' ? 'Kategorie' : 'Kanal'} „${n}“ erstellt`, 'success', 1800);
    } catch (err) { toast(`Erstellen fehlgeschlagen: ${err.message}`, 'error'); }
  };
  m.querySelector('[data-a="ok"]').onclick = create;
  name.addEventListener('keydown', e => { if (e.key === 'Enter') create(); });
}

export function openChannelSettings(sid, cid) {
  const c = state.channels.get(sid)?.get(cid);
  if (!c) return;
  const cats = orderedChannels(sid).filter(x => x.type === 'category' && x.id !== cid);
  const roles = sortedRoles(state.servers.get(sid));
  const isCat = c.type === 'category';
  const SLOW = [[0, 'Aus'], [5, '5 s'], [10, '10 s'], [30, '30 s'], [60, '1 min'], [300, '5 min'], [900, '15 min'], [3600, '1 h']];
  const { el: m, close } = openModal(`
    <div class="modal-head"><h3>${icon(isCat ? 'folder' : c.type === 'voice' ? 'speaker' : 'hash')} ${esc(c.name)} bearbeiten</h3><button class="icon-btn sm" data-close>${icon('x')}</button></div>
    <div class="modal-body">
      <label class="field"><span>Name</span><input class="input" id="ce-name" maxlength="40" value="${esc(c.name)}"></label>
      ${c.type === 'text' ? `<label class="field"><span>Kanalthema</span><textarea class="input" id="ce-topic" rows="2" maxlength="200" placeholder="Worum geht's in diesem Kanal?">${esc(c.topic || '')}</textarea></label>
        <label class="field"><span>Slowmode <small class="muted">– wie lange man zwischen zwei Nachrichten warten muss</small></span><select class="input" id="ce-slow">${SLOW.map(([v, l]) => `<option value="${v}" ${v === (c.slowmode || 0) ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
      ${c.type === 'voice' ? `<div class="ce-grid">
        <label class="field"><span>Max. Personen</span><select class="input" id="ce-limit">${[0, 2, 3, 4, 5, 6, 8, 10, 15, 20, 25].map(v => `<option value="${v}" ${v === (c.userLimit || 0) ? 'selected' : ''}>${v || 'Unbegrenzt'}</option>`).join('')}</select></label>
        <label class="field"><span>Audio-Qualität</span><select class="input" id="ce-bitrate">${[[64, '64 kbps'], [96, '96 kbps (Standard)'], [128, '128 kbps'], [256, '256 kbps (Musik)']].map(([v, l]) => `<option value="${v}" ${v === (c.bitrate || 96) ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>` : ''}
      ${!isCat && cats.length ? `<label class="field"><span>Kategorie</span><select class="input" id="ce-parent"><option value="">Keine Kategorie</option>${cats.map(k => `<option value="${k.id}" ${k.id === c.parent ? 'selected' : ''}>${esc(k.name)}</option>`).join('')}</select></label>` : ''}
      ${!isCat ? `<label class="toggle-row"><span><b>${icon('lock')} Privater Kanal</b><small class="muted">Nur ausgewählte Rollen (und Admins) sehen diesen Kanal.</small></span><input type="checkbox" class="switch" id="ce-priv" ${c.private ? 'checked' : ''}></label>
        <div class="priv-roles" id="ce-roles" ${c.private ? '' : 'hidden'}>${roles.length ? roles.map(r => `<label class="role-check"><input type="checkbox" value="${r.id}" ${(c.allowRoles || []).includes(r.id) ? 'checked' : ''}><i class="role-dot" style="background:${esc(r.color || '#99aab5')}"></i>${esc(r.name)}</label>`).join('') : '<p class="small muted">Erstelle zuerst Rollen in den Servereinstellungen.</p>'}</div>` : ''}
    </div>
    <div class="modal-foot"><button class="btn danger ghost-danger" data-a="del">${icon('trash')} Löschen</button><div class="mh-spacer"></div><button class="btn ghost" data-close>Abbrechen</button><button class="btn primary" data-a="save">Speichern</button></div>`, { cls: 'sm' });
  m.querySelector('#ce-priv')?.addEventListener('change', e => { m.querySelector('#ce-roles').hidden = !e.target.checked; });
  m.addEventListener('click', async e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'del') { close(); deleteChannel(sid, cid); }
    if (a === 'save') {
      const n = sanitizeChannel(m.querySelector('#ce-name').value, isCat ? 'cat' : c.type);
      if (!n) return toast('Gib einen Namen ein.', 'warn');
      const upd = { name: n };
      if (c.type === 'text') { upd.topic = m.querySelector('#ce-topic').value.trim(); upd.slowmode = Number(m.querySelector('#ce-slow').value); }
      if (c.type === 'voice') { upd.userLimit = Number(m.querySelector('#ce-limit').value); upd.bitrate = Number(m.querySelector('#ce-bitrate').value); }
      if (!isCat) {
        const par = m.querySelector('#ce-parent') ? (m.querySelector('#ce-parent').value || null) : (c.parent || null);
        if (par !== (c.parent || null)) { upd.parent = par; const sib = siblings(sid, { type: c.type, parent: par }); upd.pos = sib.length ? Math.max(...sib.map(x => x.pos || 0)) + 1 : 0; }
        upd.private = !!m.querySelector('#ce-priv')?.checked;
        upd.allowRoles = upd.private ? [...m.querySelectorAll('#ce-roles input:checked')].map(x => x.value) : [];
      }
      try { await updateDoc(doc(db, 'servers', sid, 'channels', cid), upd); close(); toast('Gespeichert', 'success', 1500); }
      catch (err) { toast(`Speichern fehlgeschlagen: ${err.message}`, 'error'); }
    }
  });
}

export async function moveChannel(sid, cid, dir) {
  const c = state.channels.get(sid)?.get(cid);
  if (!c) return;
  const sib = siblings(sid, c);
  const i = sib.findIndex(x => x.id === cid), j = i + dir;
  if (j < 0 || j >= sib.length) return;
  [sib[i], sib[j]] = [sib[j], sib[i]];
  const b = writeBatch(db);
  sib.forEach((x, k) => { if ((x.pos || 0) !== k) b.update(doc(db, 'servers', sid, 'channels', x.id), { pos: k }); });
  await b.commit().catch(err => toast(err.message, 'error'));
}

export async function deleteChannel(sid, cid) {
  const c = state.channels.get(sid)?.get(cid);
  if (!c) return;
  const isCat = c.type === 'category';
  if (!await confirmDialog({ title: `${isCat ? 'Kategorie' : 'Kanal'} „${c.name}“ löschen?`, text: isCat ? 'Die Kanäle darin bleiben erhalten und rutschen nach oben.' : 'Alle Nachrichten darin sind danach nicht mehr erreichbar.', ok: 'Löschen', danger: true })) return;
  try {
    const b = writeBatch(db);
    if (isCat) state.channels.get(sid).forEach(x => { if (x.parent === cid) b.update(doc(db, 'servers', sid, 'channels', x.id), { parent: null }); });
    b.delete(doc(db, 'servers', sid, 'channels', cid));
    if (state.servers.get(sid)?.systemChannel === cid && can(sid, 'manageServer')) b.update(doc(db, 'servers', sid), { systemChannel: null });
    await b.commit();
    toast('Gelöscht', 'success', 1500);
  } catch (err) { toast(`Löschen fehlgeschlagen: ${err.message}`, 'error'); }
}
