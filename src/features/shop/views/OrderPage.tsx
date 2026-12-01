import type { Metadata } from "next";
import { Suspense } from "react";
import { OrderResult } from "@/features/shop/components/OrderResult";
import { SHOP_COPY } from "@/features/shop/copy/shop";
import type { Lang } from "@/shared/i18n/config";

type P = { params: Promise<{ lang: Lang }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  return { title: SHOP_COPY[(await params).lang].resTitle, robots: { index: false } };
}

/** Wompi devuelve aquí al comprador: /tienda/pedido/?orden=<id>&id=<transacción> */
export default async function OrderPage({ params }: P) {
  const { lang } = await params;
  return (
    <section className="sec sec-gray" style={{ paddingTop: 48 }}>
      <div className="wrap">
        <h1 style={{ fontSize: "clamp(44px, 7vw, 84px)", fontWeight: 800, marginBottom: 24 }}>{SHOP_COPY[lang].resTitle}</h1>
        <Suspense>
          <OrderResult />
        </Suspense>
      </div>
    </section>
  );
}
