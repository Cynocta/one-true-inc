"use client";

/**
 * Panel instalable (PWA). Registra el service worker de /admin/sw.js y guarda el aviso de instalación
 * del navegador (`beforeinstallprompt`, solo Chrome/Edge/Android) para ofrecer el botón "Instalar app".
 * En iPhone no existe ese aviso: se muestra la indicación de "Añadir a pantalla de inicio".
 */
import { useEffect, useState } from "react";

interface InstallEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> }

let deferred: InstallEvent | null = null;
let listening = false;
const subs = new Set<() => void>();
const notify = () => subs.forEach((f) => f());

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferred = e as InstallEvent; notify(); });
  window.addEventListener("appinstalled", () => { deferred = null; notify(); });
}

/** Si la app ya se abrió desde el ícono (sin barra del navegador) */
const isStandalone = () =>
  typeof window !== "undefined" && (window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

/** Registra el service worker (una sola vez, al cargar el panel) */
export function registerPanelWorker() {
  listen();
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/admin/sw.js", { scope: "/admin/" }).catch(() => { /* sin soporte o bloqueado: el panel sigue funcionando */ });
}

export function useInstall() {
  const [, tick] = useState(0);
  const [env, setEnv] = useState({ standalone: false, ios: false });
  useEffect(() => {
    listen();
    const f = () => tick((n) => n + 1);
    subs.add(f);
    setEnv({ standalone: isStandalone(), ios: /iphone|ipad|ipod/i.test(navigator.userAgent) });
    return () => { subs.delete(f); };
  }, []);
  return {
    /** Chrome/Edge/Android: se puede instalar con un toque */
    canInstall: !!deferred && !env.standalone,
    /** iPhone/iPad en Safari: hay que hacerlo a mano desde Compartir */
    iosHint: env.ios && !env.standalone,
    standalone: env.standalone,
    install: async () => {
      if (!deferred) return;
      await deferred.prompt();
      await deferred.userChoice.catch(() => null);
      deferred = null;
      notify();
    },
  };
}
