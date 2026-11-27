# Panel /admin: acceso y seguridad

Estado (2026-11-27): acceso y secciones de la tienda hechos y probados en local con Supabase Auth (GoTrue) real. **Reales**: Pedidos tienda, Inventario tienda, Alertas, Personal y "Tu contraseña". **De ejemplo** (boletería): Resumen, Ventas, Inventario, Compradores, Puerta.

## Secciones reales y quién las ve

| Sección | Rol mínimo | Qué hace |
|---|---|---|
| Pedidos tienda | ops | Lista con filtros (por despachar, revisar, sin pagar, enviados), búsqueda, detalle con comprador y dirección (abrirlo queda en bitácora), despacho: preparar → enviar con transportadora y guía → entregar / devuelto. Un pedido en revisión no se envía. Exportar pagados: admin+ (queda en bitácora). |
| Revisiones | admin | Cerrar la revisión de un pedido (pago tardío, cobro doble, monto distinto) con una nota obligatoria. |
| Inventario tienda | readonly ve · ops ajusta stock · admin cambia cupo de preventa | Stock físico, reservado, disponible y vendido por talla. El cupo no puede quedar debajo de lo comprometido. |
| Correos | ops | Copia exacta de cada correo enviado (confirmación, aviso de venta, va en camino) y qué pasó después según Resend: entregado, demorado, rebotado, spam, abierto. La vista previa va en un iframe con `sandbox` vacío (el HTML no ejecuta nada ni toca la sesión). Abrir un correo queda en la bitácora. |
| Alertas | admin | Las mismas de Telegram; marcar como resueltas. |
| Personal | admin | Ver arriba. |

Pruebas de estas secciones: 39/40 (la que falta fue un dato que quedó de una corrida anterior, no del código): solo lectura no ve pedidos; la lista no trae documento ni teléfono; transiciones inválidas, envío sin guía, despachar sin pagar o en revisión → rechazados; ops no cierra revisiones, no exporta, no cambia el cupo, no ve alertas; el stock baja solo al pagar; todo cambio queda en la bitácora con quién lo hizo.

## Cómo se entra

1. **Correo + contraseña** → el Worker los verifica con Supabase Auth.
2. **Código TOTP** de una app autenticadora (Google Authenticator, Microsoft Authenticator, 1Password). Es **obligatorio para todos**.
3. El Worker crea una **sesión propia del panel** y el navegador recibe una cookie. Ningún token de Supabase llega al navegador; los que se usaron se revocan al terminar.

Primera vez (o después de que un admin reinicie el TOTP): en el paso 2 aparece un QR para vincular la app.

## Capas de seguridad

| Riesgo | Defensa |
|---|---|
| Alguien se registra solo | No hay registro: solo invitación desde el panel. Además hay que **apagar "Allow new users to sign up"** en Supabase (ver abajo). |
| Contraseña robada | No basta: falta el TOTP. Y nadie puede vincular una app nueva salvo que un admin lo haya habilitado (al invitar o al reiniciar). Si alguien lo intenta, alerta 🟠 por Telegram. |
| Fuerza bruta | 5 fallos por correo o 20 por conexión en 15 min → bloqueo de 15 min, incluso con la contraseña correcta. Aviso 🟠 a los 3 fallos y 🔴 al bloquear. Vale también para los códigos TOTP. |
| Adivinar si un correo existe | Mismo mensaje y mismo código (401 `credentials`) para "no existe", "contraseña mala" y "no es personal". |
| Robo de sesión por un script (XSS) | La sesión está en una cookie `__Host-ot_admin` **HttpOnly** (un script no la puede leer), **Secure** y **SameSite=Strict**. |
| Robo de la base | La base guarda solo el **SHA-256** del token de sesión (256 bits aleatorios). Con la tabla no se puede entrar. |
| Otro sitio hace peticiones a nombre del usuario (CSRF) | Toda llamada exige el encabezado `x-ot-admin: 1` (un sitio ajeno no lo puede mandar sin permiso CORS) y que el `Origin`, si viene, sea el nuestro. Además, SameSite=Strict. |
| Un bug en el Worker se salta un permiso | **Cada función del panel en Postgres valida sesión y rol** (`onetrue.require_staff`). Sin sesión válida, la base no responde aunque el Worker se equivoque. |
| Sesión olvidada abierta | Se cierra tras **30 min sin actividad** y siempre a las **12 h**. Máximo 5 sesiones vivas por persona. |
| Persona que sale del equipo | "Desactivar" cierra sus sesiones **al instante** y bloquea su cuenta en Supabase Auth. No se borra: si tiene registros en la bitácora, la base no deja eliminarla (así no se pierde el historial). |
| Escalar permisos | Un `admin` solo gestiona roles menores (ops, puerta, solo lectura). Nadie se cambia su propio rol ni se desactiva a sí mismo. Siempre queda al menos un `owner`. |
| Acceso directo a la API de Supabase | Tablas sin políticas para `anon`/`authenticated` y funciones solo para `service_role`. La función de arranque (`admin_bootstrap_owner`) ni siquiera la puede llamar `service_role`: solo el SQL Editor. |
| Clickjacking, caché, indexación | `/admin`: `frame-ancestors 'none'` + `X-Frame-Options: DENY`, `Cache-Control: no-store`, `noindex`, `Referrer-Policy: no-referrer`, CSP sin terceros (`connect-src 'self'`). |
| Que nadie se entere | Bitácora (`audit_log`) de inicios, altas, cambios de rol, TOTP y contraseñas. Alertas por Telegram de: TOTP vinculado, inicio desde conexión nueva, cambio de contraseña, cambios de personal, bloqueos. |

