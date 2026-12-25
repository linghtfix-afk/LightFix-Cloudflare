// Gmail credentials belong in Worker secrets, never in source or the browser.
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

function base64url(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function sendLoginCode(env, recipient, code, refreshToken, fetcher = fetch) {
  const { GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_SENDER } = env;
  const GMAIL_REFRESH_TOKEN=refreshToken;
  if (![GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, GMAIL_SENDER].every(Boolean)) throw new Error('GMAIL_NOT_CONFIGURED');
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(recipient) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(GMAIL_SENDER) || !/^\d{6}$/.test(code)) throw new Error('INVALID_MAIL_INPUT');
  const tokenResponse = await fetcher(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: GMAIL_CLIENT_ID, client_secret: GMAIL_CLIENT_SECRET, refresh_token: GMAIL_REFRESH_TOKEN, grant_type: 'refresh_token' }) });
  if (!tokenResponse.ok) throw new Error('GMAIL_AUTH_FAILED');
  const token = await tokenResponse.json();
  if (!token.access_token) throw new Error('GMAIL_AUTH_FAILED');
  const subject = `=?UTF-8?B?${btoa(unescape(encodeURIComponent('รหัสยืนยัน LightFix')))}?=`;
  const message = [`From: ${GMAIL_SENDER}`, `To: ${recipient}`, `Subject: ${subject}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', btoa(unescape(encodeURIComponent(`รหัสยืนยัน LightFix ของคุณคือ ${code}\n\nห้ามบอกรหัสนี้กับผู้อื่น หากคุณไม่ได้ขอรหัส กรุณาเพิกเฉยต่ออีเมลนี้`)))].join('\r\n');
  const sendResponse = await fetcher(SEND_URL, { method: 'POST', headers: { authorization: `Bearer ${token.access_token}`, 'content-type': 'application/json' }, body: JSON.stringify({ raw: base64url(message) }) });
  if (!sendResponse.ok) throw new Error('GMAIL_SEND_FAILED');
}
