// api/devices.js  (nuevo) GET -> lista tus dispositivos; POST {revoke: id} -> quita uno. Credencial normal o de gestión ('m').
import { tokenConfigured } from '../lib/token.js';
import { hit, clientIp } from '../lib/limit.js';
import { rpc } from '../lib/db.js';
import { originOk, bearer, verifyToken, jsonBody, UUID_RE } from '../lib/auth.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!originOk(req)) return res.status(403).json({ error: 'Origen no permitido' });
  if (!tokenConfigured()) return res.status(500).json({ error: 'Servidor sin configurar' });
  if (!hit('dev:' + clientIp(req), 60, 10 * 60 * 1000)) return res.status(429).json({ error: 'ip' });

  const c = verifyToken(bearer(req));
  if (!c) return res.status(401).json({ error: 'sesion' });
  try {
    if (c.s !== 'm') { // credencial normal: su dispositivo debe seguir activo
      const st = (await rpc('check_session', { p_email: c.e, p_device: c.d }))[0];
      if (!st || st.state === 'revocado') return res.status(401).json({ error: 'revocado' });
    }
    if (req.method === 'POST') {
      const id = String((jsonBody(req) || {}).revoke || '');
      if (!UUID_RE.test(id)) return res.status(400).json({ error: 'id' });
      await rpc('revoke_device', { p_email: c.e, p_device: id });
    }
    const devices = await rpc('list_devices', { p_email: c.e });
    return res.status(200).json({ devices, current: c.d || null });
  } catch (e) {
    console.error('[devices]', e.message);
    return res.status(500).json({ error: 'servidor' });
  }
}
