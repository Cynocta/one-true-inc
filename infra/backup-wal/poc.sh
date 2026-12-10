#!/bin/bash
# Prueba de concepto del backup con WAL (docs/backup-externo-b2.md §10). Corre en Docker, en el
# PC: NUNCA contra el VPS ni con datos reales. Datos sintéticos (pgbench + una tabla de marcas).
#
#   bash infra/backup-wal/poc.sh local        remoto cifrado en un volumen Docker (sin internet)
#   bash infra/backup-wal/poc.sh b2 <env>     remoto cifrado sobre Backblaze B2; <env> es un archivo
#                                             FUERA del repo con B2_KEY_ID, B2_APP_KEY, B2_BUCKET
#
# Qué prueba: archivado continuo, subida, 3 bases, verificación de continuidad, retención
# (simulada y real), PITR a un minuto concreto, y fallos: hueco en el WAL, archivo corrupto en
# el remoto y (solo b2) subida sin red. Al final borra contenedores y volúmenes; en B2 deja
# limpio el prefijo poc/.
set -euo pipefail
export MSYS_NO_PATHCONV=1
MODO=${1:?local | b2 <archivo.env>}
cd "$(dirname "$0")"
P=otpoc
ok()   { echo "  ✔ $*"; }
falla(){ echo "  ✘ $*"; FALLAS=$((FALLAS + 1)); }
paso() { echo; echo "== $*"; }
FALLAS=0
sqlp() { docker exec $P-pg psql -U postgres -d poc -qAtc "$1"; }
t()    { docker exec "${ENVS[@]}" $P-tools "$@"; }
# Ruta para docker cp (en Git Bash de Windows /tmp no es C:	mp).
ruta() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else echo "$1"; fi; }
TMPD=$(mktemp -d)

limpiar() {
  docker rm -f $P-pg $P-tools >/dev/null 2>&1 || true
  docker volume rm $P-archive $P-remote $P-work >/dev/null 2>&1 || true
  docker network rm $P-net >/dev/null 2>&1 || true
}

paso "Preparando ($MODO)"
limpiar
docker build -q -t $P-tools . >/dev/null && ok "imagen de herramientas"
docker network create $P-net >/dev/null
for v in archive remote work; do docker volume create $P-$v >/dev/null; done

# Claves de cifrado de prueba (desechables, solo para esta corrida).
PW1=$(docker run --rm $P-tools rclone obscure "$(od -An -tx1 -N24 /dev/urandom | tr -d " 
")")
PW2=$(docker run --rm $P-tools rclone obscure "$(od -An -tx1 -N24 /dev/urandom | tr -d " 
")")
ENVS=(-e REMOTO=poc: -e PGHOST=$P-pg -e PGUSER=postgres -e ARCHIVO=/archive
      -e RCLONE_CONFIG_POC_TYPE=crypt -e RCLONE_CONFIG_POC_PASSWORD=$PW1 -e RCLONE_CONFIG_POC_PASSWORD2=$PW2)
if [ "$MODO" = local ]; then
  ENVS+=(-e RCLONE_CONFIG_DEST_TYPE=local -e RCLONE_CONFIG_POC_REMOTE=dest:/remote/bucket/poc)
else
  ENVF=${2:?archivo .env con B2_KEY_ID, B2_APP_KEY y B2_BUCKET}
  set -a; . "$ENVF"; set +a
  ENVS+=(-e RCLONE_CONFIG_DEST_TYPE=b2 -e RCLONE_CONFIG_DEST_ACCOUNT="$B2_KEY_ID" -e RCLONE_CONFIG_DEST_KEY="$B2_APP_KEY"
         -e RCLONE_CONFIG_POC_REMOTE="dest:$B2_BUCKET/poc")
fi

cat > $TMPD/init.sh <<'EOF'
echo "host replication all all trust" >> "$PGDATA/pg_hba.conf"
EOF
cat > $TMPD/archive.sh <<'EOF'
#!/bin/sh
# archive_command: copia atómica a /archive. Si ya existe idéntico (reintento), es éxito.
f=/archive/$2
if [ -f "$f" ]; then cmp -s "$1" "$f"; exit $?; fi
cp "$1" "$f.tmp" && sync "$f.tmp" && mv "$f.tmp" "$f"
EOF
docker create --name $P-pg --network $P-net -e POSTGRES_DB=poc -e POSTGRES_HOST_AUTH_METHOD=trust \
  -v $P-archive:/archive postgres:17 \
  -c wal_level=replica -c archive_mode=on -c archive_timeout=60 \
  -c "archive_command=sh /usr/local/bin/archivar.sh %p %f" >/dev/null
