-- =====================================================================
-- One True · Contador de reservas por talla y de preventa por producto (C4b)
-- Va después de 0013_idempotencia.sql. Se puede correr varias veces.
--
-- Problema medido (docs/plan-contingencia.md §4.2): cada pedido sumaba TODAS las reservas
-- pendientes de la talla mientras tenía el bloqueo (variant_reserved) y, en preventa, todo lo
-- vendido del producto (preorder_taken). Con miles de reservas vivas la talla pasaba de 190 a
-- 40 pedidos/s.
--
-- Solución: contadores que mantienen triggers en cada cambio de pedido o línea:
--   product_variants.reserved_live    unidades en pedidos 'pending' (vencidos o no)
--   products.preorder_committed       unidades en pedidos 'pending' o 'paid' (todas sus tallas)
-- El contador NUNCA es menor que la cifra exacta (cuenta también reservas vencidas que el cron
-- aún no limpió), así que usarlo no puede sobrevender: como mucho dice "agotado" de más. Por eso
-- variant_reserved / preorder_taken usan el contador cuando sobra margen (más que lo máximo que
-- un pedido puede llevar) y la cuenta exacta de siempre cuando se está cerca del límite.
-- Tickets (zonas) no cambian: van con la emisión de boletas (C1).
-- =====================================================================
set search_path = onetrue, public;

alter table product_variants add column if not exists reserved_live int not null default 0;
alter table products add column if not exists preorder_committed int not null default 0;

-- Aplica +/- qty de las líneas de un pedido a los contadores, en orden fijo de SKU (el mismo
-- orden en que shop_create_order bloquea tallas: evita bloqueos cruzados).
create or replace function onetrue.counters_apply(p_order uuid, p_res int, p_com int)
returns void language plpgsql security definer set search_path = onetrue, public as $$
declare r record;
begin
  if p_res = 0 and p_com = 0 then return; end if;
  for r in
    select v.id, v.product_id, sum(oi.qty)::int as qty
    from order_items oi join product_variants v on v.id = oi.variant_id
    where oi.order_id = p_order
    group by v.id, v.product_id, v.sku order by v.sku
  loop
    if p_res <> 0 then update product_variants set reserved_live = reserved_live + p_res * r.qty where id = r.id; end if;
    if p_com <> 0 then update products set preorder_committed = preorder_committed + p_com * r.qty where id = r.product_id; end if;
  end loop;
end $$;

create or replace function onetrue.counters_res(p_status text) returns int language sql immutable set search_path = onetrue, public as
  $$ select case when p_status = 'pending' then 1 else 0 end $$;
create or replace function onetrue.counters_com(p_status text) returns int language sql immutable set search_path = onetrue, public as
  $$ select case when p_status in ('pending', 'paid') then 1 else 0 end $$;

-- Cambio de estado del pedido (crear pasa por las líneas; aquí: pagar, vencer, cancelar, reembolsar…)
create or replace function onetrue.counters_order_tg() returns trigger
language plpgsql security definer set search_path = onetrue, public as $$
begin
  if tg_op = 'UPDATE' then
    perform counters_apply(new.id, counters_res(new.status) - counters_res(old.status),
                                   counters_com(new.status) - counters_com(old.status));
    return new;
  else -- DELETE: antes de que la cascada borre las líneas
    perform counters_apply(old.id, -counters_res(old.status), -counters_com(old.status));
    return old;
  end if;
end $$;

-- Líneas que entran, salen o cambian en un pedido que ya cuenta
create or replace function onetrue.counters_item_tg() returns trigger
language plpgsql security definer set search_path = onetrue, public as $$
declare st text; pid uuid;
begin
  if tg_op in ('UPDATE', 'DELETE') and old.variant_id is not null then
    select status into st from orders where id = old.order_id;  -- null si la cascada ya borró el pedido
    if st is not null then
      select product_id into pid from product_variants where id = old.variant_id;
      update product_variants set reserved_live = reserved_live - counters_res(st) * old.qty where id = old.variant_id;
      update products set preorder_committed = preorder_committed - counters_com(st) * old.qty where id = pid;
    end if;
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.variant_id is not null then
    select status into st from orders where id = new.order_id;
    if st is not null then
      select product_id into pid from product_variants where id = new.variant_id;
      update product_variants set reserved_live = reserved_live + counters_res(st) * new.qty where id = new.variant_id;
      update products set preorder_committed = preorder_committed + counters_com(st) * new.qty where id = pid;
    end if;
  end if;
  return null;
end $$;

drop trigger if exists counters_order_status on orders;
create trigger counters_order_status after update of status on orders
  for each row when (old.status is distinct from new.status) execute function onetrue.counters_order_tg();
drop trigger if exists counters_order_delete on orders;
create trigger counters_order_delete before delete on orders
  for each row execute function onetrue.counters_order_tg();
drop trigger if exists counters_items on order_items;
create trigger counters_items after insert or delete or update of qty, variant_id, order_id on order_items
  for each row execute function onetrue.counters_item_tg();

