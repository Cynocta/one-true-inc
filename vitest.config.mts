import { defineConfig } from "vitest/config";

/**
 * Pruebas automáticas (docs/plan-ci-pruebas.md, fase 1).
 *  npm run test:unit         → tests/unit: funciones sueltas, sin servicios
 *  npm run test:integracion  → tests/integracion: Worker (wrangler dev) + Supabase local + Wompi, Resend y Telegram simulados.
 *                              Lo arma todo scripts/pruebas-integracion.sh.
 */
export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["tests/unit/**/*.test.ts"], environment: "node" } },
      {
        test: {
          name: "integracion",
          include: ["tests/integracion/**/*.test.ts"],
          environment: "node",
          globalSetup: ["tests/integracion/setup-global.ts"],
          testTimeout: 30_000,
          hookTimeout: 120_000,
          // Un solo archivo a la vez: comparten la base y el Worker
          fileParallelism: false,
        },
      },
    ],
  },
});
