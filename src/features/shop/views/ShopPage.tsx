import type { Metadata } from "next";
import { MerchStore } from "@/features/shop/components/MerchStore";
import { SHOP_COPY } from "@/features/shop/copy/shop";
import type { Lang } from "@/shared/i18n/config";

type P = { params: Promise<{ lang: Lang }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const c = SHOP_COPY[(await params).lang];
  return { title: c.title, description: c.sub };
}

export default function ShopPage() {
  return <MerchStore />;
}
