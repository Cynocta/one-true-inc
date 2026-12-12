# Plan de contingencia, seguridad y escalabilidad

Auditoría del 2026-12-10 sobre el Supabase del VPS (`docs/supabase-vps.md`), el código del
repo (rama `develop`) y fuentes oficiales. Objetivo: recuperarse de la pérdida total del VPS,
no perder pagos ni boletas, validar accesos sin internet y aguantar una venta masiva, con
**USD 0 adicionales al mes** mientras las cuotas gratuitas alcancen.

Convención: **[medido]** = lo comprobé en el VPS o en el código; **[fuente]** = documentación
oficial consultada hoy; **[supuesto]** = estimación mía, a confirmar con datos reales.

---

## 0. Resumen y matriz

| Riesgo | Estado real hoy | Acción necesaria | Gravedad / probabilidad | Prioridad | Costo |
|---|---|---|---|---|---|
| Pérdida del VPS | Backup diario **solo en el mismo disco**; sin WAL; RPO hasta 24 h y pérdida total si el VPS desaparece | WAL-G a R2 + dump lógico + copia "bóveda" + simulacro | Catastrófica / media | **Crítica** | $0 (R2 pide tarjeta) |
| PostgreSQL | **Ya ajustado** (1,5 GB shared_buffers, aprobado antes de este plan); sin límites de memoria por contenedor ni timeouts para `service_role` | Límites de memoria, timeouts, pool de PostgREST, quitar Logflare | Alta / baja | Alta | $0 |
| Escaneo offline | **No existe escáner real ni emisión de boletas.** El panel tiene un simulador de puerta (demo) | Construir emisión + escáner PWA offline sobre tablas que ya existen | Crítica el día del evento / alta | **Crítica** | $0 |
| Saturación | 2 vCPU, VPS en **Boston** (~130 ms desde Colombia). Un tipo de entrada muy pedido se atiende **en fila** (bloqueo de fila). La "caché de 5–10 s" **no es de Cloudflare** | Caché real en el Worker, Turnstile, prueba de carga con commits, umbrales y ampliación previa | Alta / media | Alta | $0 inicial |
| Integridad de pagos | `confirm_payment` idempotente y conciliación cada 5 min **[medido en código]**. Falta: emisión de boletas, clave de idempotencia de pedidos y registro de webhooks fuera del VPS | Emitir boletas dentro de la confirmación, outbox de webhooks en R2, idempotency key | Crítica / media | **Crítica** | $0 |

**Corrección a lo que dije antes:** las respuestas de `/api/*` llevan `Cache-Control: public,
max-age=5/10`, pero el Worker corre primero (`run_worker_first`) y **no usa la Cache API**, así
que Cloudflare no las guarda: solo las cachea el navegador de cada comprador. En una venta
masiva cada visitante llega hasta el VPS. Se arregla en el Worker (Riesgo 4).

**Cambio ya hecho antes de recibir este plan:** el ajuste de PostgreSQL (1,5 GB) se aplicó
con tu "Sí, ajústala", con backup previo y reinicio de `db` (~5 s). Rollback en §2.4.

---

## 1. Riesgo 1 — Pérdida completa del VPS

> **2026-12-10: se reevaluó el proveedor.** Ver `docs/backup-externo-b2.md`: se recomienda
> Backblaze B2 sin tarjeta (no puede cobrar) en lugar de R2 (tarjeta obligatoria y sin tope), y
> rclone + herramientas nativas de PostgreSQL 17 en lugar de WAL-G (roto con B2 en v3.0.10).

### 1.1 Cloudflare R2 Free [fuente: developers.cloudflare.com/r2/pricing, modificada 2026-12-08]

| | Gratis al mes (solo clase Standard) | Precio después |
|---|---|---|
| Almacenamiento | 10 GB-mes | USD 0,015/GB-mes; **sube a 0,0185** (nuevas suscripciones desde 2027-01-01; las anteriores conservan 0,015 hasta 2027-03-15) |
| Clase A (PUT, LIST, COPY, multipart) | 1 millón | USD 4,50 / millón |
| Clase B (GET, HEAD) | 10 millones | USD 0,36 / millón |
| Salida de datos | gratis | gratis |
| DELETE | gratis | gratis |

- Infrequent Access **no tiene cuota gratis** y cobra 30 días mínimos y USD 0,01/GB por leer:
  no usarla.
- **Pide tarjeta** para activar R2 aunque se quede en el plan gratis, y **no hay tope de
  gasto**: lo que pase de la cuota se cobra en la siguiente factura [fuente: comunidad y docs
  de facturación de Cloudflare]. La protección contra cobros es nuestra: alertas al 50/75/90 %
  y retención acotada.
- La cuota es mensual; el almacenamiento se mide como promedio del pico diario.
- Bloqueo de objetos (bucket lock): **no lo pude confirmar** en la página de precios; verificar
  en la documentación de R2 antes de depender de él (ver "bóveda" en 1.3, que no lo necesita).

### 1.2 Almacenamiento real [medido 2026-12-10]

| Qué | Tamaño |
|---|---|
| Base `postgres` (OneTrue + Auth + Storage) | 24 MB |
| Base `_supabase` (logs de Logflare) | 16 MB |
| `volumes/db/data` | 141 MB (incluye 80 MB de WAL en el directorio) |
| Supabase Storage (`volumes/storage`) | 8 KB (vacío) |
| Edge Functions | 56 KB |
| Imágenes Docker (reconstruibles) | 11,2 GB |
| Un backup completo comprimido | ~640 KB |
| **WAL en reposo** | **~600 MB/día** (856 kB en 120 s) |
| WAL comprimido (zstd -3 / gzip -6) | **23 % / 26 %** del original → ~140 MB/día |
| Slot lógico de Realtime | retiene ~61 MB (tope `max_slot_wal_keep_size` 512 MB) |

`onetrue.orders` pesa 6,8 MB con 0 filas vivas: son filas muertas de las pruebas de carga
(transacciones deshechas); autovacuum las limpia solo.

**El WAL en reposo es casi todo Logflare** (los logs de los contenedores se guardan dentro de
Postgres, en `_supabase`). Es el mayor consumidor potencial de R2 y nada tiene que ver con
ventas.

