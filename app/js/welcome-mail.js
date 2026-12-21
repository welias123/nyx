// ============================================================
//  Eigene Willkommens-Mail im Nyx-Look (über EmailJS + Gmail)
//  Kostenlos bis 200 Mails im Monat. Die Daten stehen in
//  firebase-config.js → welcomeMail. Sind sie leer, schickt Nyx
//  stattdessen die Standard-Mail von Firebase.
// ============================================================
import { welcomeMail } from './firebase-config.js';

const DOWNLOAD_URL = 'https://welias123.github.io/nyx/';

export const welcomeMailReady = () =>
  !!(welcomeMail && welcomeMail.serviceId && welcomeMail.templateId && welcomeMail.publicKey);

export async function sendWelcomeMail({ email, displayName, username }) {
  if (!welcomeMailReady() || !email) return false;
  const res = await fetch('https://api.emailjs.com/api/v1.0/email/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      service_id: welcomeMail.serviceId,
      template_id: welcomeMail.templateId,
      user_id: welcomeMail.publicKey,
      template_params: {
        to_email: email,
        display_name: displayName || 'du',
        username: username || '',
        download_url: DOWNLOAD_URL,
      },
    }),
  });
  if (!res.ok) throw new Error(`EmailJS ${res.status}: ${await res.text().catch(() => '')}`);
  return true;
}
