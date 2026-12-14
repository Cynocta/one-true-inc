# Plan de integración de pagos con Wompi

Estado: borrador (2026-11-13). La cuenta de Wompi ya existe y tenemos acceso de administrador.

**Prioridad: la primera entrega es la tienda en línea con su panel de administración** (contrato v4: tienda en la semana 3, landing del evento después). Por eso Wompi se integra primero para la tienda de merch. La boletería reutiliza las mismas piezas después.

Punto de partida en el código (rama `develop`):

- Tienda: hoy solo existe la preventa de la camiseta CT2A2026 en `/historia` (`src/features/story/components/ShirtOrder.tsx`), que cierra por WhatsApp. No hay página de tienda, carrito ni pago.
- Base de datos: `products`, `product_variants` (precio, stock y máximo por talla), `product_media` y `shop_orders` (pensada para cerrar a mano por WhatsApp). Producto aprobado: CT2A2026, 140.000 COP, S–XXL, en preventa (`supabase/seed.sql`).
- Ya hecho para la boletería (etapa 1, ver sección 5): Worker con `/api/*`, órdenes con precio y reserva en el servidor, límite por IP, cron de vencimiento y pruebas con Postgres local. **Ese patrón se reutiliza tal cual para la tienda.**

Regla de oro: **el navegador nunca decide si una orden quedó pagada.** El precio y el envío los calcula el servidor, y solo el webhook firmado de Wompi (o una consulta nuestra a su API) marca una orden como pagada.

---

## 1. Formas de integrar Wompi y cuál usamos

| Forma | Qué es | Trabajo | Uso en One True |
|---|---|---|---|
| **Widget** (`WidgetCheckout` en JS) | Se abre un modal de Wompi sobre nuestro sitio. Wompi maneja la tarjeta, PSE, Nequi, Bancolombia, etc. | Bajo | **Principal**: el pago del checkout de la tienda. |
| **Web Checkout** (redirección a `checkout.wompi.co/p/`) | Igual que el Widget pero en una página de Wompi. Usa la misma firma. | Bajo | Respaldo si el modal falla en algún navegador (es el mismo código del servidor). |
| **Links de pago** (desde el panel o por API) | Wompi da un enlace que se comparte. | Ninguno / bajo | Pedidos que llegan por WhatsApp o Instagram, ventas en el evento. |
| **API directa** (tokenizar tarjeta, PSE, Nequi a mano) | Formulario de pago propio. | Alto, con más carga de seguridad (PCI) | **No por ahora.** |

Decisión propuesta: **Widget + firma de integridad + webhook**. Links de pago para los canales que no son la web.

### Piezas de Wompi que usamos

- **Llaves** (en el panel → Desarrolladores). Hay dos juegos, sandbox y producción:
  - Llave pública `pub_test_…` / `pub_prod_…`: puede ir en el navegador.
  - Llave privada `prv_…`: solo en el Worker.
  - Secreto de eventos `…_events_…`: para validar el webhook. Solo en el Worker.
  - Secreto de integridad `…_integrity_…`: para firmar el monto. Solo en el Worker.
- **Firma de integridad**: `SHA256(referencia + monto_en_centavos + "COP" + [fecha_expiración] + secreto_integridad)`. Evita que alguien cambie el monto en el navegador.
- **Fecha de expiración** en la firma: igual a `orders.expires_at`, así Wompi no deja pagar una reserva de stock que ya venció.
- **Webhook (evento `transaction.updated`)**: Wompi hace un POST a la URL configurada en el panel, una por ambiente. Se valida con `signature.checksum` = SHA256 de los valores de `signature.properties` + `timestamp` + secreto de eventos.
- **Estados de transacción**: `PENDING`, `APPROVED`, `DECLINED`, `VOIDED`, `ERROR`.
- **API base**: `https://sandbox.wompi.co/v1` y `https://production.wompi.co/v1`.

> Antes de cada etapa, verificar los detalles exactos (orden de los campos de la firma, datos de prueba, montos mínimos) en la documentación oficial: https://docs.wompi.co