Imprescindible vs reconstruible:

| Imprescindible (va a R2) | Reconstruible (no va) |
|---|---|
| Base `postgres` completa (pedidos, pagos, boletas, escaneos, usuarios de Auth, metadatos de Storage) | Imágenes Docker (se bajan otra vez) |
| Archivos de Storage | Base `_supabase` / logs de Logflare (deseable, no imprescindible) |
| `.env` (secretos) **cifrado** | Clon oficial `/opt/src/supabase` |
| Overrides propios: `docker-compose.onetrue*.yml`, `volumes/proxy/caddy-onetrue/`, `conf.d/zz-onetrue.conf`, `scripts/` | Migraciones y Edge Functions: ya están en Git (copia extra barata igual) |
| Claves de cifrado de los backups → **fuera del VPS** (gestor de contraseñas) | |

### 1.3 Estrategia de backups

**WAL-G vs pgBackRest** → **WAL-G**.

| | WAL-G | pgBackRest |
|---|---|---|
| Encaje con la imagen de Supabase | La imagen trae `/etc/postgresql-custom/wal-g.conf` preparado (Supabase Cloud usa WAL-G); el binario **no** viene incluido [medido] | Hay que instalar el paquete y sus dependencias dentro del contenedor |
| Instalación | Un binario estático montado en el contenedor por el override (sin imagen propia) | Imagen propia o instalación en cada actualización |
| R2 (S3 compatible) | Sí | Sí |
| Compresión / cifrado | zstd/brotli/lz4; cifrado libsodium | zstd/lz4; cifrado AES |
| Verificación | `wal-g wal-verify integrity timeline`, `backup-list` | `pgbackrest verify` (más completo) |
| Incrementales | Delta backups | Incremental por bloque (mejor) |

pgBackRest es más completo, pero para una base de decenas de MB no compensa su complejidad.

**Política propuesta** (todo cifrado antes de salir del VPS):

| Capa | Frecuencia | Retención | Para qué |
|---|---|---|---|
| WAL-G: WAL continuo | `archive_timeout = 300` (como mucho 5 min) | lo que cubran los 2 base backups | Recuperar a un punto en el tiempo (PITR) |
| WAL-G: base backup | Semanal (domingo 04:00 COL) | **2 completos** (`delete retain FULL 2`) → ventana PITR de 7 a 14 días | Base del PITR |
| `pg_dump` lógico (lo que ya hace `backup.sh`) | Diario | 7 diarios en R2 | Independiente de WAL-G: si WAL-G falla o el WAL se corrompe, igual hay copia |
| Storage | Diario, `rclone sync` con `--backup-dir` | archivos borrados o cambiados se guardan 30 días | Recuperar fotos o archivos borrados |
| Config (`config.tar.gz` cifrado) | Diario, con el dump | 7 | Reconstruir igual |
| **Bóveda** | Diario, la hace el **Worker de Cloudflare** (cron) | 4 semanales + 3 mensuales del dump | Si alguien compromete el VPS y borra el bucket principal, el VPS no tiene credenciales de la bóveda |
| Snapshot Hostinger | Manual antes de cada mantenimiento | 1 (Hostinger guarda uno solo) | Volver atrás rápido en el mismo proveedor |
| Backup semanal Hostinger | El que trae el plan | Según el panel (las páginas de soporte se contradicen: 1 o 2 semanales) | Complemento; **no** cuenta como copia externa |

Reglas:
- **Nunca borrar el último backup válido**: el script de limpieza solo borra si el backup
  nuevo pasó la verificación (`wal-g backup-list` + `wal-verify` + restauración de prueba
  semanal). Si falla la verificación, no se borra nada y se avisa.
- Tokens separados: el VPS tiene un token R2 de **lectura/escritura solo sobre su bucket**;
  la bóveda vive en otro bucket que solo ve el Worker.
- Alertas de cuota: un job diario calcula el tamaño del bucket (`rclone size`, unas pocas
  operaciones LIST) y avisa por Telegram al **50 %, 75 % y 90 %** de 10 GB.
- Verificación automática: cada domingo, después del base backup, se restaura el último
  backup en un contenedor desechable (como ya se probó el 2026-12-10) y se comparan conteos
  de pedidos, pagos y boletas. Resultado a Telegram.
- Logflare: **recomiendo apagar el overlay de logs** (`docker-compose.logs.yml`). Baja el WAL
  en reposo (a confirmar midiendo después) y libera ~600 MB de RAM. Se pierde el visor de
  logs de Studio; los logs siguen en `docker logs` y journald.

### 1.4 Proyección de R2 Free

Mediciones: base 40 MB, WAL en reposo ~140 MB/día comprimido, backup completo ~0,6 MB.
Supuestos [supuesto] por pedido: ~5 KB de filas (pedido, ítems, pago, cliente, boletas,
escaneos) + **~75 KB de `mail_log.html`** (la copia de cada correo: 3 correos de ~25 KB). Ese
HTML es lo que más crece. Compresión del dump ≈ 5×. Amplificación de escritura del WAL ≈ 3×.
Storage: 100 MB / 300 MB / 1 GB.

| Escenario | Pedidos al mes [supuesto] |
|---|---|
| Conservador | 500 |
| Realista | 3.000 |
| Alto crecimiento | 20.000 |

Ocupación estimada en R2 = 16 × base comprimida (2 base + 7 dumps + 7 en bóveda) + WAL de 14
días + Storage, **con Logflare apagado** (WAL en reposo ~0,3 GB a confirmar):

| Meses | Conservador | Realista | Alto |
|---|---|---|---|
| 3 | ~0,9 GB | ~3,1 GB | **~17 GB** |
| 6 | ~1,3 GB | ~5,4 GB | ~33 GB |
| 12 | ~2,1 GB | **~10 GB** | ~63 GB |
| 24 | ~3,6 GB | ~19 GB | ~125 GB |

Con Logflare encendido se suman ~1,7 GB más (el WAL de 14 días en reposo pasa de ~0,3 a ~2 GB).

Respuestas:
- **¿Alcanzan los 10 GB?** Conservador: sí, los 24 meses. Realista: ~12 meses. Alto: no pasa
  del primer o segundo mes con esta política.
