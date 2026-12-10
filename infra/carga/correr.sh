#!/bin/bash
# Pruebas de carga C4 (docs/plan-contingencia.md §4.2) sobre una COPIA DESECHABLE, nunca producción.
# Se corre en el VPS (misma imagen y misma configuración de Postgres que producción):
#   scp -r infra/carga supabase/.bundle/produccion.sql supabase/seed_tienda_catalogo.sql onetrue:/var/tmp/carga/
#   ssh onetrue 'nohup bash /var/tmp/carga/correr.sh </dev/null > /var/tmp/carga/log 2>&1 &'
# Base: esquema completo (bundle de producción) + catálogo de ejemplo, datos inventados.
# Contenedor sin red, sin puertos y con memoria acotada; se borra al terminar.
# Mide la capa de base (funciones reales de compra y pago, commits reales). No incluye la red
# Colombia→Boston (~340 ms medidos) ni Worker/Kong/PostgREST: eso se suma aparte.
set -euo pipefail
D=$(cd "$(dirname "$0")" && pwd)
C=onetrue-carga
IMG=$(docker inspect supabase-db --format '{{.Config.Image}}')
CLIENTES=${CLIENTES:-10}   # = pool de PostgREST en producción (db-pool 10)
trap 'docker rm -f $C >/dev/null 2>&1 || true' EXIT

# Misma configuración de Postgres que producción, sin archivado de WAL ni hba propio
docker exec supabase-db cat /etc/postgresql-custom/conf.d/zz-onetrue.conf \
  | grep -vE '^(archive_|hba_file)' > "$D/zz-carga.conf"

docker rm -f $C >/dev/null 2>&1 || true
docker run -d --name $C --network none --memory 3g --shm-size 1g -e POSTGRES_PASSWORD=x \
  -v "$D/zz-carga.conf:/etc/postgresql-custom/conf.d/zz-onetrue.conf:ro" \
  "$IMG" postgres -c config_file=/etc/postgresql/postgresql.conf >/dev/null
