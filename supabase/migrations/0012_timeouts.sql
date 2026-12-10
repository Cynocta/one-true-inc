-- =====================================================================
-- One True · Límites de tiempo para el rol del servidor (service_role)
-- Va después de 0011_rls_todas.sql. Se puede correr varias veces.
--
-- El Worker entra como service_role (clave secreta) y ese rol no tenía límite: una consulta
-- colgada o un bloqueo largo podía ocupar una de las ~10 conexiones de PostgREST sin fin y
-- frenar las compras. Ningún RPC de compra o pago tarda hoy más de ~30 ms
-- (docs/plan-contingencia.md §2), así que 10 s / 5 s es holgado.
--   statement_timeout  10 s: corta cualquier consulta que se pase
--   lock_timeout        5 s: no esperar más de 5 s un bloqueo (p. ej. la fila de un SKU muy pedido)
-- PostgREST aplica la configuración del rol al cambiar a service_role.
-- En proyectos donde el usuario no puede alterar service_role (Supabase Cloud) se avisa y sigue.
-- =====================================================================
do $$
begin
  alter role service_role set statement_timeout = '10s';
  alter role service_role set lock_timeout = '5s';
exception when insufficient_privilege then
  raise notice 'Sin permiso para alterar service_role: configurar los timeouts desde el panel del proyecto';
end $$;