- **¿Qué crecimiento la rompe?** Para durar 24 meses, unos **1.500 pedidos al mes**; a 3.000 al
  mes alcanza un año. El factor dominante son las 16 copias de una base que crece por el HTML
  de los correos.
- **Costo al pasarse** (a 0,0185 USD/GB-mes): realista a 24 meses ≈ 9 GB extra ≈
  **USD 0,17/mes**; alto a 24 meses ≈ 115 GB extra ≈ **USD 2,1/mes**. Las operaciones no
  pesan: ~9.000 PUT al mes por WAL frente a 1 millón gratis.
- **Cómo seguir en cero:**
  1. Sacar el HTML de `mail_log` del backup: guardar el correo en R2 o regenerarlo desde la
     plantilla, y conservar solo los metadatos. Reduce la base 10–15×. **Es la palanca
     principal.**
  2. Bajar la bóveda a 4 semanales y los dumps diarios a 3.
  3. Apagar Logflare.
  4. Retener 1 base completa + WAL en vez de 2. La ventana de PITR baja a 7 días.
  5. Mover lo frío (pedidos de más de 18 meses) a un dump anual.

  Con 1 y 3, el escenario realista cabe en 10 GB mucho más allá de 24 meses [supuesto].

Todo lo anterior es estimación. Se recalcula con datos reales al mes de vender.

### 1.5 Recuperación ante desastres

Objetivos:

| | Hoy | Con el plan |
|---|---|---|
| **RPO** (datos que se pueden perder) | Hasta 24 h, y **todo** si se pierde el disco | ≤ 5 min (WAL-G) + webhooks de Wompi guardados aparte (outbox, §5): **0 pagos perdidos** |
| **RTO** (tiempo hasta volver a vender) | Indefinido | **≤ 2 h** con el runbook practicado; ~4 h la primera vez |

Runbook (`scripts/dr-restaurar.sh`, por escribir y ensayar):
1. Comprar un VPS nuevo (Hostinger u otro proveedor; Ubuntu 22.04/24.04, ≥ 2 vCPU / 8 GB) y
   cargarle la llave SSH.
2. `setup.sh` oficial con la **misma** release (`.supabase-version` sale de `config.tar.gz`)
   → Docker y Supabase.
3. Descifrar `config.tar.gz` (clave del gestor de contraseñas) → `.env`, overrides, Caddyfile,
   `zz-onetrue.conf`. Mismas claves JWT, así las apps no cambian nada.
4. Restaurar Postgres con WAL-G: `backup-fetch LATEST` + `restore_command` + `recovery_target_time`
   (o el final del WAL). Alternativa: el último `pg_dump` (roles primero, ya probado).
5. Storage: `rclone copy` desde R2.
6. DNS: cambiar el registro A de `api.onetrueinc.com` a la IP nueva (TTL automático ~5 min).
7. Reproducir el outbox de webhooks de Wompi y lanzar la conciliación (`ops_reconcile_candidates`).
8. Verificar: conteos de pedidos, pagos aprobados y boletas contra el último reporte; pedidos
   pendientes y reservas; prueba de compra en sandbox; escaneo de una boleta de prueba.
9. Reabrir ventas (quitar el modo mantenimiento del Worker).

**Simulacro**: primero restaurar en un contenedor del mismo VPS (ya hecho con el dump). Después,
un simulacro completo en un VPS desechable (Hostinger por horas u otro proveedor con prueba
gratis), cronometrado, que termina con una compra de prueba. **Hecho en el PC el 2026-12-10**
(ver C5 abajo): RTO 8 min sin contar instalar el servidor.

---

## 2. Riesgo 2 — PostgreSQL y memoria

### 2.1 Estado real [medido]

| Parámetro | Valor | Comentario |
|---|---|---|
| shared_buffers | 1.536 MB (antes 160 MB) | Aplicado hoy |
| effective_cache_size | 4 GB | |
| work_mem / maintenance_work_mem | 16 MB / 256 MB | |
| max_connections | 100 | Uso actual: 47 (casi todo idle de los servicios) |
| wal_buffers / max_wal_size / checkpoint_timeout | 16 MB / 2 GB / 5 min | |
| statement_timeout | `anon` 3 s, `authenticated` 8 s, `authenticator` 8 s; **`service_role` sin límite** | El Worker entra como `service_role` |
| idle_in_transaction_session_timeout | 0 (sin límite), salvo Auth 60 s | |
| Pool de PostgREST | 10 conexiones (por defecto) | Es el control de concurrencia real de la API |
| Supavisor | pool 20 / máx. 100 clientes | Solo para conexiones directas (túnel); el Worker no lo usa |
| Límites de memoria por contenedor | **Ninguno**, salvo Edge Functions (512 MB) | Un servicio desbocado puede hacer que el OOM killer mate a Postgres |
| RAM | 2,1 GB usados / 5,3 GB disponibles; swap 4 GB sin uso; swappiness 10 | |
| OOM en el historial | 0 | |

### 2.2 Propuesta

1. **Mantener 1,5 GB** de shared_buffers. Con ~2 GB del resto de servicios queda margen.
   No subir a 2 GB mientras Logflare siga encendido.
2. **Límites de memoria** (`mem_limit` en `docker-compose.onetrue.yml`): analytics 1 GB,
   studio 512 MB, meta 256 MB, vector 256 MB, imgproxy 256 MB, realtime 512 MB. Ninguno en `db`,
   `rest`, `kong` ni `auth`. Además `oom_score_adj: -800` para `db`: si falta memoria, el kernel
   mata primero un servicio secundario.
3. **Timeouts**: `service_role` con `statement_timeout = 10s` y `lock_timeout = 5s`;
   `idle_in_transaction_session_timeout = 60s` global. Ningún RPC de compra tarda más de
   ~30 ms hoy.
4. **Pool de PostgREST**: dejarlo en 10–15. Más conexiones **no** aceleran un tipo de entrada
   muy pedido (se atiende en fila por el bloqueo de fila, §4.1) y sí aumentan la contención.
5. **Apagar Logflare** (también en §1.3).

### 2.3 Contingencias

