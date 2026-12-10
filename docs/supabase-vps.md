# Supabase self-hosted en el VPS

Infraestructura principal de base de datos, Auth, API y Storage de OneTrue.
Aquí no hay secretos: todos viven en `/opt/supabase/.env` en el VPS (root, 600).

Estado al 2026-12-10: **instalado, probado por dentro y con el esquema del repo
(0001–0010) aplicado**. Falta HTTPS público (DNS de `api.onetrueinc.com`), copia
externa de backups (R2) y datos de Supabase Cloud. Ver [Pendientes](#pendientes).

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
Internet ──► :443 Caddy (TLS Let's Encrypt)            [pendiente DNS]
               └─► api.onetrueinc.com/{auth,rest,realtime,storage,functions}/v1
                     └─► 127.0.0.1:8000 Kong ──► servicios en la red privada de Docker
         :22 SSH (solo llave) ──► túnel a Studio (:8000) y Postgres (:5432/:6543)

Red Docker supabase_default (privada):
  db (Postgres 17) · supavisor (pooler) · auth (GoTrue) · rest (PostgREST)
  realtime · storage + imgproxy · meta (postgres-meta) · functions (Edge Runtime)
  studio · analytics (Logflare) + vector (logs)
```

- Compose oficial + overrides: `docker-compose.kong.yml` (Kong como gateway),
  `docker-compose.logs.yml` (logs en Studio) y `docker-compose.onetrue.yml`
  (nuestro: publica todo solo en `127.0.0.1`). La lista está en `COMPOSE_FILE` del `.env`.
- **Docker se salta ufw**: por eso ningún puerto de contenedor se publica en `0.0.0.0`.
  No cambiar `docker-compose.onetrue.yml` sin entender esto.
- Studio y Postgres **no** son públicos. Studio además pide usuario/clave (basic auth de Kong).

## Puertos

| Puerto | Escucha en | Para qué |
|---|---|---|
| 22 | público | SSH (solo llave, fail2ban) |
| 80 / 443 | público (ufw abierto) | Caddy, cuando se active |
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
├── backups/                   backups locales (700)
├── scripts/backup.sh          backup diario
├── scripts/monitor.sh         vigilancia cada 5 min
├── scripts/configurar-r2.sh   alta de la copia externa en R2
├── volumes/proxy/caddy-onetrue/Caddyfile   HTTPS solo API (preparado)
└── docker-compose.onetrue-caddy.yml        activa Caddy (preparado)
/etc/onetrue/                  alertas.env (Telegram, opcional)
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
- Retención local: 14 días (`RETENCION_DIAS`). Log en `/var/log/supabase-backup.log`.
- Copia externa: si existe el remoto rclone `onetrue-backup:` se sube ahí y se borra lo de más
  de 30 días (`RETENCION_EXTERNA_DIAS`). **Pendiente**: falta el bucket R2. rclone oficial
  v1.76.1 ya instalado (checksum verificado). Para activarlo, en el VPS:

  ```bash
  /opt/supabase/scripts/configurar-r2.sh
  ```
  Pide Account ID, bucket y token R2 sin mostrarlos; crea `r2-onetrue:` y encima
  `onetrue-backup:` (rclone `crypt`, cifra contenido y nombres), prueba escribir/leer y muestra
  **una vez** las dos claves de cifrado: guardarlas fuera del VPS o los backups externos no se
  podrán leer. Restaurar desde R2: `rclone copy onetrue-backup:<fecha> /tmp/<fecha>` en un VPS
  con el mismo `rclone.conf` (o recreándolo con esas claves).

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

## Monitoreo

`scripts/monitor.sh` cada 5 min (`/etc/cron.d/supabase-monitor`). Revisa que los 13
contenedores estén corriendo y sanos, Auth por Kong, disco (< 85 %), RAM disponible
(> 400 MB), edad del último backup (< 26 h) y si el backup salió sin copia externa.
Escribe en syslog (`journalctl -t supabase-monitor`) y avisa por Telegram **solo al cambiar
de estado** si existe `/etc/onetrue/alertas.env` (plantilla en `alertas.env.ejemplo`,
`chmod 600`). Probado: al parar imgproxy marcó `12/13` y al volver, `OK`.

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
- [ ] DNS: registro A `api.onetrueinc.com → 187.4.215.164` (en Cloudflare, "DNS only" para
      emitir el certificado). Caddy ya está preparado y validado, sin activar:
      `volumes/proxy/caddy-onetrue/Caddyfile` (solo rutas de API, 404 al resto, HSTS) y
      `docker-compose.onetrue-caddy.yml`. Para activarlo:
      `COMPOSE_FILE=docker-compose.yml:docker-compose.kong.yml:docker-compose.logs.yml:docker-compose.caddy.yml:docker-compose.onetrue.yml:docker-compose.onetrue-caddy.yml`
      en `.env` y `sh run.sh start`; luego probar desde fuera.
- [ ] Backups externos: crear bucket R2 + token solo para ese bucket y correr
      `scripts/configurar-r2.sh` en el VPS.
- [ ] Migrar datos de Supabase Cloud, si los hay (solo datos: el esquema ya está aplicado).
- [ ] SMTP real (Resend) en `SMTP_*` para correos de Auth (hoy es un servidor falso).
- [ ] Apuntar el Worker (`SUPABASE_URL`, claves) al VPS cuando haya HTTPS.
- [ ] Cambiar la contraseña de root (se compartió en un chat).
- [ ] Alertas: crear `/etc/onetrue/alertas.env` con el bot de Telegram (el monitor ya corre).
