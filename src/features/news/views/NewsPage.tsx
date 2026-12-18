import { hideInStoreMode } from "@/shared/lib/storeMode";
import type { Metadata } from "next";
import { NewsFilter } from "@/features/news/components/NewsFilter";
import { NewsCard } from "@/features/news/components/News";
import s from "./NewsPage.module.css";
import { Reveal } from "@/shared/ui/motion";
import { PageHero } from "@/shared/ui/PageHero";
import { NEWS } from "@/features/news/data/news";
import { translator } from "@/shared/i18n";
import type { Lang } from "@/shared/i18n/config";

type P = { params: Promise<{ lang: Lang }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  return { title: translator((await params).lang)("n.headerTitle") };
}

export default async function NewsPage({ params }: P) {
  hideInStoreMode();
  const { lang } = await params;
  const t = translator(lang);
  return (
    <>
      <PageHero title={t("n.headerTitle")} subtitle={t("n.headerSub")} />
      <section className="sec sec-gray">
        <div className="wrap">
          <Reveal className={s.newsLead}>
            <NewsCard item={NEWS[0]} lang={lang} variant="lead" />
            <div className={s.newsLeadSide}>
              {NEWS.slice(1, 3).map((n) => <NewsCard key={n.slug} item={n} lang={lang} />)}
            </div>
          </Reveal>
          <NewsFilter
            allLabel={t("f.all")}
            items={NEWS.map((n) => ({ key: n.slug, category: n.category, node: <NewsCard item={n} lang={lang} /> }))}
          />
        </div>
      </section>
    </>
  );
}
