# Backblaze B2 como backup externo: auditoría y recomendación

Auditoría del 2026-12-10, solo de lectura: no se cambió nada en producción. Complementa
`docs/plan-contingencia.md` (Riesgo 1) y **reemplaza la propuesta de usar R2 para backups**.

Convención: **[medido]** = comprobado en el VPS; **[oficial]** = documentación del proveedor
leída hoy; **[reporte]** = issue o foro de usuarios, sin confirmación oficial; **[estimado]** =
cálculo mío, a confirmar con la prueba de concepto.

---

## 1. Diagnóstico de la infraestructura [medido]

| Qué | Estado |
|---|---|
| PostgreSQL | 17.6 (imagen Supabase `17.6.1.136`) sobre **Alpine 3.23 (musl)**; binarios de Postgres desde Nix |
| Datos | `volumes/db/data` (bind mount en el host): 253 MB, de los cuales **192 MB son `pg_wal`** |
| Bases | `postgres` 27 MB, `_supabase` (logs de Logflare) 16 MB |
| Filas de negocio | 0 pedidos, 0 pagos, 0 boletas, 2 productos (aún no se vende) |
| WAL | `archive_mode = off`, `archive_command` vacío, `wal_level = logical`; ~600 MB/día en reposo (casi todo Logflare); comprimido con zstd queda en 23 % |
| Slot de Realtime | retiene **177 MB** de WAL (hace unas horas eran 61 MB); tope `max_slot_wal_keep_size` 512 MB |
| `data_checksums` | **off**: una página corrupta en disco no se detecta sola |
| Replicación | `pg_hba.conf` (dentro de la imagen, no persistente) **no permite replicación física**: `IDENTIFY_SYSTEM` en modo físico → "no pg_hba.conf entry for replication connection". Sin cambiar esto no funcionan `pg_basebackup`, WAL-G ni pgBackRest en modo físico |
| Herramientas | Host Ubuntu 22.04: rclone 1.76.1, zstd. Contenedor: `pg_basebackup`, `pg_dump`, curl. **No hay** WAL-G ni pgBackRest. La imagen trae `wal-g.conf` comentado (Supabase Cloud usa WAL-G con un binario propio que no viene incluido) |
| Storage | `STORAGE_BACKEND=file`, `volumes/storage` = 8 KB (vacío) |
| Edge Functions | `volumes/functions` = 56 KB |
| Backups actuales | 7 locales y válidos (`.ok`), ~650 KB cada uno, **solo en el VPS** |
| Disco | 79 GB libres de 97 GB |

**Ya versionado en Git** (no hace falta respaldarlo aparte): migraciones SQL
(`supabase/migrations/`), Worker y front, y desde hoy `infra/vps/` (overrides de Compose,
Caddyfile, `zz-onetrue.conf`, scripts y crons). **Edge Functions**: **no** están en el repo (en el VPS solo
está la de ejemplo, 56 KB); se suman a `config.tar.gz` y, cuando haya funciones propias, a Git.

**Lo que no está en Git y es imprescindible**: la base (pedidos, pagos, boletas, usuarios de
Auth), los archivos de Storage, `.env` (secretos y claves JWT: sin ellas cambian todas las
llaves de las apps) y las claves de cifrado de los backups.

**Reconstruible, no se respalda**: imágenes Docker (11 GB), el clon oficial de Supabase y los
logs de Logflare.

---

## 2. Backblaze B2: condiciones reales

