"use client";

import { useEffect } from "react";
import { registerPanelWorker } from "../lib/pwa";

/** Va en el layout del panel: deja listo el service worker y el aviso de instalación, y quita el rebote/recarga al jalar la página (se siente app, no web) */
export function PwaRegister() {
  useEffect(registerPanelWorker, []);
  useEffect(() => {
    const el = document.documentElement;
    el.style.overscrollBehaviorY = "none";
    el.style.background = "#0d0d0f";
    return () => { el.style.overscrollBehaviorY = ""; el.style.background = ""; };
  }, []);
  return null;
}
