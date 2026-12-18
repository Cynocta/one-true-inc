# Plan: pruebas automáticas y despliegue automático a pruebas

Estado: **por empezar** (acordado el 2026-12-18, se arranca después de la reunión de avances).

## Cómo está hoy

- `.github/workflows/deploy.yml`: cada push o PR a `develop` corre `npm run lint` (tipos de la app y del Worker) y `npm run build`. Desplegar a https://pruebas.onetrueinc.com es manual (Actions → Run workflow → escribir `desplegar`).
- No hay pruebas automáticas en el repo. Las que se hicieron (panel 38/38, conciliación 23/23, webhook, Resend, órdenes concurrentes) se corrieron a mano y sus scripts no quedaron versionados. Solo están las pruebas de carga en `infra/carga/`.

## Fase 1. Pruebas en cada push y PR (sin secretos)

Corren en GitHub Actions; no tocan Supabase ni Wompi reales.

1. **Unitarias (Vitest)**
   - Firma de integridad de Wompi (`SHA256(referencia + centavos + moneda + expiración + secreto)`).
   - Checksum del webhook de Wompi y firma Svix de Resend.
   - `esc()` en `emails/pedido.ts`: ningún dato del comprador sale sin escapar.
   - Modo solo tienda (`NEXT_PUBLIC_SITE_MODE=tienda`).
2. **Base de datos** (Postgres como `services:` del job, esquema cargado con `npm run db:bundle`)
   - Sin sobreventa con pedidos simultáneos a la misma talla.
   - `confirm_payment` idempotente (mismo aviso varias veces → un pago, stock descontado una vez).
   - Cupo de preventa, vencimiento de reservas y liberación de stock.
   - Contadores de la 0014 cuadran (`ops_counters_check()`).
   - Panel: funciones `admin_*` rechazan sin sesión o sin rol (`require_staff`).
3. **Worker contra esa base** (PostgREST en contenedor + `wrangler dev`, Wompi y Resend simulados)
   - Webhook válido, repetido, firma mala (401), monto distinto (revisión), referencia ajena.
   - Pagar una orden ya pagada (409), pedido desde otro origen (403), `Idempotency-Key`.
   - Rehacer como pruebas versionadas los casos que ya se probaron a mano.

Build en los dos modos (normal y `tienda`) para que ninguno se rompa.

## Fase 2. Despliegue automático a pruebas

- Push a `develop` → si la fase 1 pasa, despliega solo a `onetrue-develop`. Se mantiene el botón manual.
- **Migraciones**: el workflow aplica solo las pendientes en el Supabase Cloud de pruebas (`rtaflovadzoanspemxbh`), con una tabla que registre cuáles ya se aplicaron, antes de desplegar el Worker. Producción (VPS) sigue a mano.
- Si algo falla → aviso al grupo de Telegram "OneTrue · Alertas".
- `main` no se toca.

## Fase 3. Revisión después de desplegar

- Humo: `/api/health`, `/api/shop/catalog`, que carguen tienda y panel.
- Playwright (`e2e/`, tarea de Mateo) contra pruebas.onetrueinc.com: compra con tarjeta `4242…` en sandbox, agotados, preventa llena, reserva vencida.
- Turnstile: en pruebas usar las llaves de prueba de Cloudflare que siempre aprueban, o Playwright no pasa.
- Presupuesto: tope gratis de Workers de 100k solicitudes/día compartido con otros Workers de la cuenta. La corrida completa solo después de desplegar, no en cada PR.

## Cambios de forma de trabajo

- Mateo trabaja con PR hacia `develop` (no push directo) para que la fase 1 corra antes de mezclar.
- Actualizar `docs/entorno-desarrollo.md` y el encabezado de `deploy.yml` cuando el despliegue pase a automático.
