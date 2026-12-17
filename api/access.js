// api/access.js  (reemplaza al actual)
// POST con "Authorization: Bearer <credencial>" -> estado vigente (prueba | pagado | bloqueado) y credencial renovada (1 h).
// Acepta credenciales vencidas hasta 30 días: se vuelve a comprobar dispositivo y suscripción en la base de datos.
import { signToken, tokenConfigured } from '../lib/token.js';
import { hit, clientIp } from '../lib/limit.js';
import { rpc } from '../lib/db.js';
import { originOk, bearer, verifyToken, UUID_RE } from '../lib/auth.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!originOk(req)) return res.status(403).json({ error: 'Origen no permitido' });
  if (!tokenConfigured()) return res.status(500).json({ error: 'Servidor sin configurar' });
  if (!hit('access:' + clientIp(req), 60, 10 * 60 * 1000)) return res.status(429).json({ error: 'ip' });

  const c = verifyToken(bearer(req), 30 * 24 * 3600 * 1000);
  if (!c || c.s || !UUID_RE.test(c.d || '')) return res.status(401).json({ error: 'sesion' });
  try {
    const st = (await rpc('check_session', { p_email: c.e, p_device: c.d }))[0];
    if (!st || st.state === 'revocado') return res.status(401).json({ error: 'revocado' });
    return res.status(200).json({ state: st.state, days_left: st.days_left, token: signToken(c.e, c.d) });
  } catch (e) {
    console.error('[access]', e.message);
    return res.status(500).json({ error: 'servidor' });
  }
}
