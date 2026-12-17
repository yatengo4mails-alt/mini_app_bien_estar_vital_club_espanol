// lib/token.js  (reemplaza al actual)
// Credencial firmada (HMAC-SHA256) ligada a correo + dispositivo. Solo tu servidor puede crearla.
// Campos: e = correo, d = id del dispositivo, x = vencimiento, s = alcance ('' normal, 'm' = solo gestionar dispositivos)
import { createHmac, timingSafeEqual } from 'node:crypto';

const b64 = (s) => Buffer.from(s).toString('base64url');

function secret() {
  const s = process.env.TOKEN_SECRET;
  if (!s || s.length < 32) throw new Error('TOKEN_SECRET falta o tiene menos de 32 caracteres');
  return s;
}

export function tokenConfigured() {
  return !!process.env.TOKEN_SECRET && process.env.TOKEN_SECRET.length >= 32;
}

export function signToken(email, device, ttlMs = 3600 * 1000, scope = '') {
  const payload = b64(JSON.stringify({ e: email, d: device || '', x: Date.now() + ttlMs, s: scope }));
  const sig = createHmac('sha256', secret()).update(payload).digest('base64url');
  return payload + '.' + sig;
}

// graceMs: tolerancia sobre el vencimiento (solo /api/access la usa para renovar; el servidor
// vuelve a comprobar dispositivo y suscripción en la base de datos antes de emitir uno nuevo).
export function verifyToken(token, graceMs = 0) {
  try {
    const [payload, sig] = String(token || '').split('.');
    if (!payload || !sig) return null;
    const good = createHmac('sha256', secret()).update(payload).digest('base64url');
    const a = Buffer.from(sig), b = Buffer.from(good);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!data.e || !(data.x + graceMs > Date.now())) return null;
    return data;
  } catch {
    return null;
  }
}