-- Cuentas exactas (las de siempre)
create or replace function onetrue.variant_reserved_exact(p_variant uuid, p_except uuid default null)
returns int language sql stable set search_path = onetrue, public as $$
  select coalesce(sum(oi.qty), 0)::int
  from order_items oi join orders o on o.id = oi.order_id
  where oi.variant_id = p_variant and o.status = 'pending' and o.expires_at > now()
    and o.id is distinct from p_except
$$;

create or replace function onetrue.preorder_taken_exact(p_product uuid)
returns int language sql stable set search_path = onetrue, public as $$
  select coalesce(sum(oi.qty), 0)::int
  from order_items oi
  join orders o on o.id = oi.order_id
  join product_variants v on v.id = oi.variant_id
  where v.product_id = p_product
    and (o.status = 'paid' or (o.status = 'pending' and o.expires_at > now()))
$$;

-- Misma firma que antes (la usan shop_create_order, shop_catalog y el panel).
-- Lejos del agotamiento: contador (≥ exacto, O(1)). Cerca: cuenta exacta.
create or replace function onetrue.variant_reserved(p_variant uuid, p_except uuid default null)
returns int language plpgsql stable set search_path = onetrue, public as $$
declare v product_variants%rowtype; c int;
begin
  select * into v from product_variants where id = p_variant;
  if not found then return 0; end if;
  c := v.reserved_live;
  if p_except is not null then
    c := c - coalesce((select sum(oi.qty) from order_items oi join orders o on o.id = oi.order_id
                       where oi.order_id = p_except and oi.variant_id = p_variant and o.status = 'pending'), 0)::int;
  end if;
  if v.stock is null or v.stock - c >= greatest(coalesce(v.max_per_order, 0), 20) then
    return greatest(c, 0);
  end if;
  return variant_reserved_exact(p_variant, p_except);
end $$;

create or replace function onetrue.preorder_taken(p_product uuid)
returns int language plpgsql stable set search_path = onetrue, public as $$
declare p products%rowtype;
begin
  select * into p from products where id = p_product;
  if not found then return 0; end if;
  -- 20 = unidades máximas de un pedido (shop_create_order: c_units_max)
  if p.preorder_limit is not null and p.preorder_limit - p.preorder_committed >= 20 then
    return greatest(p.preorder_committed, 0);
  end if;
  return preorder_taken_exact(p_product);
end $$;

-- Valores iniciales (bloquea las tablas un instante: correr con la tienda tranquila)
-- (bloque DO: el LOCK necesita transacción también cuando se corre sentencia por sentencia)
do $$
begin
  lock table onetrue.orders, onetrue.order_items, onetrue.product_variants, onetrue.products in share row exclusive mode;
  update onetrue.product_variants v set reserved_live = coalesce((
    select sum(oi.qty) from onetrue.order_items oi join onetrue.orders o on o.id = oi.order_id
    where oi.variant_id = v.id and o.status = 'pending'), 0);
  update onetrue.products p set preorder_committed = coalesce((
    select sum(oi.qty) from onetrue.order_items oi join onetrue.orders o on o.id = oi.order_id
    join onetrue.product_variants v on v.id = oi.variant_id
    where v.product_id = p.id and o.status in ('pending', 'paid')), 0);
end $$;

-- Diagnóstico: contadores que no cuadran con la cuenta real (debe devolver 0 filas)
create or replace function public.ops_counters_check()
returns table (kind text, id uuid, counter int, actual int)
language sql stable security definer set search_path = onetrue, public as $$
  select 'variant', v.id, v.reserved_live, coalesce((select sum(oi.qty) from order_items oi join orders o on o.id = oi.order_id
         where oi.variant_id = v.id and o.status = 'pending'), 0)::int
  from product_variants v
  where v.reserved_live <> coalesce((select sum(oi.qty) from order_items oi join orders o on o.id = oi.order_id
         where oi.variant_id = v.id and o.status = 'pending'), 0)
  union all
  select 'product', p.id, p.preorder_committed, coalesce((select sum(oi.qty) from order_items oi join orders o on o.id = oi.order_id
         join product_variants v on v.id = oi.variant_id where v.product_id = p.id and o.status in ('pending', 'paid')), 0)::int
  from products p
  where p.preorder_committed <> coalesce((select sum(oi.qty) from order_items oi join orders o on o.id = oi.order_id
         join product_variants v on v.id = oi.variant_id where v.product_id = p.id and o.status in ('pending', 'paid')), 0)
$$;

revoke all on function onetrue.counters_apply(uuid, int, int) from public;
revoke all on function onetrue.counters_order_tg() from public;
revoke all on function onetrue.counters_item_tg() from public;
revoke all on function onetrue.variant_reserved_exact(uuid, uuid) from public;
revoke all on function onetrue.preorder_taken_exact(uuid) from public;
revoke all on function onetrue.variant_reserved(uuid, uuid) from public;
revoke all on function onetrue.preorder_taken(uuid) from public;
revoke all on function public.ops_counters_check() from public, anon, authenticated;
grant execute on function public.ops_counters_check() to service_role;
