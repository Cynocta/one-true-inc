# Plan: PayPal (compradores internacionales)

Estado (2026-12-10): **esquema preparado, sin código de PayPal.** PayPal entra **después** de que la tienda
esté en producción con Wompi (la primera entrega es la tienda, contrato v4). Este documento fija las
decisiones que serían caras de cambiar con ventas reales encima.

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

1. [x] Esquema multi-proveedor y moneda (0015). Falta aplicarla en pruebas y producción.
2. [ ] One True confirma precios USD, envío internacional y alcance (merch, boletas).
3. [ ] Cuenta PayPal Business de One True + app en PayPal Developer (sandbox y live).
4. [ ] Migración de precios USD + `paypal_confirm_capture` + conciliación PayPal.
5. [ ] Worker: crear orden, capturar, webhook verificado, alertas.
6. [ ] Front: selector de moneda/medio y botón de PayPal en el carrito (Mateo).
7. [ ] Pruebas en sandbox de punta a punta (aprobado, rechazado, contracargo, webhook perdido).
8. [ ] Producción con llaves live, primer pago real pequeño y reembolso.