---

## 2. Arquitectura de la tienda

```
Navegador                                 Worker /api/*                              Supabase
─────────                                 ─────────────                              ────────
/tienda, /tienda/[producto]  ───────────▶ GET /api/shop/products ────────────────▶ precio y stock por talla
Carrito (en el navegador)
Checkout: datos + envío ────────────────▶ POST /api/shop/orders ─────────────────▶ rpc shop_create_order
                                          (precio + envío + reserva de stock + firma) (orders kind='shop', items)
   ◀── referencia, monto, firma, expira
Abre el Widget de Wompi ──▶ Wompi
                            │
                            ├─ webhook ─▶ POST /api/wompi/webhook ───────────────▶ payments (idempotente)
                            │             valida checksum y monto                  orden → paid, descuenta stock
                            │                                                      correo al cliente, aviso a One True
   ◀── redirige con ?id=…
Pantalla de resultado ──────────────────▶ GET /api/orders/:id ───────────────────▶ estado real del pedido

Panel /admin ───────────────────────────▶ /api/admin/* (con sesión) ─────────────▶ pedidos, despacho, reportes
Cron (cada 5 min): vence reservas de stock y concilia pagos PENDING contra Wompi.
```

### Modelo de datos: un solo `orders` para tienda y boletería

Se propone generalizar `orders` en vez de mantener `shop_orders` aparte:

- `orders.kind` = `shop` | `tickets`; `event_id` pasa a ser opcional (obligatorio solo en boletería).
- Envío: método (`shipping` o `pickup`), dirección, ciudad, departamento, costo, transportadora y número de guía.
- Despacho: `fulfillment` = `unfulfilled` → `preparing` → `shipped` → `delivered` (o `returned`), independiente del estado del pago.
- `payments`, webhook, conciliación, clientes y panel quedan **uno solo** para todo.
- Ventaja para el contrato: Cynocta participa en todo lo vendido salvo las boletas, y `kind` separa esos ingresos sin trabajo extra en los reportes.
- `shop_orders` (cierre por WhatsApp) se migra o se elimina; hoy no tiene datos.

Secretos en el Worker (`npx wrangler secret put …`), nunca en el repo ni en `NEXT_PUBLIC_*`:
`SUPABASE_SECRET_KEY`, `WOMPI_PRIVATE_KEY`, `WOMPI_EVENTS_SECRET`, `WOMPI_INTEGRITY_SECRET`. Como variable normal: `WOMPI_PUBLIC_KEY`, `WOMPI_API_URL`.

---

## 3. Etapas (tienda primero)

Cada etapa termina con una prueba que hay que pasar antes de seguir. Todo ocurre en **sandbox** hasta la etapa 6.

### Etapa 0. Preparar cuenta, catálogo y reglas (sin código)

- [ ] Wompi: confirmar los dos juegos de llaves y quién es el dueño de la cuenta. Pedir desde ya la aprobación del comercio (producción no se activa sin ella).
- [ ] Métodos de pago que se activan (tarjeta, PSE, Nequi, Bancolombia, Daviplata, efectivo).
- [ ] Quién paga la comisión de Wompi: la absorbe One True o se suma al total.
- [ ] **Envíos**: tarifa (fija, por ciudad o por transportadora), envío gratis desde cierto monto, recogida en punto físico o en el evento, transportadora y quién despacha.
- [ ] **Preventa**: cupo máximo de la CT2A2026, fecha estimada de entrega y qué pasa si no se produce (devolución).
- [ ] Catálogo de la hoja `OneTrue_pendientes_tienda.xlsx`: fotos, tabla de medidas y stock por talla (hoy faltan, ver `docs/inventario-drive.md`).
- [ ] Páginas legales antes de producción: términos, envíos, cambios y devoluciones (derecho de retracto y reversión del pago del Estatuto del Consumidor, Ley 1480) y política de datos (Ley 1581). La tabla `pages` ya tiene esos slugs.

**Hecho cuando**: las reglas de envío y preventa están decididas y hay al menos un producto completo (fotos, tallas, stock).

