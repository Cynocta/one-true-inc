import type { Metadata } from "next";
import { ShopView } from "@/components/shop/ShopView";
import { SHOP_COPY } from "@/components/shop/copy";
import { PageHero } from "@/components/ui/PageHero";
import { SHOP_OPEN } from "@/data/site";
import type { Lang } from "@/i18n/config";

type P = { params: Promise<{ lang: Lang }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const c = SHOP_COPY[(await params).lang];
  return { title: c.title, description: c.sub, robots: SHOP_OPEN ? undefined : { index: false } };
}

export default async function ShopPage({ params }: P) {
  const c = SHOP_COPY[(await params).lang];
  return (
    <>
      <PageHero title={c.title} subtitle={c.sub} />
      <section className="sec sec-gray">
        <div className="wrap">
          <ShopView />
        </div>
      </section>
    </>
  );
}
