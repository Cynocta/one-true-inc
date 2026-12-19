# Entorno de pruebas: pruebas.onetrueinc.com

Una URL fija donde se publica `develop` para probar todo (tienda, pagos con Wompi sandbox, panel, alertas) **antes** de pasar a producción.

```
  rama ──PR──▶ GitHub corre las pruebas (tipos, unitarias, integración, build)
                                   │ se mezcla a develop
                                   ▼
                     pruebas otra vez → migraciones de pruebas → publica → prueba de humo
                     (si algo falla: aviso al grupo de Telegram)
                                   ▼
                     https://pruebas.onetrueinc.com   ← se prueba aquí
                     · base de datos de PRUEBAS (otro proyecto de Supabase)
                     · Wompi en sandbox (no se cobra dinero real)
                     · alertas en Telegram marcadas "pruebas"
                                   │
                    todo bien → se pasa a main → onetrueinc.com (producción)
```

Separado de producción en todo: otro Worker (`onetrue-develop`), otra base, llaves de Wompi de prueba y `noindex` para que Google no lo muestre. `main` y `onetrueinc.com` no se tocan desde aquí.

---

## Montaje (una sola vez)

### 1. Proyecto de Supabase de pruebas
1. En Supabase, **New project** → nombre `onetrue-pruebas` (el plan gratis alcanza). Guarda la contraseña de la base en el gestor de contraseñas.
2. **Authentication → Sign In / Providers → Email**: apagar **Allow new users to sign up**.
3. **Authentication → Multi-Factor**: TOTP habilitado (viene activo).
4. **Authentication → Policies / Password**: mínimo 12 caracteres.
5. Base de datos: en tu computador corre `npm run db:bundle` y pega **todo** `supabase/.bundle/entorno-completo.sql` en **SQL Editor → Run**. Es una sola vez en un proyecto vacío.
6. **Project Settings → API Keys**: anota la **URL del proyecto**, la **publishable key** (`sb_publishable_…`) y la **secret key** (`sb_secret_…`). La secret no se comparte por chat.

> Más adelante, cuando haya migraciones nuevas (por ejemplo la 0008): `npm run db:bundle -- --desde 0008` y pegar `supabase/.bundle/desde-0008.sql`.

### PayPal sandbox

1. **Llaves** (PayPal Developer → Apps & Credentials → Sandbox): cargarlas en el Worker de pruebas, cada una con su comando (piden el valor sin mostrarlo):
   `npx wrangler secret put PAYPAL_CLIENT_ID` y `npx wrangler secret put PAYPAL_CLIENT_SECRET`.
2. **Webhook**: en la misma app → Sandbox Webhooks → Add webhook con la URL `https://pruebas.onetrueinc.com/api/paypal/webhook` y los eventos `PAYMENT.CAPTURE.COMPLETED`, `.PENDING`, `.DENIED`, `.REFUNDED`, `.REVERSED`. Copiar el **Webhook ID** y cargarlo con `npx wrangler secret put PAYPAL_WEBHOOK_ID`.
3. **Precios en USD**: pegar `supabase/pruebas/precios-usd-ejemplo.sql` en el SQL Editor del proyecto de **pruebas**. Sin precio en USD no aparece el botón.
4. Comprobación: `/api/health` dice `"paypal": true` y en el carrito, después de "Continuar al pago", aparece el botón de PayPal debajo del de Wompi. Para pagar se usa una cuenta *Personal* de sandbox (PayPal Developer → Sandbox accounts).

### 2. Wompi sandbox
En el panel de Wompi, **Desarrolladores**, ambiente de **pruebas**:
- Llave pública `pub_test_…`, llave privada `prv_test_…` (solo para la conciliación), secreto de integridad `test_integrity_…` y secreto de eventos `test_events_…`.
- **URL de eventos**: `https://pruebas.onetrueinc.com/api/wompi/webhook`

### 3. Telegram (alertas)
1. Con **@BotFather**: `/newbot` → guarda el token.
2. Crea el grupo **"OneTrue · Alertas"** y agrega el bot y al equipo de Cynocta.
3. Id del grupo: escribe algo en el grupo y abre `https://api.telegram.org/bot<TOKEN>/getUpdates`; el `chat.id` es un número negativo.