for _ in $(seq 1 90); do docker exec $C psql -U supabase_admin -h localhost -d postgres -qAtc 'select 1' >/dev/null 2>&1 && break; sleep 2; done
docker cp "$D/." $C:/carga/
# Sin -i: si no, psql se come la entrada estándar del script que llama. Para heredocs, PI.
P() { docker exec $C psql -U supabase_admin -h localhost -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
PI() { docker exec -i $C psql -U supabase_admin -h localhost -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
B() { docker exec $C pgbench -U supabase_admin -h localhost -n -j 2 "$@" postgres 2>&1 | grep -E "^(tps|latency average|number of failed|number of transactions actually)|error" | tr '\n' ' '; echo; }

P -f /carga/produccion.sql >/dev/null 2>&1
P -f /carga/seed_tienda_catalogo.sql >/dev/null 2>&1
P -f /carga/preparar.sql >/dev/null
# Solo en esta copia: las tablas y funciones de carga viven en onetrue
P -c "alter role supabase_admin in database postgres set search_path = onetrue, public"
echo "copia lista: $(P -c "select setting from pg_settings where name='shared_buffers'") x 8kB de shared_buffers, $(P -c "select count(*) from onetrue.product_variants") variantes"

# Dos tallas: una con stock de sobra (B) y otra con 300 (C: agotamiento)
read -r SKUB SKUC < <(P -c "select string_agg(sku, ' ' order by sku) from (select sku from onetrue.product_variants order by sku limit 2) t")
P -c "update onetrue.product_variants set stock = 100000, max_per_order = 20 where sku = '$SKUB';
      update onetrue.product_variants set stock = 300, max_per_order = 20 where sku = '$SKUC';
      update onetrue.products set sale_mode = 'stock', active = true where id in (select product_id from onetrue.product_variants where sku in ('$SKUB','$SKUC'))"
# Preventa: la gorra (GR001) con cupo de 200
SKUP=$(P -c "select v.sku from onetrue.product_variants v join onetrue.products p on p.id = v.product_id where p.code = 'GR001' order by v.sku limit 1")
P -c "update onetrue.products set sale_mode = 'preorder', preorder_limit = 200, active = true where code = 'GR001';
      update onetrue.product_variants set stock = null, max_per_order = 20 where sku = '$SKUP'"
echo "SKU B=$SKUB (stock 100000)  SKU C=$SKUC (stock 300)  SKU P=$SKUP (preventa, cupo 200)"

echo "=== B: 1.000 compradores, misma talla, $CLIENTES conexiones"
P -c "delete from carga_cfg; insert into carga_cfg values ('B1-1000', '$SKUB')"
B -c "$CLIENTES" -t $((1000 / CLIENTES)) -f /carga/pedido.pgbench
echo "=== B: 2.000 más con 1.000 reservas vivas (se acumulan: 15 min de reserva)"
P -c "delete from carga_cfg; insert into carga_cfg values ('B2-2000', '$SKUB')"
B -c "$CLIENTES" -t $((2000 / CLIENTES)) -f /carga/pedido.pgbench
echo "=== B: 1.000 más con 20 conexiones (más que el pool) y 3.000 reservas vivas"
P -c "delete from carga_cfg; insert into carga_cfg values ('B3-1000-20c', '$SKUB')"
B -c 20 -t 50 -f /carga/pedido.pgbench
echo "=== C: 1.000 intentos sobre 300 unidades"
P -c "delete from carga_cfg; insert into carga_cfg values ('C-agotamiento', '$SKUC')"
B -c 20 -t 50 -f /carga/pedido.pgbench
echo "=== P: 1.000 intentos sobre una preventa con cupo de 200"
P -c "delete from carga_cfg; insert into carga_cfg values ('P-preventa', '$SKUP')"
B -c 20 -t 50 -f /carga/pedido.pgbench
echo "=== catálogo con miles de reservas vivas"
P -c "select 'shop_catalog: ' || carga_catalogo_ms() || ' ms con ' || (select count(*) from onetrue.orders where status = 'pending') || ' reservas vivas'"
echo "=== D: avisos de Wompi repetidos y desordenados (2.000 sobre los pedidos de C)"
NREFS=$(P -c "select carga_preparar_pagos('$SKUC')")
P -c "delete from carga_cfg; insert into carga_cfg values ('D-webhooks', '')"
B -c 20 -t 100 -f /carga/pago.pgbench -D nrefs="$NREFS"
# Conciliación final: cada referencia recibe su APPROVED al menos una vez (como el cron)
P -c "select count(carga_confirmar(n, 'APPROVED', 'D-conciliacion')) from carga_refs" >/dev/null

echo "=== vencer 500 reservas, reembolsar 10 pagos y cancelar por reemplazo"
P -c "update onetrue.orders set expires_at = now() - interval '1 minute' where id in (select o.id from onetrue.orders o join onetrue.order_items oi on oi.order_id = o.id join onetrue.product_variants v on v.id = oi.variant_id where v.sku = '$SKUB' and o.status = 'pending' limit 500)"
P -c "select 'vencidas por el cron: ' || public.checkout_expire_orders()"
P -c "do \$\$ declare r record; begin for r in select order_id from carga_refs limit 10 loop perform onetrue.refund_order(r.order_id, true, null, 'carga', null); end loop; end \$\$" || echo "(refund_order no disponible con estos argumentos)"
echo "=== informe"
docker exec $C psql -U supabase_admin -h localhost -d postgres -f /carga/informe.sql

echo "=== invariantes"
PI <<SQL
set search_path = onetrue, public;
select 'C sin sobreventa: ' || case when count(*) filter (where code='ok') <= 300 then 'OK' else 'FALLA' end
       || ' (' || count(*) filter (where code='ok') || ' pedidos para 300 unidades)' from carga_res where esc = 'C-agotamiento';
select 'D pagados: ' || count(*) filter (where status = 'paid') || ' + reembolsados: ' || count(*) filter (where status = 'refunded')
       || case when count(*) filter (where status in ('paid', 'refunded')) = $NREFS then ' = $NREFS OK' else ' FALLA' end
       from orders o where o.id in (select order_id from carga_refs);
select 'D un pago por transacción: ' || case when count(*) = count(distinct provider_ref) then 'OK' else 'FALLA' end
       || ' (' || count(*) || ' pagos)' from payments;
select 'D stock final de C: ' || stock || case when stock = (select count(*) from orders where status = 'refunded') then ' = unidades reembolsadas con devolución OK' else ' FALLA' end from product_variants where sku = '$SKUC';
select 'D pedidos a revisión: ' || count(*) || coalesce(' (' || string_agg(distinct review_reason, ',') || ')', '') from orders where needs_review;
select 'stock negativo: ' || count(*) from product_variants where stock < 0;
select 'contadores que no cuadran: ' || count(*) || case when count(*) = 0 then ' OK' else ' FALLA' end from public.ops_counters_check();
select 'P sin sobreventa de preventa: ' || case when count(*) filter (where code='ok') <= 200 then 'OK' else 'FALLA' end
       || ' (' || count(*) filter (where code='ok') || ' pedidos para un cupo de 200)' from carga_res where esc = 'P-preventa';
select 'B llaves = pedidos: ' || case when (select count(*) from order_requests) = (select count(*) from orders) then 'OK' else 'FALLA' end;
SQL
echo "=== base"
P -c "select 'tamaño ' || pg_size_pretty(pg_database_size('postgres')) || ', pedidos ' || (select count(*) from onetrue.orders)"
