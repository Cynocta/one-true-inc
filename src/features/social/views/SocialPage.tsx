import type { Metadata } from "next";
import { SOCIAL_COPY as C, SOCIAL_GALLERY, SOCIAL_HERO } from "@/features/social/data/social";
import { hideInStoreMode } from "@/shared/lib/storeMode";
import { Reveal, Stagger, StaggerItem } from "@/shared/ui/motion";
import { PageHero } from "@/shared/ui/PageHero";
import type { Lang } from "@/shared/i18n/config";
import { tx } from "@/shared/lib/format";
import s from "./SocialPage.module.css";

type P = { params: Promise<{ lang: Lang }> };

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const { lang } = await params;
  return { title: tx(C.title, lang), description: tx(C.metaDescription, lang) };
}

export default async function SocialPage({ params }: P) {
  hideInStoreMode();
  const { lang } = await params;
  return (
    <>
      <PageHero title={tx(C.title, lang)} subtitle={tx(C.subtitle, lang)} />

      <section className={s.intro}>
        <div className={`wrap ${s.introGrid}`}>
          <Reveal className={s.text}>
            <span className={s.kicker}>{tx(C.kicker, lang)}</span>
            <h2>{tx(C.lead, lang)}</h2>
            {C.paragraphs.map((t, i) => <p key={i}>{tx(t, lang)}</p>)}
          </Reveal>
          <Reveal className={s.heroShot} delay={0.1}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={SOCIAL_HERO.src} alt={tx(SOCIAL_HERO.alt, lang)} width={1800} height={2700} decoding="async" />
          </Reveal>
        </div>
      </section>

      <section className={s.band}>
        <div className="wrap">
          <Reveal><b>{tx(C.band, lang)}</b><p>{tx(C.bandSub, lang)}</p></Reveal>
        </div>
      </section>

      <section className={s.gallery}>
        <div className="wrap">
          <Reveal className="sec-head"><h2>{tx(C.galleryTitle, lang)}</h2></Reveal>
          <Stagger className={s.grid}>
            {SOCIAL_GALLERY.map((ph) => (
              <StaggerItem key={ph.src} className={s.item}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={ph.src} alt={tx(ph.alt, lang)} width={1200} height={1800} loading="lazy" decoding="async" />
              </StaggerItem>
            ))}
          </Stagger>
          <p className={s.note}>{tx(C.note, lang)}</p>
        </div>
      </section>
    </>
  );
}
