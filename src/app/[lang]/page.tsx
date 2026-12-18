import type { Metadata } from "next";
import HomePage from "@/features/home/views/HomePage";
import ShopPage, { generateMetadata as shopMetadata } from "@/features/shop/views/ShopPage";
import { STORE_ONLY } from "@/shared/config/site";
import type { Lang } from "@/shared/i18n/config";

type P = { params: Promise<{ lang: Lang }> };

/** En modo "solo tienda" (pruebas) el inicio ES la tienda; si no, el inicio de One True. */
export async function generateMetadata(p: P): Promise<Metadata> {
  return STORE_ONLY ? shopMetadata(p) : {};
}

export default function Page(p: P) {
  return STORE_ONLY ? <ShopPage /> : <HomePage {...p} />;
}
