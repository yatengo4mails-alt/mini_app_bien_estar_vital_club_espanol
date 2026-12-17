// api/verify.js  (nuevo)
//  A) POST {email, code, device, label}  -> verifica código, inicia prueba (una vez), registra dispositivo, entrega credencial.
//  B) POST {manage, device, label}       -> tras quitar un dispositivo (cuando había 3), registra este sin pedir otro código.
import { signToken, tokenConfigured } from '../lib/token.js';
import { hit, clientIp } from '../lib/limit.js';
import { rpc } from '../lib/db.js';
import { EMAIL_RE, UUID_RE, originOk, jsonBody, verifyToken, codeHash } from '../lib/auth.js';

async function finish(res, email, device, label) {
  const reg = await rpc('register_device', { p_email: email, p_device: device, p_label: label });
  if (reg === 'limit') {
    const devices = await rpc('list_devices', { p_email: email });
    return res.status(409).json({ error: 'limit', devices, manage: signToken(email, '', 10 * 60 * 1000, 'm') });
  }
  if (reg !== 'ok') return res.status(429).json({ error: reg }); // rate | conflict
  const st = (await rpc('account_state', { p_email: email }))[0] || { state: 'bloqueado', days_left: 0 };
  return res.status(200).json({ state: st.state, days_left: st.days_left, token: signToken(email, device) });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!originOk(req)) return res.status(403).json({ error: 'Origen no permitido' });
  if (!tokenConfigured()) return res.status(500).json({ error: 'Servidor sin configurar' });
  if (!hit('verify:' + clientIp(req), 30, 10 * 60 * 1000)) return res.status(429).json({ error: 'ip' });

  const b = jsonBody(req) || {};
  const device = String(b.device || '');
  const label = String(b.label || '').slice(0, 60);
  if (!UUID_RE.test(device)) return res.status(400).json({ error: 'dispositivo' });

  try {
    if (b.manage) {
      const c = verifyToken(String(b.manage));
      if (!c || c.s !== 'm') return res.status(401).json({ error: 'expirado' });
      return await finish(res, c.e, device, label);
    }
    const email = String(b.email || '').trim().toLowerCase();
    const code = String(b.code || '').trim();
    if (!EMAIL_RE.test(email) || email.length > 200 || !/^\d{6}$/.test(code)) return res.status(400).json({ error: 'datos' });
    const v = await rpc('verify_code', { p_email: email, p_hash: codeHash(email, code) });
    if (v !== 'ok') return res.status(401).json({ error: v }); // bad | expired | locked
    await rpc('start_trial', { p_email: email });             // no reinicia si ya existía
    return await finish(res, email, device, label);
  } catch (e) {
    console.error('[verify]', e.message);
    return res.status(500).json({ error: 'servidor' });
  }
}