| Señal | Advertencia | Emergencia | Acción |
|---|---|---|---|
| RAM disponible | < 1,5 GB (20 %) | < 800 MB (10 %) | 1) parar Studio, analytics y vector (`docker stop`); 2) bajar el pool de PostgREST |
| Swap usado | > 500 MB | > 1,5 GB | Igual que arriba; si persiste, revisar `pg_stat_activity` y queries con `work_mem` alto |
| OOM killer | cualquier evento | `db` afectado | El monitor revisa `journalctl -k`; `db` se reinicia solo (`unless-stopped`); revisar el WAL |
| Conexiones | > 70 de 100 | > 85 | Ver quién (`pg_stat_activity`); matar idle-in-transaction; bajar pools |
| Consultas lentas | p95 RPC > 200 ms | > 1 s | `pg_stat_statements`; `log_min_duration_statement = 500ms` |
| Bloqueos | espera > 1 s | > 5 s | `pg_blocking_pids`; `lock_timeout` corta solo |

Prioridad en emergencia: **pagos y pedidos > boletas > catálogo > panel > Studio/logs**.

### 2.4 Procedimiento (y rollback del cambio de hoy)

Backup → snapshot de Hostinger (si es grande) → cambio → `sh run.sh recreate db` (~5 s) →
pruebas (`docs/supabase-vps.md`, sección Pruebas) → comparar con pgbench.
Rollback: `docker exec supabase-db rm /etc/postgresql-custom/conf.d/zz-onetrue.conf` y
`sh run.sh recreate db`.

---

## 3. Riesgo 3 — Escaneo sin internet

### 3.1 Estado real [medido en código]

- **No hay emisión de boletas.** `confirm_payment` marca el pedido como pagado; el comentario
  de `0004_pagos.sql` dice que la emisión "llega con la etapa de boletería".
- **No hay `scan_ticket` ni escáner real.** `src/features/admin/components/sections/Door.tsx`
  es un **simulador de puerta** con datos demo que ya modela las reglas correctas: existe, es
  de este evento, entra una vez, modo sin conexión y sincronización posterior.
- **La base ya está pensada para offline**: `tickets.code` (aleatorio, único),
  `tickets.status` (`valid` / `used` / `void`), `scans` con `device`, `gate`, `synced_at`, y
  un índice único `scans_one_ok` que permite **un solo ingreso válido por boleta** (gana el
  primero que llega al servidor).
- Tecnología: Next.js 16 con export estático, React 19 y la librería `qrcode` (solo genera).
  **No hay** service worker, manifest, IndexedDB ni lector de cámara.
- El panel ya tiene el rol `door` y sesiones seguras.

→ Se extiende lo que existe: tablas, rol `door`, sesión del panel y la UI del simulador.

### 3.2 Diseño offline-first

**QR firmado** (autenticidad sin conexión):
`OT1.<ticket_id corto>.<evento corto>.<firma Ed25519>`. La clave privada vive solo como secreto
del Worker; la app de puerta trae la **clave pública**. Un QR falso o modificado no pasa la
firma, aunque el celular no tenga la boleta en su lista.

**App de puerta** = ruta del panel `/admin/puerta` como **PWA instalable** (manifest + service
worker que deja la app disponible sin red) + **IndexedDB**:
1. Antes de abrir puertas, descarga el paquete del evento: boletas válidas (id, zona, titular
   abreviado, estado), anuladas, versión y fecha. El paquete va firmado por el servidor, así se
   detecta si alguien lo altera en el celular.
2. Al escanear: verifica la firma, el evento y que no esté anulada → busca en la lista →
   revisa los escaneos locales → muestra **verde / ya ingresó / falsa / otro evento / no está
   en la lista (firma válida)**.
3. Guarda el ingreso en IndexedDB con un id de operación único (`uuid` del dispositivo), la hora
   del dispositivo y la diferencia de reloj con el servidor medida en la última sincronización.
4. Cola de pendientes: al volver la red envía lotes a `POST /api/door/scans`. El servidor
   inserta con `on conflict` usando el id de operación (reenviar no duplica) y el índice
   `scans_one_ok` decide quién entró primero.
5. Mientras haya red: cada escaneo va directo al servidor, que es la fuente de verdad, y
   descarga cambios cada 30 s (ingresos de otras puertas, anulaciones).

Lector de cámara: `BarcodeDetector` nativo (Chrome en Android); para iPhone o navegadores sin
él, una librería (zxing-wasm). **Celulares Android con Chrome son el equipo recomendado.**

### 3.3 Duplicados sin red (límite real)

**No se puede garantizar** que dos celulares sin red rechacen la misma boleta: ninguno sabe que
el otro ya la aceptó. Mitigaciones, de la más simple a la más compleja:
1. **Puerta por zona**: cada boleta solo es válida en la puerta de su zona (la zona va en el
   QR). Si cada puerta tiene un solo celular activo a la vez, el duplicado entre puertas
   desaparece.
2. Wi-Fi local sin internet: un router de bolsillo al que se conectan los celulares de la misma
   puerta; un portátil hace de coordinador local. **Opcional, fase 2**: agrega complejidad.
3. Conciliación: al sincronizar, el servidor marca los ingresos duplicados (`result = 'dup'`
   tardío) y el reporte posterior al evento los lista para revisarlos.
4. Manual: si alguien reclama "ya entró otra persona con mi QR", el supervisor revisa documento
   y registra un ingreso `manual` con motivo (ya existe en el simulador y en la tabla).

### 3.4 Seguridad

| Amenaza | Control |
|---|---|
| QR falsificado o alterado | Firma Ed25519; clave privada solo en el Worker |
| Reutilizar el QR (captura de pantalla) | Primer escaneo gana (local + servidor); ver 3.3 |
| Lista desactualizada | Paquete con versión y fecha; **no se puede activar el modo offline con un paquete de más de 2 h** al abrir puertas, y la app avisa si pasan más de 6 h sin sincronizar |
| Boleta reembolsada después de descargar | No se sabe sin red (riesgo aceptado); se marca en la conciliación |
| Sincronización duplicada | Id de operación único con `on conflict do nothing` |
| Hora incorrecta del celular | Se guardan la hora del dispositivo y la diferencia medida; el servidor registra `synced_at` |
| Manipular IndexedDB | Paquete firmado; registros con el id de la sesión de puerta; el servidor revalida todo |
| Celular perdido | Sesión de puerta revocable desde el panel; la lista solo tiene datos mínimos (sin documento completo ni correo) |

