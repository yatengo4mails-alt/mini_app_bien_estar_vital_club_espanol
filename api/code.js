// api/code.js  (nuevo) POST {email} -> envía un código de 6 dígitos al correo.
import { randomInt } from 'node:crypto';
import { tokenConfigured } from '../lib/token.js';
import { hit, clientIp } from '../lib/limit.js';
import { rpc } from '../lib/db.js';
import { sendCode } from '../lib/mail.js';
import { EMAIL_RE, originOk, jsonBody, codeHash } from '../lib/auth.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!originOk(req)) return res.status(403).json({ error: 'Origen no permitido' });
  if (!tokenConfigured()) return res.status(500).json({ error: 'Servidor sin configurar' });
  if (!hit('code:' + clientIp(req), 10, 10 * 60 * 1000)) return res.status(429).json({ error: 'ip' });

  const body = jsonBody(req);
  const email = String((body && body.email) || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 200) return res.status(400).json({ error: 'correo' });

  try {
    const code = String(randomInt(0, 1000000)).padStart(6, '0');
    const r = await rpc('issue_code', { p_email: email, p_hash: codeHash(email, code), p_ttl_min: 10 });
    if (r === 'wait') return res.status(429).json({ error: 'wait' });
    if (r === 'hourly') return res.status(429).json({ error: 'hourly' });
    await sendCode(email, code);
    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('[code]', e.message);
    return res.status(502).json({ error: 'envio' });
  }
}
