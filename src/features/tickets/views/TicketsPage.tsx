import { hideInStoreMode } from "@/shared/lib/storeMode";
import type { Metadata } from "next";
import { Suspense } from "react";
import { TicketsView } from "@/features/tickets/components/TicketsView";
import { PageHero } from "@/shared/ui/PageHero";
import { translator } from "@/shared/i18n";
import type { Lang } from "@/shared/i18n/config";

type P = { params: Promise<{ lang: Lang }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  return { title: translator((await params).lang)("t.headerTitle") };
}

export default async function TicketsPage({ params }: P) {
  hideInStoreMode();
  const t = translator((await params).lang);
  return (
    <>
      <PageHero title={t("t.headerTitle")} subtitle={t("t.headerSub")} />
      <section className="sec sec-gray">
        <div className="wrap">
          <Suspense>
            <TicketsView />
          </Suspense>
        </div>
      </section>
    </>
  );
}