### 3.5 Operación del día del evento

- **D-1**: cargar y probar todos los celulares (1 por puerta + **1 de reserva por cada 2
  puertas**), baterías externas, un plan de datos de otra operadora en cada celular o un router
  4G. Iniciar sesión con rol `door`.
- **H-2**: descargar el paquete; verificar en el panel "dispositivos sincronizados: N/N, versión X".
- **Durante**: modo en línea; si se cae la red, la app pasa sola a offline (banner amarillo).
  Si alguna boleta falla, se resuelve con supervisor y lista impresa de respaldo por zona
  (código + titular) para casos extremos.
- **Después**: todos los celulares sincronizan (el panel muestra 0 pendientes) → reporte de
  duplicados y anomalías → cierre.
- **Prohibido offline**: vender, confirmar pagos o crear boletas. Solo validar.

---

## 4. Riesgo 4 — Saturación en ventas masivas

### 4.1 Qué midieron de verdad las pruebas [medido]

| Pregunta | Respuesta |
|---|---|
| ¿Ejecutó el flujo completo? | Ejecutó `shop_create_order` completo (validación, precio, envío, reserva) **dentro de Postgres**. **No** pasó por Cloudflare, el Worker, Caddy, Kong ni PostgREST, ni cobró en Wompi |
| ¿Representa producción? | **No del todo**: las transacciones se deshicieron, así que (a) no hubo costo de commit/fsync y (b) **nunca se acumularon pedidos pendientes**. `variant_reserved()` suma todos los pedidos pendientes del SKU **mientras tiene el bloqueo**, así que con miles de reservas abiertas cada pedido tarda más |
| CPU | ~60 % usuario + ~8 % sistema; ~30 % libre. No se saturó |
| Bloqueos | Con 20 sesiones sobre el mismo SKU, **~17 de 20 esperaban el bloqueo de la fila** (`Lock:transactionid`). Una sola sesión: **1 ms** por pedido y 1.000 pedidos/s. Con 20: 25 ms y ~800/s → **un SKU o zona se atiende en fila** |
| Conexiones | 20 directas a Postgres (no por el pool de PostgREST, que en producción limita a 10) |
| Lecturas | `shop_catalog` por Kong + PostgREST desde el mismo VPS, sin TLS ni red: ~1.200 req/s, p95 122–131 ms |
| Red real | Desde Colombia a la API: **TCP 131 ms, TLS 247 ms, total 341 ms** (el VPS está en Boston). Un pedido real paga 1–3 viajes Worker→VPS |
| Boletería | Sin medir (no hay eventos ni emisión) |

Conclusión: la capacidad de **CPU** sobra para miles de compradores; el límite real es la **fila
sobre un mismo tipo de entrada** y la **latencia de red** al VPS, no los núcleos.

### 4.2 Pruebas de carga propuestas (entorno aislado)

Se corren sobre una **copia** restaurada (contenedor desechable o el Supabase de pruebas), con
commits reales, Wompi simulado (el Worker de pruebas ya tiene modo simulado) y nunca sobre la
base de producción.

| Escenario | Qué simula |
|---|---|
| A. 5.000 visitantes | 5.000 sesiones leyendo catálogo y disponibilidad cada 5–10 s (k6 desde un PC o GitHub Actions, gratis) |
| B. 500 / 1.000 / 2.000 compradores | Crean pedido en 2 minutos sobre **la misma zona**, con commits, acumulando reservas |
| C. Agotamiento | Más compradores que cupos: ninguno debe quedar sobrevendido |
| D. Pagos | Confirmaciones y webhooks simultáneos, repetidos y desordenados (con firma de prueba) |
| E. Boletas | Emisión al confirmar (cuando exista) |
| F. Puerta | 4 puertas × 1 escaneo/s + sincronización de 2.000 escaneos offline |
| G. Sostenida | 30 min al 50 % del pico de B |

Se mide: RPS, p50/p95/p99, errores, CPU, RAM, conexiones, esperas por bloqueos y duración de
las transacciones (`pg_stat_statements`).

Criterios de aceptación: 0 sobreventas, 0 pagos duplicados, 0 boletas duplicadas, p95 de
compra < 1 s con 1.000 compradores en 2 min y errores < 1 %.

**Resultado de la primera corrida (2026-12-10)** — kit en `infra/carga/` (`correr.sh`). Copia
desechable en el VPS: misma imagen y misma configuración de Postgres que producción, esquema
completo con migraciones 0001–0013, datos inventados, sin red. Commits reales y reservas que se
acumulan (no se deshacen). Mide la capa de base: falta sumar la red (~340 ms) y Worker/Kong/PostgREST.

| Escenario | Pedidos | Por segundo | p50 | p95 | p99 | Errores |
|---|---|---|---|---|---|---|
| B1: 1.000 compradores, misma talla, 10 conexiones (= pool de PostgREST) | 1.000 | 190 | 47 ms | 102 ms | 114 ms | 0 |
| B2: 2.000 más con 1.000→3.000 reservas vivas | 2.000 | 111 | 21 ms | 313 ms | 338 ms | 0 |
| B3: 1.000 más con **20** conexiones y 3.000→4.000 reservas | 1.000 | 40 | 51 ms | **2,0 s** | 2,0 s | 0 |
| C: 1.000 intentos sobre 300 unidades | 1.000 | 101 | 240 ms | 417 ms | 469 ms | 700 `out_of_stock` (esperado) |
| D: 2.000 avisos de Wompi repetidos y desordenados | 2.000 | 2.070 | 0,6 ms | 29 ms | 52 ms | 0 |

Invariantes: **0 sobreventas** (300 pedidos para 300 unidades), **0 pagos duplicados** (300 pagos
para 300 transacciones, con repetidos y PENDING después de APPROVED), stock final exacto (0), 0
pedidos a revisión, 0 stock negativo, una llave de idempotencia por pedido. Producción no se vio
afectada: 13 sondeos a la API durante la prueba, todos 200, máximo 39 ms.

