/** PLACEHOLDERS — noticias de ejemplo */
import type { NewsItem } from "@/shared/types";

export const NEWS: NewsItem[] = [
  { slug: "trueboxing-5-anuncio", category: "TrueBoxing 5", date: "2026-10-01", fighter: "jhon-valencia",
    title: { es: "Valencia vs. Rentería encabezará TrueBoxing 5", en: "Valencia vs. Rentería to headline TrueBoxing 5" },
    excerpt: { es: "El campeón wélter defenderá su cinturón ante el puño más pesado de la división.", en: "The welterweight champion defends his belt against the division's heaviest hitter." } },
  { slug: "arango-ko", category: "TrueBoxing 4", date: "2026-09-07", fighter: "juan-arango",
    title: { es: "Arango retiene con un KO de antología", en: "Arango retains with an all-time KO" },
    excerpt: { es: "'Relámpago' apagó las luces en el cuarto asalto ante un Distrito Palmas lleno.", en: "'Relámpago' turned the lights off in round four in front of a packed Distrito Palmas." } },
  { slug: "cardona-henao", category: "TrueBoxing 5", date: "2026-09-28", fighter: "valentina-cardona",
    title: { es: "Cardona y Henao: la revancha que todos pedían", en: "Cardona vs. Henao: the rematch everyone wanted" },
    excerpt: { es: "La campeona mosca enfrenta a la retadora número uno en la co-estelar.", en: "The flyweight champion faces the number-one contender in the co-main event." } },
  { slug: "trueknuckles-2-fecha", category: "TrueKnuckles", date: "2026-09-20", fighter: "carlos-hinestroza",
    title: { es: "TrueKnuckles 2 ya tiene fecha", en: "TrueKnuckles 2 is officially dated" },
    excerpt: { es: "El verdadero nudillo regresa en febrero con Hinestroza vs. Zapata.", en: "The true knuckle returns in February with Hinestroza vs. Zapata." } },
  { slug: "cordoba-gigante", category: "TrueBoxing 4", date: "2026-09-08", fighter: "wilson-cordoba",
    title: { es: "Córdoba: 'Nadie aguanta dos asaltos conmigo'", en: "Córdoba: 'Nobody lasts two rounds with me'" },
    excerpt: { es: "El campeón pesado habla tras su noqueo en 58 segundos.", en: "The heavyweight champion speaks after his 58-second knockout." } },
  { slug: "mosquera-defensa", category: "TrueBoxing 4", date: "2026-09-07", fighter: "andres-mosquera",
    title: { es: "Mosquera suma otra defensa por decisión", en: "Mosquera adds another defense by decision" },
    excerpt: { es: "'La Pantera' dominó los diez asaltos ante Cuesta.", en: "'La Pantera' controlled all ten rounds against Cuesta." } },
  { slug: "detras-camaras", category: "One True", date: "2026-08-30", fighter: "kevin-restrepo",
    title: { es: "Detrás de cámaras: así se prepara una noche One True", en: "Behind the scenes: how a One True night comes together" },
    excerpt: { es: "Del montaje del ring al último vendaje: un recorrido completo.", en: "From ring setup to the last hand wrap: a full walkthrough." } },
  { slug: "nuevos-talentos", category: "One True", date: "2026-08-15", fighter: "sebastian-gil",
    title: { es: "Cinco prospectos que debes seguir", en: "Five prospects you should follow" },
    excerpt: { es: "La nueva generación del boxeo colombiano ya pelea en casa.", en: "The new generation of Colombian boxing is already fighting at home." } },
];
