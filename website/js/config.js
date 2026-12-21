// =========================================================
//  Nyx Website – zentrale Einstellungen
//  Nur hier ändern: alle Download-/GitHub-Links kommen von hier.
// =========================================================

/** GitHub-Repository im Format "benutzer/repo". */
export const REPO = 'welias123/nyx';

/** Dateiname des Installers im GitHub-Release (immer genau so benennen!). */
export const ASSET_NAME = 'NyxSetup.exe';

/** URL-Schema, das die Desktop-App registriert (nyx://invite/CODE). */
export const PROTOCOL = 'nyx';

// ---- abgeleitet (nicht ändern) ----
export const REPO_URL = `https://github.com/${REPO}`;
export const RELEASES_URL = `${REPO_URL}/releases`;
/** Lädt immer die neueste Version herunter – direkt von dieser Website. */
export const DOWNLOAD_URL = new URL(`../download/${ASSET_NAME}`, import.meta.url).href;
/** Infos zur neuesten Version (wird beim Veröffentlichen erzeugt). */
export const VERSION_URL = new URL('../download/version.json', import.meta.url).href;
/** Notlösung, falls die Datei auf der Website (noch) fehlt. */
export const FALLBACK_DOWNLOAD_URL = `${REPO_URL}/releases/latest/download/${ASSET_NAME}`;
export const API_LATEST = `https://api.github.com/repos/${REPO}/releases/latest`;
