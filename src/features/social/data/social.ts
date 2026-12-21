import type { L10n } from "@/shared/types";

/**
 * Página "Sentido social". BORRADOR: los textos los redactó el equipo de desarrollo a partir de lo que
 * muestran las fotos de la jornada; One True debe validarlos y completar fecha, lugar y cifras reales
 * antes de salir a producción. Las fotos se eligieron sin mostrar de frente a menores de edad (revisar cada foto nueva); si se agregan más, hace falta
 * la autorización de sus padres o acudientes (Ley 1581 de 2012).
 */

const b = (es: string, en: string): L10n => ({ es, en });

export const SOCIAL_COPY = {
  title: b("Sentido social", "Social purpose"),
  subtitle: b("El boxeo también se trata de la comunidad.", "Boxing is also about community."),
  metaDescription: b(
    "Más allá del ring: la jornada «Tu fuerza florece» y el boxeo como camino para la comunidad.",
    "Beyond the ring: the “Tu fuerza florece” day and boxing as a path for the community.",
  ),
  kicker: b("Jornada comunitaria", "Community day"),
  lead: b("Tu fuerza florece", "Tu fuerza florece"),
  paragraphs: [
    b(
      "One True nació en el ring, pero el boxeo no termina con la última campana. Con la jornada «Tu fuerza florece» llevamos el deporte al barrio, en Medellín: exhibición de boxeo, regalos para los niños y una tarde para compartir con la comunidad.",
      "One True was born in the ring, but boxing doesn’t end with the last bell. With the “Tu fuerza florece” day we took the sport to the neighborhood, in Medellín: a boxing exhibition, gifts for the kids and an afternoon to share with the community.",
    ),
    b(
      "Creemos que la disciplina, el respeto y el esfuerzo que se aprenden entrenando sirven para mucho más que pelear. Por eso el lema que llevamos puesto es el mismo que queremos dejar: que la fuerza de cada uno florezca.",
      "We believe the discipline, respect and effort you learn by training are good for much more than fighting. That’s why the motto we wore is the one we want to leave behind: may everyone’s strength bloom.",
    ),
  ],
  band: b("Boxeo para la vida", "Boxing for life"),
  bandSub: b("El deporte como camino: disciplina, respeto y comunidad.", "Sport as a path: discipline, respect and community."),
  galleryTitle: b("La jornada", "The day"),
  note: b("Textos y fotos de la jornada sujetos a validación de One True.", "Texts and photos of the day pending One True’s approval."),
};

export interface SocialPhoto { src: string; alt: L10n }

const p = (name: string, es: string, en: string): SocialPhoto => ({ src: `/images/social/${name}.webp`, alt: b(es, en) });

export const SOCIAL_HERO = p("equipo-mural", "Tres integrantes del equipo posan frente a un mural de guantes de boxeo", "Three team members pose in front of a boxing-gloves mural");

export const SOCIAL_GALLERY: SocialPhoto[] = [
  p("tu-fuerza-florece-1", "Camiseta con el lema «Tu fuerza florece»", "Shirt with the “Tu fuerza florece” motto"),
  p("abrazo", "Un abrazo entre integrantes del equipo", "A hug between team members"),
  p("boxeo-para-la-vida-1", "Camiseta «Boxeo para la vida»", "“Boxeo para la vida” jersey"),
  p("comparten", "Dos asistentes comparten durante la jornada", "Two attendees share a moment during the day"),
  p("tu-fuerza-florece-2", "Camiseta de la jornada, de cerca", "Close-up of the day’s shirt"),
  p("espaldas", "Camisetas con los aliados de la jornada", "Shirts with the day’s partners"),
  p("puno", "Un asistente con el puño en alto", "An attendee with a raised fist"),
  p("boxeo-para-la-vida-2", "Joven con la camiseta «Boxeo para la vida»", "Young man in the “Boxeo para la vida” jersey"),
  p("fuerza", "Un asistente muestra su fuerza", "An attendee shows off their strength"),
  p("aliados", "Integrantes del equipo con un producto aliado", "Team members with a partner product"),
];
