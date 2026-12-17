import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LEGAL, LEGAL_SLUGS, LEGAL_UPDATED, type LegalSlug } from "@/features/legal/data/legal";
import { PageHero } from "@/shared/ui/PageHero";
import { translator } from "@/shared/i18n";
import { LANGS, type Lang } from "@/shared/i18n/config";
import { fmtDate, href, tx } from "@/shared/lib/format";
import s from "./LegalPage.module.css";

type P = { params: Promise<{ lang: Lang; slug: string }> };

const isSlug = (v: string): v is LegalSlug => (LEGAL_SLUGS as readonly string[]).includes(v);

export const generateStaticParams = () => LANGS.flatMap((lang) => LEGAL_SLUGS.map((slug) => ({ lang, slug })));

export async function generateMetadata({ params }: P): Promise<Metadata> {
  const { lang, slug } = await params;
  if (!isSlug(slug)) return {};
  return { title: tx(LEGAL[slug].title, lang), description: tx(LEGAL[slug].intro, lang) };
}

export default async function LegalPage({ params }: P) {
  const { lang, slug } = await params;
  if (!isSlug(slug)) notFound();
  const t = translator(lang);
  const doc = LEGAL[slug];

  return (
    <>
      <PageHero title={tx(doc.title, lang)} />
      <section className={s.doc}>
        <div className="wrap narrow">
          <Link className={s.back} href={href(lang)}>← {t("legal.back")}</Link>
          <p className={s.intro}>{tx(doc.intro, lang)}</p>
          <p className={s.updated}>{t("legal.updated")}: {fmtDate(LEGAL_UPDATED, lang, { day: "numeric", month: "long", year: "numeric" })}</p>
          {doc.blocks.map((b, i) => (
            <div key={i}>
              {b.h && <h2>{tx(b.h, lang)}</h2>}
              {b.p?.map((p, j) => <p key={j}>{tx(p, lang)}</p>)}
              {b.ul && <ul>{b.ul.map((li, j) => <li key={j}>{tx(li, lang)}</li>)}</ul>}
            </div>
          ))}
          <nav className={s.nav} aria-label={t("legal.more")}>
            {LEGAL_SLUGS.map((k) => (
              <Link key={k} href={href(lang, `legal/${k}`)} aria-current={k === slug ? "page" : undefined}>{tx(LEGAL[k].title, lang)}</Link>
            ))}
          </nav>
        </div>
      </section>
    </>
  );
}
