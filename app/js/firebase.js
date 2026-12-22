import { firebaseConfig } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, connectAuthEmulator } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getFirestore, connectFirestoreEmulator } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { getDatabase, connectDatabaseEmulator, forceWebSockets } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';

// Echtzeit-Datenbank (Online-Status, Lobbys, Gruppenanrufe) immer über WebSocket verbinden.
// Wurde Nyx einmal mitten im Verbindungsaufbau beendet (z. B. beim Update), merkt sich Firebase
// "WebSocket hat nicht geklappt" und versucht danach einen Ersatzweg, den Nyx aus Sicherheitsgründen
// blockiert – dann kam nie eine Verbindung zustande (alle "offline", niemand in der Lobby, kein Ton).
try { localStorage.removeItem('firebase:previous_websocket_failure'); } catch {}
forceWebSockets();

// Testmodus: "npm run dev:emu" startet Nyx mit dem lokalen Firebase-Emulator statt dem echten Projekt
export const emulator = new URLSearchParams(location.search).has('emulator');

const filled = v => typeof v === 'string' && v.length > 0 && !/DEIN|YOUR_|000000000/i.test(v);
const cfg = emulator
  ? { apiKey: 'demo-key', authDomain: 'demo-nyx.firebaseapp.com', projectId: 'demo-nyx', databaseURL: 'https://demo-nyx-default-rtdb.firebaseio.com', appId: 'demo' }
  : firebaseConfig;

export const configured = emulator || (filled(cfg.apiKey) && filled(cfg.projectId));
export const app = configured ? initializeApp(cfg) : null;
export const auth = configured ? getAuth(app) : null;
if (auth) auth.languageCode = 'de'; // E-Mails von Firebase auf Deutsch
export const db = configured ? getFirestore(app) : null;
export const rtdb = configured && filled(cfg.databaseURL) ? getDatabase(app) : null;

if (emulator) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  connectDatabaseEmulator(rtdb, '127.0.0.1', 9000);
}

export {
  onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, sendPasswordResetEmail, sendEmailVerification, reload
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';

export {
  doc, getDoc, getDocFromServer, getDocs, setDoc, updateDoc, deleteDoc, addDoc, collection, query, where,
  orderBy, limit, limitToLast, onSnapshot, serverTimestamp, runTransaction, writeBatch, deleteField,
  arrayUnion, arrayRemove, increment, Timestamp, getCountFromServer
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

export {
  ref, onValue, set, remove, onDisconnect, push, update as rtdbUpdate, serverTimestamp as rtdbTs
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js';
