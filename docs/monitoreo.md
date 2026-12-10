# Monitoreo y alertas

Estado: M1 hecha en código (2026-11-27), canal **Telegram**. Falta crear el bot y cargar los secretos.

Objetivo: **si algo falla, Cynocta se entera primero**, antes que One True o un comprador. Cada alerta llega a un canal del equipo con qué pasó, a qué pedido afecta y qué hacer.

Hoy: los errores solo quedan en los registros del Worker (`console.error` + `observability` de Cloudflare). Nadie los mira, así que en la práctica nos enteraríamos por un cliente.

---

## 1. Qué hay que vigilar (cuatro capas)

| Capa | Ejemplos | Cómo se detecta |
|---|---|---|
| **1. Eventos de negocio** (lo más importante: hay plata de por medio) | Webhook con firma inválida; monto que no cuadra; pago aprobado tarde o doble; pedido marcado para revisión; stock negativo; preventa llena; muchos rechazos seguidos | El Worker ya los ve al llamar `confirm_payment` y el webhook. Se emiten como eventos propios. |
| **2. Errores del código** | Excepción en el Worker; Supabase responde 5xx; Wompi no responde; error de JavaScript en el navegador del comprador (checkout roto en un celular) | Captura de errores en Worker y navegador. |
| **3. Disponibilidad** | Sitio caído, API caída, Supabase caído, webhook sin responder | Un monitor externo que pregunta cada minuto a `/api/health`. |
| **4. Cosas que deberían pasar y no pasan** | El cron de vencimiento no corre; hay pagos aprobados en Wompi que no llegaron por webhook; nadie compra en 24 h estando en preventa | "Latido": el cron avisa que corrió; si no avisa, alerta. Conciliación diaria contra Wompi. |

## 2. Propuesta

```
                ┌────────────── Worker (Cloudflare) ──────────────┐
 webhook Wompi ─┤ confirm_payment, pedidos, cron, /api/health      │
 navegador ─────┤ /api/ops/client-error (errores de JS)            │
                │                                                  │
                │ notify(evento) ──▶ tabla ops_events (Supabase)   │  historial + no repetir
                │        │                                         │
                │        └──▶ Telegram (grupo "OneTrue · Alertas") │  inmediato, sin depender del VPS
                └──────────────────────────────────────────────────┘
 Uptime Kuma (VPS) ──cada 60 s──▶ /api/health        ──▶ Telegram
 Uptime Kuma ◀──latido── cron del Worker cada 5 min   (si no llega en 15 min ──▶ Telegram)
```

### Por qué así

- **El Worker avisa directo a Telegram** (una llamada HTTP a la API de bots). No depende del VPS, así que funciona desde hoy y sigue funcionando si el VPS se cae.
- **`ops_events` en Supabase** guarda cada evento: sirve de historial, para el panel de administración (etapa 5) y para no mandar la misma alerta 50 veces. Por ejemplo, "Supabase caído" se avisa una vez cada 15 minutos con un contador, no en cada request.
- **Uptime Kuma** ya existe en el VPS de Cynocta: vigila desde afuera que el sitio responda y que el cron siga vivo. Si el problema es del Worker mismo, el Worker no puede avisar; por eso hace falta alguien externo.
- **Errores de código**: empezar capturándolos con el mismo `notify` (Worker y navegador). Si el volumen crece o queremos trazas completas, sumar **Sentry** (plan gratis) o **GlitchTip** (compatible con Sentry, se aloja en el VPS). No hace falta el primer día.

### Canal: por qué Telegram

| Canal | A favor | En contra |
|---|---|---|
| **Telegram (bot en un grupo)** | Gratis, inmediato, API oficial y simple, se silencia por grupo, funciona sin el VPS | Hay que tener Telegram instalado |
| WhatsApp (Evolution API del VPS) | Es lo que todos miran | API no oficial (riesgo de bloqueo del número), depende del VPS: si el VPS cae, no llega la alerta de que algo cayó |
| Correo | Queda registro | Nadie lo ve a tiempo |

Recomendación: **Telegram para Cynocta** (alertas técnicas y de pagos). Más adelante, los avisos "de negocio" para One True (una venta nueva, un pedido por despachar) pueden ir por WhatsApp desde n8n/Evolution. Son otra cosa: no son alertas de error.

## 3. Niveles y qué hacer con cada uno

| Nivel | Cuándo | Aviso | Ejemplos |
|---|---|---|---|
| 🔴 **Crítico** | Se puede estar perdiendo plata o ventas ahora | Inmediato, con mención al equipo | Webhook con firma inválida repetida; monto no cuadra; cobro doble; sitio o API caídos; Supabase caído; checkout con errores de JS en varios compradores |
| 🟠 **Atención** | Algo requiere una persona hoy | Inmediato, sin mención | Pedido pagado tarde (revisar stock o devolver); pago PENDING de más de 1 h; cron no corrió; Wompi lento |
| 🔵 **Info** | Para saber, no para actuar | Resumen diario a las 8 a. m. | Ventas del día, rechazos, pedidos por despachar |

