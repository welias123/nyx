# 🌙 Nyx – Chat, Anrufe & Streaming für dich und deine Freunde

Nyx ist eine Windows-App (.exe) wie Discord, nur für dich und deine Kollegen:

- **Konto** mit E-Mail + Passwort
- **Profil-Einrichtung**: Anzeigename, @Benutzername (zum Adden), **animiertes Profilbild & Banner** (GIF-Links aus dem Internet – gratis, ohne „Pro“), Bannerfarbe, Bio, **Top 3 Spiele** (über 190 Spiele mit Suche + eigene) und ein eigener Tab für **Animes, Filme & Serien** – mit kleinen **Covern**, die automatisch gesucht werden
- **Freunde**: Anfrage per Benutzername schicken, annehmen / ablehnen / zurückziehen, Online-Status (Online, Abwesend, Bitte nicht stören, Unsichtbar) + Status-Text
- **Chat** nur mit Freunden: Emojis, **fett** / *kursiv* / ||Spoiler||, GIF- & Bild-Vorschau, YouTube-Videos, „schreibt…“-Anzeige, ungelesen-Markierung
- **Bilder, Videos & Dateien** in allen Chats: Plus-Knopf, Strg+V oder reinziehen. Bis 8 MB liegen sie im kostenlosen Speicher, größere gehen direkt von PC zu PC, egal wie groß sie sind
- **Eigene Server wie bei Discord**: Server erstellen (mit Vorlagen), Einladungslinks (Ablaufzeit, max. Nutzungen), Text- & Sprachkanäle, Kategorien, private Kanäle, **Rollen mit Rechten & Farben**, Nicknames, Kicken/Bannen, Slowmode, @Erwähnungen, Antworten, Nachrichten bearbeiten, Mitgliederliste mit Online-Status
- **Sprachkanäle** mit mehreren Leuten gleichzeitig: Kamera, Bildschirm teilen und „Stream ansehen“ wie bei Discord, Lautstärke pro Person
- **Sprach- & Videoanrufe** direkt von PC zu PC mit eigenen, synthetisierten **Klingeltönen** (Nyx Theme, Night Trap, Neon Drive, Hyperpulse, 8-Bit Hero, Crystal, Void, Klassisch) und 6 auswählbaren **Nachrichten-Tönen**. Anruf-Fenster mit **X wegklicken** und später oben im Chat annehmen
- **Bildschirm teilen** wie bei Discord: eigener Auswähler mit allen **Monitoren** (Hauptbildschirm vorausgewählt) und **einzelnen Fenstern**, bis **1440p (2K) oder Quelle mit 60 FPS**, mit PC-Sound, Live-Anzeige von Auflösung / FPS / Bitrate
- **Einstellungen**: Mikrofon, Lautsprecher, Kamera, Mikro-Test, Geräuschunterdrückung (normal oder stark, filtert auch Tastatur und Klicken), Echo-Unterdrückung, Push-to-Talk, Stream-Qualität, Klingelton, Benachrichtigungen, 8 Farbthemen, Effekte
- **Windows-Extras**: eigene Titelleiste, Tray-Icon, globale Hotkeys (Strg+Umschalt+M / D funktionieren auch im Spiel), Autostart, **automatische Updates über GitHub**

**Kosten: 0 €.** Du brauchst keinen eigenen Server:

| Was | Wo | Kosten |
|---|---|---|
| Konten, Profile, Freunde, Nachrichten | Firebase (Google), kostenloser „Spark“-Tarif | 0 € |
| Anrufe & Bildschirm teilen | direkt von PC zu PC (WebRTC) | 0 € |
| .exe bauen, verteilen und Updates | GitHub (Actions + Releases) | 0 € |
| Download-Website | GitHub Pages | 0 € |

---

## Schritt 1 – Firebase-Projekt erstellen (5 Minuten)

1. Geh auf **https://console.firebase.google.com** und melde dich mit einem Google-Konto an.
2. **„Projekt erstellen“** → Name z. B. `nyx-chat` → Google Analytics kannst du **ausschalten** → Erstellen.

## Schritt 2 – Login aktivieren & Konfiguration holen

1. Links: **Build → Authentication → Jetzt starten** → Tab **„Anmeldemethode“** → **E-Mail/Passwort** → aktivieren → Speichern.
2. Oben links auf das **Zahnrad → Projekteinstellungen** → ganz unten bei „Meine Apps“ auf **`</>`** (Web) klicken → App-Name `Nyx` → **App registrieren**.
3. Du siehst jetzt einen Block `const firebaseConfig = { ... }`. Kopiere die Werte in die Datei
   **`app/js/firebase-config.js`** (die Zeilen mit `DEIN_...` ersetzen).

## Schritt 3 – Firestore (Datenbank) anlegen

1. Links: **Build → Firestore Database → Datenbank erstellen** → Standort **`eur3 (Europe)`** → **Im Produktionsmodus starten**.
2. Tab **„Regeln“** → alles löschen → den kompletten Inhalt der Datei **`firestore.rules`** einfügen → **Veröffentlichen**.