| Punto | Dato | Fuente |
|---|---|---|
| Almacenamiento gratis | "First 10GB storage is always free" | [oficial] pricing |
| Precio después | USD 6,95/TB-mes (≈ 0,007/GB). La página de transacciones dice 0,005/GB: **contradicción en la propia web**; se usa el mayor | [oficial] |
| Mínimos | "No minimum file size or storage duration fees" | [oficial] |
| Transacciones A/B/C | A = escrituras (PutObject, DeleteObject, multipart); B = lecturas (GetObject, HeadObject); C = listados y gestión (ListObjectsV2, CopyObject, CreateBucket). Para cuentas pay-as-you-go: "Class A, B, and C API calls are free" | [oficial] |
| Clase D | Llamadas salientes de Event Notifications: 2.500/día gratis, luego USD 0,004 cada 10.000. **No se pueden limitar con caps**. No las usaremos (no se activan Event Notifications) | [oficial] |
| Salida de datos | Gratis hasta 3× el almacenamiento promedio del mes; después USD 0,01/GB | [oficial] |
| Registro | "No credit card required". Verificación por correo; **no se menciona verificación por teléfono** | [oficial] |
| Caps & Alerts | Límite **diario en dólares** para almacenamiento y transacciones A, B y C; **no existe para la clase D**. Avisos al 75 % y 100 %. Se reinicia a las 00:00 GMT. "If you do not set up data caps … unlimited charges can accrue" | [oficial] |
| Al llegar al cap | Las operaciones de esa categoría fallan con **403** (`transaction_cap_exceeded`; en subidas, "storage cap exceeded"). No cobra: bloquea | [oficial: código de error] [reporte: texto en subidas] |
| Sin tarjeta | **Los caps quedan fijos en el nivel gratis y no se pueden editar hasta agregar una tarjeta** | [reporte, nov 2026; sin confirmación oficial] |
| Versiones | Los buckets **siempre** guardan versiones. Borrar por nombre oculta la última; las versiones ocultas **siguen contando** como almacenamiento hasta que se borran a mano o por una regla de ciclo de vida | [oficial] |
| Ciclo de vida | `daysFromUploadingToHiding` y `daysFromHidingToDeleting` por prefijo; corren 1 vez al día; se configuran desde la consola o la API nativa (**no** por la API S3) | [oficial] |
| Object Lock | Sin costo extra; modos governance y compliance; retención de 1 a 3.000 días; **no se puede desactivar** una vez activado en un bucket; un archivo en compliance no lo borra nadie antes de tiempo | [oficial] |
| Compatibilidad S3 | Solo firma v4; no soporta ACL por objeto, IAM, **object tagging** (`x-amz-tagging` se rechaza), sitios web ni subidas POST. Soporta SSE-B2 y SSE-C, multipart y ListObjectsV2. Endpoint `https://s3.<región>.backblazeb2.com`, solo HTTPS | [oficial] |
| Regiones | Sacramento, Phoenix, Reston (Virginia) y Ámsterdam. El VPS está en Boston → **US East** | [oficial] |

**Qué pasa al agotar la cuota gratuita sin tarjeta** [reporte + inferencia]: B2 rechaza las
subidas (403) hasta liberar espacio. No genera factura. Para nosotros significa que **los backups
dejan de subir sin aviso del proveedor**, así que la alerta tiene que ser nuestra (§6).

**Con tarjeta**: hay que poner los caps diarios a mano (almacenamiento USD 0 y clases A, B, C
en USD 0). La clase D queda fuera de los caps, pero solo la generan las Event Notifications;
dejándolas apagadas, el riesgo real es 0. Un cap diario **no es un tope mensual**: cap de
USD 0,10/día pueden ser USD 3/mes. Por eso la recomendación es **no agregar tarjeta**.

---

## 3. Compatibilidad con nuestro stack y elección de herramienta

### A. WAL-G — **descartado por ahora**

- **Roto con B2 en la versión actual**: la v3.0.10 (2026-11-17) hace un PutObject condicional al
  reservar el nombre del backup y B2 responde `501 NotImplemented`. Issue #2874, abierto el
  2026-12-07; según el reporte, la v3.0.8 funciona [reporte, no verificado].
- Los binarios oficiales son para Ubuntu (glibc); el contenedor es Alpine (musl). El Nix de la
  imagen trae glibc 2.40, pero cargar un binario externo así es frágil [medido].
- Correrlo en el host evita el problema de musl, pero necesita conexión de replicación
  (bloqueada por `pg_hba`) o acceso al puerto de la base, que no está publicado.
- El SDK de AWS v2 manda cabeceras de checksum por defecto (`AWS_REQUEST_CHECKSUM_CALCULATION`);
  no hay confirmación oficial de que B2 las acepte.
- A favor: deltas, cifrado libsodium, zstd, `wal-verify`, retención que respeta el WAL necesario.

### B. pgBackRest — **descartado por ahora**

- Funciona con B2 (el bug de 2020 con la respuesta HTTP de B2 se corrigió en la 2.27); la
  última versión es la 2.60.1 (2026-11-16).
- Es la más completa: full/diff/incr y por bloques, cifrado AES-256 del lado cliente,
  `verify`, archivado asíncrono y retención que nunca borra WAL que necesita un backup
  retenido (`archive-expire-before`).
