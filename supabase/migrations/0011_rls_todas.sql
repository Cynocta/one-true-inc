-- =====================================================================
-- One True · RLS en todas las tablas del esquema onetrue (defensa en profundidad)
-- Va después de 0010_correos_panel.sql. Se puede correr varias veces.
--
-- 17 tablas de catálogo y referencia (brands, divisions, venues, media, product_variants,
-- unit_holds, …) quedaron sin RLS. Hoy no se llega a ellas con la clave pública: anon y
-- authenticated no tienen USAGE sobre `onetrue` y el esquema no está expuesto en PostgREST.
-- Esto cierra la puerta por si alguna de esas dos cosas cambia algún día.
--
-- No cambia nada para la app: todo entra por funciones security definer cuyo dueño es
-- postgres (dueño de las tablas, al que RLS no aplica) o con service_role (BYPASSRLS).
-- No se crean políticas: sin política, RLS niega todo a los demás roles.
-- =====================================================================
do $$
declare t record;
begin
  for t in
    select c.relname
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'onetrue' and c.relkind in ('r', 'p') and not c.relrowsecurity
  loop
    execute format('alter table onetrue.%I enable row level security', t.relname);
    raise notice 'RLS activado en onetrue.%', t.relname;
  end loop;
end $$;