Cada mensaje dice: **qué pasó, pedido o referencia, ambiente (sandbox/producción) y el siguiente paso.** Nunca datos de tarjeta, documento ni dirección completa.

## 4. Catálogo inicial de eventos

| Código | Nivel | Dónde se emite |
|---|---|---|
| `webhook.bad_signature` | 🔴 | Webhook: checksum no cuadra |
| `payment.amount_mismatch` | 🔴 | `confirm_payment` → `review_reason = 'amount'` |
| `payment.double` | 🔴 | `review_reason = 'double_payment'` |
| `payment.late` | 🟠 | `review_reason = 'late'` (aprobado después de vencer) |
| `payment.voided` | 🟠 | `review_reason = 'voided'` |
| `payment.pending_long` | 🟠 | Cron: pago PENDING de más de 1 h |
| `stock.negative` | 🟠 | Stock por debajo de 0 tras un pago tardío |
| `api.supabase_down` | 🔴 | Supabase 5xx o sin conexión (agrupado) |
| `api.wompi_down` | 🟠 | Wompi 5xx o sin conexión (agrupado) |
| `api.exception` | 🟠 | Excepción no controlada en el Worker |
| `client.js_error` | 🟠 (🔴 si se repite) | Error de JavaScript en tienda o checkout |
| `cron.missed` | 🟠 | Uptime Kuma: no llegó el latido |
| `cron.failed` (cola) | 🔴 | Avisos de Wompi guardados en la cola D1 que la base sigue rechazando, o más de 30 min sin aplicarse: revisar la base; se aplican solos al volver |
| `site.down` | 🔴 | Uptime Kuma: `/api/health` no responde |
| `daily.summary` | 🔵 | Cron diario |

## 5. Etapas

### M1. Base (sin VPS) — HECHA en código
- [x] `supabase/migrations/0005_monitoreo.sql`: tabla `ops_events`, `ops_record` (agrupa repetidos: crítico vuelve a avisar a los 15 min, atención a los 60, info nunca), `ops_ping` y `ops_pending_payments`.
- [x] `worker/ops.ts`: `notify()` con el catálogo de eventos (título + qué hacer). Guarda en `ops_events` y manda a Telegram; si Supabase no responde, avisa igual con un freno en memoria.
- [x] Worker: todo `/api/*` envuelto (excepción → `api.exception`); errores de Supabase separados en caída (`api.supabase_down`, 5xx o sin conexión) y fallo de una función (`api.db_error`, 4xx); Wompi caído (`api.wompi_down`); alertas de `confirm_payment` (monto, cobro doble, tardío, anulado, stock negativo); cron con `payment.pending_long`, `cron.failed` y latido a `ALERT_HEARTBEAT_URL`.
- [x] `GET /api/health`: 200 si la base responde, 503 si no (también dice si pagos y webhook están configurados).
- [x] Probado en local con Telegram y Wompi simulados: firma inválida ×3 → 1 aviso; monto distinto, cobro doble, pago tardío y pago pendiente largo → 1 aviso cada uno con el pedido; base caída ×3 → 1 aviso y health 503; el cron no repite el aviso del mismo pedido.
- [x] (2026-12-10) Bot @Alertas_Cybot y grupo "OneTrue · Alertas" (grupo básico: si Telegram lo convierte en supergrupo cambia el id y hay que actualizarlo). Secretos cargados en el Worker de pruebas y en `/etc/onetrue/alertas.env` del VPS. Producción: cargar los mismos al desplegarla.
- [ ] Aplicar `0005_monitoreo.sql` en Supabase.

Ejemplo de mensaje:

```
🔴 CRÍTICO · develop
Pago aprobado con monto distinto al pedido
Pedido: OT-2026-755090
origen: webhook
➜ NO despachar. Comparar el monto en el panel de Wompi con el pedido y devolver o cobrar la diferencia.
```

### M2. Navegador
- [ ] Capturar errores de JavaScript (`window.onerror`, `unhandledrejection`) en tienda, carrito y resultado → `POST /api/ops/client-error` (limitado por IP, sin datos personales).

### M3. Monitores externos (con el VPS)
- [ ] Uptime Kuma: monitor HTTP de `/api/health` cada 60 s y monitor de latido ("push") que el cron del Worker llama cada 5 min. Notificación de Kuma → mismo grupo de Telegram.
- [ ] Resumen diario 🔵 (cron 8 a. m.).

### M4. Si hace falta más
- [ ] Sentry (nube, plan gratis) o GlitchTip (VPS) para trazas completas de errores.
- [ ] Conciliación diaria contra Wompi (etapa 4 del plan de pagos) → `payment.missing_webhook`.

## 6. Decisiones abiertas

1. Canal: ¿Telegram como se propone?
2. Quiénes de Cynocta van en el grupo, y si alguien de One True entra (propuesta: no; ellos reciben avisos de negocio por otro lado).
3. Horario: ¿los 🟠 de madrugada se guardan para la mañana?