docker cp "$(ruta $TMPD/init.sh)" $P-pg:/docker-entrypoint-initdb.d/10-hba.sh
docker cp "$(ruta $TMPD/archive.sh)" $P-pg:/usr/local/bin/archivar.sh
docker start $P-pg >/dev/null
for _ in $(seq 1 60); do docker exec $P-pg pg_isready -U postgres -d poc -q 2>/dev/null && break; sleep 1; done
docker exec $P-pg chown postgres:postgres /archive
docker run -d --name $P-tools --network $P-net "${ENVS[@]}" -v $P-archive:/archive -v $P-remote:/remote \
  -v $P-work:/var/lib/backup-wal --entrypoint sleep $P-tools infinity >/dev/null
ok "Postgres 17 con archive_mode=on, archive_timeout=60 s"

paso "Datos sintéticos y primera base"
docker exec $P-pg pgbench -U postgres -i -s 20 -q poc >/dev/null 2>&1
sqlp "create table marcas (n int primary key, t timestamptz not null default clock_timestamp())"
ok "pgbench escala 20 ($(sqlp "select pg_size_pretty(pg_database_size('poc'))"))"
t base-subir.sh | tail -1
t wal-subir.sh | tail -1 || true

paso "Actividad durante ~4 min con el subidor cada 15 s"
docker exec -d $P-tools bash -c 'while [ ! -f /var/lib/backup-wal/parar ]; do wal-subir.sh >> /var/lib/backup-wal/subidor.log 2>&1; sleep 15; done'
docker exec -d $P-pg pgbench -U postgres -c 4 -T 230 -R 50 poc
for i in $(seq 1 24); do
  sqlp "insert into marcas (n) values ($i)"
  [ "$i" = 8 ] && t base-subir.sh | tail -1
  if [ "$i" = 14 ]; then
    sleep 2; OBJ=$(sqlp "select to_char(clock_timestamp() at time zone 'UTC','YYYY-MM-DD HH24:MI:SS.US')||'+00'"); sleep 2
    ESPERADO=$(sqlp "select count(*) from marcas")
    ok "objetivo PITR: $OBJ (hasta ahí hay $ESPERADO marcas)"
  fi
  [ "$i" = 18 ] && t base-subir.sh | tail -1
  sleep 9
done
sqlp "select pg_switch_wal()" >/dev/null; sleep 20; t wal-subir.sh | tail -1 || true
TOTAL=$(sqlp "select count(*) from marcas")
ok "marcas totales: $TOTAL"

paso "Verificación de continuidad y cryptcheck"
if t verificar.sh --cryptcheck; then ok "WAL completo y contenido idéntico"; else falla "verificar.sh"; fi

paso "Medidas"
t bash -c 'echo "  segmentos subidos: $(rclone lsf poc:wal/ | wc -l)"; rclone size poc:wal/ | sed "s/^/  wal: /"; rclone size poc:base/ | sed "s/^/  bases: /"'
t bash -c "grep -c . /var/lib/backup-wal/subidor.log | sed 's/^/  pasadas del subidor con subidas: /'"

paso "Retención (MIN_BASES=2, hay 3 bases)"
t retener.sh --simular | tail -3
t retener.sh | tail -1
if t verificar.sh >/dev/null; then ok "después de retener, el WAL sigue completo desde la base más vieja conservada"; else falla "retención dejó huecos"; fi
N=$(t bash -c '. comun.sh; bases_validas | wc -l'); [ "$N" = 2 ] && ok "quedan 2 bases" || falla "quedan $N bases"
MIN_OK=$(t bash -c 'MIN_BASES=5 retener.sh' | tail -1); grep -q "no se borra nada" <<<"$MIN_OK" && ok "con menos bases que el mínimo no borra nada" || falla "retención con mínimo: $MIN_OK"