### Etapa 1. Tienda y pedidos en el servidor (todavía sin Wompi) — HECHA en código

- [x] `supabase/migrations/0003_tienda.sql`: `orders.kind` (`shop`/`tickets`), envío (`shipping_method`, `shipping_cop`, `ship_to`) y despacho (`fulfillment`, `carrier`, `tracking`); tabla `shipping_methods`; cupo de preventa en `products.preorder_limit`; `shop_catalog()` (precio, disponibles por talla, cupo de preventa, envíos) y `shop_create_order()` (valida comprador, tallas, máximos, stock y preventa; calcula envío con envío gratis opcional; reserva 15 min; reemplaza el pedido anterior si el comprador vuelve a editar). `checkout_get_order` sirve para los dos tipos.
- [x] `supabase/seed_tienda.sql`: **valores provisionales** — envío nacional a 15.000 COP, recogida desactivada, preventa CT2A2026 con cupo de 30.
- [x] Worker: `GET /api/shop/catalog` y `POST /api/shop/orders` (misma validación, límite por IP y cron que la boletería). Si una talla se agota, la respuesta dice cuál (`detail`).
- [x] Front: `/tienda`, `/tienda/camiseta-2do-aniversario` y `/tienda/carrito` (contenido en `src/features/shop/data/merch.ts`; precio, tallas agotadas y "Quedan N" en vivo). Carrito en el navegador, ícono con contador en el menú, checkout con datos, envío y dirección, y reloj de reserva del servidor.
- [x] Sin pedidos por WhatsApp (5 dic 2026): tienda, camiseta de `/historia` y boletas solo se pagan con Wompi. Se quitó el interruptor `NEXT_PUBLIC_SHOP`; el carrito siempre está en el menú.
- [x] Aplicado en pruebas (Supabase Cloud) y en producción (VPS), 2026-12-10.
- [ ] Reemplazar los valores provisionales cuando One True defina envíos y preventa.

**Pruebas que pasaron** (Postgres + PostgREST locales, `wrangler dev` y navegador): 8 compras simultáneas por las últimas 3 unidades → 3 pedidos; preventa de 30 se llena exacto y el siguiente pedido recibe `preorder_full` con la talla; stock por talla, envío gratis desde un monto, dirección incompleta, SKU inválido, máximos y consentimiento → error claro; reemplazo cancela el pedido anterior; en el carrito, si otra persona toma unidades antes de enviar, aparece el aviso, la línea muestra "Quedan N" y el botón se bloquea hasta ajustar; producto y carrito sin desborde a 375 px; con la tienda apagada el menú y `/historia` quedan igual.

### Etapa 2. Widget en sandbox — HECHA y probada con tarjeta en pruebas.onetrueinc.com (2026-12-10)

- [x] `supabase/migrations/0004_pagos.sql`:
  - `checkout_start_payment`: una referencia nueva por intento (`OT-2026-123456-1`, `-2`…, máximo 10), guardada en `payment_refs`.
  - `confirm_payment`: aplica una transacción de Wompi de forma idempotente. Aprobado → pagado y stock descontado una sola vez. Monto distinto → no paga y queda para revisión. Aprobado tarde o doble cobro → pagado pero para revisión. Un aviso viejo no deshace un estado final.
  - Las órdenes con un pago PENDING no se vencen. `checkout_get_order` devuelve el último pago.
