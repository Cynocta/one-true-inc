# Supabase self-hosted en el VPS

Infraestructura principal de base de datos, Auth, API y Storage de OneTrue.
Aquí no hay secretos: todos viven en `/opt/supabase/.env` en el VPS (root, 600).

Estado al 2026-12-10: **en línea en https://api.onetrueinc.com**, con el esquema del repo
(0001–0011) y el catálogo aplicados y probado desde Internet. Falta copia externa de
backups (Backblaze B2), alertas por Telegram y datos de Supabase Cloud. Ver [Pendientes](#pendientes).

## Servidor

| | |
|---|---|
| Proveedor | Hostinger KVM (`srv2260044`) |
| IP | 187.4.215.164 |
| Sistema | Ubuntu 22.04.5 LTS |
| Recursos | 2 vCPU AMD EPYC, 7,8 GB RAM + 4 GB swap, 100 GB disco |
| Docker | 29.10.1, Compose v5.8.1 |
| Supabase | release oficial `self-hosted/v0.8.6` (ver `/opt/supabase/.supabase-version`) |
| Acceso | `ssh onetrue` (alias en `~/.ssh/config`, solo llave; root sin contraseña por SSH) |

## Arquitectura

```
Internet ──► :443 Caddy (TLS Let's Encrypt, :80 redirige a HTTPS)
               └─► api.onetrueinc.com/{auth,rest,realtime,storage,functions}/v1
                     └─► 127.0.0.1:8000 Kong ──► servicios en la red privada de Docker
         :22 SSH (solo llave) ──► túnel a Studio (:8000) y Postgres (:5432/:6543)

Red Docker supabase_default (privada):
  db (Postgres 17) · supavisor (pooler) · auth (GoTrue) · rest (PostgREST)
  realtime · storage + imgproxy · meta (postgres-meta) · functions (Edge Runtime)
  studio
  (analytics/Logflare y vector apagados el 2026-12-10: ~600 MB de RAM y casi todo el WAL en reposo)
```

- Compose oficial + overrides: `docker-compose.kong.yml` (Kong como gateway),
  `docker-compose.caddy.yml` (HTTPS oficial),
  `docker-compose.onetrue.yml` (nuestro: puertos solo en `127.0.0.1`, topes de memoria,
  prioridad OOM y la carpeta `wal-archive` montada en `db`) y
  `docker-compose.onetrue-caddy.yml` (nuestro: Caddyfile que solo sirve la API). La lista está en `COMPOSE_FILE` del `.env`.
- **Docker se salta ufw**: por eso ningún puerto de contenedor se publica en `0.0.0.0`.
  No cambiar `docker-compose.onetrue.yml` sin entender esto.
- **Logs**: sin Logflare, el visor de logs de Studio no funciona; usar `docker logs <contenedor>`.
  Para volver a encenderlo: agregar `docker-compose.logs.yml` a `COMPOSE_FILE` y `docker compose up -d`.
- Memoria: topes a studio (512 MB), meta (384), realtime (512), imgproxy (256), storage (512) y
  supavisor (512); `oom_score_adj` −900 a `db` y −500 a rest, kong y auth (si falta RAM el kernel
  mata primero a los secundarios).
- Studio y Postgres **no** son públicos. Studio además pide usuario/clave (basic auth de Kong).

## Puertos

| Puerto | Escucha en | Para qué |
|---|---|---|
| 22 | público | SSH (solo llave, fail2ban) |
| 80 / 443 | público | Caddy (HTTPS; 80 solo redirige y valida el certificado) |
| 8000 | 127.0.0.1 | Kong: API y Studio |
| 5432 | 127.0.0.1 | Supavisor, modo sesión (usuario `postgres.onetrue`) |
| 6543 | 127.0.0.1 | Supavisor, modo transacción |

Firewall: ufw `deny incoming` salvo 22, 80, 443. Comprobado desde fuera: 5432, 6543,
8000, 8443, 3000 y 4000 cerrados.

## Directorios

```
/opt/supabase/                 (700, root)
├── .env                       secretos y config (600)
├── .supabase-version          release base para update.sh
├── docker-compose.yml         oficial
├── docker-compose.*.yml       overrides oficiales + docker-compose.onetrue.yml
├── run.sh  update.sh  utils/  herramientas oficiales
├── volumes/db/data            datos de Postgres (bind mount)
├── volumes/storage            archivos de Storage
├── volumes/functions          Edge Functions (main + hello de ejemplo)
├── volumes/db/wal-archive     segmentos de WAL terminados (archive_command) antes de subir a B2
├── backups/                   backups locales (700)
├── scripts/backup.sh          backup diario
├── scripts/monitor.sh         vigilancia cada 5 min
├── scripts/configurar-b2.sh   alta de la copia externa en Backblaze B2
├── scripts/wal/               backup continuo con WAL (copia de infra/backup-wal/scripts)
├── volumes/proxy/caddy-onetrue/Caddyfile   HTTPS solo API (activo)
└── docker-compose.onetrue-caddy.yml        Caddy con nuestro Caddyfile (activo)
/etc/onetrue/                  alertas.env (Telegram, activo desde 2026-12-10), backup-wal.env
/var/lib/backup-wal/           WAL ya subido (2 días), estado para el monitor
/opt/src/supabase              clon oficial usado para la instalación
/root/.env.supabase.inicial    copia del .env recién generado (600)
```

## Variables para las apps

Sacarlas del VPS, nunca copiarlas al repo:

```bash
ssh onetrue "grep -E '^(SUPABASE_PUBLIC_URL|SUPABASE_PUBLISHABLE_KEY|ANON_KEY)=' /opt/supabase/.env"
ssh onetrue "grep -E '^(SUPABASE_SECRET_KEY|SERVICE_ROLE_KEY)=' /opt/supabase/.env"
```

| Variable | Valor / origen | Dónde se usa |
|---|---|---|
| URL de la API | `https://api.onetrueinc.com` (`SUPABASE_PUBLIC_URL`) | `SUPABASE_URL` del Worker; SDK `createClient(url, …)` |
| Clave pública | `SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_…`) o `ANON_KEY` (JWT legado) | Navegador / clientes. Respeta RLS |
| Clave secreta | `SUPABASE_SECRET_KEY` (`sb_secret_…`) o `SERVICE_ROLE_KEY` (JWT legado) | **Solo servidor** (Worker: secreto de wrangler). Salta RLS |
| Postgres admin | `POSTGRES_PASSWORD`, usuario `postgres.onetrue` vía túnel | Migraciones, `psql`, `pg_dump` |

