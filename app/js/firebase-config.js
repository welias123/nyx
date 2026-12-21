// ============================================================
//  HIER deine Firebase-Daten eintragen (siehe README.md, Schritt 2)
//  Firebase Console → Projekteinstellungen → "Deine Apps" → Web-App → Konfiguration
// ============================================================
export const firebaseConfig = {
  apiKey: "AIzaSyCH5g_6gZLoPmudaUKZp_dp1hQCZMeewaA",
  authDomain: "nyxexe-5d1fd.firebaseapp.com",
  databaseURL: "https://nyxexe-5d1fd-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "nyxexe-5d1fd",
  storageBucket: "nyxexe-5d1fd.firebasestorage.app",
  messagingSenderId: "824675745022",
  appId: "1:824675745022:web:562fde37770f95ddd679af"
};

// ============================================================
//  Server für Anrufe (STUN/TURN)
//  STUN reicht bei den meisten Leuten. Wenn ein Anruf bei jemandem
//  nie verbindet (z. B. Handy-Hotspot, Firmen-WLAN), brauchst du
//  zusätzlich einen TURN-Server – siehe README.md, "Anrufe verbinden nicht".
// ============================================================
export const iceServers = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
  // Beispiel TURN (kostenlos bei metered.ca → "Open Relay"):
  // { urls: "turn:DEIN.relay.metered.ca:80", username: "XXX", credential: "XXX" },
  // { urls: "turn:DEIN.relay.metered.ca:443?transport=tcp", username: "XXX", credential: "XXX" },
];

// ============================================================
//  Willkommens-Mail (EmailJS) – siehe README.md, "Willkommens-Mail"
//  Leer lassen = Nyx schickt die Standard-Mail von Firebase.
// ============================================================
export const welcomeMail = {
  serviceId: "service_kydf7oa",   // z. B. "service_abc1234"
  templateId: "template_nmd02sf",  // z. B. "template_xyz5678"
  publicKey: "Jm34XzdTqep7pjXXD",   // EmailJS → Account → General → Public Key
};
