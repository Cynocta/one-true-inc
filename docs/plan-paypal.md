# Plan: PayPal (compradores internacionales)

Estado (2026-12-19): **integración en sandbox hecha** (migración 0017, `worker/paypal.ts`, botón en el
carrito, 20 pruebas de integración con PayPal simulado). Faltan los precios reales en USD y el envío
internacional (One True) y la cuenta PayPal Business de One True para producción. En pruebas se usan
precios de ejemplo (`supabase/pruebas/precios-usd-ejemplo.sql`).

### Tarifa de pago a cargo del comprador (0018)

One True no asume la comisión de las pasarelas: cada tarjeta del carrito muestra **pedido + tarifa de
pago = total** antes del botón (Ley 1480: precio total informado antes de pagar). La tarifa se calcula
para que, después de la comisión, llegue el valor completo del pedido:
`total = (neto + fijo·(1+IVA)) / (1 − %·(1+IVA))`, redondeado hacia arriba (pesos enteros en Wompi).

- Tasas en `onetrue.payment_fees` (no en el código). Valores de referencia, **por confirmar con cada contrato**:
  Wompi 2,65 % + $700 + IVA 19 %; PayPal 5,4 % + 0,30 USD. Cambiarlas:
  `update onetrue.payment_fees set pct = 2.65, fixed_minor = 70000, tax_pct = 19 where provider = 'wompi';`
  (`fixed_minor` en centavos: $700 = 70000; 0,30 USD = 30). `active = false` apaga la tarifa.
- Cada intento congela el total con tarifa (`payment_refs.amount_minor` y `fee_minor`); Wompi firma y
  confirma contra ese monto. Pagar sin la tarifa deja el pedido en revisión (`payment.amount_mismatch`).
- En PayPal la tarifa viaja como `handling` en el desglose de la orden: el comprador la ve también allá.
- Pantalla de resultado y correo de confirmación: Pedido · Tarifa de pago · Total pagado.
- Boletas (cuando entren): sin tarifa por ahora; `checkout_start_payment` solo la aplica a la tienda.
- **Pendiente One True**: confirmar tasas reales, revisar con su abogado/contador (la tarifa es parte
  del ingreso: factura electrónica e IVA) y agregarla a los términos de compra.

### Cómo quedó (resumen)

- El pedido sigue en pesos. Al elegir PayPal, `paypal_start_payment` congela el monto en USD en el
  intento (`payment_refs.amount_minor`) con `price_usd_cents` de cada talla y del envío (envío gratis en
  pesos = gratis en dólares). Sin precio USD en alguna talla o en el envío → no se ofrece PayPal (409
  `usd_unavailable`).
- Wompi y PayPal comparten la lógica de pedido (`onetrue.payment_apply`): pagado, doble pago, pago tardío,
  stock, anulación. La captura se compara contra el monto congelado.
- Captura en el servidor (`POST /api/orders/:id/paypal/capture`), idempotente (`PayPal-Request-Id`).
  Tarjeta rechazada dentro de PayPal → 402 y el botón se reabre (`actions.restart()`).
- Webhook `POST /api/paypal/webhook`: firma verificada con la API de PayPal; no se le cree al cuerpo, se
  consulta la captura. REFUNDED = como una anulación de Wompi (devuelve el pedido si no salió);
  REVERSED (contracargo) y PARTIALLY_REFUNDED = pedido en revisión + alerta `payment.chargeback`.
- Conciliación en el cron: órdenes aprobadas y nunca capturadas (cerró la página) se capturan; las
  capturadas sin registrar se aplican.
- Alertas nuevas: `webhook.paypal_bad_signature`, `payment.chargeback`, `api.paypal_down`.
- Por decidir más adelante: `amount_cop` de un pago en USD guarda el total del pedido en pesos (no hay
  tasa); el panel muestra el pago con su moneda y monto reales en `currency` / `amount_minor`.

Relacionado: [plan-pagos-wompi.md](plan-pagos-wompi.md) (etapa 7), migración
`supabase/migrations/0015_pagos_proveedores.sql`.

## 1. Lo que ya sirve tal cual

Todo lo que no es "hablar con el proveedor" es común y PayPal lo reutiliza:

- Pedido, reserva de stock, vencimiento a los 15 min, preventa y contadores (0003, 0014).
- Pedidos idempotentes, límite por IP y Turnstile (0013).
- Panel (pedidos, despacho, devoluciones, exporte), correos (Resend) y alertas (Telegram).
- Regla de oro de Wompi, igual aquí: **el navegador nunca decide si un pedido quedó pagado.** Solo la
  confirmación del servidor con la API de PayPal o un webhook verificado.

## 2. Lo que prepara la migración 0015 (ya escrita y probada)

| Pieza | Antes | Ahora |
|---|---|---|
| `payments.provider` | texto libre, siempre `wompi` | `wompi` o `paypal` |
| `payments.provider_ref` | única en toda la tabla | única **por proveedor** (`provider`, `provider_ref`) |
| `payments.currency` / `amount_minor` | no existían (todo en `amount_cop`) | moneda y monto cobrado en centavos de esa moneda |
| `payments.method` | medios de Wompi | + `paypal` |
| `payment_refs.provider` / `currency` | no existían | cada intento de pago sabe de qué proveedor es |
| `ops_reconcile_candidates` | todos los intentos | solo los de Wompi (los consulta en la API de Wompi) |
| `confirm_payment` | Wompi | sigue siendo solo de Wompi; busca por (`wompi`, id) |

