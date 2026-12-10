/**
 * /oauth/consent — Autorizar un asistente de IA (Claude, ChatGPT…) a usar Stratos.
 *
 * Supabase Auth (servidor OAuth 2.1) manda aquí al usuario con ?authorization_id
 * cuando un asistente pide conectarse al conector MCP (edge function stratos-mcp).
 * Esta pantalla solo hace tres cosas: asegura que haya una sesión REAL, muestra
 * quién pide el acceso y registra la decisión. Los tokens los emite Supabase.
 *
 * Usa el cliente `supabase` compartido y el login normal de la app: NO crea otro
 * cliente ni toca la configuración de auth (ver CLAUDE.md → zona crítica).
 * Guía: docs/operacion/CONECTOR-IA.md
 */
import { useCallback, useEffect, useState } from "react";
import { ShieldCheck, ShieldAlert, Eye, NotebookPen, Lock } from "lucide-react";
import { supabase } from "../lib/supabase";
import { useAuth } from "../hooks/useAuth";
import { LP, font, fontDisp } from "../design-system/tokens";
import { classifyRedirect, readAuthorizationId } from "../lib/oauth-consent";
import LoginScreen from "./LoginScreen.jsx";

const page = {
  minHeight: "100vh", background: LP.bg, color: LP.txt, fontFamily: font,
  display: "flex", alignItems: "center", justifyContent: "center", padding: 24, boxSizing: "border-box",
};
const card = {
  width: "100%", maxWidth: 440, background: LP.surface, border: `1px solid ${LP.border}`,
  borderRadius: LP.r, boxShadow: LP.shadow2, padding: 32, boxSizing: "border-box",
};
const title = { fontFamily: fontDisp, fontSize: 20, fontWeight: 650, letterSpacing: "-0.02em", margin: "16px 0 8px" };
const body = { fontSize: 13.5, lineHeight: 1.6, color: LP.txt2, margin: 0 };
const row = { display: "flex", gap: 12, alignItems: "flex-start", fontSize: 13, lineHeight: 1.5, color: LP.txt2 };
const button = {
  flex: 1, minHeight: 44, borderRadius: LP.rs, fontFamily: font, fontSize: 14, fontWeight: 600,
  cursor: "pointer", border: `1px solid ${LP.borderH}`, background: LP.surface, color: LP.txt,
};
const primary = { ...button, background: LP.actionG, color: LP.actionInk, border: `1px solid ${LP.actionBorder}` };
const linkButton = { background: "none", border: "none", padding: 0, color: LP.accent, fontFamily: font, fontSize: 12.5, fontWeight: 600, cursor: "pointer" };

function Shell({ icon, heading, children }) {
  return (
    <main style={page}>
      <section style={card} aria-live="polite">
        {icon}
        <h1 style={title}>{heading}</h1>
        {children}
      </section>
    </main>
  );
}

const Badge = ({ ok }) => (
  <div style={{
    width: 44, height: 44, borderRadius: 12, display: "flex", alignItems: "center", justifyContent: "center",
    background: ok ? LP.accentS : LP.bgCool, border: `1px solid ${ok ? LP.accentB : LP.borderH}`, color: ok ? LP.accent : LP.rose,
  }}>
    {ok ? <ShieldCheck size={22} aria-hidden="true" /> : <ShieldAlert size={22} aria-hidden="true" />}
  </div>
);

