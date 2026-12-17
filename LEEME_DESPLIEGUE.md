# BVC · Candados (prueba 14 días, código por correo, 3 dispositivos)

## Qué cambió
**Nuevos:** `lib/db.js`, `lib/auth.js`, `lib/mail.js`, `api/code.js`, `api/verify.js`, `api/devices.js`, `sprint1_candados.sql`
**Reemplazan:** `lib/token.js`, `api/access.js`, `api/chat.js` (solo se agregó la comprobación de dispositivo y estado; Gemini y modelos intactos), `index.html`
**Sin tocar:** `api/hotmart.js`, `lib/subs.js`, `lib/limit.js`, `vercel.json`, `package.json`, Bitácora, PDF, SOS, Carmen (prompt y modelos).
En `index.html`: nueva pantalla de acceso/bloqueo, tarjeta "Mi cuenta" (dentro de Guías), se retiró "Baila con Laura" (Aprende Ritmos Latinos), se eliminó la clave vieja (`ACCESS_HASH`).

## Despliegue (en este orden)
1. **Supabase → SQL Editor:** pega y ejecuta `sprint1_candados.sql`. Corre las pruebas P1–P4 del final (resultado esperado entre paréntesis) y la limpieza.
2. **Vercel → Settings → Environment Variables:** agrega `RESEND_API_KEY` (la pegas tú ahí, nunca en el chat). Opcional `MAIL_FROM`. Las demás ya existen (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TOKEN_SECRET, GEMINI_API_KEY, HOTMART_HOTTOK).
3. **GitHub:** crea una rama `candados` y sube TODOS los archivos de este paquete en un solo commit (las carpetas `api/` y `lib/` y `index.html`). Vercel genera una URL de vista previa de esa rama; prueba ahí.
4. **Prueba con tu correo** (ver lista abajo). Si todo bien, combina la rama a `main`.

## Rollback
- Vercel → Deployments → el despliegue anterior → **Promote to Production** (inmediato).
- El SQL solo agrega tablas y funciones; no hace falta deshacerlo. El index viejo NO funciona con el servidor nuevo (y al revés), por eso se revierte el despliegue completo.

## Prueba en vivo (10 min)
1. Entra con tu correo → llega el código → entras → Guías > Mi cuenta dice "te quedan 14 día(s)".
2. Pregunta algo a Carmen → responde.
3. En Supabase: `update accounts set trial_start = now() - interval '15 days' where email='TU_CORREO';` → recarga la app → sale "Se acabaron tus 14 días gratis…".
4. Compra real de prueba en Hotmart con ese mismo correo → toca "Ya pagué, desbloquear" (el aviso de Hotmart puede tardar unos minutos) → abre. Pide reembolso → vuelve a bloquear.
5. Entra desde 3 dispositivos; el 4.º debe pedir quitar uno.

## Pruebas realizadas (en mi entorno)
- SQL real en PostgreSQL 16 con roles anon/authenticated/service_role: anon no puede ejecutar funciones ni leer tablas; 8 altas simultáneas → exactamente 3 pasan; re-ejecutar el SQL no rompe nada.
- `tests/api_test.mjs`: 41/41 contra los endpoints reales (códigos, límites, 5 intentos, dispositivos, credenciales alteradas/vencidas, 402 en día 15, pago, cancelación, reembolso, base caída → 503).
- `tests/e2e.py`: 29/29 en Chromium real (registro, bloqueo, pago, 3 dispositivos, cerrar sesión, sin conexión).
- Bitácora, PDF/SOS y Carmen: texto idéntico byte a byte al de producción.

## Limitaciones (honestas)
- **No probado:** Resend real, Supabase real (solo su SQL en Postgres local), Hotmart real, Safari iPhone y Chrome Android.
- **Resend sin dominio:** solo entrega al correo de TU cuenta de Resend. Para clientes reales necesitas verificar un dominio (≈$10–15 USD/año).
- **Correo de pago distinto:** si el cliente paga en Hotmart con otro correo, no se desbloquea. La pantalla le pide usar el mismo.
- **Bitácora/PDF/SOS viven en el teléfono:** un usuario técnico puede ocultar la pantalla de bloqueo y seguir usándolos; Carmen (lo que cuesta dinero) sí se bloquea en el servidor. Cerrar eso requiere la "tercera capa" (no incluida).
- **Pruebas repetidas:** otro correo = otra prueba de 14 días. Solo se frena el abuso masivo (3 códigos/hora por correo).
- **Eventos de Hotmart duplicados o fuera de orden** (un aprobado viejo reactivando un reembolso) no se tocaron; es un frente aparte.
- Sin conexión: se permite hasta 3 días desde la última verificación, medido con el reloj del teléfono; el chat siempre exige servidor.
- Copiar el almacenamiento del teléfono clona el dispositivo; el tope de 3 lo limita.
- Antes de cobrar: Vercel Pro (Hobby no permite uso comercial) y evitar que Supabase gratis se pause por inactividad.
- Un usuario con 3 altas en 24 h debe esperar para cambiar de dispositivo (regla pedida).