Lectura:
- Con el volumen esperado (1.000 compradores en 2 min ≈ 8/s) sobra margen: la base atiende
  40–190 pedidos/s **de una misma talla**. Criterio de p95 < 1 s: cumplido salvo en B3.
- **El pool de 10 conexiones ayuda**: con 20 (B3) el p95 sube a 2 s por la fila sobre el
  bloqueo. No subir el pool de PostgREST.
- **Las reservas vivas frenan**: cada pedido suma las reservas pendientes de la talla mientras
  tiene el bloqueo (`variant_reserved`). De 190/s sin reservas a 111/s con 3.000 y 40/s con 4.000
  (más 20 conexiones). Mejora propuesta: contador `reserved` por variante (C4b).
- **C4b hecho (migración 0014, misma prueba repetida):** contadores `reserved_live` por talla y
  `preorder_committed` por producto, mantenidos por triggers; la cuenta exacta solo cerca del
  agotamiento. El contador nunca queda por debajo de lo real, así que no puede sobrevender.

  | Escenario | Antes | Con 0014 |
  |---|---|---|
  | B1: 1.000, 10 conexiones | 190/s · p95 102 ms | **879/s · p95 19 ms** |
  | B2: 2.000 con 1.000→3.000 reservas | 111/s · p95 313 ms | **868/s · p95 22 ms** |
  | B3: 1.000 con 20 conexiones | 40/s · p95 2,0 s | **743/s · p95 65 ms** |
  | C: 1.000 sobre 300 unidades | 101/s · p95 417 ms | **722/s · p95 56 ms** |
  | P: 1.000 sobre preventa de 200 (nuevo) | — | 1.241/s · p95 46 ms, 200 exactos |
  | `shop_catalog` con 4.500 reservas vivas | — | 5 ms |

  Invariantes: 0 sobreventas (stock y preventa), 0 pagos duplicados, contadores = cuenta real
  (`ops_counters_check()` vacío) tras pagos, vencimientos por el cron, reembolsos y reemplazos.
- Escenarios A (5.000 visitantes leyendo) y G (sostenida) quedan para cuando haya un Supabase
  de pruebas con Kong y PostgREST; E y F, cuando existan boletas y escáner.

### 4.3 Monitoreo independiente del VPS (USD 0)

- **Worker de producción como vigía**: su cron (ya corre cada 5 min) consulta
  `https://api.onetrueinc.com/auth/v1/health` y la edad del último backup en R2 (con binding
  R2, sin pasar por el VPS) → Telegram. Si el VPS se apaga, el aviso llega igual.
- **Latido externo**: el código ya soporta `ALERT_HEARTBEAT_URL`; apuntarlo al Uptime Kuma de
  Cynocta (otro servidor) o a un servicio gratuito de dead-man-switch.
- **En el VPS** (`monitor.sh`, ya instalado): sumar CPU sostenida, swap, conexiones, OOM y
  esperas por bloqueos.

Umbrales ajustados a lo medido:

| Métrica | Advertencia | Crítico |
|---|---|---|
| CPU (5 min) | > 70 % | > 85 % |
| RAM disponible | < 20 % | < 10 % |
| Disco | > 75 % | > 85 % |
| Conexiones DB | > 70 | > 85 |
| Errores 5xx de la API (Worker) | > 1 % | > 3 % |
| p95 de compra (Worker, incluye red) | > 800 ms | > 1,5 s (la red ya pone ~300 ms) |
| Sesiones esperando bloqueos | > 10 por 30 s | > 30 |
| Cuota R2 | 50 % / 75 % | 90 % |

### 4.4 Protección durante una venta

| Control | Estado | Propuesta |
|---|---|---|
| Caché de lecturas | **No existe en Cloudflare** | `caches.default` en el Worker para catálogo y disponibilidad (5 s por PoP): miles de visitantes → unas pocas consultas por segundo |
| Rate limiting | Solo en la base: pedidos por IP en 10 min (`rate`) | Ojo: en Colombia muchos celulares comparten IP (CGNAT); revisar el umbral. Sumar **Turnstile** (gratis) en el checkout para frenar bots, y la regla de rate limiting gratuita de Cloudflare sobre `/api/*/orders` |
| Concurrencia | Pool de PostgREST = 10 hace de "semáforo" | Mantener; `lock_timeout` para no quedar colgado |
| Reservas atómicas | Sí: `for update` sobre la variante y el cupo [medido] | Contador de reservados por variante o zona en vez de `sum()` sobre pendientes: **la prueba B lo muestra** (190 → 111 → 40 pedidos/s al acumular reservas) |
| Idempotencia de pedidos | Parcial (`p_replace` cancela el anterior del mismo navegador) | Cabecera `Idempotency-Key` guardada única en `orders` |
| Tareas secundarias | El cron corre vencimientos, conciliación, correos y limpieza cada 5 min | "Modo venta": aplazar correos no críticos y exportes del panel |
| Reintentos | El Worker no reintenta contra Supabase | Un reintento con espera solo en lecturas; nunca en crear pedido sin la idempotency key |

### 4.5 Escalamiento

Subir a **4 vCPU / 16 GB** cuando se cumpla **cualquiera** de estas condiciones:
- CPU > 70 % sostenida 10 min en una venta real o en la prueba B con el volumen esperado.
- p95 de compra > 1 s en la prueba B con el volumen del próximo evento.
- RAM disponible < 20 % en operación normal.
- Evento con más de **3.000 boletas** o expectativa de más de **1.000 compradores en los
  primeros 5 min**: ampliación **preventiva el día anterior** (Hostinger permite subir de plan;
  volver a bajar depende del proveedor, así que confirmarlo antes).

Separar Postgres en otro servidor o montar alta disponibilidad **no se justifica todavía**:
duplica costo y operación. Tiene sentido cuando haya ventas todas las semanas, más de ~50.000
pedidos al año, o un contrato que exija < 15 min de caída. Antes de eso, la protección es
**DR probado (RTO 2 h) + ampliación preventiva**.

Opción a evaluar: un VPS más cerca de Colombia, si el proveedor lo ofrece, recortaría los
~130 ms de cada viaje.

---