- [x] Worker `POST /api/orders/:id/pay`: referencia + firma de integridad (`SHA256(referencia + centavos + moneda + expiración + secreto)`) con la expiración de la reserva. Si faltan `WOMPI_PUBLIC_KEY` o `WOMPI_INTEGRITY_SECRET` responde `payments_off`.
- [x] Worker `GET /api/orders/:id?tx=`: consulta la transacción **en la API de Wompi** (no le cree al navegador) y la aplica con `confirm_payment`, solo si la referencia es de esa orden. Esto ya marca pedidos pagados sin webhook; el webhook de la etapa 3 es el respaldo cuando el comprador cierra la página.
- [x] Front: botón "Pagar" en el carrito que abre el Widget (`src/features/checkout/lib/wompi.ts`) con datos del comprador y dirección prellenados; página `/tienda/pedido` que pregunta cada 2,5 s hasta ver el resultado (aprobado / pendiente / rechazado / vencido). Tras un rechazo, "Intentar de nuevo" retoma el mismo pedido reservado.
- [x] Llaves en el Worker para Supabase propio (VPS): si la llave es un JWT (`eyJ…`) se manda también como `Authorization: Bearer`.
- [x] Llaves sandbox reales en pruebas (`scripts/wompi-pruebas.ps1`). Tarjeta `4242…` aprobada de punta a punta (pedido, webhook, correo), 2026-12-10.
- [x] Pruebas en sandbox, en pruebas.onetrueinc.com (2026-12-14):
  1. Rechazo (`4111…`): la página muestra rechazado y "Intentar de nuevo"; el aviso de Wompi se aplica. Al vencer, el pedido queda **Vencido** (visible en Pedidos → Todos desde la migración 0016).
  2. Nequi (`3991111111`) y PSE (banco que aprueba): pendiente → pagado sin recargar.
  3. Webhook perdido (URL de eventos desviada y pestaña cerrada): el cron de las 23:05 UTC lo concilió, pedido pagado y alerta `payment.reconciled`.
  4. Panel: ingreso con TOTP, despacho con guía y correo "va en camino", devolución con stock de vuelta, inventario, exporte, alertas y correos.

**Pruebas que pasaron** (Postgres + PostgREST locales, `wrangler dev`, API de Wompi simulada y el Widget reemplazado por uno de prueba en el navegador): la firma coincide con un cálculo independiente; el Widget recibe monto, referencia, firma, expiración, comprador y dirección; PSE pendiente → la página muestra "confirmando" y pasa sola a "aprobado" cuando el banco aprueba, y vacía el carrito; rechazo → "Intentar de nuevo" vuelve al mismo pedido con nueva referencia; transacción de otra orden o inexistente → se ignora; pagar una orden ya pagada → 409; pedido desde otro sitio → 403.

**Cómo activar en sandbox**
1. Aplicar `0004_pagos.sql` en Supabase.
2. En el Worker de develop: `WOMPI_API_URL = https://sandbox.wompi.co/v1` y `WOMPI_PUBLIC_KEY = pub_test_…` (variables), y `npx wrangler secret put WOMPI_INTEGRITY_SECRET` (secreto). En local, las mismas en `.dev.vars` (no se sube al repo).
3. Build normal (ya no hace falta `NEXT_PUBLIC_SHOP`).

### Etapa 3. Webhook, confirmación y avisos — webhook HECHO en código (2026-11-27)

- [x] `POST /api/wompi/webhook` (`worker/index.ts`, probado con eventos firmados: válido, repetido, firma mala → 401 + alerta, referencia ajena → 200 ignorado, evento de producción en develop → ignorado, monto distinto → alerta):
  1. Validar el checksum con el secreto de eventos. Si no cuadra → 401 y no se toca nada.
  2. Buscar el pedido por referencia y comprobar que monto y moneda coinciden con el total.
  3. Guardar en `payments` con el id de la transacción (upsert: el mismo evento puede llegar varias veces).
  4. Aplicar con `confirm_payment` (ya existe desde la etapa 2, común a tienda y boletería, `p_source = 'webhook'`).
  5. `DECLINED` / `ERROR` → el pedido sigue reservado hasta que venza, para poder reintentar; al vencer se libera el stock (decidido en la etapa 2).
  6. Responder 200 rápido (Wompi reintenta si no recibe 200).
- [x] Correo de confirmación al cliente y aviso de venta a One True con **Resend** (`worker/mail.ts`, plantillas en `emails/pedido.ts`), más "va en camino" al despachar. Un solo envío por pedido y tipo aunque el pago llegue por varios caminos; reintentos desde el cron. Probado con Resend simulado (15/15, más el modo pruebas).
- [x] URL de eventos de sandbox en Wompi: `https://pruebas.onetrueinc.com/api/wompi/webhook`, y `WOMPI_EVENTS_SECRET` en `onetrue-develop` (2026-12-10). Primer aviso real recibido y aplicado.
- [x] Alertas al equipo por Telegram (fallas, monto, cobro doble, pagos tardíos o pendientes): ver `docs/monitoreo.md`.

