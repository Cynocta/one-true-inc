"use client";
/**
 * Turnstile de Cloudflare (anti-bots) para crear pedidos. Apagado si no hay
 * NEXT_PUBLIC_TURNSTILE_SITE_KEY al compilar: el hook no carga nada y token() devuelve undefined.
 *
 * Modo "interaction-only": el widget no se ve salvo que Cloudflare pida un desafío (raro), así el
 * flujo normal de compra no cambia. El token es de un solo uso: después de cada envío se pide otro.
 * El reintento automático de la misma compra reusa el token (el Worker manda la llave de
 * idempotencia a Cloudflare), así que no hace falta resetear entre reintentos.
 */
import { useCallback, useEffect, useRef, useState } from "react";

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

type TurnstileApi = {
  render: (el: HTMLElement, o: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
  getResponse: (id: string) => string | undefined;
};
declare global { interface Window { turnstile?: TurnstileApi } }

let loading: Promise<void> | null = null;
function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = SCRIPT; s.async = true; s.defer = true;
    s.onload = () => ok(); s.onerror = () => { loading = null; fail(new Error("turnstile")); };
    document.head.appendChild(s);
  });
  return loading;
}

export const TURNSTILE_ON = SITE_KEY !== "";

/**
 * ref: contenedor donde Turnstile dibuja el desafío si lo necesita. token(): espera hasta 8 s.
 * ref es un callback ref: el contenedor puede aparecer después del primer render (el carrito se lee
 * de localStorage tras montar) y el widget se monta en ese momento, no solo al montar el componente.
 */
export function useTurnstile(lang: string) {
  const [el, ref] = useState<HTMLDivElement | null>(null);
  const id = useRef<string | null>(null);
  const waiters = useRef<((t: string | undefined) => void)[]>([]);

  useEffect(() => {
    if (!TURNSTILE_ON || !el) return;
    let alive = true;
    loadScript().then(() => {
      if (!alive || !window.turnstile) return;
      id.current = window.turnstile.render(el, {
        sitekey: SITE_KEY,
        appearance: "interaction-only",
        language: lang === "en" ? "en" : "es",
        action: "order",
        "refresh-expired": "auto",
        callback: (t: string) => { waiters.current.splice(0).forEach((w) => w(t)); },
      });
    }).catch(() => { /* sin Turnstile el servidor decide (si está activo, responde "turnstile") */ });
    return () => { alive = false; if (id.current) window.turnstile?.remove(id.current); id.current = null; };
  }, [lang, el]);

  const token = useCallback(async (): Promise<string | undefined> => {
    if (!TURNSTILE_ON) return undefined;
    const now = id.current ? window.turnstile?.getResponse(id.current) : undefined;
    if (now) return now;
    return new Promise((ok) => {
      waiters.current.push(ok);
      setTimeout(() => ok(undefined), 8000);
    });
  }, []);

  /** Después de cada envío: el token ya se usó. */
  const reset = useCallback(() => { if (id.current) window.turnstile?.reset(id.current); }, []);

  return { ref, token, reset };
}
