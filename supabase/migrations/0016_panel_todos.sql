-- One True · Panel: la pestaña "Todos" de Pedidos muestra todos los pedidos de la tienda,
-- incluidos los vencidos y cancelados (antes solo pagados, pendientes y devueltos, así que los
-- pagos rechazados, que terminan vencidos, no aparecían en ninguna pestaña).
-- Igual que en 0007 salvo esa línea. No depende de 0015.

set search_path = onetrue, public;

create or replace function public.admin_shop_orders(p_session text, p_filter text default 'despachar', p_search text default null, p_limit int default 50, p_offset int default 0)
returns jsonb language plpgsql security definer set search_path = onetrue, public as $$
declare v_q text := nullif(trim(p_search), '');
begin
  perform require_staff(p_session, 'ops');
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
        'despachar', count(*) filter (where status = 'paid' and fulfillment in ('unfulfilled', 'preparing')),
        'revision', count(*) filter (where needs_review),
        'pendientes', count(*) filter (where status = 'pending' and expires_at > now()))
      from orders where kind = 'shop'),
    'rows', coalesce((
      select jsonb_agg(shop_order_row(o) order by o.created_at desc)
      from (
        select * from orders o
        where o.kind = 'shop'
          and case coalesce(p_filter, 'despachar')
                when 'despachar' then o.status = 'paid' and o.fulfillment in ('unfulfilled', 'preparing')
                when 'enviados'  then o.fulfillment in ('shipped', 'delivered', 'returned')
                when 'revision'  then o.needs_review
                when 'pendientes' then o.status = 'pending'
                else true end
          and (v_q is null or o.number ilike '%' || v_q || '%' or (o.buyer ->> 'name') ilike '%' || v_q || '%'
               or (o.buyer ->> 'email') ilike '%' || v_q || '%' or o.tracking ilike '%' || v_q || '%')
        order by o.created_at desc
        limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0)
      ) o), '[]'::jsonb)
  );
end $$;

-- (permisos sin cambios: create or replace los conserva)
