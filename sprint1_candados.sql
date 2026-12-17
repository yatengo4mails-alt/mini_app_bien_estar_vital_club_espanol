-- BVC Sprint 1 (v2): prueba 14 días, códigos por correo, dispositivos
-- Solo AGREGA tablas y funciones. No modifica la tabla subscribers (solo la lee).
-- Ejecutar completo en Supabase > SQL Editor > Run. Se puede volver a ejecutar sin romper nada.

-- 1) Cuentas: el inicio de la prueba vive en el servidor
create table if not exists public.accounts (
  email       text primary key,
  trial_start timestamptz not null default now(),
  created_at  timestamptz not null default now()
);

-- 2) Códigos de 6 dígitos (solo se guarda el hash)
create table if not exists public.login_codes (
  id         bigserial primary key,
  email      text not null,
  code_hash  text not null,
  expires_at timestamptz not null,
  attempts   int not null default 0,
  used       boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists login_codes_email_idx on public.login_codes (email, created_at desc);

-- 3) Dispositivos. registered_at = última ALTA (nueva o reactivación): es lo que cuenta para el límite de 24 h
create table if not exists public.devices (
  id            uuid primary key,
  email         text not null,
  label         text,
  revoked       boolean not null default false,
  created_at    timestamptz not null default now(),
  registered_at timestamptz not null default now(),
  last_seen     timestamptz not null default now()
);
alter table public.devices add column if not exists registered_at timestamptz not null default now();
create index if not exists devices_email_idx on public.devices (email);

-- 4) Seguridad de tablas: RLS activo, sin políticas, y sin permisos para las llaves públicas
alter table public.accounts    enable row level security;
alter table public.login_codes enable row level security;
alter table public.devices     enable row level security;
revoke all on public.accounts, public.login_codes, public.devices from public, anon, authenticated;
revoke all on sequence public.login_codes_id_seq from public, anon, authenticated;

-- 5) Iniciar prueba (una sola vez por correo; si ya existe NO la reinicia)
create or replace function public.start_trial(p_email text)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare t timestamptz;
begin
  p_email := lower(trim(p_email));
  insert into accounts (email) values (p_email) on conflict (email) do nothing;
  select trial_start into t from accounts where email = p_email;
  return t;
end $$;

-- 6) Estado calculado por el servidor: prueba | pagado | bloqueado (lee subscribers.active_until)
create or replace function public.account_state(p_email text)
returns table (state text, days_left int) language plpgsql security definer set search_path = public as $$
declare t timestamptz; paid timestamptz;
begin
  p_email := lower(trim(p_email));
  select trial_start into t from accounts where email = p_email;
  select active_until into paid from subscribers where email = p_email;
  if paid is not null and paid > now() then
    return query select 'pagado'::text, 0;
  elsif t is not null and t + interval '14 days' > now() then
    return query select 'prueba'::text, ceil(extract(epoch from (t + interval '14 days' - now())) / 86400)::int;
  else
    return query select 'bloqueado'::text, 0;
  end if;
end $$;

-- 7) Alta de dispositivo con candado por correo (seguro ante peticiones simultáneas)
--    Devuelve: ok | rate (3 altas o reactivaciones en 24 h) | limit (ya hay 3 activos, de hace más de 24 h) | conflict (ese id es de otro correo)
--    Reactivar un dispositivo revocado cuenta como alta nueva: ya no esquiva el límite de 24 h.
create or replace function public.register_device(p_email text, p_device uuid, p_label text)
returns text language plpgsql security definer set search_path = public as $$
declare n int; recent int; owner text; was_revoked boolean;
begin
  p_email := lower(trim(p_email));
  perform pg_advisory_xact_lock(hashtext(p_email));
  select email, revoked into owner, was_revoked from devices where id = p_device;
  if owner is not null and owner <> p_email then return 'conflict'; end if;
  if owner is not null and not was_revoked then
    update devices set last_seen = now() where id = p_device;
    return 'ok';
  end if;
  -- Primero el límite de 24 h: si ya hubo 3 altas hoy, quitar un dispositivo no ayudaría, así que se avisa 'rate'.
  select count(*) into recent from devices where email = p_email and registered_at > now() - interval '24 hours';
  if recent >= 3 then return 'rate'; end if;
  select count(*) into n from devices where email = p_email and not revoked;
  if n >= 3 then return 'limit'; end if;
  if owner is null then
    insert into devices (id, email, label) values (p_device, p_email, left(coalesce(p_label,''), 60));
  else
    update devices set revoked = false, registered_at = now(), last_seen = now(),
           label = coalesce(nullif(left(coalesce(p_label,''), 60), ''), label)
     where id = p_device;
  end if;
  return 'ok';
