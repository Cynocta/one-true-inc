# Plan: pruebas automáticas y despliegue automático a pruebas

Estado: **fases 1 y 2 hechas, fase 3 en parte** (2026-12-19). Falta Playwright (tarea de Mateo).

## Cómo correr las pruebas

```
npm test                    # unitarias (segundos, sin servicios)
npm run test:integracion    # integración: necesita Docker; ~1 min con las imágenes ya bajadas
```

- `scripts/pruebas-integracion.sh` levanta Supabase local (`tests/supabase`, solo Postgres, PostgREST, GoTrue y Kong), borra la base, carga **todas** las migraciones y semillas con `db:bundle` (como un proyecto nuevo) y corre Vitest.
- Vitest (`tests/integracion/setup-global.ts`) arranca el Worker con `wrangler dev` contra esa base y simula Wompi, Resend y Telegram (`tests/integracion/simuladores.ts`). Las llaves de `tests/integracion/entorno.ts` son de mentira.
- Si algo falla, el log del Worker queda en `tests/.tmp/wrangler-dev.log` (en CI se sube como artefacto).
- Se puede repetir sin limpiar: cada prueba crea sus propios productos y usa una IP distinta.
- Se comprobó que detectan errores: con la validación de firma del webhook rota a propósito, fallan 2 pruebas.

## Antes de la fase 1

- `.github/workflows/deploy.yml`: cada push o PR a `develop` corre `npm run lint` (tipos de la app y del Worker) y `npm run build`. Desplegar a https://pruebas.onetrueinc.com es manual (Actions → Run workflow → escribir `desplegar`).
- No hay pruebas automáticas en el repo. Las que se hicieron (panel 38/38, conciliación 23/23, webhook, Resend, órdenes concurrentes) se corrieron a mano y sus scripts no quedaron versionados. Solo están las pruebas de carga en `infra/carga/`.

## Fase 1. Pruebas en cada push y PR (sin secretos) — HECHA

Corren en GitHub Actions (jobs "Tipos y build" y "Pruebas de integración" de `deploy.yml`); no tocan Supabase ni Wompi reales. El despliegue manual ahora exige que pasen. 10 unitarias + 44 de integración:

- `tests/unit/correos.test.ts`: `esc()` y que ninguna plantilla saque datos del comprador sin escapar.
- `tests/integracion/tienda.test.ts`: catálogo, precio y envío del servidor, reserva de stock, última unidad con 8 pedidos al tiempo, preventa llena, Idempotency-Key, validaciones, origen ajeno, campo trampa, límite por IP, reserva vencida, pedido sin datos personales.
- `tests/integracion/pagos.test.ts`: firma de integridad, referencia por intento, aprobado (stock, correo al cliente y aviso de venta), transacción de otro pedido, rechazo y reintento, PSE pendiente que no vence, monto distinto, conciliación por cron (webhook perdido).
- `tests/integracion/webhooks.test.ts`: Wompi válido, repetido (un pago, un correo), firma falsa (401 + alerta), evento manipulado, referencia ajena, evento de producción, monto distinto, anulación con stock de vuelta; Resend (Svix) válido, otro secreto, firma vieja.
- `tests/integracion/seguridad.test.ts`: la llave publicable no llama funciones ni lee tablas; sesiones del panel (sin sesión, inventada, desactivado, vencida, inactiva, cerrada); escalera de roles; anti-CSRF del panel; contadores de la 0014 cuadran.

Lo que se había planeado (diferencias: las firmas se prueban contra el Worker real en vez de aisladas; el modo solo tienda se cubre compilándolo en CI; la base es el Supabase local completo, con GoTrue y PostgREST, en vez de un Postgres suelto):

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

## Fase 2. Despliegue automático a pruebas — HECHA

Quedó en `deploy.yml` (job "Desplegar entorno de pruebas"), al mezclar a `develop`: migraciones de pruebas con `scripts/migrar-pruebas.sh` → build → `wrangler deploy` → prueba de humo. El job "Avisar a Telegram si falló" manda el mensaje. Probado en local: línea base, 0015 omitida, solo aplica las nuevas, no repite, una migración rota se revierte entera y no queda registrada, y se niega a correr contra producción.

Para que quede completa faltan tres secretos del repo que solo puede cargar alguien con las llaves: `PRUEBAS_DB_URL` (sin él, un push con migraciones nuevas se detiene), `ALERT_TELEGRAM_TOKEN` y `ALERT_TELEGRAM_CHAT` (sin ellos no avisa). Ver `docs/entorno-desarrollo.md`.

Lo planeado:

- Push a `develop` → si la fase 1 pasa, despliega solo a `onetrue-develop`. Se mantiene el botón manual.
- **Migraciones**: el workflow aplica solo las pendientes en el Supabase Cloud de pruebas (`rtaflovadzoanspemxbh`), con una tabla que registre cuáles ya se aplicaron, antes de desplegar el Worker. Producción (VPS) sigue a mano.
- Si algo falla → aviso al grupo de Telegram "OneTrue · Alertas".
- `main` no se toca.

## Fase 3. Revisión después de desplegar — HUMO HECHO, PLAYWRIGHT PENDIENTE

`scripts/humo-pruebas.sh` corre después de cada despliegue. Revisa:
- que ya se sirva el commit nuevo (`/version.txt`);
- que `/api/health` diga que la base responde y que están las llaves de Wompi;
- que el catálogo tenga productos;
- que `/`, `/es/tienda/` y `/admin/` respondan 200 con noindex;
- que el panel sin sesión dé 401 y que el webhook solo acepte POST.

Solo lee, unas 10 solicitudes. No manda un webhook sin firma porque dispararía una alerta real.

Lo planeado:

- Humo: `/api/health`, `/api/shop/catalog`, que carguen tienda y panel.
- Playwright (`e2e/`, tarea de Mateo) contra pruebas.onetrueinc.com: compra con tarjeta `4242…` en sandbox, agotados, preventa llena, reserva vencida.
- Turnstile: en pruebas usar las llaves de prueba de Cloudflare que siempre aprueban, o Playwright no pasa.
- Presupuesto: tope gratis de Workers de 100k solicitudes/día compartido con otros Workers de la cuenta. La corrida completa solo después de desplegar, no en cada PR.

## Cambios de forma de trabajo

- Mateo trabaja con PR hacia `develop` (no push directo) para que la fase 1 corra antes de mezclar.
- Actualizar `docs/entorno-desarrollo.md` y el encabezado de `deploy.yml` cuando el despliegue pase a automático.
