import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ToShop } from "@/features/shop/components/ToShop";
import { PRODUCTS, productBySlug } from "@/features/shop/data/shop";
import { SHOP_OPEN } from "@/shared/config/site";
import { LANGS, type Lang } from "@/shared/i18n/config";
import { tx } from "@/shared/lib/format";

type P = { params: Promise<{ lang: Lang; slug: string }> };

export const generateStaticParams = () => LANGS.flatMap((lang) => PRODUCTS.map((p) => ({ lang, slug: p.slug })));

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const { lang, slug } = await params;
  const p = productBySlug(slug);
  if (!p) return {};
  return {
    title: tx(p.name, lang),
    description: tx(p.pitch, lang),
    openGraph: { images: [p.photos[0].src] },
    robots: SHOP_OPEN ? undefined : { index: false },
  };
}

export default async function ProductPage({ params }: P) {
  const { slug } = await params;
  const product = productBySlug(slug);
  if (!product) notFound();
  return <ToShop slug={product.slug} />;
}
