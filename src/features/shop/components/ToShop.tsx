"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useI18n } from "@/shared/providers/I18nProvider";
import { href } from "@/shared/lib/format";
import { SHOP_COPY } from "../copy/shop";

/** Los enlaces viejos /tienda/<producto> ahora abren el producto dentro de la tienda (/tienda#<producto>). */
export function ToShop({ slug }: { slug: string }) {
  const { lang } = useI18n();
  const router = useRouter();
  const to = `${href(lang, "tienda")}#${slug}`;
  useEffect(() => { router.replace(to); }, [router, to]);
  return (
    <section className="sec" style={{ paddingTop: 40 }}>
      <div className="wrap">
        <Link href={to}>← {SHOP_COPY[lang].backShop}</Link>
      </div>
    </section>
  );
}