end $$;

-- 8) Quitar un dispositivo propio
create or replace function public.revoke_device(p_email text, p_device uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare c int;
begin
  p_email := lower(trim(p_email));
  perform pg_advisory_xact_lock(hashtext(p_email));
  update devices set revoked = true where id = p_device and email = p_email and not revoked;
  get diagnostics c = row_count;
  return c > 0;
end $$;

create or replace function public.list_devices(p_email text)
returns table (id uuid, label text, registered_at timestamptz, last_seen timestamptz)
language sql security definer set search_path = public as $$
  select id, label, registered_at, last_seen from devices
  where email = lower(trim(p_email)) and not revoked order by registered_at;
$$;

-- 9) Sesión: dispositivo activo + estado, en una sola consulta (la usa chat.js en cada mensaje)
--    state: prueba | pagado | bloqueado | revocado
create or replace function public.check_session(p_email text, p_device uuid)
returns table (state text, days_left int) language plpgsql security definer set search_path = public as $$
begin
  p_email := lower(trim(p_email));
  if not exists (select 1 from devices where id = p_device and email = p_email and not revoked) then
    return query select 'revocado'::text, 0;
    return;
  end if;
  return query select * from account_state(p_email);
end $$;

-- 10) Códigos por correo. Límites: 1 por minuto y 3 por hora. Devuelve ok | wait | hourly
create or replace function public.issue_code(p_email text, p_hash text, p_ttl_min int default 10)
returns text language plpgsql security definer set search_path = public as $$
begin
  p_email := lower(trim(p_email));
  perform pg_advisory_xact_lock(hashtext('code:' || p_email));
  delete from login_codes where created_at < now() - interval '1 day';
  if exists (select 1 from login_codes where email = p_email and created_at > now() - interval '1 minute') then
    return 'wait';
  end if;
  if (select count(*) from login_codes where email = p_email and created_at > now() - interval '1 hour') >= 3 then
    return 'hourly';
  end if;
  update login_codes set used = true where email = p_email and not used;   -- el código anterior deja de servir
  insert into login_codes (email, code_hash, expires_at) values (p_email, p_hash, now() + make_interval(mins => p_ttl_min));
  return 'ok';
end $$;

-- 11) Verificar código: un solo uso, 10 min, máximo 5 intentos. Devuelve ok | bad | expired | locked
create or replace function public.verify_code(p_email text, p_hash text)
returns text language plpgsql security definer set search_path = public as $$
declare r login_codes%rowtype;
begin
  p_email := lower(trim(p_email));
  perform pg_advisory_xact_lock(hashtext('code:' || p_email));
  select * into r from login_codes where email = p_email and not used order by created_at desc limit 1 for update;
  if not found or r.expires_at < now() then return 'expired'; end if;
  if r.attempts >= 5 then return 'locked'; end if;
  if r.code_hash = p_hash then
    update login_codes set used = true where id = r.id;
    return 'ok';
  end if;
  update login_codes set attempts = attempts + 1, used = (attempts + 1 >= 5) where id = r.id;
  return case when r.attempts + 1 >= 5 then 'locked' else 'bad' end;
end $$;

-- 12) SOLO service_role puede ejecutar las funciones (las llaves públicas anon/authenticated no)
revoke all on function public.start_trial(text)                   from public, anon, authenticated;
revoke all on function public.account_state(text)                 from public, anon, authenticated;
revoke all on function public.register_device(text, uuid, text)   from public, anon, authenticated;
revoke all on function public.revoke_device(text, uuid)           from public, anon, authenticated;
revoke all on function public.list_devices(text)                  from public, anon, authenticated;
revoke all on function public.check_session(text, uuid)           from public, anon, authenticated;
revoke all on function public.issue_code(text, text, int)         from public, anon, authenticated;
revoke all on function public.verify_code(text, text)             from public, anon, authenticated;
grant execute on function public.start_trial(text)                 to service_role;
grant execute on function public.account_state(text)               to service_role;
grant execute on function public.register_device(text, uuid, text) to service_role;
grant execute on function public.revoke_device(text, uuid)         to service_role;
grant execute on function public.list_devices(text)                to service_role;
grant execute on function public.check_session(text, uuid)         to service_role;
grant execute on function public.issue_code(text, text, int)       to service_role;
grant execute on function public.verify_code(text, text)           to service_role;