Las claves `sb_publishable_`/`sb_secret_` y los JWT legados funcionan las dos vías en Kong.
Si se usa la clave legada (JWT), el Worker manda también `Authorization: Bearer <clave>`.

Conexión administrativa a Postgres desde tu equipo:

```powershell
ssh -N -L 5432:127.0.0.1:5432 onetrue
```
y luego `psql "postgresql://postgres.onetrue:<POSTGRES_PASSWORD>@127.0.0.1:5432/postgres"`.

## Studio

```powershell
ssh -N -L 8000:127.0.0.1:8000 onetrue
```
Abrir http://localhost:8000 con `DASHBOARD_USERNAME` / `DASHBOARD_PASSWORD` del `.env`.

## Operación

Todo desde `/opt/supabase` con el script oficial:

```bash
cd /opt/supabase
sh run.sh status            # estado
sh run.sh logs auth         # logs de un servicio
sh run.sh restart rest      # reiniciar un servicio
sh run.sh stop / start      # bajar / subir todo (start espera a que estén sanos)
sh run.sh recreate auth     # aplicar cambios del .env a un servicio
```

Los contenedores tienen `restart: unless-stopped` y Docker arranca con el sistema:
comprobado que vuelven solos tras `systemctl restart docker` (15 s) y tras reiniciar el VPS.

### Actualizar Supabase

