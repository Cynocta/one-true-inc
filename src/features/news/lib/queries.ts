/** Consultas de noticias. Si más adelante se usa un CMS o API, solo hay que cambiar este archivo. */
import { NEWS } from "@/features/news/data/news";

export const getNews = (slug: string) => NEWS.find((n) => n.slug === slug);