## 5. Transversal — integridad de pedidos, pagos y boletas [medido en código]

| Garantía | Estado |
|---|---|
| Pagos idempotentes | **Sí.** `payments.provider_ref` único; `confirm_payment` bloquea el pedido (`for update`), ignora estados repetidos y no retrocede de `approved` a `pending` |
| Firma del webhook | **Sí.** SHA-256 con el secreto de eventos; si falla, 401 y alerta |
| Doble pago, monto distinto, pago tardío o después de reembolso | **Detectado**: marca `needs_review` y avisa |
| Conciliación | **Sí.** Cron cada 5 min pregunta a Wompi por las referencias pendientes (necesita `WOMPI_PRIVATE_KEY`) |
| Reservas vencidas | **Sí.** Se cuentan solo si `expires_at > now()` (aunque el cron se atrase) y el cron las cancela |
| Pedidos duplicados | **Sí** (2026-12-10): `Idempotency-Key` + reintento con la misma llave (migración 0013) |
| **Una confirmación = un juego de boletas** | **No existe todavía** (no hay emisión) |
| Boleta pendiente emitible después | No existe |
| Webhook que llega con el VPS caído | **Cola en D1** (2026-12-10): queda guardado fuera del VPS y el cron lo aplica al volver la base; tras restaurar un backup se marcan para reaplicar los posteriores al punto restaurado |

Propuesta:
1. **Emitir boletas dentro de `confirm_payment`**, en la misma transacción que marca `paid`:
   como solo emite al pasar de `pending` a `paid`, repetir la confirmación no duplica. Índice
   único `(order_id, seq)`. Función `tickets_issue(order)` también para reemitir a mano.
2. **Outbox de webhooks**: el Worker guarda cada webhook verificado en R2 (`wompi/AAAA-MM-DD/<tx>.json`)
   **antes** de llamar a la base. Tras un desastre se reproducen todos los posteriores al punto
   restaurado. Costo: 1 PUT por evento, despreciable.
3. Idempotency key en la creación de pedidos (4.4).
4. Prueba D (4.2) como criterio de aceptación.

---

## 6. Trabajo por bloques

### A. Inmediato, sin interrumpir el servicio
1. Activar R2 (tú: tarjeta y bucket) y correr `scripts/configurar-r2.sh` → copia externa
   cifrada del backup diario que ya existe. **Lo más urgente.**
2. Alertas de cuota R2 (50/75/90 %) y monitor ampliado (CPU, swap, conexiones, OOM, bloqueos).
3. Bot de Telegram (`/etc/onetrue/alertas.env` y secretos del Worker).
4. Snapshot manual en Hostinger y revisar en el panel qué backup semanal trae el plan.
5. Timeouts de `service_role` e `idle_in_transaction` (sin reinicio, `alter role` / reload).

**Avance del bloque A (2026-12-10):**
- [x] Timeouts: `service_role` 10 s / bloqueo 5 s (migración 0012) e `idle_in_transaction` 60 s.
      Aplicados sin reinicio, con backup previo, y verificados por la API.
- [x] `backup.sh`: nunca borra el último backup válido (conserva los 3 válidos más recientes),
      verifica cada backup (`.ok`) y la subida a R2 (`cryptcheck`), retención externa de 7 días,
      mide el bucket. Probado con carpetas vencidas falsas y con un remoto cifrado local.
- [x] `monitor.sh`: CPU, swap, OOM, conexiones, bloqueos, transacciones quietas, backup válido,
      errores del backup, cuota R2 al 50/75/90 % y latido externo opcional.
- [x] Scripts y configuración del VPS versionados en `infra/vps/` (sin secretos).
- [x] PoC de B2 aprobada y pasada (2026-12-10). `backup.sh` listo para B2 (`dump/`, ocultar en vez de borrar, semanales 4 semanas; probado).
- [x] B2 producción (2026-12-10): copia externa diaria cifrada del dump, verificada bajándola de B2. RPO externo: 24 h hasta activar el WAL (bloque B).
- [x] Telegram (2026-12-10): @Alertas_Cybot en "OneTrue · Alertas"; VPS (`/etc/onetrue/alertas.env`, mensaje de prueba recibido) y Worker de pruebas. Token rotado el mismo día (el viejo responde 401).
- [ ] Snapshot manual en Hostinger y revisar el backup semanal del plan.

### B. Ventana de mantenimiento (minutos, con backup y snapshot)
1. WAL-G: binario montado, `archive_mode = on` (**requiere reiniciar `db`**), primer base
   backup y verificación.
2. Límites de memoria por contenedor y `oom_score_adj` (recrea esos contenedores).
3. Apagar Logflare (si lo apruebas).

**Bloque B aplicado (2026-12-10, con autorización de Diego):** un reinicio de ~21 s.
- [x] WAL continuo a B2 (archive_command local + subida cada minuto + base semanal + verificación
      diaria + restauración de prueba semanal). Restauración real desde B2 probada: 40 tablas
      idénticas. RPO externo ≈ 6 min.
- [x] Topes de memoria y `oom_score_adj`. RAM usada: 2.105 → 1.430 MB.
- [x] Logflare y Vector apagados (12 contenedores).
- [x] Hallazgo: `pgsodium_root.key` no se respaldaba; ahora va en `db-config.tar.gz`.
- [x] Hallazgo: logrotate de los backups se saltaba en silencio (`/var/log` escribible por el
      grupo syslog); corregido con `su root syslog`.
Rollback: copias en `/root/antes-bloqueB/` (`.env`, override, `zz-onetrue.conf`, scripts).

