"use client";

/**
 * Puerta del panel: nada del panel se muestra sin una sesión válida.
 * Flujo: correo + contraseña → código TOTP (o vincular la app la primera vez) → panel.
 * La sesión la valida el servidor en cada llamada; aquí solo se pregunta /me al entrar.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Logo } from "@/shared/ui/Brand";
import { Dashboard } from "./Dashboard";
import { AdminError, adminFetch, authMessage, SESSION_LOST, type Me } from "../lib/session";
import s from "./auth.module.css";

type Stage =
  | { k: "loading" }
  | { k: "login"; notice?: string }
  | { k: "totp" }
  | { k: "enroll"; qr: string; secret: string }
  | { k: "in"; me: Me };

export function AdminGate() {
  const [stage, setStage] = useState<Stage>({ k: "loading" });

  useEffect(() => {
    adminFetch<Me>("/me").then((me) => setStage({ k: "in", me }), () => setStage({ k: "login" }));
    const lost = () => setStage({ k: "login", notice: "Tu sesión se cerró (30 minutos sin actividad o la cerraron). Vuelve a ingresar." });
    window.addEventListener(SESSION_LOST, lost);
    return () => window.removeEventListener(SESSION_LOST, lost);
  }, []);

  const logout = useCallback(async () => {
    await adminFetch("/logout", { method: "POST", body: {} }).catch(() => {});
    setStage({ k: "login", notice: "Cerraste sesión." });
  }, []);

  if (stage.k === "loading") return <div className={s.screen} aria-busy="true" />;
  if (stage.k === "in") return <Dashboard me={stage.me} onLogout={logout} />;
  return <Login stage={stage} setStage={setStage} />;
}

function Login({ stage, setStage }: { stage: Exclude<Stage, { k: "loading" } | { k: "in" }>; setStage: (s: Stage) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (stage.k !== "login") codeRef.current?.focus(); }, [stage.k]);

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const r = await adminFetch<{ step: "totp" } | { step: "enroll"; qr: string; secret: string }>("/login", { method: "POST", body: { email, password } });
      setPassword(""); // no se queda en memoria más de lo necesario
      setCode("");
      setStage(r.step === "enroll" ? { k: "enroll", qr: r.qr, secret: r.secret } : { k: "totp" });
    } catch (err) {
      setError(authMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || code.length !== 6) return;
    setBusy(true); setError(null);
    try {
      const r = await adminFetch<{ me: Me }>("/totp", { method: "POST", body: { code } });
      setStage({ k: "in", me: r.me });
    } catch (err) {
      setError(authMessage(err));
      setCode("");
      if (err instanceof AdminError && err.code === "expired") setStage({ k: "login" });
    } finally {
      setBusy(false);
    }
  };

  const back = () => { setStage({ k: "login" }); setError(null); setCode(""); };

  return (
    <div className={s.screen}>
      <main className={s.box}>
        <div className={s.brand}><Logo size="sm" /><span>Panel</span></div>

        {stage.k === "login" && (
          <>
            <h1 className={s.title}>Ingresar</h1>
            {stage.notice && <p className={s.info} role="status">{stage.notice}</p>}
            <form className={s.form} onSubmit={submitPassword}>
              <label className={s.field}>
                <span>Correo</span>
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value.trim())} autoComplete="username" required autoFocus />
              </label>
              <label className={s.field}>
                <span>Contraseña</span>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
              </label>
              {error && <p className={s.error} role="alert">{error}</p>}
              <button className={s.btn} disabled={busy || !email || !password}>{busy ? "Verificando…" : "Continuar"}</button>
            </form>
          </>
        )}

        {stage.k === "totp" && (
          <>
            <h1 className={s.title}>Código</h1>
            <p className={s.sub}>Abre tu app autenticadora y escribe el código de 6 dígitos de &quot;One True&quot;.</p>
            <CodeForm code={code} setCode={setCode} busy={busy} error={error} onSubmit={submitCode} inputRef={codeRef} />
            <button type="button" className={s.link} onClick={back}>← Usar otra cuenta</button>
          </>
        )}

        {stage.k === "enroll" && (
          <>
            <h1 className={s.title}>Vincula tu app</h1>
            <ol className={s.steps}>
              <li>Instala Google Authenticator, Microsoft Authenticator o 1Password.</li>
              <li>Escanea este código con la app.</li>
              <li>Escribe el código de 6 dígitos que aparece.</li>
            </ol>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <div className={s.qr}><img src={stage.qr} alt="Código QR para vincular la app autenticadora" /></div>
            <div className={s.secret}>¿No puedes escanear? Ingresa esta clave en la app:<code>{stage.secret}</code></div>
            <CodeForm code={code} setCode={setCode} busy={busy} error={error} onSubmit={submitCode} inputRef={codeRef} />
            <p className={s.info}>Sin la app no se puede entrar al panel. Si cambias de celular, pide a un administrador que reinicie tu app autenticadora.</p>
          </>
        )}

        <p className={s.foot}>Acceso solo para el equipo de One True y Cynocta. Los intentos quedan registrados.</p>
      </main>
    </div>
  );
}

function CodeForm({ code, setCode, busy, error, onSubmit, inputRef }: {
  code: string; setCode: (v: string) => void; busy: boolean; error: string | null;
  onSubmit: (e: FormEvent) => void; inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  return (
    <form className={s.form} onSubmit={onSubmit}>
      <label className={s.field}>
        <span>Código de 6 dígitos</span>
        <input ref={inputRef} className={s.code} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required />
      </label>
      {error && <p className={s.error} role="alert">{error}</p>}
      <button className={s.btn} disabled={busy || code.length !== 6}>{busy ? "Verificando…" : "Entrar"}</button>
    </form>
  );
}