- **El problema es el despliegue**: `archive-push` corre desde el `archive_command`, es decir,
  **dentro del contenedor de Postgres**, y `pg1-path` debe ser el clúster local. Habría que
  construir y mantener una imagen propia de Supabase (Alpine + Nix) en cada actualización, o
  montar un host de repositorio por SSH/TLS. Para una base de 27 MB no compensa.

### C. Alternativa elegida: **herramientas nativas de PostgreSQL 17 + rclone**

| Pieza | Cómo |
|---|---|
| WAL continuo | `archive_command` copia cada segmento terminado (atómico: `cp` a `.tmp` y luego `mv`) a una carpeta montada en el host. Es local, así que **nunca se traba por la red** |
| Subida | Un timer del host comprime con zstd, sube con rclone (backend **nativo b2** + capa `crypt`) archivo por archivo, sin listar, y verifica |
| Base física | `pg_basebackup -Ft -X fetch` semanal (incluye el WAL que necesita para quedar consistente) |
| Lógico | `pg_dump` diario, como hoy (`backup.sh`): independiente del WAL |
| Storage y config | Como hoy, en `backup.sh` |
| PITR | Restaurar la base + `restore_command` que lee los segmentos bajados + `recovery_target_time` |

Por qué: no instala binarios en el contenedor ni imagen propia, sobrevive a las actualizaciones
de Supabase, usa rclone (ya instalado y ya probado aquí con `crypt` + `cryptcheck`) y la base es
tan chica que el backup completo semanal cuesta ~15 MB. PostgreSQL 17 trae además
`pg_basebackup --incremental` + `pg_combinebackup`, por si más adelante hiciera falta.
En contra: son ~200 líneas de bash nuestras en lugar de una herramienta madura. Se compensa con
la restauración de prueba automática semanal (§6), que es la que demuestra que sirve.
**Revisar pgBackRest si la base pasa de ~20 GB.**

Requisitos (bloque B: ventana de mantenimiento y tu autorización):
1. Override de Compose: montar `volumes/db/wal-archive` → `/var/lib/postgresql/wal-archive` y
   un `pg_hba.conf` propio con `local replication supabase_admin trust` (solo socket local).
2. `zz-onetrue.conf`: `archive_mode = on`, `archive_command`, `archive_timeout = 300`.
3. **Reinicio de `db`** (~5–10 s) para `archive_mode`.

---

## 4. Tamaño del primer backup [medido + estimado]

| Componente | Tamaño |
|---|---|
| `pg_dump` comprimido | **634 KB** [medido] |
| Base física (`data` sin `pg_wal`, ~60 MB) comprimida con zstd | ~15–20 MB [estimado] |
| Storage + config + roles | ~15 KB [medido] |
| **Primer backup completo** | **~20 MB** |
| WAL por día, comprimido | ~140 MB con Logflare encendido; ~10–30 MB sin él [estimado: lo mide la PoC] |

Con `archive_timeout = 300` se cierran hasta 288 segmentos de 16 MB al día; la parte no usada
de cada segmento queda en ceros y se comprime casi a nada [estimado].

---

## 5. Arquitectura y retención

```
VPS (Boston)                                   Backblaze B2 US-East (bucket privado)
 Postgres ── archive_command ─▶ wal-archive/ ─▶ timer cada 1 min ─▶ wal/<timeline>/<segmento>.zst  (cifrado)
          ── pg_basebackup semanal ─────────────────────────────▶ base/<fecha>/  + .ok
          ── pg_dump diario (backup.sh) ────────────────────────▶ dump/<fecha>/  + .ok
 storage/ + config (.env, overrides) ──────────────────────────▶ dentro de dump/<fecha>/
                                                    │
                                Copia mensual al PC de Diego (rclone, salida gratis)
```

| Capa | Frecuencia | Retención |
|---|---|---|
| WAL | continuo (máx. 5 min por segmento) | desde el inicio de la base más vieja retenida |
| Base física | semanal (domingo 04:00 COL) + una extra si se detecta un hueco de WAL | **2 válidas** → PITR de 7 a 14 días |
| `pg_dump` + Storage + config | diario | 7 diarios + 4 semanales (el de cada domingo) |
| Local en el VPS | igual que hoy | 14 días, mínimo 3 válidos |
| Copia fuera de B2 | mensual al PC (bajar el último dump y la última base) | 3 meses |

