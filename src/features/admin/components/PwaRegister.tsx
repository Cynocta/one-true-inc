"use client";

import { useEffect } from "react";
import { registerPanelWorker } from "../lib/pwa";

/** Va en el layout del panel: deja listo el service worker y el aviso de instalación */
export function PwaRegister() {
  useEffect(registerPanelWorker, []);
  return null;
}