paso "PITR al objetivo en un Postgres limpio"
t restaurar.sh /tmp/r1 "$OBJ" | tail -2
GOT=$(t gosu postgres psql -h /tmp -p 5433 -d poc -qAtc "select count(*) from marcas")
[ "$GOT" = "$ESPERADO" ] && ok "marcas restauradas: $GOT = esperado" || falla "marcas restauradas $GOT, esperado $ESPERADO"
t gosu postgres psql -h /tmp -p 5433 -d poc -qAtc "select 'pgbench_history filas: '||count(*) from pgbench_history" | sed 's/^/  /'
t gosu postgres pg_ctl -D /tmp/r1/data -m fast stop >/dev/null

paso "Restauración completa (todo el WAL)"
t restaurar.sh /tmp/r2 | tail -1
GOT=$(t gosu postgres psql -h /tmp -p 5433 -d poc -qAtc "select count(*) from marcas")
[ "$GOT" = "$TOTAL" ] && ok "marcas: $GOT = total" || falla "marcas $GOT, total $TOTAL"
t gosu postgres pg_ctl -D /tmp/r2/data -m fast stop >/dev/null

paso "Fallo 1: un segmento se pierde antes de subirse"
t touch /var/lib/backup-wal/parar; sleep 20
sqlp "insert into marcas (n) select generate_series(1000,1200)"; sqlp "select pg_switch_wal()" >/dev/null
sqlp "insert into marcas (n) values (2000)"; sqlp "select pg_switch_wal()" >/dev/null
sqlp "insert into marcas (n) values (2001)"; sqlp "select pg_switch_wal()" >/dev/null; sleep 5
PERDIDO=$(t bash -c 'ls /archive | grep -E "^[0-9A-F]{24}$" | sort | sed -n 2p')
t rm "/archive/$PERDIDO"; t wal-subir.sh | tail -1 || true
sleep 3; t wal-subir.sh | tail -1 || true
VER=$(t verificar.sh 2>&1 || true)
if grep -q "HUECO: falta $PERDIDO" <<<"$VER"; then ok "verificar.sh detecta el hueco ($PERDIDO)"; else falla "no detectó el hueco"; fi
t base-subir.sh | tail -1; sqlp "select pg_switch_wal()" >/dev/null; sleep 5; t wal-subir.sh | tail -1 || true
if t verificar.sh >/dev/null 2>&1; then falla "con una base nueva el hueco viejo sigue (esperado hasta retener)"; else ok "el hueco sigue marcado hasta que la retención deja atrás esa zona"; fi
t bash -c 'MIN_BASES=1 retener.sh' | tail -1
if t verificar.sh >/dev/null; then ok "tras una base nueva + retención, la cadena vuelve a estar completa"; else falla "sigue con huecos"; fi

paso "Fallo 2: archivo corrupto en el remoto"
VICT=$(t bash -c 'rclone lsf poc:wal/ | tail -1'); [ -n "$VICT" ] || { falla "no hay WAL para corromper"; VICT=x; }
t bash -c "rclone cat poc:wal/$VICT > /tmp/v && head -c 100 /dev/urandom >> /tmp/v && rclone copyto /tmp/v poc:wal/$VICT -q"
if t bash -c "rclone cat poc:wal/$VICT | zstd -t -q" 2>/dev/null; then falla "zstd no detectó la corrupción"; else ok "zstd -t detecta el archivo dañado ($VICT)"; fi

if [ "$MODO" = b2 ]; then
  paso "Fallo 3: sin red durante la subida"
  sqlp "insert into marcas (n) values (3000)"; sqlp "select pg_switch_wal()" >/dev/null; sleep 3
  docker network disconnect $P-net $P-tools
  if t wal-subir.sh >/dev/null 2>&1; then falla "subió sin red"; else ok "sin red falla y el segmento queda en /archive ($(t bash -c 'ls /archive | grep -cE "^[0-9A-F]{24}$"'))"; fi
  docker network connect $P-net $P-tools
  if t wal-subir.sh | tail -1; then ok "al volver la red se sube"; else falla "no se recuperó"; fi
  paso "Limpieza del prefijo poc/ en B2"
  t rclone purge poc: -q && ok "prefijo poc/ oculto/borrado (las versiones ocultas las limpia el ciclo de vida o la consola)"
fi

paso "Resultado"
limpiar; rm -rf "$TMPD"
if [ "$FALLAS" -eq 0 ]; then echo "PoC OK ($MODO)"; else echo "PoC con $FALLAS fallas ($MODO)"; exit 1; fi
