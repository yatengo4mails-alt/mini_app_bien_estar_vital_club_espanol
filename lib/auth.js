// lib/auth.js  (nuevo) Utilidades comunes de los endpoints.
import { createHmac } from 'node:crypto';
import { verifyToken } from './token.js';

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Solo páginas de tu propio sitio
export function originOk(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
}

export function bearer(req) {
  const a = String(req.headers.authorization || '');
  return a.startsWith('Bearer ') ? a.slice(7) : '';
}

export function jsonBody(req) {
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { return null; } }
  return b && typeof b === 'object' ? b : {};
}

export { verifyToken };

// Hash del código ligado al correo (el código en claro nunca se guarda)
export const codeHash = (email, code) => createHmac('sha256', process.env.TOKEN_SECRET).update(email + ':' + code).digest('hex');