Reglas, que extienden las de `backup.sh`:
- **Nunca** se borra una base si quedarían menos de 2 válidas, ni un WAL posterior al inicio de
  la base más vieja retenida. Si no hay ninguna base válida, no se borra nada.
- **Hueco en el WAL** (falta un segmento): el chequeo diario de continuidad avisa y lanza una
  base nueva de inmediato; el PITR vuelve a ser válido desde esa base. Lo anterior al hueco solo
  se puede recuperar hasta el hueco.
- **Subida interrumpida**: B2 solo publica un archivo cuando termina de subir; el segmento sigue
  en el VPS y se reintenta. Solo se marca como subido después de verificarlo.
- **Archivo corrupto**: se detecta en la restauración de prueba semanal, que reproduce todo el
  WAL. Si falla, se avisa y se fuerza una base nueva.
- **Borrar en B2 = ocultar**: el backend nativo de rclone oculta en lugar de borrar, y una regla
  de ciclo de vida (`daysFromHidingToDeleting = 7`) elimina lo oculto a la semana. Un borrado por
  error o malicioso se recupera durante 7 días.
- **Transacciones**: la subida va archivo por archivo, **sin listar** (sin clase C). Unas 300
  subidas al día (clase A) y pocos listados en la limpieza diaria: muy lejos de cualquier tope
  diario. Si aun así B2 bloquea por un tope, el WAL espera en el VPS y no se pierde nada.

---

## 6. Seguridad

| Requisito | Propuesta |
|---|---|
| Bucket privado | Sí, en US East, con nombre sin datos del negocio |
| Privilegios mínimos | Llave de aplicación **solo para ese bucket**, con `listFiles`, `readFiles` y `writeFiles`, **sin `deleteFiles`**. Si se comprometen el VPS y su llave, solo puede ocultar (recuperable 7 días) o subir versiones nuevas. *Verificar en la PoC que ocultar no requiere `deleteFiles`* |
| Administración separada | La cuenta B2 (correo + contraseña + **2FA**) y la llave maestra **nunca** van al VPS. El ciclo de vida y los caps se manejan desde la consola |
| Cifrado en tránsito | HTTPS obligatorio (B2 no acepta HTTP) |
| Cifrado antes de subir | rclone `crypt` (contenido y nombres), como el script ya probado |
| Claves de cifrado | Generadas una vez y **guardadas en 2 lugares fuera del VPS**: gestor de contraseñas de Diego + copia impresa o USB guardada aparte. Si se pierde el VPS se recuperan de ahí; sin ellas, los backups son ilegibles |
| Integridad | `sha256` local, `rclone cryptcheck` (B2 guarda SHA-1 de cada archivo) y `.ok` solo al final |
| Alertas | `monitor.sh` (Telegram): subida fallida, WAL pendiente > 15 min o > 200 MB, hueco en el WAL, base válida > 8 días, dump válido > 26 h, restauración de prueba fallida, bucket > 5/7,5/9 GB |
| Ausencia de backups | Además, un latido externo (`HEARTBEAT_URL`) que solo se envía si el último WAL subido tiene < 15 min |
| WAL archivado | Chequeo diario de continuidad + reproducción completa semanal en un contenedor desechable |
| Object Lock | **No por ahora.** Es gratis, pero no se puede desactivar y, sin tarjeta, un bloqueo largo podría llenar los 10 GB y frenar los backups durante días. La llave sin `deleteFiles` + versiones ocultas da protección suficiente para esta etapa |

---

## 7. Proyección 3/6/12/24 meses [estimado]

Supuestos (los mismos del plan de contingencia): ~80 KB por pedido en la base (75 KB son el
HTML de los correos en `mail_log`); base física comprimida ≈ 1/3 del tamaño de la base; dump ≈
1/5; Logflare apagado. Pedidos al mes: conservador 500, realista 3.000, alto 20.000. Storage
(fotos): 0,1 / 0,3 / 1 GB.

Ocupación en B2 = 2 bases + 11 dumps (7 diarios + 4 semanales) + 7 días de versiones ocultas +
WAL de 14 días + Storage:

| Meses | Conservador | Realista | Alto |
|---|---|---|---|
| 3 | ~0,7 GB | ~2,3 GB | **~12 GB** |
| 6 | ~1,0 GB | ~3,7 GB | ~22 GB |
| 12 | ~1,5 GB | ~6,7 GB | ~42 GB |
| 24 | ~2,5 GB | **~13 GB** | ~81 GB |