Probada en un Supabase limpio: paquete 0001–0015, segunda pasada sin errores, pago Wompi aprobado,
aviso repetido sin cambios, aviso tardío `PENDING` que no retrocede, un id repetido entre proveedores
permitido y dentro del mismo proveedor rechazado.

**Pendiente:** aplicarla en pruebas (Supabase Cloud) y en producción (VPS, con backup antes). No cambia
nada visible; se puede aplicar en cualquier momento.

## 3. Decisión de negocio: el precio en dólares

**PayPal no cobra en pesos colombianos** (COP no está entre sus monedas). Hay que cobrar en USD.

| Opción | Pro | Contra |
|---|---|---|
| **A. Precio fijo en USD por producto** (recomendada) | Simple; el comprador ve siempre lo mismo; sin tasa que mantener | Hay que fijar y revisar precios USD a mano |
| B. Conversión desde COP con tasa del día | Siempre alineado con el precio en pesos | El precio USD cambia; hay que guardar la tasa usada y decidir de dónde sale |

Con la opción A: columna `price_usd_cents` (nula = no se vende en USD) en `product_variants` y en
`shipping_methods`, y el pedido guarda `currency` + `total_minor`. **Pendiente de confirmar con One True:**
precios en USD, envío internacional (a qué países y cuánto) y si la boletería también se vende en USD.

## 4. Flujo propuesto (PayPal Orders v2)

```
Navegador                     Worker                               PayPal
  │ elige PayPal              │                                      │
  │──POST /api/orders/:id/paypal──▶ crea intento (payment_refs,      │
  │                           │   provider=paypal, USD) ───────────▶ POST /v2/checkout/orders
  │◀── id de orden PayPal ────│                                      │
  │ aprueba en el botón ─────────────────────────────────────────────▶
  │──POST /api/orders/:id/paypal/capture▶ POST /v2/checkout/orders/{id}/capture
  │                           │   paypal_confirm_capture(...) ──▶ pedido paid
  │◀── estado del pedido ─────│                                      │
                              │◀── webhook PAYMENT.CAPTURE.* ────────│ (respaldo)
                              │   verificar firma con
                              │   /v1/notifications/verify-webhook-signature
```

- **Captura en el servidor** (`intent=CAPTURE`): el Worker captura y aplica el resultado; el navegador solo
  dispara el paso.
- **Webhook** `POST /api/paypal/webhook`: respaldo si el comprador cierra la página. Firma verificada con la
  API de PayPal (`PAYPAL_WEBHOOK_ID`). Eventos: `PAYMENT.CAPTURE.COMPLETED`, `.DENIED`, `.REFUNDED`, `.REVERSED`.
- **Conciliación**: el cron consulta en PayPal los intentos `provider = 'paypal'` sin resultado (igual que
  Wompi, en su propia función).
- **Reembolsos**: se hacen en el panel de PayPal y se registran en nuestro panel como hoy (o por API más adelante).
  `PAYMENT.CAPTURE.REVERSED` (contracargo) deja el pedido en revisión, igual que una anulación de Wompi.

## 5. Base de datos (etapa PayPal)

- `paypal_confirm_capture(p_capture jsonb, p_source text)`: misma lógica de pedido que `confirm_payment`
  (pagado, doble pago, pago tardío, descuento de stock, alertas), con el monto comparado en USD contra
  `orders.total_minor`. Conviene sacar esa lógica común a una función interna que llamen las dos.
- Columnas de precio USD de la sección 3 y `orders.currency` / `orders.total_minor`.
- `payment_refs.amount_minor` cuando se use.

## 6. Configuración

| Dónde | Nombre | Valor |
|---|---|---|
| vars (wrangler.jsonc) | `PAYPAL_API_URL` | `https://api-m.sandbox.paypal.com` / `https://api-m.paypal.com` |
| vars | `PAYPAL_CLIENT_ID` | público (va al botón del navegador) |
| secreto | `PAYPAL_CLIENT_SECRET` | solo en el Worker |
| secreto | `PAYPAL_WEBHOOK_ID` | id del webhook registrado, para verificar firmas |

Pruebas usa la cuenta **sandbox** de PayPal Developer; producción la cuenta de empresa de One True.

## 7. Etapas

1. [x] Esquema multi-proveedor y moneda (0015). Se aplica sola en pruebas; falta producción.
2. [ ] One True confirma precios USD, envío internacional y alcance (merch, boletas).
3. [ ] Cuenta PayPal Business de One True + app en PayPal Developer (live). Sandbox: ya hay app.
4. [x] Migración de precios USD + `paypal_confirm_capture` + conciliación PayPal (0017).
5. [x] Worker: crear orden, capturar, webhook verificado, alertas (`worker/paypal.ts`).
6. [x] Front: botón de PayPal en el carrito, debajo de Wompi, con el total en USD.
7. [ ] Pruebas en sandbox de punta a punta en pruebas.onetrueinc.com (simuladas ya: `tests/integracion/paypal.test.ts`).
8. [ ] Producción con llaves live, primer pago real pequeño y reembolso.
