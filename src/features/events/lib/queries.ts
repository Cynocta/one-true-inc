/** Consultas de eventos. Si más adelante se usa un CMS o API, solo hay que cambiar este archivo. */
import { EVENTS } from "@/features/events/data/events";

export const getEvent = (slug: string) => EVENTS.find((e) => e.slug === slug);

export const upcomingEvents = () =>
  EVENTS.filter((e) => e.status === "upcoming").sort((a, b) => +new Date(a.date) - +new Date(b.date));
export const pastEvents = () =>
  EVENTS.filter((e) => e.status === "past").sort((a, b) => +new Date(b.date) - +new Date(a.date));
export const nextEvent = () => upcomingEvents()[0];
