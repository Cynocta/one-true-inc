import type { Metadata } from "next";
import { Suspense } from "react";
import { CartView } from "@/features/shop/components/CartView";
import { SHOP_COPY } from "@/features/shop/copy/shop";
import type { Lang } from "@/shared/i18n/config";

type P = { params: Promise<{ lang: Lang }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  return { title: SHOP_COPY[(await params).lang].cart, robots: { index: false } };
}

export default async function CartPage({ params }: P) {
  const { lang } = await params;
  return (
    <section className="sec sec-gray" style={{ paddingTop: 48 }}>
      <div className="wrap">
        <h1 style={{ fontSize: "clamp(44px, 7vw, 84px)", fontWeight: 800, marginBottom: 24 }}>{SHOP_COPY[lang].cart}</h1>
        <Suspense>
          <CartView />
        </Suspense>
      </div>
    </section>
  );
}
