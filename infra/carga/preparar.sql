-- Pruebas de carga C4 (docs/plan-contingencia.md §4.2). SOLO en la copia desechable: nunca en producción.
-- Funciones auxiliares que llaman a las funciones reales de compra y pago y anotan el resultado
-- (sin abortar al cliente de pgbench cuando la respuesta es un error de negocio, p. ej. agotado).
set search_path = onetrue, public;

create table if not exists carga_res (esc text, code text, ms numeric, at timestamptz default clock_timestamp());
-- Escenario y talla en curso (pgbench no pasa textos como parámetros)
create table if not exists carga_cfg (esc text, sku text);
create table if not exists carga_refs (n serial primary key, order_id uuid, reference text, txid text, cents bigint);

-- Pedido de tienda: 1 unidad del SKU, llave e IP aleatorias (como compradores distintos)
create or replace function carga_pedido() returns text language plpgsql as $$
declare t0 timestamptz := clock_timestamp(); r jsonb; c text := 'ok';
  p_esc text := (select esc from carga_cfg); p_sku text := (select sku from carga_cfg);
begin
  begin
    r := public.shop_create_order_once(gen_random_uuid(),
      jsonb_build_array(jsonb_build_object('sku', p_sku, 'qty', 1)),
      jsonb_build_object('name', 'Carga Prueba', 'email', 'c' || floor(random()*1e9)::bigint || '@ejemplo.com',
                         'phone', '+573' || lpad(floor(random()*1e9)::bigint::text, 9, '0'),
                         'doc_type', 'CC', 'doc', floor(random()*1e9)::bigint::text, 'consent', true, 'terms', true),
      '{"method":"nacional","address":"Calle 1 # 2-3","city":"Bogota","department":"Cundinamarca"}',
      null, null, md5(random()::text));
  exception when others then c := sqlerrm;
  end;
  insert into carga_res (esc, code, ms) values (p_esc, c, extract(epoch from clock_timestamp() - t0) * 1000);
  return c;
end $$;

-- Prepara un intento de pago por pedido pendiente del SKU (como el Widget de Wompi)
create or replace function carga_preparar_pagos(p_sku text) returns int language plpgsql as $$
declare o record; p jsonb; n int := 0;
begin
  for o in select distinct ord.id from orders ord join order_items oi on oi.order_id = ord.id
           join product_variants v on v.id = oi.variant_id
           where v.sku = p_sku and ord.status = 'pending' loop
    p := public.checkout_start_payment(o.id);
    insert into carga_refs (order_id, reference, txid, cents)
    values (o.id, p ->> 'reference', 'tx-' || md5(p ->> 'reference'), (p ->> 'amount_in_cents')::bigint);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Aviso de Wompi para la referencia n con el estado dado (repetidos y desordenados a propósito)
create or replace function carga_confirmar(p_n int, p_status text, p_esc text default null) returns text language plpgsql as $$
declare t0 timestamptz := clock_timestamp(); x carga_refs%rowtype; c text := 'ok';
begin
  p_esc := coalesce(p_esc, (select esc from carga_cfg));
  select * into x from carga_refs where n = p_n;
  begin
    perform public.confirm_payment(jsonb_build_object('id', x.txid, 'reference', x.reference, 'status', p_status,
      'amount_in_cents', x.cents, 'currency', 'COP', 'payment_method_type', 'CARD'), 'webhook', null);
  exception when others then c := sqlerrm;
  end;
  insert into carga_res (esc, code, ms) values (p_esc, c, extract(epoch from clock_timestamp() - t0) * 1000);
  return c;
end $$;

-- Tiempo de shop_catalog (lo que ve cada visitante de la tienda)
create or replace function carga_catalogo_ms() returns numeric language plpgsql as $$
declare t0 timestamptz := clock_timestamp(); x jsonb;
begin
  x := public.shop_catalog();
  return round(extract(epoch from clock_timestamp() - t0)::numeric * 1000, 2);
end $$;