### C. Entorno aislado (código + pruebas)
1. Emisión de boletas en `confirm_payment` + QR firmado (migración nueva; la 0012 ya es la de timeouts).
2. Escáner PWA offline (`/admin/puerta`, IndexedDB, `POST /api/door/scans`).
3. Caché del Worker, Turnstile, idempotency key, outbox de webhooks.
   **Hecho en código (2026-12-10), probado en local; falta desplegar:**
   - [x] Caché de 5–10 s en el borde para catálogo y disponibilidad (Cache API): 3 visitas → 1 consulta.
   - [x] `Idempotency-Key`: migración 0013 (`order_requests` + `shop_create_order_once` /
         `checkout_create_order_once`); el navegador reintenta una vez con la misma llave.
         Probado en Postgres desechable: 20 peticiones simultáneas con la misma llave → 1 pedido.
   - [x] Límite por IP con el binding nativo de Workers (`ORDER_LIMITER`, 20/min por PoP): 21.ª → 429.
   - [x] Turnstile (modo invisible salvo desafío), apagado hasta crear el widget y cargar
         `TURNSTILE_SECRET_KEY` + `NEXT_PUBLIC_TURNSTILE_SITE_KEY`.
   - [x] Cola de webhooks en **D1** (no R2: exige tarjeta). El webhook guarda el evento firmado antes
         de tocar la base; si la base no responde, contesta 200 y el cron lo aplica al volver.
         Probado: evento con la base caída → `replayed` en el siguiente cron.
   - [x] 0013 aplicada en la base del VPS (2026-12-10, con backup previo).
   - [x] Turnstile: widget `onetrue-pruebas` (solo `pruebas.onetrueinc.com`, modo Managed),
         secreta en el Worker y llave del sitio en el build de pruebas (`.github/workflows/deploy.yml`).
4. Pruebas de carga A–G sobre una copia. **B, C y D hechas (2026-12-10)**, resultados en §4.2.
   - [x] C4b: contadores por talla y preventa (migración 0014), probado con carga. Zonas de
         boletería: con la emisión de boletas (C1).
   - [x] 0014 aplicada en el VPS (2026-12-10, con backup previo): catálogo idéntico antes y
         después, contadores cuadrados; `monitor.sh` avisa si alguno se descuadra.
   - [x] A y G (2026-12-12) con k6 desde un PC contra pruebas.onetrueinc.com (Worker + Supabase
         Cloud gratis), `infra/carga/k6/`. Presupuesto ~35.000 solicitudes: el tope gratis de
         100.000/día es de **toda la cuenta de Cloudflare**, compartida con otros Workers.
         - **A**: 5.000 visitantes leyendo el catálogo cada 5–10 s, ~430 solicitudes/s. Worker:
           0 errores, CPU p50 0,6 ms / p99 2,2 ms, >97 % servido desde la caché (339 consultas a
           Supabase por ~12.900 solicitudes). El 2 % de fallos y el p95 de 938 ms fueron del PC
           (5.000 conexiones nuevas a la vez por Docker: `connection refused` sin llegar a
           Cloudflare): el Worker aguanta más de lo que un solo equipo puede generar.
         - **G**: 30 min (en tramos: el PC se suspendió 15 min) a 8 catálogos/s + salud cada 5 s.
           Catálogo p95 204–268 ms, base p95 316–377 ms, sin deriva. Errores reales: 2 en 15.000,
           un tropiezo de Supabase Cloud a las 20:22 UTC (>4 s) que disparó `api.supabase_down` a
           Telegram, como debe.
         - Ojo al leer Cloudflare: los **504 y 204 sin user agent** en `/api/shop/catalog` son la
           Cache API del Worker (504 = no estaba en caché, 204 = guardado), no errores.
         - Pedidos fuera de A/G: Turnstile y el límite por IP los bloquean desde un solo equipo
           (correcto); su capacidad está medida en la base (B/C/P).
5. Simulacro completo de DR. **Hecho en el PC (2026-12-10), `infra/dr/simulacro.sh`.**
   - [x] Sin tocar el VPS: B2 → sha256 → Supabase v0.8.6 con la config de producción → base física
         + 45 WAL (PITR al final, promovida) → Storage → 11 servicios sanos → Auth, REST con la
         llave del Worker, Storage, RLS y contadores por Kong. **RTO 8 min 19 s** (unos 6 min eran
         una espera mal medida, ya corregida); **RPO real ~10 min** respecto al fin del simulacro.
   - [x] Repetido el 2026-12-12 con la llave maestra nueva de B2 y las contraseñas de cifrado
         desde **la copia guardada** (fuera de Vaultwarden): 7/7 pruebas, incluido el secreto
         testigo del Vault (`pgsodium_root.key` correcta). **RTO 3 min 6 s, RPO 3 min 26 s.**
   - [x] Secreto testigo `dr_canario` (sin valor real) creado en el Vault de producción
         (2026-12-10) y subido a B2: el próximo simulacro comprueba `pgsodium_root.key`.
   - [ ] Con corte real de DNS y compra de prueba (punto D2).

### D. Requiere tu autorización por tocar producción
1. ~~Reinicio de `db` para WAL-G (B1)~~ hecho con WAL nativo + rclone (2026-12-10).
2. Cualquier cambio de DNS (simulacro de DR con corte real).
3. Ampliación del plan del VPS (costo).
4. ~~Activar R2 con tarjeta~~ descartado: B2 sin tarjeta, con tope de gasto en 0.

---

## 7. Lo que seguirá siendo un riesgo

- **Un solo servidor**: con DR probado, una caída cuesta hasta ~2 h de ventas, no datos.
- **Duplicados sin red** entre celulares de la misma zona sin conexión entre sí.
- **Reembolsos después de descargar la lista** no se ven offline.
- **Cuota de B2** (10 GB gratis, sin tarjeta): si se llena, se detienen los backups externos (no cobra); depende de las alertas al 50/75/90 %.
- **Hostinger** puede suspender la cuenta (pago, abuso): por eso las copias van en Backblaze B2.
- **Latencia a Boston**: suma ~300 ms a cada compra desde Colombia.
- **Las claves de cifrado** de los backups: si se pierden, los backups externos no se pueden
  leer. Guardarlas en dos lugares.
- **Wompi caído** en plena venta: no depende de nosotros; la conciliación recupera lo pendiente
  después.

## Fuentes

- Precios de R2: https://developers.cloudflare.com/r2/pricing/
- Tarjeta obligatoria en R2: https://community.cloudflare.com/t/why-using-r2-free-tier-involves-giving-card-info/945179
- Backups y snapshots de Hostinger: https://www.hostinger.com/support/1583232-how-to-back-up-or-restore-a-vps
- Backups diarios de Hostinger: https://www.hostinger.com/support/1665153-how-to-activate-daily-backups/