### Etapa 4. Casos raros y conciliación — conciliación y devoluciones HECHAS en código (2026-11-27)

- [x] **Conciliación** (`supabase/migrations/0008_conciliacion.sql`, cron del Worker): cada 5 min toma hasta 20 intentos de pago sin resultado (de más de 5 min y menos de 48 h) y los busca en Wompi por referencia con `WOMPI_PRIVATE_KEY`; aplica lo que encuentre con `confirm_payment`. Espera creciente entre consultas (10, 20, 30… hasta 60 min). Si confirma un pago que el webhook no trajo → alerta `payment.reconciled`. Llave privada rechazada → una alerta, agrupada.
- [x] **Anulación desde Wompi** (VOIDED): pedido sin despachar → devuelto y stock de vuelta (`payment.refunded`); ya enviado → revisión (`payment.voided`).
- [x] **Devolución manual** desde el panel (admin): Pedido → "Registrar devolución" con nota y opción de devolver unidades al stock; queda en bitácora y libera el cupo de preventa.
- [x] Endurecimiento: todas las funciones auxiliares fijan su `search_path`.
- Probado con Wompi simulado: 23/23 y la llave mala.


- [x] Cron de conciliación (arriba). Visto en sandbox con un webhook perdido (2026-12-14).
- [x] PSE y Bancolombia en `PENDING`: la reserva no se libera mientras Wompi diga `PENDING` (0004). PSE y Nequi probados en sandbox (2026-12-14).
- [x] Pago aprobado tarde: pagado pero en revisión, con alerta `payment.late`.
- [x] Firma mala → 401 + alerta `webhook.bad_signature` (visto en pruebas); monto distinto → revisión + alerta.

### Etapa 5. Panel de administración y despacho (parte de la primera entrega)

- [x] Inicio de sesión del equipo (`staff`, roles, TOTP obligatorio): `docs/panel-seguridad.md`. Owner de pruebas creado (2026-12-10).
- [x] Pedidos: lista con filtros, detalle, despacho con guía y correo "va en camino". Probado en pruebas (2026-12-14).
- [x] Inventario: stock por talla y preventa. Probado en pruebas (2026-12-14).
- [ ] Reportes: ventas por día, producto y método de pago; conciliación contra el reporte de Wompi; exportar a Excel. Separado por `kind` para liquidar la participación de Cynocta.
- [x] Devoluciones: se hacen en el panel de Wompi y se registran en el pedido (`refunded`) desde nuestro panel.

### Etapa 6. Producción controlada

- [x] Wompi aprobó el comercio y hay llaves de producción (Diego, 2026-12-10).
- [ ] Llaves de producción en el Worker del dominio (nunca en `onetrue-develop`) y URL de eventos de producción: `https://onetrueinc.com/api/wompi/webhook`.
- [ ] Compra real de bajo valor con una tarjeta del equipo (producto oculto de prueba): verificar webhook, correo, panel y despacho; luego devolver el dinero. Repetir con PSE y Nequi.
- [ ] Revisar que no queden llaves `test` en producción ni llaves `prod` en `develop`.
- [ ] Abrir la tienda. Vigilar panel y registros las primeras 48 h.

### Etapa 7. Boletería y lo demás

- Boletería con Wompi sobre las mismas piezas (pagos, webhook, conciliación, panel). Su etapa 1 ya está hecha (sección 5); falta la emisión de boletas con QR, el envío y la lectura en la puerta.
- Links de pago para pedidos por WhatsApp, enlazados a un pedido con `channel = 'whatsapp'`.
- PayPal para compradores internacionales (contrato v4), como otro `provider` en `payments`. Plan y decisiones: [plan-paypal.md](plan-paypal.md); esquema preparado en la migración 0015.
- PPV, si llega a esta plataforma.

