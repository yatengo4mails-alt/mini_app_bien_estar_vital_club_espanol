// Servidor de pruebas: monta los endpoints REALES (api/*.js) sobre Postgres local; Resend y Gemini simulados.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import pg from 'pg';
const ROOT = process.env.BVC || '/mnt/user-data/outputs/bvc';
const pool = new pg.Pool({ host: '/tmp/pg', port: 5433, user: 'claude', database: 'postgres' });
const ARGS = { start_trial:['p_email'], account_state:['p_email'], register_device:['p_email','p_device','p_label'], revoke_device:['p_email','p_device'],
  list_devices:['p_email'], check_session:['p_email','p_device'], issue_code:['p_email','p_hash','p_ttl_min'], verify_code:['p_email','p_hash'] };
export const state = { sent: [], dbDown: false, gemini: 0 };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opt = {}) => {
  url = String(url);
  const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { 'content-type': 'application/json' } });
  if (url.startsWith('http://supa.test/rest/v1/rpc/')) {
    if (state.dbDown) return J({ message: 'down' }, 500);
    const fn = url.split('/rpc/')[1]; const a = JSON.parse(opt.body); const names = ARGS[fn];
    const q = await pool.query('select * from public.' + fn + '(' + names.map((_, i) => '$' + (i + 1)).join(',') + ')', names.map(n => a[n]));
    const rows = q.rows; const scalar = rows.length === 1 && Object.keys(rows[0]).length === 1 && ['start_trial','register_device','revoke_device','issue_code','verify_code'].includes(fn);
    return J(scalar ? Object.values(rows[0])[0] : rows);
  }
  if (url.startsWith('https://api.resend.com/emails')) { const b = JSON.parse(opt.body); state.sent.push({ to: b.to[0], text: b.text, code: (b.text.match(/\b(\d{6})\b/) || [])[1] }); return J({ id: 'x' }); }
  if (url.includes('generativelanguage.googleapis.com')) { state.gemini++; return J({ candidates: [{ content: { parts: [{ text: 'Hola, soy Carmen (prueba).' }] } }] }); }
  return realFetch(url, opt);
};
Object.assign(process.env, { SUPABASE_URL: 'http://supa.test', SUPABASE_SERVICE_ROLE_KEY: 'k', TOKEN_SECRET: 'x'.repeat(40), RESEND_API_KEY: 'r', GEMINI_API_KEY: 'g' });
const routes = {}; for (const f of fs.readdirSync(ROOT + '/api')) routes['/api/' + f.replace('.js', '')] = (await import(ROOT + '/api/' + f)).default;
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); const h = routes[u.pathname];
  if (!h) { const f = u.pathname === '/' ? '/index.html' : u.pathname; const p = path.join(ROOT, f);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) { res.setHeader('content-type', f.endsWith('.html') ? 'text/html' : 'application/octet-stream'); return res.end(fs.readFileSync(p)); }
    res.statusCode = 404; return res.end('nf'); }
  let raw = ''; for await (const c of req) raw += c;
  req.body = raw ? (() => { try { return JSON.parse(raw); } catch { return raw; } })() : undefined; req.query = Object.fromEntries(u.searchParams);
  res.status = c => { res.statusCode = c; return res; }; res.json = o => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
  try { await h(req, res); } catch (e) { res.statusCode = 500; res.end(JSON.stringify({ crash: e.message })); }
});
// control para pruebas
const ctl = http.createServer(async (req, res) => { const u = new URL(req.url, 'http://x'); res.setHeader('content-type','application/json');
  if (u.pathname === '/sent') return res.end(JSON.stringify(state.sent));
  if (u.pathname === '/dbdown') { state.dbDown = u.searchParams.get('v') === '1'; return res.end('{}'); }
  if (u.pathname === '/sql') { const q = await pool.query(u.searchParams.get('q')); return res.end(JSON.stringify(q.rows)); }
  if (u.pathname === '/gemini') return res.end(JSON.stringify(state.gemini)); });
server.listen(3100, () => console.log('listo')); ctl.listen(3101);