### Roles

| Rol | Para | Puede |
|---|---|---|
| `owner` | Cynocta | Todo, incluido gestionar admins y owners |
| `admin` | One True (dirección) | Todo el panel; invitar y gestionar ops, puerta y solo lectura |
| `ops` | Despacho, inventario | Pedidos, despacho, inventario (cuando se conecten) |
| `door` | Puerta del evento | Escáner de boletas |
| `readonly` | Consulta | Ver, sin cambiar nada |

### Lo que queda abierto, dicho sin rodeos

- **CSP con `'unsafe-inline'` en scripts**: Next.js en modo export inyecta scripts en línea. Un XSS podría actuar dentro de la página mientras esté abierta, pero no llevarse la sesión. Mitigación futura: CSP con hashes o nonces.
- **La contraseña temporal no obliga a cambiarse.** Se muestra una sola vez y el panel invita a cambiarla en "Tu contraseña". El TOTP igual es obligatorio desde el primer ingreso.
- **Sin captcha en el login.** El límite de intentos lo cubre; si hay ataques masivos se agrega Cloudflare Turnstile.
- **"Leaked password protection"** de Supabase (rechaza contraseñas filtradas) requiere plan Pro en la nube; en el VPS se activa con `GOTRUE_PASSWORD_HIBP_ENABLED=true`.

## Pruebas que pasaron (38/38)

Con Postgres de Supabase, GoTrue con TOTP, PostgREST validando el JWT de servicio (el caso del VPS) y `wrangler dev`:
sin encabezado o desde otro sitio → 403; cookie inventada → 401; contraseña mala, correo inexistente y usuario que no es personal → mismo 401; cookies `__Host-`, HttpOnly, Secure, SameSite=Strict; la respuesta nunca trae tokens; cookie del paso TOTP alterada → 401; código incorrecto → 401; la base guarda solo el hash; Supabase queda sin refresh tokens activos; ops no ve Personal, no invita, no toca al owner; el owner no se desactiva a sí mismo; desactivar mata la sesión al instante y bloquea el login; reiniciar TOTP mata la sesión y obliga a vincular de nuevo; contraseña correcta sin permiso de vincular → 403 + alerta; 5 fallos → bloqueo aun con la contraseña correcta; 31 min inactivo → 401; 12 h → 401; reusar la cookie tras cerrar sesión → 401; la API pública no llega a funciones ni tablas del panel; bitácora completa. Además en el navegador: login, QR, código, panel, Personal y cerrar sesión; `document.cookie` vacío.

## Puesta en marcha (una vez por ambiente)

1. **Supabase → Authentication**:
   - Sign In / Providers → Email: **desactivar "Allow new users to sign up"**.
   - Multi-Factor: **TOTP habilitado** (en la nube viene activo).
   - Contraseña mínima 12 caracteres (Password requirements).
2. Aplicar las migraciones en orden: `0001` → `seed.sql` → `0002` → `seed_demo_ventas.sql` → `0003` → `seed_tienda.sql` → `0004` → `0005` → `0006`.
3. Worker:
   - Variable `SUPABASE_PUBLISHABLE_KEY` (en `wrangler.jsonc`).
   - Secreto `ADMIN_SESSION_SECRET`: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` y luego `npx wrangler secret put ADMIN_SESSION_SECRET`.
   - `SUPABASE_SECRET_KEY` ya existe; en el VPS es la `service_role` (JWT).
4. **Primer owner**: crear el usuario en Authentication → Users → Add user (con "Auto confirm"), y en el SQL Editor:
   ```sql
   select public.admin_bootstrap_owner('correo@cynocta.com', 'Nombre');
   ```
   Solo funciona mientras no exista ningún owner. Luego entrar a `/admin`, vincular la app y cambiar la contraseña.
5. Desde Personal, invitar al resto del equipo.
