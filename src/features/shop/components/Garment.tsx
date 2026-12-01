import { LOGO_MARK, LOGO_MARK_VIEWBOX } from "@/shared/ui/logo-paths";
import type { GarmentKind, MerchColor, Product } from "@/features/shop/data/merch";

/** Ilustración vectorial de la prenda (placeholder hasta tener las fotos reales). */
const SHAPES: Record<GarmentKind, { body: string; extra?: string; mark: [number, number, number] }> = {
  tee: { body: "M70 22 36 36 6 78l30 20 16-14v96h96V84l16 14 30-20-30-42-34-14c-6 20-18 28-30 28S76 42 70 22Z", mark: [100, 118, 30] },
  hoodie: { body: "M72 18 34 34 8 92l22 90 22-4v28h96v-28l22 4 22-90-26-58-38-16c-4 24-16 34-28 34S76 42 72 18Z", extra: "M64 150h72l8 28H56Z", mark: [100, 108, 26] },
  cap: { body: "M30 128c0-52 30-86 70-86s70 34 70 86c-24 8-46 12-70 12s-46-4-70-12Zm60 8c34-2 70 4 98 22-6 12-40 14-98 6Z", mark: [100, 92, 17] },
  tote: { body: "M42 70h116l8 120H34Z", extra: "M70 70V52c0-20 10-30 30-30s30 10 30 30v18", mark: [100, 138, 30] },
};

export function Garment({ kind, color, ink, className }: { kind: GarmentKind; color: string; ink: string; className?: string }) {
  const sh = SHAPES[kind];
  const [cx, cy, w] = sh.mark;
  const h = w * (1431 / 667);
  return (
    <svg viewBox="0 0 200 210" className={className} role="img" aria-hidden>
      <defs>
        <linearGradient id={`g-${kind}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".22" />
          <stop offset=".5" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".35" />
        </linearGradient>
      </defs>
      {kind === "tote" && <path d={sh.extra} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" />}
      <path d={sh.body} fill={color} />
      {kind === "hoodie" && <path d={sh.extra} fill="#000" opacity=".16" />}
      <path d={sh.body} fill={`url(#g-${kind})`} />
      <svg x={cx - w / 2} y={cy - h / 2 + (kind === "cap" ? 0 : 0)} width={w} height={h} viewBox={LOGO_MARK_VIEWBOX} fillRule="evenodd" fill={ink} opacity={kind === "cap" ? 0.95 : 1}>
        <path d={LOGO_MARK} />
      </svg>
    </svg>
  );
}

/** Foto del producto si existe; si no, la ilustración de la prenda. */
export function ProductArt({ p, col }: { p: Product; col?: MerchColor }) {
  const c = col ?? p.colors[0];
  // eslint-disable-next-line @next/next/no-img-element
  if (p.photo) return <img src={p.photo} alt="" loading="lazy" decoding="async" />;
  return <Garment kind={p.kind} color={c.hex} ink={c.ink} />;
}
