import { AdminGate } from "@/features/admin/components/AdminGate";

/**
 * /admin — panel de One True. Nada se muestra sin sesión: contraseña + app autenticadora (TOTP),
 * sesión en cookie HttpOnly y validación de rol en la base (docs/panel-seguridad.md).
 */
export default function AdminPage() {
  return <AdminGate />;
}
