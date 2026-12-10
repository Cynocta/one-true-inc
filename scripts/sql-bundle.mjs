/**
 * Junta migraciones y semillas, en orden, en un solo archivo para pegar en el SQL Editor de Supabase.
 *   npm run db:bundle                    → supabase/.bundle/entorno-completo.sql (todo, con datos de prueba)
 *   npm run db:bundle -- --prod          → supabase/.bundle/produccion.sql (sin datos de ejemplo de boletería)
 *   npm run db:bundle -- --desde 0008    → supabase/.bundle/desde-0008.sql (solo migraciones nuevas)
 *
 * Proyecto nuevo: correr el archivo completo UNA vez (0001, el esquema inicial, no se puede repetir).
 * Proyecto que ya tiene las anteriores: usar --desde con la primera migración que le falta; esas sí se pueden repetir.
 */
import fs from "node:fs";
import path from "node:path";

const prod = process.argv.includes("--prod");
const at = process.argv.indexOf("--desde");
const desde = at > 0 ? String(process.argv[at + 1] ?? "").padStart(4, "0") : "0000";
const dir = path.resolve("supabase");
const migrations = fs.readdirSync(path.join(dir, "migrations"))
  .filter((f) => /^\d{4}_.+\.sql$/.test(f) && f.slice(0, 4) >= desde)
  .sort();
if (!migrations.length) { console.error(`No hay migraciones desde ${desde}`); process.exit(1); }

// Cada semilla va justo después de la migración que crea sus tablas
const SEEDS = { "0001": ["seed.sql"], "0002": prod ? [] : ["seed_demo_ventas.sql"], "0003": ["seed_tienda.sql", "seed_tienda_catalogo.sql"] };

const parts = [];
for (const m of migrations) {
  parts.push(`migrations/${m}`);
  for (const s of SEEDS[m.slice(0, 4)] ?? []) parts.push(s);
}

const how = desde === "0000"
  ? "Proyecto VACÍO: correr una sola vez (0001 no se puede repetir)."
  : `Solo migraciones desde la ${desde}; se pueden repetir.`;
let out = `-- =====================================================================
-- One True · ${prod ? "Producción" : "Entorno de pruebas"} · ${parts.join(" → ")}
-- Generado por scripts/sql-bundle.mjs el ${new Date().toISOString()}. No editar a mano.
-- Pegar completo en Supabase → SQL Editor → Run. ${how}
-- =====================================================================
`;
for (const p of parts) {
  out += `\n-- >>>>>>>>>>>>>>>>>>>> ${p}\n` + fs.readFileSync(path.join(dir, p), "utf8").replace(/\r\n/g, "\n") + "\nreset search_path;\n";
}

const name = desde !== "0000" ? `desde-${desde}.sql` : prod ? "produccion.sql" : "entorno-completo.sql";
const target = path.join(dir, ".bundle", name);
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, out);
console.log(`✓ ${path.relative(process.cwd(), target)} · ${parts.length} archivos · ${how}`);