### 3b. Resend (correos)
1. Crea la cuenta en resend.com (con el correo de Cynocta).
2. **Domains → Add domain** → `onetrueinc.com`. Como el dominio está en Cloudflare, Resend ofrece configurar los registros DNS (DKIM, SPF y MX de rebote) con un clic; si no, se copian a mano en Cloudflare → DNS. Esperar a que diga **Verified**.
3. **API Keys → Create** con permiso *Sending access*, solo para ese dominio. Es el secreto `RESEND_API_KEY`.
4. **Webhooks → Add endpoint**: URL `https://pruebas.onetrueinc.com/api/resend/webhook`, eventos `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.bounced`, `email.complained`, `email.opened`. Copia el **Signing secret** (`whsec_…`): es el secreto `RESEND_WEBHOOK_SECRET`. Con esto la sección Correos del panel muestra si cada correo se entregó, rebotó o lo abrieron.
5. En `wrangler.jsonc` (pruebas): `MAIL_REDIRECT_TO` = el buzón del equipo que recibirá **todos** los correos de pruebas (así nunca le llega nada a un cliente real), `ONETRUE_SALES_EMAIL` y `MAIL_REPLY_TO` si aplica.

### 4. Valores públicos en el repo
En `wrangler.jsonc` (rama `develop`) van los valores que **no son secretos**:
- `SUPABASE_URL` = URL del proyecto de pruebas
- `SUPABASE_PUBLISHABLE_KEY` = `sb_publishable_…`
- `WOMPI_PUBLIC_KEY` = `pub_test_…`

Pásamelos y los dejo yo, o los editas tú y haces commit.

### 5. Secretos en Cloudflare
En una terminal del proyecto (rama `develop`). Cada comando pide el valor; nunca quedan en el repo:

```bash
npx wrangler login
```

```bash
npx wrangler secret put SUPABASE_SECRET_KEY
```

```bash
npx wrangler secret put WOMPI_INTEGRITY_SECRET
```

```bash
npx wrangler secret put WOMPI_EVENTS_SECRET
```

```bash
npx wrangler secret put WOMPI_PRIVATE_KEY
```

```bash
npx wrangler secret put RESEND_API_KEY
```

```bash
npx wrangler secret put RESEND_WEBHOOK_SECRET
```

```bash
npx wrangler secret put ALERT_TELEGRAM_TOKEN
```

```bash
npx wrangler secret put ALERT_TELEGRAM_CHAT
```

```bash
npx wrangler secret put ADMIN_SESSION_SECRET
```

Turnstile (anti-bots al crear pedidos; opcional, apagado si falta): crear el widget en el panel de
Cloudflare (Turnstile → Add widget, dominio `pruebas.onetrueinc.com`, modo *Managed*), cargar la
llave secreta y compilar el front con la llave del sitio (`NEXT_PUBLIC_TURNSTILE_SITE_KEY`).

```bash
npx wrangler secret put TURNSTILE_SECRET_KEY
```

Bindings en `wrangler.jsonc` (sin secretos): `OUTBOX` (D1 `onetrue-outbox-pruebas`, cola de webhooks de
Wompi, tabla en `worker/outbox.sql`) y `ORDER_LIMITER` (límite por IP). Para una base D1 nueva:
`npx wrangler d1 execute <base> --remote --file worker/outbox.sql`.

Para `ADMIN_SESSION_SECRET` genera el valor así y pégalo cuando lo pida:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

(Opcional, cuando esté Uptime Kuma: `ALERT_HEARTBEAT_URL` y `IP_SALT`.)

### 6. Primer despliegue
Cualquier push a `develop` publica solo (si pasan las pruebas). Para publicar a mano: GitHub → **Actions** → **"Develop: pruebas y despliegue a pruebas"** → **Run workflow** → rama `develop` → escribe `desplegar` → Run.
La primera vez Cloudflare crea el subdominio `pruebas.onetrueinc.com` (puede tardar unos minutos en responder).

Comprobación: `https://pruebas.onetrueinc.com/api/health` debe decir `{"ok":true,"db":true,"payments":true,"webhook":true,…}`.

