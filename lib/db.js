// lib/db.js  (nuevo) Llama funciones SQL de Supabase con la llave de servidor. Nunca se usa desde el navegador.
export async function rpc(name, args) {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Faltan SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY');
  const r = await fetch(url + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) throw new Error('Supabase rpc ' + name + ' ' + r.status + ': ' + (await r.text()).slice(0, 200));
  return r.json();
}
