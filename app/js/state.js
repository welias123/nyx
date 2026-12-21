// Gemeinsamer App-Zustand + kleiner Event-Bus
export const state = {
  user: null,            // Firebase-Auth-User
  me: null,              // eigenes Profil
  myPresence: 'online',
  friends: new Map(),    // uid -> Profil
  friendIds: new Set(),
  presence: new Map(),   // uid -> online | idle | dnd | offline
  requestsIn: [],
  requestsOut: [],
  chats: new Map(),      // pairId -> Chat-Metadaten
  typing: new Map(),     // pairId -> { uid: timestamp }
  activeChat: null,      // uid des Freundes im offenen Chat
  view: 'friends',        // friends | chat | server
  // Server
  servers: new Map(),    // sid -> Server-Daten
  serverOrder: [],       // Reihenfolge in der Leiste
  channels: new Map(),   // sid -> Map(cid -> Kanal)
  myMember: new Map(),   // sid -> eigenes Mitglieds-Dokument
  members: new Map(),    // sid -> Map(uid -> Mitglied) (nur geladene Server)
  profiles: new Map(),   // uid -> Profil (Cache für Nicht-Freunde)
  activeServer: null,
  activeChannel: null,
  friendsTab: 'online',
};

const listeners = {};
export function on(evt, fn) {
  (listeners[evt] ||= []).push(fn);
  return () => { listeners[evt] = (listeners[evt] || []).filter(f => f !== fn); };
}
export function emit(evt, data) {
  (listeners[evt] || []).slice().forEach(fn => {
    try { fn(data); } catch (e) { console.error(`[${evt}]`, e); }
  });
}

export const pairId = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
export const myUid = () => state.user?.uid;

// Aufräumen beim Wechsel zwischen Ansichten (Freunde <-> Chat)
let cleanup = null;
export function setCleanup(fn) { cleanup = fn; }
export function runCleanup() { const f = cleanup; cleanup = null; try { f?.(); } catch (e) { console.error(e); } }