| | Conservador | Realista | Alto |
|---|---|---|---|
| Crecimiento mensual | ~0,08 GB | ~0,5 GB | ~3,3 GB |
| Subidas al mes (clase A, gratis) | ~9.000 | ~9.500 | ~12.000 |
| Restaurar todo (salida, gratis hasta 3× lo guardado) | < 1 GB | 3–7 GB | 12–40 GB |
| Costo al pasar los 10 GB (USD 0,007/GB) | USD 0 | ~USD 0,02/mes a 24 meses | ~USD 0,50/mes a 24 meses |

**Con la palanca principal** (dejar de guardar en la base el HTML completo de cada correo y
regenerarlo desde la plantilla): ~5 KB por pedido. El realista queda en **~1,5 GB a 24 meses**
y el alto en **~7 GB a 24 meses**: los tres escenarios caben en la cuota gratis.

Respuestas:
1. **¿Alcanzan los 10 GB?** Conservador: sí, de sobra. Realista: ~19 meses tal como está hoy, y
   más de 24 con la palanca. Alto: ~2 meses tal como está hoy, y 24 meses con la palanca.
2. **¿Cuánto en USD 0?** Sin tarjeta, **siempre**: B2 bloquea en lugar de cobrar. Lo que cambia
   es cuánto dura con el respaldo completo.
3. **¿Qué agota la cuota?** Las ~13 copias de una base que crece por el HTML de los correos y,
   si sigue encendido, el WAL de Logflare.
4. **¿Cuánto costaría seguir?** Centavos: realista ~USD 0,02/mes y alto ~USD 0,50/mes a 24
   meses, pero **requiere tarjeta**.
5. **¿Sin tarjeta?** Sí, mientras quepa en 10 GB.
6. **¿Cómo evitar cargos?** No agregar tarjeta; nuestras alertas al 50/75/90 % del bucket; no
   activar Event Notifications (clase D); retención acotada; versiones ocultas con vida de 7
   días. Si algún día se agrega tarjeta: caps en USD 0 para almacenamiento y clases A/B/C.

---

## 8. Recuperación completa del VPS

Escenario: el VPS desapareció, no hay nada de su disco y tenemos B2, las claves de cifrado y
el repo.

1. **Servidor**: VPS nuevo Ubuntu 22.04/24.04, ≥ 2 vCPU / 8 GB, llave SSH, ufw, fail2ban
   (`docs/supabase-vps.md`, sección Seguridad).
2. **Dependencias**: Docker, rclone, zstd y jq.
3. **Configuración**: crear el `rclone.conf` con una llave B2 nueva (desde la consola) y las
   claves de cifrado del gestor → bajar el último `config.tar.gz` → `.env`, versión de
   Supabase, overrides y Caddyfile (también en `infra/vps/`).
4. **Servicios**: clonar Supabase en **esa** versión (`.supabase-version`), copiar la
   configuración y levantar solo `db`.
5. **PostgreSQL**: detener `db`, vaciar `data`, extraer la última base física válida y crear
   `recovery.signal`.
6. **WAL**: bajar los segmentos desde el inicio de esa base; `restore_command` los lee de
   la carpeta local. Elegir `recovery_target_time` (o el final del WAL) y arrancar `db`; al
   terminar la recuperación se promueve sola. **Plan B**: si falla el PITR, restaurar el último
   `pg_dump` (roles primero; procedimiento ya probado el 2026-12-10).
7. **Storage**: extraer `storage.tar.gz` del último dump.
8. **Migraciones**: no se aplican sobre una base restaurada (ya vienen dentro). Solo se aplican
   las del repo **posteriores** al backup: comparar con `supabase_migrations` o con la lista de
   funciones.
9. **Pedidos**: conteos por estado comparados con el último reporte diario (§9); pedidos
   pendientes vencidos → `checkout_expire_orders()`.
10. **Avisos de Wompi en la cola (D1)**: los que llegaron después del punto restaurado ya figuran
    como aplicados en una base que se perdió. Marcarlos para reaplicar y el cron los aplica
    (`confirm_payment` es idempotente, repetir no duplica):
    `npx wrangler d1 execute <base outbox> --remote --command "update wompi_events set applied_at = null where received_at >= '<fecha del punto restaurado>'"`
11. **Pagos**: conciliar con Wompi. El cron del Worker pregunta por cada referencia pendiente;
    para los pedidos creados en la ventana perdida (≤ RPO), cruzar a mano la lista de
    transacciones del panel de Wompi de ese intervalo.
