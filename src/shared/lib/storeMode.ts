import { notFound } from "next/navigation";
import { STORE_ONLY } from "@/shared/config/site";

/** Va al inicio de las vistas que se esconden en modo "solo tienda": ahí responden 404. */
export function hideInStoreMode() {
  if (STORE_ONLY) notFound();
}

/**
 * Para generateStaticParams de las vistas escondidas. Con `output: "export"` Next exige al menos una ruta,
 * así que en modo "solo tienda" se genera una sola (que responde 404 por hideInStoreMode) en vez de todas.
 */
export const unlessStoreOnly = <T,>(params: () => T[]): T[] => (STORE_ONLY ? params().slice(0, 1) : params());
