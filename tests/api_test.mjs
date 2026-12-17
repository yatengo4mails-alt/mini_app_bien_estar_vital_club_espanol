const B = 'http://localhost:3100', C = 'http://localhost:3101';
let ip = 0, pass = 0, fail = 0; const out = [];
const sql = async q => (await (await fetch(C + '/sql?q=' + encodeURIComponent(q))).json());
async function call(path, { method = 'POST', body, tok, origin } = {}) {
  const h = { 'content-type': 'application/json', 'x-forwarded-for': '10.0.' + (ip++ >> 8) + '.' + (ip & 255) };
  if (tok) h.authorization = 'Bearer ' + tok; if (origin) h.origin = origin;
  const r = await fetch(B + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let d = {}; try { d = await r.json(); } catch {} return { s: r.status, d };
}
const uuid = () => crypto.randomUUID();
function t(name, cond, extra) { cond ? pass++ : fail++; out.push((cond ? 'OK   ' : 'FALLA') + ' ' + name + (cond ? '' : '  -> ' + JSON.stringify(extra))); }
const lastCode = async to => { const a = await (await fetch(C + '/sent')).json(); return a.filter(x => x.to === to).pop()?.code; };
const age = () => sql("update login_codes set created_at = created_at - interval '2 hours'");
async function login(email, dev = uuid()) {
  const r1 = await call('/api/code', { body: { email } }); if (r1.s !== 200) return { r1, r2: {} };
  const code = await lastCode(email); const r2 = await call('/api/verify', { body: { email, code, device: dev, label: 'Prueba' } });
  return { r1, r2, dev, code, tok: r2.d.token };
}
await sql("truncate devices, login_codes, accounts, subscribers");

const A = 'ana@test.com'; const a = await login(A);
t('código enviado por correo (Resend simulado), 6 dígitos', a.r1.s === 200 && /^\d{6}$/.test(a.code), a.r1);
t('verificar código: estado prueba, 14 días, credencial', a.r2.s === 200 && a.r2.d.state === 'prueba' && a.r2.d.days_left === 14 && !!a.tok, a.r2);
t('el código no se guarda en claro', (await sql("select code_hash from login_codes where email='" + A + "'"))[0].code_hash !== a.code);
const reuse = await call('/api/verify', { body: { email: A, code: a.code, device: uuid(), label: 'x' } });
t('el mismo código no sirve dos veces', reuse.s === 401 && reuse.d.error === 'expired', reuse);
t('inicio de prueba guardado en el servidor', (await sql("select count(*) n from accounts where email='" + A + "'"))[0].n == 1);

const chat = (tok, extra = {}) => call('/api/chat', { tok, body: { prompt: 'hola' }, ...extra });
t('chat sin credencial: 401', (await chat('')).s === 401);
t('chat con credencial alterada: 401', (await chat(a.tok.slice(0, -3) + 'abc')).s === 401);
t('chat en prueba: 200', (await chat(a.tok)).s === 200);
t('chat desde otro origen: 403', (await chat(a.tok, { origin: 'https://malo.example' })).s === 403);
const m = await call('/api/verify', { body: { email: 'z@test.com', code: '000000', device: uuid() } });
t('código inexistente: 401 y no crea cuenta', m.s === 401 && (await sql("select count(*) n from accounts where email='z@test.com'"))[0].n == 0, m);

const R = 'rate@test.com'; await call('/api/code', { body: { email: R } });
const w = await call('/api/code', { body: { email: R } });
t('2.º código en menos de 1 min: 429 wait', w.s === 429 && w.d.error === 'wait', w);
const age2 = () => sql("update login_codes set created_at = created_at - interval '2 minutes'");
await age2(); await call('/api/code', { body: { email: R } }); await age2(); await call('/api/code', { body: { email: R } }); await age2();
const h4 = await call('/api/code', { body: { email: R } });
t('4.º código en una hora: 429 hourly', h4.s === 429 && h4.d.error === 'hourly', h4);
const bad = 'bad@test.com'; await call('/api/code', { body: { email: bad } });
let last; for (let i = 0; i < 5; i++) last = await call('/api/verify', { body: { email: bad, code: '123456', device: uuid() } });
t('5 intentos erróneos bloquean el código', last.s === 401 && last.d.error === 'locked', last);
const lc = await call('/api/verify', { body: { email: bad, code: await lastCode(bad), device: uuid() } });
t('con el código bloqueado ni el correcto entra', lc.s === 401, lc);
t('correo inválido: 400', (await call('/api/code', { body: { email: 'no-es-correo' } })).s === 400);
t('GET /api/code: 405', (await call('/api/code', { method: 'GET' })).s === 405);

const E = 'dev@test.com'; const d1 = await login(E); await age(); const d2 = await login(E); await age(); const d3 = await login(E); await age(); const d4x = await login(E);
t('4.º dispositivo el MISMO día: 429 rate (3 altas en 24 h)', d4x.r2.s === 429 && d4x.r2.d.error === 'rate', d4x.r2);
await sql("update devices set registered_at = now() - interval '2 days'"); await age();
const d4 = await login(E);
t('3 dispositivos entran', [d1, d2, d3].every(x => x.r2.s === 200), [d1.r2, d2.r2, d3.r2]);
t('4.º dispositivo: 409 limit con lista y credencial de gestión', d4.r2.s === 409 && d4.r2.d.devices.length === 3 && !!d4.r2.d.manage, d4.r2);
t('credencial de gestión NO sirve para el chat', (await chat(d4.r2.d.manage)).s === 401);
const rv = await call('/api/devices', { tok: d4.r2.d.manage, body: { revoke: d1.dev } });
t('quitar dispositivo con credencial de gestión', rv.s === 200 && rv.d.devices.length === 2, rv);
const d4b = await call('/api/verify', { body: { manage: d4.r2.d.manage, device: d4.dev, label: 'nuevo' } });
t('el 4.º entra tras quitar uno (sin otro código)', d4b.s === 200 && !!d4b.d.token, d4b);
t('dispositivo quitado: chat 401', (await chat(d1.tok)).s === 401);
t('dispositivo quitado: no renueva en /api/access', (await call('/api/access', { tok: d1.tok })).d.error === 'revocado');
t('los demás siguen funcionando', (await chat(d2.tok)).s === 200 && (await chat(d4b.d.token)).s === 200);
const dl = await call('/api/devices', { method: 'GET', tok: d2.tok });
t('Mis dispositivos: lista 3 y marca el actual', dl.s === 200 && dl.d.devices.length === 3 && dl.d.current === d2.dev, dl);
const back = await call('/api/verify', { body: { manage: d4.r2.d.manage, device: d1.dev, label: 'viejo' } });
t('reactivar el revocado no esquiva el límite (limit/rate)', back.s === 409 || back.s === 429, back);

const CE = 'conc@test.com'; await call('/api/code', { body: { email: CE } }); const code = await lastCode(CE);
const rs = await Promise.all(Array.from({ length: 8 }, () => call('/api/verify', { body: { email: CE, code, device: uuid(), label: 'c' } })));
t('8 verificaciones simultáneas con el mismo código: solo 1 entra', rs.filter(r => r.s === 200).length === 1, rs.map(r => r.s));

process.env.TOKEN_SECRET = 'x'.repeat(40);
const { signToken } = await import('/tmp/stage/lib/token.js');
t('credencial sin dispositivo (formato viejo): chat 401', (await chat(signToken(A, '', 3600000))).s === 401);
const old = signToken(A, a.dev, -5 * 86400000);
t('credencial vencida hace 5 días: chat 401 pero /api/access renueva', (await chat(old)).s === 401 && (await call('/api/access', { tok: old })).s === 200);
t('credencial vencida hace 31 días: no se renueva', (await call('/api/access', { tok: signToken(A, a.dev, -31 * 86400000) })).s === 401);
t('/api/access viejo (GET ?email=) ya no entrega nada', (await call('/api/access?email=' + A, { method: 'GET' })).s === 405);

await sql("update accounts set trial_start = now() - interval '15 days' where email='" + A + "'");
const c402 = await chat(a.tok); t('día 15: chat bloqueado (402) en el servidor', c402.s === 402, c402);
const ac = await call('/api/access', { tok: a.tok }); t('día 15: /api/access informa bloqueado', ac.d.state === 'bloqueado', ac);
await sql("insert into subscribers(email,status,plan,active_until) values ('" + A + "','active','monthly', now()+interval '30 days')");
t('tras pagar (Hotmart escribe subscribers): chat 200', (await chat(ac.d.token)).s === 200);
t('estado pagado', (await call('/api/access', { tok: a.tok })).d.state === 'pagado');
await sql("update subscribers set status='cancelled' where email='" + A + "'");
t('cancelada pero con vigencia pagada: sigue activa', (await chat(a.tok)).s === 200);
await sql("update subscribers set status='refunded', active_until = now() where email='" + A + "'");
t('reembolso/vencida: vuelve a bloquear', (await chat(a.tok)).s === 402);
await age(); const rl = await login(A, a.dev);
t('volver a registrarse con el mismo correo NO reinicia los 14 días', rl.r2.d.state === 'bloqueado', rl.r2);
await fetch(C + '/dbdown?v=1'); const dn = await chat(d2.tok);
t('si la base falla, el chat se cierra (503)', dn.s === 503, dn); await fetch(C + '/dbdown?v=0');
await age(); await call('/api/code', { body: { email: 'MAYUS@Test.com' } }); const mc = await lastCode('mayus@test.com'); const up = { r2: await call('/api/verify', { body: { email: 'MAYUS@Test.com', code: mc, device: uuid() } }) };
t('correo en mayúsculas se normaliza', up.r2.s === 200 && (await sql("select email from accounts where email='mayus@test.com'")).length === 1, up.r2);
console.log(out.join('\n')); console.log('\nTOTAL: ' + pass + ' OK, ' + fail + ' fallas'); process.exit(fail ? 1 : 0);
