// Escenario A (plan-contingencia §4.2): 5.000 visitantes leyendo el catálogo cada 5–10 s.
// Mide el Worker + su caché (Cache API, max-age 10 s) desde fuera, contra pruebas.onetrueinc.com.
// Presupuesto: ~23.000 solicitudes. La cuenta de Cloudflare (plan gratis) tiene 100.000/día
// COMPARTIDAS con otros Workers: no subir VUs ni duración sin recalcular.
// Uso: docker run --rm -i -v "<esta carpeta>:/k6" grafana/k6 run /k6/a-visitantes.js
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE || "https://pruebas.onetrueinc.com";
export const options = {
  scenarios: {
    visitantes: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "30s", target: 5000 },
        { duration: "20s", target: 5000 },
        { duration: "10s", target: 0 },
      ],
      gracefulRampDown: "5s",
    },
  },
  thresholds: {
    http_req_failed: [{ threshold: "rate<0.01", abortOnFail: true, delayAbortEval: "15s" }],
    "http_req_duration{api:catalogo}": ["p(95)<500"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export default function () {
  const r = http.get(`${BASE}/api/shop/catalog`, { tags: { api: "catalogo" } });
  check(r, {
    "200": (x) => x.status === 200,
    "trae productos": (x) => x.status === 200 && (x.json("products") || []).length > 0,
  });
  sleep(5 + Math.random() * 5);
}
