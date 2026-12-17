"use client";

import { useState } from "react";
import { useInstall } from "../lib/pwa";
import s from "./admin.module.css";

/** "Instalar app": un toque en Chrome/Android; en iPhone muestra cómo añadirla desde Compartir. Se oculta si ya está instalada. */
export function InstallApp() {
  const { canInstall, iosHint, install } = useInstall();
  const [help, setHelp] = useState(false);
  if (!canInstall && !iosHint) return null;
  return (
    <div className={s.install}>
      <button type="button" className={s.installBtn} onClick={() => (canInstall ? install() : setHelp(!help))} aria-expanded={canInstall ? undefined : help}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden><path d="M12 3v12m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        Instalar app
      </button>
      {help && <p className={s.installHelp}>En Safari toca <b>Compartir</b> (el cuadro con la flecha) y luego <b>Añadir a pantalla de inicio</b>.</p>}
    </div>
  );
}