12. **Inventario y reservas**: stock por variante y cupos por zona contra los pedidos pagados;
    las reservas vencidas se liberan solas (`expires_at`).
13. **Eventos y boletas**: conteo de boletas por evento = pedidos pagados × cantidad; escaneos.
14. **Auth y API**: `docs/supabase-vps.md`, sección Pruebas (Auth, REST, Realtime y Storage
    vía Kong y por HTTPS); el Worker de producción responde en `/api/health`.
15. **Tráfico**: cambiar el registro A de `api.onetrueinc.com` en Cloudflare (TTL ~5 min),
    esperar el certificado de Caddy, quitar el modo mantenimiento y vigilar el monitor una hora.

**Ensayo automatizado:** `bash infra/dr/simulacro.sh` (PC con Docker Desktop) hace los pasos 3–8
y las pruebas del 14 contra localhost, y borra todo al final. Primer ensayo (2026-12-10): OK, 8 min.

**RPO ≤ 6 min** (5 de `archive_timeout` + 1 del timer); **24 h** si solo quedara el
`pg_dump`. **RTO ~2 h** con el procedimiento ensayado (la primera vez, ~4 h), donde la mayor
parte es instalar y verificar.

**No se recupera automáticamente**, y hay que conservarlo aparte:
- Las **claves de cifrado** (en dos sitios fuera del VPS: gestor + copia física). Mientras el VPS
  exista se pueden volver a ver con `ssh -t onetrue /opt/supabase/scripts/mostrar-claves-cifrado.sh`.
- El acceso a la cuenta B2 (correo, contraseña, **2FA**: guardar sus códigos de recuperación).
- El acceso a Cloudflare (DNS, Worker y sus secretos: viven en Cloudflare, no en el VPS),
  Wompi (llaves) y Hostinger.
- Los pedidos y pagos de la ventana del RPO: Wompi conserva las transacciones; los datos del
  comprador se piden por correo.
- Los logs de Logflare: se pierden y no importan.

---

## 9. Comparación de proveedores

