import { verifyToken, tokenConfigured } from '../lib/token.js';
import { hit } from '../lib/limit.js';
import { rpc } from '../lib/db.js';
import { UUID_RE } from '../lib/auth.js';
import { openStream } from '../lib/llm.js';
import { sendAlert } from '../lib/mail.js';

// Límites de uso de Carmen (se ajustan con variables de Vercel, sin tocar código)
const intEnv = (k, d) => { const n = parseInt(process.env[k], 10); return Number.isFinite(n) && n >= 0 ? n : d; };
const LIMIT_TRIAL = () => intEnv('CARMEN_LIMIT_TRIAL', 30);   // mensajes por día en la prueba gratis
const LIMIT_PAID = () => intEnv('CARMEN_LIMIT_PAID', 40);     // mensajes por día con suscripción
const DAILY_GLOBAL = () => intEnv('CARMEN_DAILY_GLOBAL', 1500); // tope de mensajes de TODOS al día (protege tu factura)
const PROMPT_START = () => process.env.CARMEN_PROMPT_START || 'Eres Carmen,'; // la app siempre manda este inicio

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!tokenConfigured()) {
    return res.status(500).json({ error: 'TOKEN_SECRET no configurada en Vercel' });
  }
  res.setHeader('Cache-Control', 'no-store');

  // 1) Solo páginas de tu propio sitio (frena el uso desde otros sitios web)
  const origin = req.headers.origin;
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { /* origen inválido */ }
    if (host !== req.headers.host) return res.status(403).json({ error: 'Origen no permitido' });
  }

  // 2) Credencial firmada ligada a correo + dispositivo (la entregan /api/verify y /api/access)
  const auth = String(req.headers.authorization || '');
  const claims = verifyToken(auth.startsWith('Bearer ') ? auth.slice(7) : '');
  if (!claims || claims.s || !UUID_RE.test(claims.d || '')) return res.status(401).json({ error: 'No autorizado' });

  // 3) Límite por usuario (ráfagas)
  if (!hit('chat:' + claims.e, 30, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Demasiadas consultas seguidas. Espera unos minutos.' });
  }

  let sessionState = 'prueba';
  // 3b) Dispositivo vigente y estado (prueba / pagado / bloqueado) comprobados en el servidor en CADA mensaje
  try {
    const st = (await rpc('check_session', { p_email: claims.e, p_device: claims.d }))[0];
    if (!st || st.state === 'revocado') return res.status(401).json({ error: 'revocado' });
    if (st.state === 'bloqueado') return res.status(402).json({ error: 'bloqueado' });
    sessionState = st.state;
  } catch (e) {
    console.error('[chat] no se pudo verificar acceso:', e.message);
    return res.status(503).json({ error: 'No pudimos verificar tu acceso. Inténtalo de nuevo.' }); // cierra por seguridad
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (e) {
      return res.status(400).json({ error: 'JSON inválido en el cuerpo de la petición' });
    }
  }

  const prompt = body && body.prompt;
  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'Falta el campo "prompt" (string)' });
  }
  if (prompt.length > 3000) {
    return res.status(400).json({ error: 'Mensaje demasiado largo' });
  }
  // Solo se acepta el formato de Carmen (evita que alguien use tu servicio como un Gemini gratis con otro texto)
  if (!prompt.startsWith(PROMPT_START()) || !prompt.includes('<consulta>')) {
    return res.status(400).json({ error: 'Formato no permitido' });
  }

  // 3c) Límite diario por persona y tope global del día (contados en la base; se cuenta ANTES de llamar al modelo)
  const limit = sessionState === 'pagado' ? LIMIT_PAID() : LIMIT_TRIAL();
  let used = 0;
  try {
    const q = (await rpc('chat_consume', { p_email: claims.e, p_limit: limit, p_cap: DAILY_GLOBAL() }))[0];
    if (!q) throw new Error('sin respuesta');
    if (q.result === 'user') return res.status(429).json({ error: 'limite_diario', limit, used: q.used });
    if (q.result === 'global') {
      console.error('[chat] tope global diario alcanzado');
      return res.status(503).json({ error: 'limite_global' });
    }
    used = q.used;
    if (q.alert) sendAlert('Carmen: 80 % del tope diario', 'Hoy ya se usó el 80 % del tope diario de mensajes de Carmen (' + q.total + ' de ' + DAILY_GLOBAL() + '). Si es uso normal, sube CARMEN_DAILY_GLOBAL en Vercel; si no, revisa si hay abuso.');
  } catch (e) {
    console.error('[chat] no se pudo contar el uso:', e.message);
    return res.status(503).json({ error: 'No pudimos verificar tu acceso. Inténtalo de nuevo.' }); // cierra por seguridad
  }
  res.setHeader('x-carmen-left', String(Math.max(limit - used, 0)));

  // 4) Modelo: primer fragmento rápido, respaldo en paralelo (lib/llm.js). Con stream:true el texto llega mientras se genera.
  const abortClient = new AbortController();
  res.on('close', () => abortClient.abort());
  let s;
  try {
    s = await openStream(prompt, abortClient.signal);
  } catch (e) {
    console.error('[chat] sin respuesta del modelo:', e.message);
    try { await rpc('chat_refund', { p_email: claims.e }); } catch { /* no se pudo devolver el mensaje; no es crítico */ }
    return res.status([429, 500, 502, 503, 504].includes(e.status) ? e.status : 502).json({ error: 'Carmen no respondió a tiempo' });
  }
  res.setHeader('x-model-used', s.model);

  if (!(body && body.stream === true)) { // modo sin streaming (compatibilidad): { text }
    let text = s.first;
    try { for await (const t of s.rest) text += t; } catch (e) { console.error('[chat] corte a mitad:', e.message); }
    s.cancel();
    return res.status(200).json({ text });
  }

  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
  const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
  try {
    send({ t: s.first });
    for await (const t of s.rest) send({ t });
    send({ done: true });
  } catch (e) {
    console.error('[chat] corte a mitad:', e.message);
    send({ error: true });
  }
  s.cancel();
  res.end();
}
