import type { Metadata } from "next";
import { MerchStore } from "@/components/merch/MerchStore";
import { SHOP_COPY } from "@/components/shop/copy";
import { SHOP_OPEN } from "@/data/site";
import type { Lang } from "@/i18n/config";

type P = { params: Promise<{ lang: Lang }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const c = SHOP_COPY[(await params).lang];
  return { title: c.title, description: c.sub, robots: SHOP_OPEN ? undefined : { index: false } };
}

export default function ShopPage() {
  return <MerchStore />;
}