## Schritt 4 – Realtime Database (für Online-Status) anlegen

1. Links: **Build → Realtime Database → Datenbank erstellen** → Standort **Belgien (europe-west1)** → **Im gesperrten Modus starten**.
2. Tab **„Regeln“** → Inhalt der Datei **`database.rules.json`** einfügen → **Veröffentlichen**.
3. Oben steht die Adresse deiner Datenbank, z. B. `https://nyx-chat-default-rtdb.europe-west1.firebasedatabase.app` → trag sie in `app/js/firebase-config.js` bei **`databaseURL`** ein.

> Tipp: Wenn du später `firebase-tools` installiert hast, kannst du die Regeln auch mit
> `npx firebase deploy --only firestore:rules,database` hochladen.

## Schritt 5 – Auf GitHub hochladen → .exe wird automatisch gebaut

1. Erstelle auf **https://github.com/new** ein neues Repository **`nyx`** (**Public**, damit die automatischen Updates und der Download ohne Token funktionieren).
2. Lade den kompletten Projektordner hoch (alles außer `node_modules` und `dist` – die stehen schon in `.gitignore`). Mit Git:
   ```powershell
   git init
   git add .
   git commit -m "Nyx 1.0.0"
   git branch -M main
   git remote add origin https://github.com/welias123/nyx.git
   git push -u origin main
   ```
3. Version veröffentlichen – einfach einen Tag pushen:
   ```powershell
   git tag v1.0.0
   git push origin v1.0.0
   ```
4. Unter **Actions** siehst du, wie GitHub die App baut (ca. 5 Minuten). Danach liegt unter **Releases** die Datei **`NyxSetup.exe`**.
5. **Website einschalten (einmalig):** Repository → **Settings → Pages → Source: „GitHub Actions“**. Danach ist die Download-Seite unter **https://welias123.github.io/nyx/** erreichbar – der Button lädt immer die neueste Version.
6. Den Website-Link schickst du deinen Freunden. Fertig! 🎉

### Updates verteilen
Code ändern → in `package.json` nichts anfassen → neuen Tag pushen (`v1.1.1`, `v1.2.0`, …).
Alle installierten Nyx-Apps laden das Update automatisch herunter und zeigen „Update ist bereit – Jetzt neu starten“.

### „Der Computer wurde durch Windows geschützt“
Das kommt, weil die .exe nicht mit einem (kostenpflichtigen) Zertifikat signiert ist.
Klick auf **„Weitere Informationen“ → „Trotzdem ausführen“**. Das muss jeder nur einmal machen.

---

## Willkommens-Mail (optional, kostenlos)

Nach dem Einrichten des Profils schickt Nyx eine schöne Willkommens-Mail im Nyx-Look
(Vorlage: `mail/willkommen.html`). Verschickt wird sie über **EmailJS** und eine
eigene Gmail-Adresse – bis 200 Mails im Monat gratis.

1. Neue Gmail-Adresse für Nyx anlegen (z. B. `nyx.app.mail@gmail.com`).
2. Auf **emailjs.com** kostenlos registrieren.
3. **Email Services → Add New Service → Gmail → Connect Account**, die Nyx-Gmail wählen,
   das Häkchen „Send email on your behalf“ setzen → **Create Service**. Die *Service ID* merken.
4. **Email Templates → Create New Template**:
   - **Subject:** `Willkommen bei Nyx, {{display_name}}! 🌙`
   - **Content → Edit Content → Code Editor:** alles löschen, Inhalt von `mail/willkommen.html` einfügen.
   - **To Email:** `{{to_email}}` · **From Name:** `Nyx` · Reply To leer lassen → **Save**.
   - Unter **Settings** steht die *Template ID*.
5. **Account → General:** *Public Key* kopieren.
6. **Account → Security:** „Allow EmailJS API for non-browser applications“ einschalten
   (Nyx ist eine Desktop-App).
7. Die drei Werte in `app/js/firebase-config.js` bei `welcomeMail` eintragen und eine neue Version veröffentlichen.

Bleiben die Werte leer, schickt Nyx stattdessen die Standard-Bestätigungsmail von Firebase.

## Selbst bauen (ohne GitHub)