### 7. Primer acceso al panel
1. Supabase → **Authentication → Users → Add user** con tu correo, una contraseña larga y "Auto confirm".
2. SQL Editor: `select public.admin_bootstrap_owner('tu@correo', 'Tu nombre');`
3. Entra a `https://pruebas.onetrueinc.com/admin/`, vincula tu app autenticadora y cambia la contraseña en "Personal".

---

## Cada vez que quieras probar

1. Trabajar en una rama y abrir PR hacia `develop`: GitHub corre las pruebas (`npm test` y `npm run test:integracion` en local hacen lo mismo).
2. Al mezclar el PR, GitHub aplica las migraciones nuevas en la base de PRUEBAS, publica y corre la prueba de humo (`scripts/humo-pruebas.sh`). Tarda unos 5 minutos.
3. Probar en `https://pruebas.onetrueinc.com`. Si el despliegue falló, llega aviso al grupo de Telegram.

### Migraciones en la base de pruebas

- Las aplica `scripts/migrar-pruebas.sh` al desplegar, en orden y cada una en su transacción. Lleva el registro en la tabla `onetrue.migraciones_aplicadas`.
- `supabase/pruebas-migraciones.txt` dice cuáles ya estaban aplicadas a mano (`base`) y cuáles no se aplican solas (`omitir`, hoy la 0015 de PayPal).
- Necesita el secreto del repo `PRUEBAS_DB_URL`: Supabase (proyecto de pruebas) → **Connect** → **Session pooler** → copiar la URI con la contraseña de la base. Se carga con `gh secret set PRUEBAS_DB_URL --repo Cynocta/one-true-inc` (lo pide sin mostrarlo). Tiene que ser el pooler: GitHub no llega a la conexión directa (solo IPv6).
- Sin ese secreto, un push que traiga migraciones nuevas se detiene antes de publicar (para no subir código que dependa de una tabla que no existe).
- **Producción no**: las migraciones del VPS siguen a mano.

### Lista de pruebas de pagos (sandbox)

| Prueba | Cómo | Qué debe pasar |
|---|---|---|
| Tarjeta aprobada | `4242 4242 4242 4242`, CVC cualquiera, fecha futura | "¡Pago aprobado!", carrito vacío, pedido en el panel como "Por despachar", stock baja |
| Tarjeta rechazada | `4111 1111 1111 1111` | "Pago rechazado", "Intentar de nuevo" vuelve al mismo pedido |
| Nequi | `3991111111` aprueba · `3992222222` rechaza | Igual que tarjeta |
| PSE | Banco de prueba que aprueba / rechaza | Igual; probar también cuando queda pendiente |
| Cerrar la pestaña al pagar | Pagar y cerrar antes de volver | El pedido igual queda pagado (llega por webhook) |
| Reserva vencida | Esperar 15 min con el pedido reservado | No deja pagar; las unidades se liberan |
| Despacho | Panel → Pedidos → preparar → enviar con guía → entregar | Historial con quién hizo cada paso |
| Alertas | Panel → Alertas, y el grupo de Telegram | Llegan marcadas "pruebas" |
| Correos | Pagar un pedido y marcarlo enviado | Al buzón de pruebas: confirmación, aviso de venta y "va en camino", con el asunto `[PRUEBAS → correo original]` |

> Los datos de prueba de Wompi pueden cambiar: confirmarlos en docs.wompi.co.

---

## Seguridad del entorno de pruebas

- **Nunca** usar llaves de producción (`pub_prod_…`, `prod_…`) ni la base de producción aquí.
- El panel tiene las mismas protecciones que producción (TOTP, roles, bitácora).
- El sitio de pruebas es público, pero no se indexa y no cobra. Si se quiere cerrar solo al equipo, se puede poner **Cloudflare Access** delante de `pruebas.onetrueinc.com`, dejando libre `/api/wompi/webhook` para que Wompi pueda avisar.
- En GitHub → Settings → Environments → `develop` se puede exigir que alguien apruebe cada despliegue (el despliegue automático esperaría esa aprobación).

## Pasar a producción (más adelante)

Hoy `main` es la página de Próximamente con su propio Worker y su propia configuración. Pasar la tienda a producción será un paso planeado: proyecto de Supabase de producción, llaves `pub_prod_…`, URL de eventos de producción en Wompi y una configuración de Worker para `onetrueinc.com`. Se hará con su propia lista de verificación, no con un merge directo.
