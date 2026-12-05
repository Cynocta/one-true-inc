"use client";

import { useEffect, useState } from "react";
import { CHECKOUT_LIVE } from "@/features/checkout/lib/api";
import { type Catalog, fetchCatalog } from "../lib/api";
import { DEMO_CATALOG } from "../lib/demo";

/** Catálogo vivo, compartido entre componentes de la misma página (una sola llamada). */
let cached: Promise<Catalog> | null = null;

export function useCatalog() {
  return CHECKOUT_LIVE ? useLiveCatalog() : { catalog: DEMO_CATALOG, state: "ok" as const, reload: async () => {} };
}

function useLiveCatalog() {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "error">("loading");

  const reload = () => {
    cached = fetchCatalog();
    cached.catch(() => { cached = null; });
    return run();
  };

  const run = () => {
    if (!cached) { cached = fetchCatalog(); cached.catch(() => { cached = null; }); }
    return cached.then((c) => { setCatalog(c); setState("ok"); }, () => setState("error"));
  };

  useEffect(() => { run(); }, []);
  return { catalog, state, reload };
}