```bash
cd /opt/supabase
./scripts/backup.sh                         # siempre antes
sh update.sh --dry-run                      # ver qué cambia
sh update.sh                                # merge 3-way contra .supabase-version
sh run.sh pull && sh run.sh recreate
```
Leer `CHANGELOG.md` antes. Probar después con la batería de [Pruebas](#pruebas).

### Diagnóstico

```bash
sh run.sh status
docker stats --no-stream
free -h; df -h /
ufw status; fail2ban-client status sshd
ss -tlnp                                     # nada de Supabase debe salir en 0.0.0.0
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8000/auth/v1/health -H "apikey: $(grep ^ANON_KEY= .env | cut -d= -f2-)"
tail -50 /var/log/supabase-backup.log
```

## Backups

- `scripts/backup.sh`, cron diario a las **08:30 UTC** (03:30 Colombia), `/etc/cron.d/supabase-backup`.
- Cada backup (`backups/<fecha>/`, archivos 600):
  - `postgres.dump`: `pg_dump -Fc` (comprimido) de la base `postgres`
  - `roles.sql.gz`: roles (`pg_dumpall --roles-only`)
  - `storage.tar.gz`: archivos de Storage
  - `config.tar.gz`: `.env` y overrides (**tiene secretos**)
  - `SHA256SUMS`
- Un backup es **válido** solo si pasa la verificación (dump legible con ≥ 10 tablas de
  `onetrue`, gzip íntegros, `SHA256SUMS`); entonces lleva el archivo `.ok`.
- **Nunca se borra el último backup válido.** La limpieza conserva siempre los 3 válidos más
  recientes (`MIN_VALIDOS`), aunque estén vencidos; si no hay ninguno válido no borra nada.
  Vencen a los 14 días en local (`RETENCION_DIAS`) y a los 7 en B2 (`RETENCION_EXTERNA_DIAS`).
  Los intentos fallidos (sin `.ok`) se borran a los 2 días. Probado 2026-12-10 con carpetas
  falsas vencidas y con un remoto cifrado local (ver `docs/plan-contingencia.md` §1.3).
- Log en `/var/log/supabase-backup.log`.
- Copia externa en **Backblaze B2, sin tarjeta** (no puede cobrar: al llenar los 10 GB gratis
  rechaza subidas). Decisión y PoC en `docs/backup-externo-b2.md`. Si existe el remoto rclone
  `onetrue-backup:` (crypt sobre `b2-onetrue:<bucket>/supabase`), `backup.sh` sube a
  `dump/<fecha>/`, verifica con `rclone cryptcheck` y recién entonces sube `.ok`. Retención
  externa: 7 días + el del domingo durante 4 semanas, nunca menos de 3 válidos. En B2 borrar =
  **ocultar**; la regla de ciclo de vida del bucket elimina lo oculto a los 7 días. **Nunca
  `rclone purge`** (borra también lo oculto). Mide el bucket con versiones
  (`/var/lib/onetrue/bucket-bytes`) para las alertas de cuota.
- Puesta en marcha (una vez):
  1. Desde el PC (llave maestra de B2, nunca en el VPS):
     `powershell -ExecutionPolicy Bypass -File infra\vps\crear-bucket-b2.ps1` → bucket
     privado `onetrue-backups-<aleatorio>` con ciclo de vida y llave **solo de ese bucket y sin
     `deleteFiles`**.
  2. En el VPS: `ssh -t onetrue /opt/supabase/scripts/configurar-b2.sh` → crea los remotos,
     prueba escribir/leer/ocultar, comprueba que la llave **no** puede borrar definitivamente y
     muestra **una vez** las dos claves de cifrado: guardarlas en dos lugares fuera del VPS.
  Restaurar desde B2: `rclone copy onetrue-backup:dump/<fecha> /tmp/<fecha>` con el mismo
  `rclone.conf` (o recreándolo con una llave nueva y esas claves).
- Copia en el repo de los scripts, overrides, Caddyfile, `zz-onetrue.conf` y crons:
  `infra/vps/` (sin secretos). Si se cambian en el VPS, copiarlos de vuelta.

### Backup continuo con WAL (PITR)

Activo desde el 2026-12-10 (`docs/backup-externo-b2.md`). Scripts en `scripts/wal/`
(fuente: `infra/backup-wal/scripts/`), config en `/etc/onetrue/backup-wal.env`, crons en
`/etc/cron.d/supabase-wal`, log en `/var/log/supabase-wal.log`.

- Postgres: `archive_mode = on`, `archive_timeout = 300` y `archive_command` =
  `/etc/postgresql-custom/archivar.sh` (copia atómica a `volumes/db/wal-archive`, local: nunca se
  traba por la red). `hba_file` propio en `/etc/postgresql-custom/pg_hba.conf` = el de la imagen
  + `local replication supabase_admin trust` (solo socket; por TCP sigue cerrado). **Al actualizar
  Supabase, comparar con el `pg_hba.conf` de la imagen nueva.**
- `wal-subir.sh` cada minuto: zstd + rclone a `onetrue-backup:wal-pitr/wal/`, sin listar;
  solo si sube bien lo mueve a `/var/lib/backup-wal/subidos` (2 días).
- `base-subir.sh` domingo 09:00 UTC: `pg_basebackup` (stdout, `-X fetch`) → `wal-pitr/base/<fecha>/`,
  `.ok` solo después de `cryptcheck`. Primera base: 8,6 MB.
- `verificar.sh --cryptcheck` + `retener.sh` diario 09:15 UTC: continuidad del WAL desde la base
  más vieja conservada; conserva 2 bases y su WAL; borrar = ocultar.
- `probar-restauracion.sh` domingo 10:00 UTC: baja base + WAL de B2, los levanta en un
  contenedor desechable con la misma imagen (sin red ni puertos) y compara las tablas de
  `onetrue` con producción. **Probado 2026-12-10: abrió en 6 s, 40 tablas idénticas, última
  transacción 5 s antes de la prueba.**
- Pérdida máxima si desaparece el VPS: ~6 min (5 de `archive_timeout` + 1 del subidor).
- `db-config.tar.gz` (en el backup diario): `pgsodium_root.key` (clave del Vault de Supabase),
  `zz-onetrue.conf`, `pg_hba.conf` y `archivar.sh`. **Sin `pgsodium_root.key` lo cifrado con
  Vault no se recupera.**

PITR a un momento concreto (VPS nuevo o el mismo): `HASTA="2026-12-10 17:00:00+00"
scripts/wal/probar-restauracion.sh` valida que se puede; para restaurar de verdad, seguir
`docs/backup-externo-b2.md` §8 (mismos pasos, sobre `volumes/db/data` con `db` detenido).

### Restaurar

Probado el 2026-12-10 en un contenedor desechable con la misma imagen: 500 filas
de prueba restauradas con checksum correcto.

```bash
cd /opt/supabase/backups/<fecha> && sha256sum -c SHA256SUMS
# 1. Instancia nueva (mismo .env: se saca de config.tar.gz) levantada con sh run.sh start
# 2. Roles primero (si no, fallan las funciones de supabase_functions/realtime)
zcat roles.sql.gz | docker exec -i supabase-db psql -U supabase_admin -d postgres
# 3. Base
docker exec -i supabase-db pg_restore -U supabase_admin -d postgres --clean --if-exists --no-owner < postgres.dump
# 4. Storage
sh /opt/supabase/run.sh stop && tar -C /opt/supabase/volumes -xzf storage.tar.gz && sh /opt/supabase/run.sh start
```
Los errores de "ya existe" en esquemas de Supabase son normales con `--clean`; revisar que
los de `public`/`onetrue` no fallen.

## HTTPS

DNS: registro A `api.onetrueinc.com → 187.4.215.164` en Cloudflare, **DNS only**. Caddy
emite y renueva solo el certificado de Let's Encrypt (emitido 2026-12-10, vence 2027-03-10).
Si algún día se pasa a nube naranja: SSL/TLS en **Full (strict)**.

Caddy sirve solo `/auth/v1`, `/rest/v1`, `/graphql/v1`, `/realtime/v1`, `/storage/v1`,
`/functions/v1`, `/sso` y el descubrimiento OAuth; todo lo demás (Studio, `/pg`, analytics)
responde 404. Añade HSTS y quita la cabecera `Server`.

Volver atrás (sin HTTPS): restaurar `COMPOSE_FILE` sin los dos archivos de Caddy
(copia en `/root/.env.antes-caddy`) y `sh run.sh recreate`.

## Postgres y capacidad

Ajuste para 2 vCPU / 8 GB / SSD (2026-12-10), en
`/etc/postgresql-custom/conf.d/zz-onetrue.conf` dentro del contenedor (volumen persistente
`db-config`; copia en `scripts/zz-onetrue.conf.copia` y en el repo, `infra/vps/postgres/`). Se carga al final de `conf.d`:

| Parámetro | Antes | Ahora |
|---|---|---|
| shared_buffers | 160 MB | 1536 MB |
| effective_cache_size | 160 MB | 4 GB |
| work_mem / maintenance_work_mem | 4 MB / 64 MB | 16 MB / 256 MB |
| wal_buffers / max_wal_size | 5 MB / 1 GB | 16 MB / 2 GB |
| random_page_cost / effective_io_concurrency | 4 / 1 | 1.1 / 200 (SSD) |
| paralelismo por consulta / total | 2 / 8 | 1 / 2 (solo hay 2 núcleos) |

Además `shm_size: 1gb` para `db` en `docker-compose.onetrue.yml` (Docker trae 64 MB y las
consultas en paralelo lo necesitan). Cambiar algo: editar el archivo en el contenedor y
`sh run.sh recreate db` (la base vuelve en ~5 s; el resto se reconecta solo).

Capacidad medida en el VPS (pgbench y ab, datos de prueba deshechos):

| Prueba | Antes del ajuste | Después |
|---|---|---|
| `shop_create_order` (precio, envío y reserva, todos sobre el mismo SKU), 20 conexiones | 774 pedidos/s, 26 ms | 826 pedidos/s, 24 ms |
| `shop_catalog` por Kong + PostgREST, 50 concurrentes | 1180 req/s, p95 131 ms | 1215 req/s, p95 122 ms |

Con tan pocos datos la mejora es pequeña (todo cabe en caché igual); el ajuste rinde cuando
crezcan pedidos y boletas. La boletería no se midió porque aún no hay eventos cargados.

**Límites de esa prueba** (revisados el 2026-12-10, `docs/plan-contingencia.md` §4.1): corrió
dentro de Postgres sin pasar por Cloudflare, el Worker ni la red, y cada transacción se deshizo,
así que nunca se acumularon reservas. Con 20 sesiones sobre el mismo SKU, ~17 esperaban el
bloqueo de la fila (una sola sesión tarda 1 ms): **un SKU o una zona muy pedidos se atienden en
fila**. La CPU quedó con ~30 % libre. Desde Colombia, cada llamada a la API suma ~340 ms (el VPS
está en Boston).

Timeouts (2026-12-10, sin reinicio):
- `service_role` (el Worker): `statement_timeout = 10s`, `lock_timeout = 5s`
  (`supabase/migrations/0012_timeouts.sql`; verificado por la API).
- Global: `idle_in_transaction_session_timeout = 60s` en `zz-onetrue.conf` (recarga con
  `select pg_reload_conf()`).
- Ya existían: `anon` 3 s, `authenticated` y `authenticator` 8 s.

## Monitoreo

`scripts/monitor.sh` cada 5 min (`/etc/cron.d/supabase-monitor`). Revisa:

| Qué | Avisa si |
|---|---|
| Contenedores | menos de 12 corriendo o alguno no sano |
| WAL | segmentos sin subir > 15 min; fallo de subida; `archive_command` fallando; base física > 8 días; huecos en B2 |
| Disco | ≥ 85 % |
| RAM disponible / swap | < 1.500 MB / > 500 MB usados |
| CPU | carga de 5 min > 85 % de los núcleos |
| OOM killer | cualquier proceso matado en los últimos 6 min |
| Postgres | no responde; conexiones > 70 % de `max_connections`; > 10 consultas esperando bloqueos > 1 s; transacciones quietas > 2 min |
| Backups | último **válido** hace ≥ 26 h; la última corrida sin copia externa o con errores |
| Cuota B2 | pasa el 50 %, 75 % y 90 % de 10 GB, contando versiones ocultas (un aviso por nivel) |
| API | Auth por Kong y por el HTTPS público; certificado con < 14 días |

Escribe en syslog (`journalctl -t supabase-monitor`) y avisa por Telegram **solo cuando cambia
qué falla** (compara sin cifras, así "RAM 1400 MB" → "RAM 1390 MB" no repite el aviso). Si
`alertas.env` tiene `HEARTBEAT_URL`, la llama en cada pasada sin problemas (dead-man switch:
si el VPS cae, avisa el servicio externo). Para cargar el bot:

```bash
/opt/supabase/scripts/configurar-alertas.sh
```
Pide el token sin mostrarlo, escribe `/etc/onetrue/alertas.env` (600) y manda un mensaje de prueba.

## Seguridad aplicada

- SSH solo con llave: `PasswordAuthentication no`, `KbdInteractiveAuthentication no`,
  `PermitRootLogin prohibit-password` (`/etc/ssh/sshd_config.d/10-hardening.conf`),
  `MaxAuthTries 3`, sin X11. Comprobado que la contraseña se rechaza; fail2ban en sshd (5 intentos → 1 h). Consola web de Hostinger como acceso de emergencia.
- ufw deny-incoming; puertos de Docker solo en 127.0.0.1.
- Todos los secretos generados por `utils/generate-keys.sh` (ninguno de ejemplo).
  `.env` 600, `/opt/supabase` 700.
- Registro público desactivado (`DISABLE_SIGNUP=true`); teléfono desactivado. Los usuarios
  del panel se crean con la API de admin (clave secreta).
- Edge Functions con `FUNCTIONS_VERIFY_JWT=true`, memoria 512 MB.
- Raíz OpenAPI de PostgREST (`/rest/v1/`) y `/pg/*` solo con clave secreta.
- Actualizaciones de seguridad automáticas (`unattended-upgrades`).

## Pruebas

2026-12-10, contra `127.0.0.1:8000` (Kong) en el VPS:

| Prueba | Resultado |
|---|---|
| 13 contenedores healthy | OK |
| REST sin clave / clave inventada | 401 / 401 |
| OpenAPI `/rest/v1/` con clave pública | 403 (solo admin, comportamiento oficial) |
| Auth health / settings | 200 / 200 |
| API de admin de Auth y `/pg` con clave pública | 403 / 403 |
| Studio sin y con basic auth | 401 / 200 |
| Crear usuarios (admin), login, login con clave errada | 200, 200, 400 |
| JWT válido en `/auth/v1/user` / JWT alterado en REST | 200 / 401 |
| RLS: dueño inserta, intenta suplantar `owner`, ve lo suyo, otro usuario ve 0, anon ve 0, service_role ve todo | 201, 403, 1, 0, 0, 1 |
| Storage: bucket privado, subir y leer con secreta, anon y usuario sin política denegados, URL firmada | OK |
| Edge Function: sin credencial 401, clave inventada 401, publishable 200 | OK |
| Realtime websocket con clave / sin clave | 101 / 401 |
| Postgres por Supavisor sesión (5432) y transacción (6543) | OK |
| Registro público con `DISABLE_SIGNUP=true` | 422 |
| Puertos desde Internet: solo 22 | OK |
| Persistencia tras `restart docker` y tras reiniciar el VPS | OK (datos intactos, 13/13) |
| Backup + restauración en contenedor desechable | OK |
| Túnel SSH desde el PC: Studio sin y con clave, puerto de Postgres | 401 / 200 / abierto |
| Pedido de tienda completo con RLS en todas las tablas (transacción deshecha) | OK, total 464.800 |

Desde Internet (PC de Diego) contra `https://api.onetrueinc.com`, con Caddy activo:

| Prueba | Resultado |
|---|---|
| Certificado Let's Encrypt para `api.onetrueinc.com`; TLS 1.1 | válido / rechazado |
| HTTP → HTTPS · HSTS · sin cabecera `Server` | 308 · sí · sí |
| Auth health con clave pública | 200 |
| RPC sin clave / con publishable / con secreta (`shop_catalog`, `ops_ping`) | 401 / 401 / 200 |
| Esquema `onetrue` por REST | 406 (no expuesto) |
| Registro público · admin de Auth con clave pública | 422 · 403 |
| Storage sin credencial / con secreta | 400 (exige `authorization`, respuesta oficial) / 200 |
| Edge Function sin credencial / con publishable | 401 / 200 |
| Realtime websocket | 101 |
| Studio (`/`, `/project/default` aun con usuario y clave, `/api/platform`), `/pg`, analytics | 404 |
| Puertos: 80 y 443 abiertos; 5432, 6543, 8000, 8443, 4000 cerrados | OK |

Los datos de prueba se borraron.

## Esquema aplicado

2026-12-10: `npm run db:bundle -- --prod` → `supabase/.bundle/produccion.sql`
(0001–0010 + `seed.sql` + `seed_tienda.sql`, **sin** `seed_demo_ventas.sql` ni
`seed_tienda_catalogo.sql`). Copiado a `/root/onetrue-produccion.sql` (sha256 verificado)
y aplicado tras un backup, en una sola transacción y parando en el primer error:

```bash
docker exec -i supabase-db psql -U postgres -d postgres -v ON_ERROR_STOP=1 --single-transaction < /root/onetrue-produccion.sql
```

Resultado: sin errores. Esquema `onetrue` con 40 tablas, 82 índices, 64 claves foráneas,
3 triggers, 7 políticas RLS y 58 funciones, más 42 funciones en `public`. Extensiones: citext,
pgcrypto, pg_net, supabase_vault, uuid-ossp y pg_stat_statements.

Verificado:
- Las 26 funciones que llama el Worker existen en `public`.
- Ninguna función de `public` la pueden ejecutar `anon` ni `authenticated`: por la API,
  `ops_ping` y `shop_catalog` dan 401 con la clave pública y 200 con la secreta (JWT y `sb_secret_`).
- El esquema `onetrue` no está expuesto en PostgREST (`PGRST106`) y `anon`/`authenticated`
  no tienen `USAGE` sobre él. Todo entra por las funciones de `public` con la clave secreta,
  como está diseñado; no hace falta tocar `PGRST_DB_SCHEMAS`.
- Semillas: 3 marcas, 6 divisiones, 2 métodos de envío, 1 producto.

17 tablas de `onetrue` (catálogo y referencia) habían quedado sin RLS. Lo cierra
`0011_rls_todas.sql` (abajo).

2026-12-10, después: `supabase/seed_tienda_catalogo.sql` aplicado igual (backup antes,
una transacción, sin errores). Catálogo: camiseta `CT2A2026` (negro/blanco/café × S–XL,
169.900) y gorra `GR001-NEG-U` (110.000), las dos en preventa. Los 13 SKU que ofrece la
tienda coinciden con `skuFor()` de `src/features/shop/data/merch.ts`; `shop_catalog` por la
API devuelve los dos productos. Queda además `CT2A2026-NEG-XXL` de `seed_tienda.sql`, a
propósito: el sitio ya no la ofrece. Precios y cupos siguen **por confirmar con One True**.

2026-12-10: `0011_rls_todas.sql` (RLS en toda tabla de `onetrue` que no lo tenga, sin
políticas). Aplicada con backup antes: 17 tablas activadas, segunda pasada 0 (idempotente),
0 tablas sin RLS. `shop_catalog` sigue igual y un pedido de prueba (`shop_create_order` como
`service_role`, en transacción deshecha) sale bien: 2 camisetas + 1 gorra + envío = 464.800.

Migraciones nuevas: `npm run db:bundle -- --desde NNNN`, copiar con `scp` y aplicar igual
(backup antes).

## Pendientes

- [ ] Primer owner del panel: crear el usuario con la API de admin y luego
      `select public.admin_bootstrap_owner('correo', 'Nombre');`.
- [x] DNS y HTTPS (2026-12-10).
- [x] Backups externos en B2 (2026-12-10): bucket `onetrue-backups-p6ge0x2z` (privado, ciclo de vida 7 días),
      llave del VPS sin `deleteFiles` (comprobado: no puede borrar definitivamente). Primer backup
      subido, bajado de nuevo y verificado (checksums, idéntico al local, 40 tablas). Monitor: OK.
- [ ] Borrar desde la consola de B2 el bucket huérfano `onetrue-backups-d8cv6zpg` (intento fallido, vacío).
- [x] Archivado continuo de WAL a B2 + PITR (2026-12-10), restauración desde B2 probada.
- [x] Logflare/Vector apagados y topes de memoria (2026-12-10).
- [ ] Migrar datos de Supabase Cloud, si los hay (solo datos: el esquema ya está aplicado).
- [ ] SMTP real (Resend) en `SMTP_*` para correos de Auth (hoy es un servidor falso).
- [ ] Apuntar a este Supabase **solo el Worker de producción** (`SUPABASE_URL=https://api.onetrueinc.com`;
      clave secreta y publicable como secretos de wrangler, no en `wrangler.jsonc`).
      **Decisión 2026-12-10 (Diego):** el entorno de pruebas (`onetrue-develop`,
      pruebas.onetrueinc.com) **no** usa esta base; tendrá un Supabase de pruebas aparte
      (p. ej. proyecto gratis en Supabase Cloud; este VPS de 8 GB no aguanta dos stacks).
- [ ] Cambiar la contraseña de root (se compartió en un chat).
- [x] Alertas por Telegram activas (2026-12-10). Pendiente: rotar el token (`/revoke` en @BotFather) y cargarlo con `scripts/configurar-alertas.sh`.