function ConsentRequest({ authorizationId, user, logout }) {
  const [details, setDetails] = useState(null);
  const [problem, setProblem] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    supabase.auth.oauth.getAuthorizationDetails(authorizationId).then(({ data, error }) => {
      if (!alive) return;
      if (error || !data) { setProblem("expired"); return; }
      // Ya lo había autorizado antes: Supabase devuelve directamente a dónde volver.
      if (!("authorization_id" in data)) {
        if (classifyRedirect(data.redirect_url).kind === "blocked") { setProblem("blocked"); return; }
        window.location.replace(data.redirect_url);
        return;
      }
      setDetails(data);
    }).catch(() => { if (alive) setProblem("expired"); });
    return () => { alive = false; };
  }, [authorizationId]);

  const decide = useCallback(async approve => {
    if (busy) return;
    setBusy(true);
    try {
      const api = supabase.auth.oauth;
      const { data, error } = approve
        ? await api.approveAuthorization(authorizationId, { skipBrowserRedirect: true })
        : await api.denyAuthorization(authorizationId, { skipBrowserRedirect: true });
      if (error || !data?.redirect_url) { setProblem("expired"); setBusy(false); return; }
      window.location.assign(data.redirect_url);
    } catch {
      setProblem("expired");
      setBusy(false);
    }
  }, [authorizationId, busy]);

  if (problem === "blocked") {
    return (
      <Shell icon={<Badge />} heading="Aplicación no permitida">
        <p style={body}>Esta solicitud no viene de un asistente reconocido por Stratos AI, así que no se puede autorizar. No se compartió nada. Si esperabas conectar Claude o ChatGPT, inicia la conexión otra vez desde su aplicación.</p>
      </Shell>
    );
  }

  if (problem) {
    return (
      <Shell icon={<Badge />} heading="La solicitud caducó">
        <p style={body}>No se compartió nada. Vuelve a tu asistente e inicia la conexión de nuevo; el permiso se pide en el momento y dura pocos minutos.</p>
        <div style={{ marginTop: 16 }}><button type="button" style={linkButton} onClick={logout}>Entrar con otra cuenta</button></div>
      </Shell>
    );
  }

  if (!details) return <Shell icon={<Badge ok />} heading="Revisando la solicitud…"><p style={body}>Un momento.</p></Shell>;

  const origin = classifyRedirect(details.redirect_uri);
  const appName = origin.label || String(details.client?.name || "Una aplicación").slice(0, 60);

  if (origin.kind === "blocked") {
    return (
      <Shell icon={<Badge />} heading="Aplicación no permitida">
        <p style={body}>«{appName}» pide acceso a tu cuenta, pero no es un asistente reconocido por Stratos AI{origin.host ? ` (${origin.host})` : ""}. Por seguridad no se puede autorizar desde aquí.</p>
        <div style={{ display: "flex", gap: 12, marginTop: 24 }}>
          <button type="button" style={button} disabled={busy} onClick={() => decide(false)}>Rechazar y volver</button>
        </div>
      </Shell>
    );
  }

  return (
    <Shell icon={<Badge ok />} heading={`Conectar ${appName} con Stratos AI`}>
      <p style={body}>
        {origin.kind === "trusted"
          ? `${appName} quiere trabajar con tu cuenta de Stratos AI.`
          : `«${appName}», una aplicación instalada en este equipo, quiere trabajar con tu cuenta de Stratos AI.`}
      </p>

      <div style={{ display: "grid", gap: 12, margin: "24px 0", padding: 16, background: LP.bgSoft, border: `1px solid ${LP.border}`, borderRadius: LP.rs }}>
        <div style={row}><Eye size={16} color={LP.accent} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" /><span>Podrá consultar lo mismo que tú ves en Stratos: tus clientes, sus expedientes y conversaciones, el pipeline y el catálogo.</span></div>
        <div style={row}><NotebookPen size={16} color={LP.accent} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" /><span>Podrá guardar notas en un expediente cuando tú se lo pidas.</span></div>
        <div style={row}><Lock size={16} color={LP.accent} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" /><span>Actúa con tus permisos: no ve clientes de otros asesores ni de otras empresas que tú no puedas ver.</span></div>
      </div>

      <p style={{ ...body, fontSize: 12.5, color: LP.txt3 }}>
        Conectas la cuenta de <strong style={{ color: LP.txt2 }}>{user.name || user.email}</strong>.{" "}
        <button type="button" style={linkButton} onClick={logout}>Usar otra cuenta</button>
      </p>

      <div style={{ display: "flex", gap: 12, marginTop: 24 }}>
        <button type="button" style={button} disabled={busy} onClick={() => decide(false)}>Rechazar</button>
        <button type="button" style={{ ...primary, opacity: busy ? 0.7 : 1 }} disabled={busy} onClick={() => decide(true)}>{busy ? "Conectando…" : "Permitir"}</button>
      </div>
      <p style={{ ...body, fontSize: 12, color: LP.txt3, marginTop: 16 }}>
        Los datos que consulte se envían a {appName} para responderte. Puedes desconectarlo cuando quieras desde la configuración de conectores de tu asistente.
      </p>
    </Shell>
  );
}

export default function OAuthConsent() {
  const { user, bootHydrating, login, logout } = useAuth();
  const [authorizationId] = useState(() => readAuthorizationId(window.location.search));
  const realUser = Boolean(user && !user.isDemo && !user._offline);

  useEffect(() => { document.title = "Conectar asistente · Stratos AI"; }, []);

  if (!authorizationId) {
    return (
      <Shell icon={<Badge />} heading="Este enlace no es válido">
        <p style={body}>Para conectar tu asistente, empieza desde Claude o ChatGPT agregando el conector de Stratos AI. Ellos te traerán aquí.</p>
      </Shell>
    );
  }

  if (!user) {
    if (bootHydrating) return <Shell icon={<Badge ok />} heading="Abriendo tu sesión…"><p style={body}>Un momento.</p></Shell>;
    // Mismo login de siempre; al entrar, esta pantalla continúa con la autorización.
    return <LoginScreen onLogin={login} />;
  }

  if (!realUser) {
    return (
      <Shell icon={<Badge />} heading="Necesitas tu cuenta real">
        <p style={body}>La cuenta de demostración y el modo sin conexión no se pueden conectar a un asistente. Cierra esta sesión y entra con tu cuenta de Stratos AI.</p>
        <div style={{ marginTop: 24 }}><button type="button" style={primary} onClick={logout}>Cambiar de cuenta</button></div>
      </Shell>
    );
  }

  // key: cambiar de cuenta reinicia la solicitud en vez de arrastrar su estado.
  return <ConsentRequest key={user.id} authorizationId={authorizationId} user={user} logout={logout} />;
}