-- 13) Que la API de Supabase vea las funciones nuevas de inmediato
notify pgrst, 'reload schema';

-- =====================================================================
-- PRUEBAS. Ejecútalas DESPUÉS, una por una, en el SQL Editor. Resultado esperado entre paréntesis.
-- =====================================================================
-- P1 permisos (las 8 filas deben decir anon=false, auth=false, service=true, definer=true):
-- select p.proname, has_function_privilege('anon', p.oid,'execute') anon, has_function_privilege('authenticated', p.oid,'execute') auth,
--        has_function_privilege('service_role', p.oid,'execute') service, p.prosecdef definer
--   from pg_proc p join pg_namespace n on n.oid=p.pronamespace
--  where n.nspname='public' and p.proname in ('start_trial','account_state','register_device','revoke_device','list_devices','check_session','issue_code','verify_code') order by 1;
--
-- P2 prueba y bloqueo:
-- select start_trial('prueba@test.com');  -- (fecha de hoy)
-- select start_trial('prueba@test.com');  -- (la MISMA fecha: no reinicia)
-- select * from account_state('prueba@test.com');   -- (prueba, 14)
-- select * from account_state('nadie@test.com');    -- (bloqueado, 0)
-- update accounts set trial_start = now() - interval '15 days' where email='prueba@test.com';
-- select * from account_state('prueba@test.com');   -- (bloqueado, 0)
-- insert into subscribers (email,status,active_until) values ('prueba@test.com','active', now()+interval '30 days')
--   on conflict (email) do update set active_until = excluded.active_until;
-- select * from account_state('prueba@test.com');   -- (pagado, 0)
--
-- P3 dispositivos (uuid fijos para poder reutilizarlos):
-- select register_device('d@test.com','00000000-0000-0000-0000-000000000001','tel 1');  -- (ok)
-- select register_device('d@test.com','00000000-0000-0000-0000-000000000002','tel 2');  -- (ok)
-- select register_device('d@test.com','00000000-0000-0000-0000-000000000003','tel 3');  -- (ok)
-- select register_device('d@test.com', gen_random_uuid(),'tel 4');                      -- (rate: 3 altas hoy)
-- update devices set registered_at = now()-interval '2 days' where email='d@test.com';  -- (simula que pasó un día)
-- select register_device('d@test.com', gen_random_uuid(),'tel 4');                      -- (limit: ya hay 3 activos)
-- select revoke_device('d@test.com','00000000-0000-0000-0000-000000000001');            -- (true)
-- select register_device('d@test.com','00000000-0000-0000-0000-000000000001','tel 1');  -- (ok: reactivar cuenta como alta; hay lugar y no hay 3 altas en 24 h)
-- select revoke_device('d@test.com','00000000-0000-0000-0000-000000000002');            -- (true)
-- select register_device('d@test.com', gen_random_uuid(),'tel 5');                      -- (ok: 2.ª alta en 24 h)
-- select revoke_device('d@test.com','00000000-0000-0000-0000-000000000003');            -- (true)
-- select register_device('d@test.com', gen_random_uuid(),'tel 6');                      -- (ok: 3.ª alta en 24 h)
-- select revoke_device('d@test.com','00000000-0000-0000-0000-000000000001');            -- (true)
-- select register_device('d@test.com','00000000-0000-0000-0000-000000000001','tel 1');  -- (rate: reactivar el revocado cuenta como 4.ª alta en 24 h)
-- select register_device('otro@test.com','00000000-0000-0000-0000-000000000002','x');   -- (conflict: ese id es de otro correo)
-- select * from check_session('d@test.com', gen_random_uuid());                         -- (revocado, 0)
--
-- P4 códigos (el hash es cualquier texto en la prueba):
-- select issue_code('c@test.com','h1');   -- (ok)
-- select issue_code('c@test.com','h2');   -- (wait)
-- select verify_code('c@test.com','mal'); -- (bad)   -- repite 4 veces más: la 5.ª da (locked)
-- select verify_code('c@test.com','h1');  -- (locked o expired: el código ya no sirve)
-- update login_codes set created_at = now()-interval '2 minutes' where email='c@test.com';
-- select issue_code('c@test.com','h3');   -- (ok)
-- select verify_code('c@test.com','h3');  -- (ok)
-- select verify_code('c@test.com','h3');  -- (expired: un solo uso)
--
-- Limpieza:
-- delete from devices where email in ('d@test.com','otro@test.com');
-- delete from login_codes where email='c@test.com';
-- delete from accounts where email in ('prueba@test.com','d@test.com');
-- delete from subscribers where email='prueba@test.com';
