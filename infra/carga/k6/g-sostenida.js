// Escenario G (plan-contingencia §4.2): carga sostenida 30 min contra pruebas.onetrueinc.com.
// Lectura a ritmo constante (8 catálogos/s, como ~60 visitantes activos) + /api/health cada 5 s,
// que sí va a la base, para ver si la latencia o los errores derivan con el tiempo.
// Los pedidos NO se incluyen: Turnstile y el límite por IP (20/min) los bloquean desde un solo
// equipo, y es lo correcto; su capacidad se midió en la base (B/C, infra/carga/correr.sh).
// Presupuesto: ~14.800 solicitudes (100.000/día compartidas en la cuenta de Cloudflare).
import http from "k6/http";
import { check } from "k6";

const BASE = __ENV.BASE || "https://pruebas.onetrueinc.com";
const MIN = Number(__ENV.MINUTOS || 30);
export const options = {
  scenarios: {
    catalogo: {
      executor: "constant-arrival-rate", rate: 8, timeUnit: "1s", duration: `${MIN}m`,
      preAllocatedVUs: 20, maxVUs: 100, exec: "catalogo",
    },
    salud: {
      executor: "constant-arrival-rate", rate: 1, timeUnit: "5s", duration: `${MIN}m`,
      preAllocatedVUs: 2, maxVUs: 10, exec: "salud",
    },
  },
  thresholds: {
    http_req_failed: [{ threshold: "rate<0.01", abortOnFail: true, delayAbortEval: "1m" }],
    "http_req_duration{api:catalogo}": ["p(95)<500"],
    "http_req_duration{api:salud}": ["p(95)<1500"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export function catalogo() {
  const r = http.get(`${BASE}/api/shop/catalog`, { tags: { api: "catalogo" } });
  check(r, { "200": (x) => x.status === 200 });
}
export function salud() {
  const r = http.get(`${BASE}/api/health`, { tags: { api: "salud" } });
  check(r, { "base ok": (x) => x.status === 200 && x.json("db") === true });
}
