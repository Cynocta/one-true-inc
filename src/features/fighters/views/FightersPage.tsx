import { hideInStoreMode } from "@/shared/lib/storeMode";
import type { Metadata } from "next";
import { FighterGrid } from "@/features/fighters/components/FighterGrid";
import { PageHero } from "@/shared/ui/PageHero";
import { translator } from "@/shared/i18n";
import type { Lang } from "@/shared/i18n/config";

type P = { params: Promise<{ lang: Lang }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  return { title: translator((await params).lang)("f.headerTitle") };
}

export default async function FightersPage({ params }: P) {
  hideInStoreMode();
  const t = translator((await params).lang);
  return (
    <>
      <PageHero title={t("f.headerTitle")} subtitle={t("f.headerSub")} />
      <section className="sec sec-gray">
        <div className="wrap">
          <FighterGrid />
        </div>
      </section>
    </>
  );
}