---

## 4. Matriz de pruebas en sandbox (tienda)

Datos de prueba de Wompi (confirmar en la documentación, pueden cambiar):

| Caso | Cómo se provoca | Resultado esperado |
|---|---|---|
| Tarjeta aprobada | `4242 4242 4242 4242`, cualquier CVC y fecha futura | Pedido pagado, stock descontado, correo enviado, aviso a One True |
| Tarjeta rechazada | `4111 1111 1111 1111` | Pedido rechazado, stock liberado, se puede reintentar |
| Nequi aprobado / rechazado | `3991111111` / `3992222222` | Igual que con tarjeta |
| PSE aprobado / rechazado | Banco de prueba que aprueba / que rechaza | Igual; probar también la espera en `PENDING` |
| Última unidad de una talla | Dos navegadores al tiempo | Solo uno obtiene la reserva |
| Preventa llena | Pedir más del cupo de la preventa | Error claro, sin pedido |
| Envío o precio alterado | Cambiar el total o el costo de envío en DevTools | Se ignora: manda el servidor |
| Webhook repetido | Reenviar el mismo evento | Una sola fila en `payments`, el stock se descuenta una vez |
| Checksum falso | POST a mano con la firma cambiada | 401, el pedido no cambia |
| Monto distinto | Evento con un `amount_in_cents` diferente | Pedido marcado para revisión |
| Reserva vencida | Esperar a que venza antes de pagar | Wompi no permite pagar (expiración en la firma) |
| Webhook perdido | Desactivar la URL un momento y pagar | La conciliación marca el pedido pagado |
| Cerrar la pestaña tras pagar | Pagar y cerrar antes del redirect | El pedido queda pagado igual (por webhook) |

---

## 5. Ya hecho: órdenes de boletería en el servidor (2026-11-13)

Se adelantó la etapa 1 de la boletería. Queda detrás de una variable y no afecta el sitio; sus piezas se reutilizan en la tienda.

- `supabase/migrations/0002_ordenes.sql`: `checkout_availability`, `checkout_create_order` (valida comprador y consentimiento, congela el precio de la etapa vigente, reserva con `unit_holds`, bloquea la zona para que los cupos no se crucen, máximo 5 reservas por IP), `checkout_get_order` (sin datos personales) y `checkout_expire_orders`. Solo `service_role` puede llamarlas.
- `supabase/seed_demo_ventas.sql`: TrueBoxing 5 con las zonas, sillas, etapas y adicionales del sitio (datos de ejemplo).
- `worker/index.ts`: `GET /api/availability?evento=`, `POST /api/orders`, `GET /api/orders/:id` y cron cada 5 min.
- Checkout de boletas en modo `live` con `NEXT_PUBLIC_CHECKOUT_MODE=live`; sin la variable sigue el demo.
- Pruebas que pasaron (Postgres 15 + PostgREST locales y `wrangler dev`): 10 compras simultáneas por 5 cupos → 5 reservas; 6 por la misma silla → 1; silla ocupada → 409; validaciones, máximos y límite por IP; vencimiento y reemplazo de órdenes; `anon` sin acceso; POST desde otro origen → 403.
- Para activarlo: aplicar en Supabase `0001` → `seed.sql` → `0002` → `seed_demo_ventas.sql`, cargar `SUPABASE_SECRET_KEY` en el Worker de develop y poner la variable en el build de CI.

---

## 6. Decisiones abiertas

1. **Envíos**: tarifa, cobertura, envío gratis, recogida y transportadora.
2. **Preventa** de la CT2A2026: cupo, fecha de entrega y política si no se produce.
3. Métodos de pago que se activan.
4. ¿La comisión de Wompi la absorbe One True o se suma al total?
5. Cuánto dura la reserva de stock mientras se paga (propuesta: 15 min; PSE puede necesitar más).
6. Quién de One True recibe los avisos de venta, despacha y aprueba devoluciones.
7. ¿Supabase separado para develop, o el mismo proyecto que la página de Próximamente?
