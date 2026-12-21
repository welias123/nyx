// Öffentliche Adressen (GitHub Pages / Releases)
export const REPO = 'welias123/nyx';
export const SITE = 'https://welias123.github.io/nyx/';
export const DOWNLOAD = `https://github.com/${REPO}/releases/latest/download/NyxSetup.exe`;
export const inviteUrl = code => `${SITE}invite/#${code}`;
// Erkennt Einladungs-Links und reine Codes
export function parseInvite(input = '') {
  const s = String(input).trim();
  const m = s.match(/(?:invite\/?#?|[?&]c=|nyx:\/\/invite\/)([A-Za-z0-9]{4,16})\b/) || s.match(/^([A-Za-z0-9]{4,16})$/);
  return m ? m[1] : null;
}
export const INVITE_LINK_RE = /https:\/\/welias123\.github\.io\/nyx\/invite\/?#([A-Za-z0-9]{4,16})\b/;