| | **Backblaze B2** | Cloudflare R2 | Tigris |
|---|---|---|---|
| Gratis | 10 GB | 10 GB (solo Standard) | 5 GB |
| Operaciones | A/B/C gratis; D (notificaciones) 2.500/día | 1 M clase A y 10 M clase B al mes | 10.000 A y 100.000 B al mes |
| Salida | gratis hasta 3× lo guardado | gratis | gratis |
| Tarjeta | **no** | **sí, obligatoria** | no |
| Tope de gasto | caps diarios; **sin tarjeta no hay cobro posible** | **ninguno** | ninguno encontrado (solo "hablamos de reembolso") |
| Al pasarse | bloquea (403) | cobra | no confirmado |
| Versiones / borrado protegido | siempre; ocultar + ciclo de vida | sin versiones; bucket lock no verificado | solo con snapshots |
| Object Lock | sí, gratis | no verificado | sí, gratis (solo con snapshots) |
| WAL-G | **roto en v3.0.10** (#2874) | sí | sin documentar |
| pgBackRest | sí | sí | sin documentar |
| rclone (nuestra herramienta) | backend nativo b2 con SHA-1 | S3 | S3 |
| Proveedor independiente | sí (≠ Hostinger y ≠ Cloudflare) | no: Cloudflare ya tiene el DNS y el Worker | sí |
| Restaurar | simple, salida gratis | simple | simple |

**Elección: B2 como único proveedor externo.** Es el único que permite usarse sin tarjeta y con
la garantía de **no** generar factura, tiene más espacio gratis que Tigris y no concentra todo en
Cloudflare. **R2 se descarta** (la tarjeta sin tope es justo el riesgo que queremos evitar);
`configurar-r2.sh` se reemplaza por uno para B2. **No hay razón técnica para un segundo
proveedor**: la independencia extra la da la copia mensual al PC (salida gratis).

---

## 10. Prueba de concepto (sin producción, sin tarjeta, USD 0)

Se corre en **GitHub Actions** o en el PC, nunca en el VPS: no toca producción ni instala nada
allí. Datos **sintéticos** (pgbench + filas inventadas).

1. Diego crea la cuenta B2 **sin tarjeta**, activa 2FA y crea el bucket privado
   `ot-poc-<aleatorio>` en US East. En Caps & Alerts anota qué topes muestra la cuenta (confirma
   el reporte de "caps fijos") y crea una llave **solo para ese bucket y sin `deleteFiles`**.
2. rclone con backend `b2` + `crypt`.
3. Subir un archivo de 50 MB aleatorio → `cryptcheck` (SHA-1) → bajarlo → comparar sha256.
4. Con la llave sin `deleteFiles`: `rclone delete` (debe **ocultar**) → comprobar que la versión
   sigue en la consola → restaurarla → borrado definitivo con una llave de administración de
   prueba.
5. Postgres 17 en Docker (`postgres:17`) con `archive_command` hacia una carpeta + el subidor
   + `pg_basebackup` semanal simulado; pgbench durante 10 min con `archive_timeout = 60`.
6. Medir: MB de WAL comprimido por segmento, subidas y listados por hora.
7. Destruir el contenedor; restaurar en otro limpio con PITR a un minuto concreto → verificar
   conteos y una fila escrita justo antes del objetivo.
8. Forzar fallos: cortar la red durante una subida (el segmento debe quedar en el VPS y
   reintentarse), borrar un segmento local antes de subirlo (el chequeo debe detectar el hueco)
   y corromper un archivo subido (la restauración de prueba debe fallar y avisar).
9. Borrar el bucket de prueba al terminar.

Volumen total < 2 GB, sin tarjeta → **costo 0 garantizado**.


### Resultado de la PoC (2026-12-10) [medido]

Scripts: `infra/backup-wal/` (`poc.sh local` y `poc.sh b2 <env>`). Postgres 17 en Docker en el
PC, datos sintéticos (pgbench escala 20, 307 MB), bucket de prueba `pruebaonetrue` sin tarjeta y
llave Read and Write solo para ese bucket. **Todo pasó, en local y en B2 (10/10 comprobaciones).**

| Prueba | Resultado en B2 |
|---|---|
| Archivado continuo + subida cada 15 s | 34 segmentos subidos sin errores |
| 3 bases físicas (`.ok` solo después de `cryptcheck`) | ~18 s por base de 51 MB |
| Continuidad + `cryptcheck` del WAL | 0 huecos, contenido idéntico |
| Retención (mínimo 2 bases) | Oculta la base vieja y su WAL; la cadena sigue completa; con menos bases que el mínimo no borra nada |
| **PITR a un instante** | 14 de 14 marcas: exacto |
| Restauración completa | 24 de 24 marcas |
| Segmento perdido antes de subir | Detectado; base nueva + retención reparan la cadena |
| Archivo dañado en el remoto | Detectado (`zstd -t`) |
| Sin red durante la subida | Falla, el segmento queda en el VPS y sube al volver la red |

Medidas: con carga continua (pgbench a 50 tx/s), 34 segmentos de 16 MB ocuparon **27,8 MB**
comprimidos y cifrados (~0,8 MB cada uno). La base de 307 MB quedó en 51 MB (~1/6).

Hallazgos:
- **`rclone purge` en B2 borra para siempre**, también las versiones ocultas. `delete` y
  `deletefile` solo ocultan (comprobado: queda `a-v2026-12-10-….txt` en las versiones).
  `retener.sh` ya no usa `purge`.
- La consola de B2 solo crea llaves "Read and Write" (incluye borrar) o de solo lectura o
  escritura. La llave de producción sin `deleteFiles` se crea con la CLI `b2` y la llave maestra,
  desde el PC, nunca en el VPS.
- No se configuró tarjeta ni se tocaron caps: el uso de la PoC (< 200 MB, unos cientos de
  operaciones) quedó dentro del nivel gratis. El bucket quedó vacío.

---

## 11. Limitaciones y riesgos

- La garantía de "sin tarjeta no hay cobro" y los caps fijos vienen de un **reporte de
  usuario**; la PoC lo confirma en la consola antes de depender de ello.
- Si se llenan los 10 GB, **los backups se detienen** (no se cobra). Lo cubren las alertas al
  50/75/90 % y la palanca del HTML de los correos.
- Precio contradictorio en la web de B2 (6,95/TB frente a 0,005/GB): irrelevante sin tarjeta.
- Scripts propios en lugar de una herramienta madura: los cubre la restauración de prueba
  semanal; revisar pgBackRest si la base crece mucho.
- Requiere reiniciar `db` y cambiar Compose (bloque B), con tu autorización.
- `data_checksums` está apagado: una corrupción silenciosa en disco viajaría al backup.
  Activarlo requiere detener la base (`pg_checksums`): se propone para una ventana aparte.
- **Hallazgo aparte**: el slot de Realtime retiene WAL que sigue creciendo (61 → 177 MB en
  horas). Al llegar a 512 MB Postgres lo invalida y Realtime puede dejar de emitir cambios.
  Hay que investigarlo independientemente del backup.
- B2 es un solo proveedor: si cierra la cuenta, queda la copia local y la mensual del PC.

---

## 12. Recomendación

1. Hacer la PoC (§10).
2. Con la PoC aprobada: bloque B (montaje del WAL, `pg_hba`, `archive_mode` y reinicio de `db`)
   + subidor, base semanal, chequeos y restauración de prueba.
3. En paralelo, sin riesgo: reemplazar `configurar-r2.sh` por `configurar-b2.sh` y apuntar
   `backup.sh` a B2 (copia externa del dump diario **ya**, antes del WAL).
4. Palanca de almacenamiento: no guardar el HTML completo de los correos.

## Respuestas directas

- **¿B2 funciona con nuestra instalación?** Sí, con rclone y las herramientas nativas de
  PostgreSQL 17. **No** con WAL-G en su versión actual, y pgBackRest exigiría una imagen propia.
- **¿Sin tarjeta?** Sí: el registro no la pide.
- **¿Completamente gratis?** Sí, mientras quepa en 10 GB; sin tarjeta no hay forma de que cobre.
- **¿Cuánto dura la cuota?** Conservador: más de 24 meses. Realista: ~19 meses, más de 24 con la
  palanca de los correos. Alto: ~2 meses, ~24 con la palanca.
- **¿Riesgo de cobros?** Sin tarjeta, ninguno. Con tarjeta, bajo si se configuran los caps y no
  se usan notificaciones (clase D).
- **¿Es suficientemente seguro?** Sí, con cifrado antes de subir, llave sin borrado, 2FA y
  claves fuera del VPS. El riesgo que queda es operativo (que se llene y deje de subir), no de
  confidencialidad.
- **¿Lo implementaría?** **Sí**, empezando ya por la copia diaria del dump y después del WAL.

## Fuentes

- B2 precios: https://www.backblaze.com/cloud-storage/pricing
- B2 transacciones: https://www.backblaze.com/cloud-storage/transaction-pricing
- B2 caps: https://www.backblaze.com/docs/cloud-storage-data-caps-and-alerts y https://www.backblaze.com/docs/cloud-storage-create-and-manage-caps-and-alerts
- B2 Object Lock: https://www.backblaze.com/docs/cloud-storage-object-lock
- B2 ciclo de vida: https://www.backblaze.com/docs/cloud-storage-lifecycle-rules
- B2 versiones (S3): https://www.backblaze.com/docs/cloud-storage-s3-compatible-api-bucket-versions
- B2 API S3: https://www.backblaze.com/docs/cloud-storage-s3-compatible-api
- B2 registro: https://www.backblaze.com/sign-up/cloud-storage y https://www.backblaze.com/docs/cloud-storage-enable-backblaze-b2
- B2 regiones: https://www.backblaze.com/docs/cloud-storage-data-regions
- B2 errores (`transaction_cap_exceeded`): https://backblaze.com/b2/docs/b2_create_bucket.html
- Reporte de caps fijos sin tarjeta: https://github.com/trduc2712/choco-infrastructure/issues/9
- Subidas bloqueadas por cap: https://kb.msp360.com/cloud-vendors/backblazeb2/unable-to-upload-files-to-b2-due-to-exceeded-storage-cap
- WAL-G con B2 roto en v3.0.10: https://github.com/wal-g/wal-g/issues/2874
- WAL-G almacenamiento: https://github.com/wal-g/wal-g/blob/master/docs/STORAGES.md
- pgBackRest configuración: https://pgbackrest.org/configuration.html ; guía: https://pgbackrest.org/user-guide.html ; B2: https://github.com/pgbackrest/pgbackrest/issues/1039
- Tigris precios: https://www.tigrisdata.com/pricing/ ; S3: https://www.tigrisdata.com/docs/api/s3.md ; Object Lock: https://www.tigrisdata.com/docs/buckets/object-lock.md
- R2 precios: https://developers.cloudflare.com/r2/pricing/