Voraussetzung: [Node.js](https://nodejs.org) (LTS).

```powershell
npm install
npm start
```
`npm start` startet die App direkt zum Ausprobieren.

```powershell
npm run dist
```
`npm run dist` baut die Installationsdatei → `dist/Nyx-Setup-1.0.0.exe`.

> ⚠️ Leg den Projektordner an einen **kurzen Pfad**, z. B. `C:\nyx`. Das Installer-Werkzeug (NSIS) kann
> keine Pfade über 260 Zeichen – in sehr tief verschachtelten Ordnern bricht `npm run dist` sonst mit
> „could not open file … .nsh“ ab. (Auf GitHub passiert das nicht.)

### Lokal testen ohne echtes Firebase (für Entwickler)
Mit dem Firebase-Emulator (braucht **Java 25 oder neuer**) kannst du alles offline testen:
```powershell
npx firebase-tools emulators:start --project demo-nyx
```
Und in einem zweiten Fenster:
```powershell
npm run dev:emu
```

---

## Häufige Fragen

**Anrufe verbinden nicht (bleibt bei „Verbinde…“)**
Bei den meisten Heimnetzwerken klappt die direkte Verbindung. Bei manchen (Handy-Hotspot, Uni-/Firmen-WLAN, manche Router) braucht man einen **TURN-Server** als Umweg. Kostenlos z. B. bei **metered.ca** („Open Relay Project“, 20 GB/Monat gratis): Konto erstellen → Zugangsdaten in `app/js/firebase-config.js` bei `iceServers` eintragen → neue Version veröffentlichen.

**Wie bekomme ich ein animiertes Profilbild oder Banner?**
Auf **tenor.com** oder **giphy.com** ein GIF suchen → **Rechtsklick auf das GIF → „Bildadresse kopieren“** → in Nyx einfügen. Funktioniert mit jedem Bild-Link aus dem Internet (`.gif`, `.png`, `.jpg`, `.webp`). Eigene Bilder kannst du auch hochladen (GIFs bis 380 KB).

**Wie gut ist die Stream-Qualität wirklich?**
Bis 1440p/60 FPS (oder „Quelle“ bis 4K). Was tatsächlich ankommt, siehst du live oben rechts im Stream, z. B. `2560×1440 · 58 FPS · 12.4 Mbit/s · H.264 GPU`.

- **Grafikkarte statt CPU:** Nyx kodiert Streams in H.264 auf der Grafikkarte (NVIDIA NVENC, Intel Quick Sync, AMD). „GPU“ in der Anzeige heißt: läuft auf der Grafikkarte, das Spiel verliert kaum Leistung.
- **Sofort scharf:** Der Stream startet direkt mit hoher Bitrate statt sich erst langsam hochzuregeln.
- **Stream hat Vorrang:** Bei knapper Leitung bekommt der Bildschirm mehr Bandbreite als die Kamera.
- **Ehrliche Grenzen** (auf einem RTX-4080-/i9-PC gemessen): Von einem **1440p-Monitor** nimmt Nyx ca. **57 FPS** in voller 2560×1440 auf. Von einem **4K-Monitor** schafft die Windows-Bildschirmaufnahme in Chromium nur ca. **45 FPS**, weil 4-mal so viele Pixel verarbeitet werden müssen. Wer die flüssigsten FPS will: den 1440p-Monitor teilen oder ein einzelnes Fenster.
- Für 2K/60 braucht der Streamer ca. **15 Mbit/s Upload**. Steht im Stream „Internet am Limit“, stell auf 1080p. Ein ruhiges Bild (z. B. Desktop) braucht viel weniger Bitrate – die Anzeige geht erst bei Bewegung hoch, das ist normal.

**Kann ich einen einzelnen Browser-Tab teilen?**
In der App teilst du einen ganzen Bildschirm oder ein **einzelnes Fenster** (z. B. nur das Spiel oder nur den Browser). Wenn nur ein Tab zu sehen sein soll: Tab in ein eigenes Browserfenster ziehen und dieses Fenster teilen.

**„Ton übertragen“ – mein Freund hört sich selbst**
Windows nimmt beim Bildschirm-Ton den **ganzen PC-Sound** auf, also auch die Stimme deines Freundes. Er kann im Stream die Lautstärke runterdrehen (Regler beim Hovern), oder du schaltest „Ton übertragen“ aus.

**Push-to-Talk geht im Spiel nicht**
Push-to-Talk funktioniert, solange Nyx im Vordergrund ist. Im Spiel nutzt du am besten **Strg+Umschalt+M** (stumm/an), das funktioniert überall.

**Wie viele Leute passen rein?**
Anrufe sind 1-zu-1 (wie Discord-DMs). Freunde und Chats: so viele du willst. Der kostenlose Firebase-Tarif reicht locker für eine Freundesgruppe (50.000 Lesezugriffe und 20.000 Schreibzugriffe pro Tag).

---

## Projektaufbau

```
app/                  Die Oberfläche (HTML/CSS/JavaScript)
  js/firebase-config.js   ← HIER deine Firebase-Daten eintragen
  js/call.js              Anrufe & Bildschirm teilen (WebRTC)
  js/chat.js              Direktnachrichten
  js/friends.js           Freunde & Anfragen
  js/profile.js           Profil, Avatar/Banner, Spiele
  js/settings.js          Einstellungen
  js/sounds.js            Klingeltöne & Sounds (live synthetisiert)
electron/             Windows-Teil (Fenster, Tray, Bildschirm-Auswahl, Updates)
firestore.rules       Sicherheitsregeln Firestore
database.rules.json   Sicherheitsregeln Realtime Database
.github/workflows/    Automatischer Build der .exe auf GitHub
```
