import { skuInfo } from "@/features/shop/data/merch";
import type { Lang } from "@/shared/i18n/config";
import { tx } from "@/shared/lib/format";

/** "Talla M · Negra" para una línea del carrito o del pedido (la gorra, de talla única, solo muestra el color). */
export function skuLabel(sku: string, lang: Lang, sizeWord: string, serverSize?: string | null): string {
  const info = skuInfo(sku);
  if (!info) return serverSize ? `${sizeWord} ${serverSize}` : "";
  return [
    info.size ? `${sizeWord} ${info.size}` : null,
    info.product.colors.length > 1 || !info.size ? tx(info.color.name, lang) : null,
  ].filter(Boolean).join(" · ");
}
