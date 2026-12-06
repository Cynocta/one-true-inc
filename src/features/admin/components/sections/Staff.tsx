"use client";

/**
 * Personal del panel (owner y admin). Todo se valida otra vez en el servidor:
 * aquí solo se esconden botones que el rol no puede usar.
 */
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { adminFetch, authMessage, ROLE_LABEL, type Me, type Role } from "@/features/admin/lib/session";
import { Card } from "../ui";
import s from "../admin.module.css";

interface Person {
  user_id: string; name: string; email: string; role: Role; active: boolean;
  mfa: boolean; pending_mfa: boolean; last_login_at: string | null; sessions: number;
}

const RANK: Record<Role, number> = { owner: 50, admin: 40, ops: 30, door: 20, readonly: 10 };
const canManage = (me: Me, role: Role) => me.role === "owner" || (me.role === "admin" && RANK[role] < RANK.admin);
const assignable = (me: Me) => (Object.keys(ROLE_LABEL) as Role[]).filter((r) => canManage(me, r));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Bogota" }) : "Nunca");

export function Staff({ me }: { me: Me }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ email: "", name: "", role: "ops" as Role });
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);

  const load = useCallback(() => {
    adminFetch<Person[]>("/staff").then(setPeople, (e) => setError(authMessage(e)));
  }, []);
  useEffect(load, [load]);

  const invite = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null); setCreated(null);
    try {
      const r = await adminFetch<{ temp_password: string }>("/staff", { method: "POST", body: form });
      setCreated({ email: form.email, password: r.temp_password });
      setForm({ email: "", name: "", role: "ops" });
      load();
    } catch (err) {
      setError(authMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const update = async (p: Person, body: { role?: Role; active?: boolean; resetMfa?: boolean }, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setError(null);
    try {
      await adminFetch(`/staff/${p.user_id}`, { method: "PATCH", body });
      load();
    } catch (err) {
      setError(authMessage(err));
    }
  };

  return (
    <div className={s.grid}>
      <Card title="Personal" sub="Quién entra al panel y con qué rol. Cada cambio queda en la bitácora y avisa a Cynocta." className={s.span12}>
        {error && <p className={s.warnText} role="alert">{error}</p>}
        {!people ? <p className={s.note}>Cargando…</p> : (
          <div className={s.tableWrap}>
            <table className={`${s.table} ${s.cards}`}>
              <thead><tr><th>Persona</th><th>Rol</th><th>App autenticadora</th><th>Último ingreso</th><th>Estado</th><th /></tr></thead>
              <tbody>
                {people.map((p) => {
                  const self = p.email === me.email;
                  const manage = !self && canManage(me, p.role);
                  return (
                    <tr key={p.user_id}>
                      <td data-label="Persona"><b>{p.name}</b>{self && <span className={s.badgeMuted} style={{ marginLeft: 6 }}>tú</span>}<br /><small className={s.muted}>{p.email}</small></td>
                      <td data-label="Rol">
                        {manage ? (
                          <select value={p.role} aria-label={`Rol de ${p.name}`} onChange={(e) => update(p, { role: e.target.value as Role }, `¿Cambiar el rol de ${p.name} a ${ROLE_LABEL[e.target.value as Role]}? Se cerrarán sus sesiones.`)}>
                            {assignable(me).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                          </select>
                        ) : ROLE_LABEL[p.role]}
                      </td>
                      <td data-label="App autenticadora">{p.mfa ? <span className={s.badgeOk}>Vinculada</span> : p.pending_mfa ? <span className={s.badgeWarn}>Pendiente</span> : <span className={s.badgeBad}>Sin vincular</span>}</td>
                      <td data-label="Último ingreso">{when(p.last_login_at)}{p.sessions > 0 && <><br /><small className={s.muted}>{p.sessions} sesión(es) abierta(s)</small></>}</td>
                      <td data-label="Estado">{p.active ? <span className={s.badgeOk}>Activo</span> : <span className={s.badgeMuted}>Desactivado</span>}</td>
                      <td>
                        {manage && (
                          <div className={s.cardActions}>
                            <button className={s.tinyBtn} onClick={() => update(p, { resetMfa: true }, `¿Reiniciar la app autenticadora de ${p.name}? Deberá vincularla de nuevo al entrar.`)}>Reiniciar TOTP</button>
                            <button className={s.tinyBtn} onClick={() => update(p, { active: !p.active }, p.active ? `¿Desactivar a ${p.name}? No podrá entrar y se cerrarán sus sesiones.` : undefined)}>
                              {p.active ? "Desactivar" : "Activar"}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className={s.span7} title="Invitar a alguien" sub="Se crea la cuenta con una contraseña temporal. Al entrar por primera vez deberá vincular su app autenticadora.">
        <form className={s.formGrid} onSubmit={invite}>
          <label><span>Nombre</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required minLength={2} maxLength={80} /></label>
          <label><span>Correo</span><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value.trim() })} required /></label>
          <label><span>Rol</span>
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}>
              {assignable(me).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
          </label>
          <div style={{ alignSelf: "end" }}><button className={s.ghostBtn} disabled={busy}>{busy ? "Creando…" : "Crear acceso"}</button></div>
        </form>
        {created && (
          <div className={s.note} role="status">
            Cuenta creada para <b>{created.email}</b>. Contraseña temporal (se muestra <b>una sola vez</b>; compártela por un canal privado y pide que la cambie al entrar):
            <br /><code style={{ userSelect: "all", fontSize: 14 }}>{created.password}</code>
          </div>
        )}
      </Card>

      <PasswordCard className={s.span5} />
    </div>
  );
}

/** Cambiar la propia contraseña (pide la actual; cierra las otras sesiones) */
export function PasswordCard({ className = s.span12 }: { className?: string }) {
  const [f, setF] = useState({ current: "", next: "", repeat: "" });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (f.next !== f.repeat) { setMsg({ ok: false, text: "Las contraseñas nuevas no coinciden." }); return; }
    setBusy(true); setMsg(null);
    try {
      await adminFetch("/password", { method: "POST", body: { current: f.current, next: f.next } });
      setF({ current: "", next: "", repeat: "" });
      setMsg({ ok: true, text: "Contraseña cambiada. Se cerraron tus otras sesiones." });
    } catch (err) {
      setMsg({ ok: false, text: authMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className={className} title="Tu contraseña" sub="Mínimo 12 caracteres. Mejor una frase larga que una palabra con símbolos.">
      <form className={s.formGrid} onSubmit={submit}>
        <label className={s.full}><span>Contraseña actual</span><input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required /></label>
        <label><span>Nueva</span><input type="password" autoComplete="new-password" minLength={12} value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required /></label>
        <label><span>Repetir nueva</span><input type="password" autoComplete="new-password" minLength={12} value={f.repeat} onChange={(e) => setF({ ...f, repeat: e.target.value })} required /></label>
        <div><button className={s.ghostBtn} disabled={busy}>{busy ? "Guardando…" : "Cambiar contraseña"}</button></div>
      </form>
      {msg && <p className={msg.ok ? s.note : s.warnText} role="status">{msg.text}</p>}
    </Card>
  );
}
