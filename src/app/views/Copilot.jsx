import ProjectCopilot from "../features/Projects/ProjectCopilot";
/**
 * app/views/Copilot.jsx — v2 (15-jul)
 * ─────────────────────────────────────────────────────────────────────────────
 * Copilot — el asistente IA del CRM, mismo cerebro que el bot de Telegram
 * @Strato_sasistente_crm_bot, con UI rediseñada para igualar WhatsApp:
 * chat a pantalla completa, header compacto, área de mensajes expansiva,
 * composer minimalista abajo.
 *
 * Estrategia híbrida de respuesta (telegram.js):
 *   1. copilot_send (RPC stratos-prod) → rápido, determinista
 *   2. Webhook n8n (GPT-4o) → respuesta directa del body
 *   3. Polling getCopilotActivity → red de seguridad
 * ─────────────────────────────────────────────────────────────────────────────
 */
import { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { Send, ArrowUp, Sparkles, RefreshCw, Mic, Square, X, ChevronDown, ChevronUp, ChevronLeft, Bot, BookOpen, Play, Pause, Bell, Camera, Paperclip } from "lucide-react";
import CopilotReminderSettings from "../components/CopilotReminderSettings";
import { followupButtons } from "../../lib/copilot-reminders";
import { P, LP, font, fontDisp, chatType } from "../../design-system/tokens";
import { G } from "../SharedComponents";
import { demoCopilotReply } from "../../lib/copilot-demo";
import CopilotCapabilities from "../components/CopilotCapabilities";
import CopilotMark from "../components/CopilotMark";
import { useClient } from "../../hooks/useClient";
import { useAuth } from "../../hooks/useAuth";
import {
  getPairingStatus, requestPairingCode, unpairTelegram,
  getCopilotActivity, sendCopilotMessage,
} from "../../lib/telegram";
import { getPushStatus, enablePushNotifications } from "../../lib/push";
import { startNativeDictation, motivoDictadoNativo } from "../../lib/speech-native";
import { transcribirEnServidor } from "../../lib/transcribir";
import { supabase } from "../../lib/supabase";
import { isNativeApp } from "../../lib/native";
import { useIsMobile } from "../../hooks/useViewport";
import { useChatScroll } from "../../hooks/useChatScroll";
import { mergeCopilotHistory } from "../../lib/copilot-history";
import { announceLeadsChanged } from "../../lib/leads-catch-up";

const SUGGESTIONS = [
  { label: "Mis clientes", text: "mis clientes" },
  { label: "Agenda", text: "agenda" },
  { label: "KPIs", text: "kpis" },
  { label: "Pipeline", text: "pipeline" },
  { label: "Guía del asistente", text: "mandame la guia del asistente" },
];

// Lector de comprobantes (Claude lee la imagen y saca el monto). Vive en n8n
// porque ahí está la credencial de Anthropic; el CRM nunca la toca.
const OCR_COMPROBANTE_URL = "https://personal-n8n.suwsiw.easypanel.host/webhook/nsg-leer-comprobante";
const REC_MAX_SECS = 300;
const ACUSE_PUENTE = "Estoy atendiendo tu solicitud. Te confirmaré aquí el resultado.";
const fmtRecSecs = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/* Cuándo se dijo un mensaje. Hoy → solo la hora (lo de siempre). Ayer o antes →
   también el día, porque si no, dos avisos de días distintos a la misma hora se
   leen como el mismo mensaje repetido. */
const fmtCuando = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hora = d.toLocaleString("es-MX", { hour: "2-digit", minute: "2-digit" });
  const dia = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diasAtras = Math.round((dia(new Date()) - dia(d)) / 86400000);
  if (diasAtras <= 0) return hora;
  if (diasAtras === 1) return `ayer ${hora}`;
  if (diasAtras < 7) return `${d.toLocaleDateString("es-MX", { weekday: "long" })} ${hora}`;
  return `${d.toLocaleDateString("es-MX", { day: "numeric", month: "long" })}, ${hora}`;
};

export default function Copilot({ theme = "dark", T: Tprop, isLight: isLightProp, onBack, score, demoContext, projectContext, onBackToProjects, onPlanWeek, leadContext, onReturnToLead }) {
  const isLight = isLightProp != null ? isLightProp : theme === "light";
  const T = Tprop || (isLight ? LP : P);
  const { config: clientConfig } = useClient();
  const { user } = useAuth();
  // Solo el equipo de marketing (rol `marketing`: Yazz, Luis, Emmanuel) adjunta evidencia
  // desde el Copilot — son quienes completan tareas. Gate 100% contenido: si es asesor,
  // el control NI SE RENDERIZA y el Copilot se comporta idéntico a hoy.
  const isMarketing = user?.role === 'marketing';
  // Adjuntar una CAPTURA DE PAGO al Copilot y que quede registrada en la Caja con
  // su soporte (pedido de Ángel 27-jul: «el Copilot no tiene el símbolo para
  // adjuntar… que funcione como en Vega: mandás la imagen y te pregunta si es un
  // gasto o un ingreso»). Gateado por tenant: hoy solo NSG.
  const puedeCajaFoto = clientConfig?.features?.copilotGastoFoto === true;
  /* El botón de evidencia solo existía para marketing: un asesor de VENTAS no
     tenía cómo mandar la foto de una tarea, aunque su organización la exija
     (Ángel, 4-ago). Ahora lo ve todo el mundo — la lista de tareas a las que
     pegarla ya incluye las de ventas (mig 288). La condición va EN LÍNEA en el
     JSX a propósito: una variable declarada acá arriba queda fuera del alcance
     de ese bloque y rompe el Copilot entero con «Can't find variable». */
  const orgId = user?.organizationId;
  const botUsername = clientConfig?.tenant?.botUsername || "Strato_sasistente_crm_bot";
  // (manualPairing y getPairingStatus ya no se usan acá: el Copilot no espera
  //  el estado de Telegram para abrir — abre instantáneo, como WhatsApp.)
  const onUnpaired = () => {};

  // ⭐ REGLA (Ángel 2026-07-17): el Copilot NUNCA se gatea por Telegram. Apenas
  // se crea el usuario del asesor, la DB le asigna identidad sintética sola
  // (trigger `trg_assign_copilot_identity`), así que su Copilot ya funciona.
  // Conectar Telegram es OPCIONAL y vive en Perfil (para recibir los avisos ahí
  // y poder usar el asistente desde Telegram). Por eso ACÁ se renderiza SIEMPRE
  // el chat — jamás la vieja pantalla "Conecta tu Telegram para activar", que
  // parecía un muro. (`ConnectPrompt` queda en el archivo por si algún tenant
  // futuro con pairing manual lo necesita, pero no se muestra por defecto.)
  if (projectContext) return <ProjectCopilot key={`${user?.id}:${orgId}:${projectContext.id || "overview"}`}
    isLight={isLight} org={orgId} context={projectContext} onBack={onBackToProjects} onPlanWeek={onPlanWeek} />;
  return <Chat key={`${user?.id}:${orgId}:${leadContext?.id || ""}`} leadContext={leadContext} onReturnToLead={onReturnToLead} actorId={user?.id} T={T} isLight={isLight} botUsername={botUsername} onUnpaired={onUnpaired} onBack={onBack} score={score} isMarketing={isMarketing} puedeCajaFoto={puedeCajaFoto} orgId={orgId} isDemo={!!user?.isDemo} demoContext={demoContext} />;
}

/* ─────────────────────────────────────────────────────────────────────────── */
/* Chat — layout WhatsApp: header fino, mensajes expansivos, composer compacto */
/* ─────────────────────────────────────────────────────────────────────────── */
function Chat({ actorId, T, isLight, botUsername, onUnpaired, onBack, score, isMarketing, puedeCajaFoto, orgId, isDemo, demoContext, leadContext, onReturnToLead }) {
  const { config: clientConfig } = useClient();
  const guidance = clientConfig?.copilot;
  const suggestions = guidance?.suggestions || SUGGESTIONS;
  // La flecha "‹ volver" solo tiene sentido donde el header/bottom-nav se ocultan
  // (modo inmersivo en celular) o en la app nativa. En DESKTOP WEB el sidebar
  // siempre está a la vista → la flecha sobra (pedido de Ángel 24-jul). En iPhone/
  // Safari (PWA "Agregar a inicio") isMobile la conserva para no dejar sin salida.
  const isMobile = useIsMobile();
  const showBackBtn = onBack && (isNativeApp() || isMobile);
  const [messages, setMessages] = useState([]);
  const [loading, setLoading] = useState(true);
  // "No se pudo traer la conversación" — ver el TIEMPO LÍMITE en `reload`.
  // Se declara ACÁ arriba, junto a los demás estados, y NO más abajo cerca de su
  // uso: en este mismo archivo ya nos costó una caída en producción declarar algo
  // después de quien lo necesitaba (lección «un useEffect declarado ANTES de sus
  // deps tumbó el Copilot en producción»).
  const [errorCarga, setErrorCarga] = useState(false);
  const [sending, setSending] = useState(false);
  const [input, setInput] = useState(() => leadContext ? `Para ${leadContext.name}${leadContext.stage ? ` (${leadContext.stage})` : ""}: ` : "");
  const [errBanner, setErrBanner] = useState(null);
  // El cartelito verde de arriba miraba errBanner, que es el cajon de TODOS los
  // errores: sin permiso de microfono, falto el monto, no subio la captura. Con
  // cualquiera de esos el Copilot se declaraba "Sin conexion con el asistente"
  // estando perfectamente conectado — que es lo que reporto Angel el 25-ago-2026
  // junto con el fallo del dictado: el mismo aviso del microfono apagaba el
  // indicador. Un indicador que miente sobre algo que el usuario PUEDE
  // comprobar hace dudar de todo lo demas que dice la pantalla.
  //
  // Este estado se enciende SOLO cuando el asistente esta realmente inalcanzable.
  const [asistenteCaido, setAsistenteCaido] = useState(false);
  const [capabilitiesOpen, setCapabilitiesOpen] = useState(false);
  const [reminderSettingsOpen, setReminderSettingsOpen] = useState(false);
  useEffect(() => {
    if (!capabilitiesOpen) return;
    const close = e => { if (e.key === "Escape") setCapabilitiesOpen(false); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [capabilitiesOpen]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [attaching, setAttaching] = useState(false);  // subiendo evidencia (solo marketing)
  const [commenting, setCommenting] = useState(null);  // {taskId, fromName} — líder comentando una evidencia
  const [pendingEvidence, setPendingEvidence] = useState(null);
  /* La foto subida + los botones para elegir a cuál tarea va son mensajes LOCALES:
     el servidor todavía no los conoce. El refresco automático traía la conversación
     del servidor y se los llevaba en 1-2 segundos, sin darte tiempo a elegir
     (Ángel, 4-ago). Este ref congela el refresco mientras hay una elección abierta. */
  const eligiendoTareaRef = useRef(false);
  // Captura de un pago mandada al Copilot, esperando que digan qué es y de cuánto.
  const [cajaForm, setCajaForm] = useState(null);   // {path, tipo:'ingreso'|'egreso', amount, category, description}
  const cajaPathRef = useRef(null);                 // la última captura subida (sobrevive al re-render)
  const cajaLeidoRef = useRef(null);                // lo que el OCR pudo leer del comprobante
  const evInputRef = useRef(null);
  const scrollRef = useRef(null);
  const inputRef = useRef(null);
  const mountedRef = useRef(true);
  const sendingRef = useRef(false);  // espejo de `sending` para el reload en foco (evita pisar el envío en curso)

  const [recording, setRecording] = useState(false);
  const [recordSecs, setRecordSecs] = useState(0);
  const [voiceTranscript, setVoiceTranscript] = useState("");
  const [pendingVoiceBlob, setPendingVoiceBlob] = useState(null);
  // El dictado (SpeechRecognition) falló o no existe en este navegador — Brave lo
  // bloquea por privacidad y el WebView del APK no lo trae. Sin esto, la voz se
  // grababa pero JAMÁS había texto que enviar.
  const [speechDown, setSpeechDown] = useState(false);
  const [pendingVoiceUrl, setPendingVoiceUrl] = useState(null);
  const recorderRef = useRef(null);
  const recognitionRef = useRef(null);
  const recordTimerRef = useRef(null);
  // Enter mientras grabás = cortar y ENVIAR en un solo gesto (pedido de Ángel
  // 30-jul). El flag marca que el cierre vino de Enter, para auto-enviar cuando
  // el audio quede listo; el espejo del transcript deja leer lo último dictado
  // desde un timeout sin closures viejas.
  const autoSendVoiceRef = useRef(false);
  const voiceTranscriptRef = useRef("");
  // Un puntero SIEMPRE fresco a send(). finishRecording es un useCallback con
  // dependencias vacias, asi que congela lo que captura; send() en cambio se
  // vuelve a crear en cada render y lee el estado actual (la organizacion, la
  // conversacion, el modo). Llamar a la version congelada enviaria el mensaje
  // con el estado del PRIMER render — un fallo silencioso y dificil de ver.
  const sendRef = useRef(null);
  // true cuando ESTE aparato no sabe convertir voz en texto por su cuenta y hay
  // que mandarle el audio al servidor. Se decide al arrancar la grabacion y lo
  // lee sendVoiceNote al soltar.
  const transcribirAfueraRef = useRef(false);
  // El blob tambien en un ref: sendVoiceNote se llama desde un temporizador y
  // desde el teclado, donde el estado que capturo el render puede estar viejo.
  const pendingVoiceBlobRef = useRef(null);
  // Mandar el audio y esperar la respuesta tarda unos segundos. Sin avisar,
  // parece que el boton no hizo nada y la persona lo toca otra vez.
  const [transcribiendo, setTranscribiendo] = useState(false);

  /* ── El refresco NO puede pisar lo que acabás de escribir ──────────────────
     BUG que reportó Ángel (29-jul): «a veces se desaparecen los mensajes que
     uno envía».

     Causa: tu mensaje vive SOLO en pantalla (id `tmp-…`) hasta que el backend
     lo persiste, y `reload()` reemplazaba la lista entera con lo que devuelve
     el servidor. Si en ese hueco entraba un `focus` o un `visibilitychange`,
     tu mensaje y la respuesta desaparecían. En el celular pasa todo el tiempo:
     el teclado al abrirse y cerrarse dispara esos eventos.

     Tres arreglos, y ninguno es "esperar más":
       1. El refresco MEZCLA en vez de reemplazar: lo que está en pantalla y el
          servidor todavía no tiene, se conserva.
       2. Ventana de silencio tras enviar: el log del backend es asíncrono y
          llega tarde; durante ese rato no se refresca.
       3. El refresco por foco va con freno (máx. 1 cada 20s). Antes cada
          cambio de pestaña hacía una consulta de 50 mensajes y re-renderizaba
          todo el chat — eso es parte de la lentitud que se siente. */
  const lastSendRef = useRef(0);
  const lastReloadRef = useRef(0);
  const { followingRef, showLatest, onScroll, followLatest } = useChatScroll(scrollRef, { messages, sending, recording, pendingVoiceBlob });

  // ── TIEMPO LÍMITE (17-ago-2026) — por qué existe ──────────────────────────
  // Ángel reportó el chat clavado en "Cargando conversación…" desde el celular.
  // La causa no era lentitud: era que acá NO HABÍA NINGÚN LÍMITE. Se pedía el
  // historial y recién al volver la respuesta se apagaba el cartel. Si el pedido
  // salía y no volvía nunca —lo normal en el celular cuando la red se corta al
  // volver de segundo plano, o si `auth.getSession()` se traba refrescando el
  // token— la promesa quedaba esperando para siempre y el cartel también: sin
  // aviso, sin reintento, sin salida más que cerrar la app.
  // Ahora, pasados 12 segundos damos por perdido el intento y la pantalla dice
  // qué ocurrió, con un botón para reintentar. 12 s es el mismo margen que ya usa
  // la hidratación de sesión (`HYDRATION_TIMEOUT_MS` en AuthContext): sobra para
  // una red de celular lenta, y es mucho menos que "para siempre".
  // Reversible: se borra el Promise.race y vuelve el comportamiento anterior.
  const ESPERA_MAX_MS = 12000;

  const reload = useCallback(async (opts = {}) => {
    if (isDemo) {
      setLoading(false);
      setMessages(prev => prev.length ? prev : [{id:"ai-demo-welcome",role:"ai",content:"Demostración del Copilot. Explora la guía y ejemplos; no se consultan ni modifican datos reales.",occurred_at:new Date().toISOString()}]);
      return;
    }
    let venció = false;
    const reloj = new Promise((resolve) => {
      setTimeout(() => { venció = true; resolve(null); }, ESPERA_MAX_MS);
    });
    // getCopilotActivity ya atrapa sus errores y devuelve {messages, error}; el
    // try/catch es el cinturón por si alguna vez deja de hacerlo.
    let r = null;
    try {
      r = await Promise.race([getCopilotActivity(50, { id: actorId, organizationId: orgId }), reloj]);
    } catch (_) { r = null; }
    if (!mountedRef.current) return;
    if (venció || !r || r.error) {
      // El aviso se muestra SOLO si no hay nada en pantalla: un refresco que
      // falla no debe tapar la conversación que el usuario ya está leyendo.
      setErrorCarga(true);
      setLoading(false);
      return;
    }
    setErrorCarga(false);
    lastReloadRef.current = Date.now();
    // El acuse del puente («Estoy atendiendo tu solicitud…») no dice nada: la
    // respuesta real llega en su propio mensaje. Fuera de la conversación.
    const delServidor = [...(r.messages || [])].reverse().filter(m => (m.content || "").trim() !== ACUSE_PUENTE);
    setMessages(prev => mergeCopilotHistory(prev, delServidor, { merge: opts.merge, preserveEarlier: !followingRef.current }));
    setLoading(false);
  }, [isDemo, followingRef, actorId, orgId]);

  useEffect(() => {
    mountedRef.current = true;
    reload();
    if (isDemo) return () => { mountedRef.current = false; };
    // Sincronización entre dispositivos: si hablaste con el Copilot en el celular
    // y ahora mirás la PC (o volvés a la pestaña), refrescamos para traer lo último.
    // Función NOMBRADA + removeEventListener en cleanup (regla de performance).
    const onFocusReload = () => {
      if (document.hidden || sendingRef.current || eligiendoTareaRef.current) return;
      const ahora = Date.now();
      if (ahora - lastSendRef.current < 15000) return;    // recién enviaste: no pises nada
      if (ahora - lastReloadRef.current < 20000) return;  // freno: no en cada foco
      reload({ merge: true });
    };
    document.addEventListener('visibilitychange', onFocusReload);
    window.addEventListener('focus', onFocusReload);

    /* El hilo SOLO se refrescaba al cambiar de pestaña y volver. Un recordatorio
       que entraba mientras mirabas el chat no aparecía: el 3-ago Ángel pidió uno
       «en 2 minutos», el sistema lo entregó puntual (6 segundos de retraso, está
       en la base) y él no lo vio nunca, porque la pantalla no fue a buscarlo.
       Ahora el chat escucha los mensajes nuevos como ya lo hace la campanita
       (mismo patrón que useCopilotInbox), con un respaldo por si el realtime se
       cae. Se pausa cuando la pestaña está oculta y cuando acabas de escribir,
       para no pisar lo que estás mandando. */
    /* Un mensaje que llega justo después de enviar NO se descarta: se espera a que
       termine la ventana de silencio y entonces se va a buscar. Antes se ignoraba, y
       una respuesta que el servidor dejaba lista en menos de 4 segundos no aparecía
       hasta el refresco de respaldo (20 segundos después). Entre más rápido contesta
       el asistente, más se notaba. */
    let debounceRealtime = null;
    const onMensajeNuevo = () => {
      if (document.hidden || eligiendoTareaRef.current) return;
      if (debounceRealtime) clearTimeout(debounceRealtime);
      const intentar = () => {
        if (!mountedRef.current || document.hidden || eligiendoTareaRef.current) return;
        const falta = 4000 - (Date.now() - lastSendRef.current);
        if (sendingRef.current || falta > 0) {
          debounceRealtime = setTimeout(intentar, Math.max(600, falta));
          return;
        }
        reload({ merge: true });
      };
      debounceRealtime = setTimeout(intentar, 700);
    };
    const canal = supabase
      .channel(`copilot-hilo-${Date.now()}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'tg_bot_activity' }, onMensajeNuevo)
      .subscribe();
    const respaldo = setInterval(() => {
      if (document.hidden || sendingRef.current || eligiendoTareaRef.current) return;
      if (Date.now() - lastSendRef.current < 15000) return;
      reload({ merge: true });
    }, 20000);

    return () => {
      mountedRef.current = false;
      if (debounceRealtime) clearTimeout(debounceRealtime);
      supabase.removeChannel(canal);
      clearInterval(respaldo);
      document.removeEventListener('visibilitychange', onFocusReload);
      window.removeEventListener('focus', onFocusReload);
      if (recordTimerRef.current) clearInterval(recordTimerRef.current);
      try { recorderRef.current?.cancel(); } catch { /* noop */ }
      try { recognitionRef.current?.stop(); } catch { /* noop */ }
    };
  }, [reload, isDemo]);

  useEffect(() => { sendingRef.current = sending; }, [sending]);
  const [composerFocused, setComposerFocused] = useState(false);
  // The box grows with what is written or dictated, up to its maximum height.
  useEffect(() => {
    const el = inputRef.current;
    if (!el || el.tagName !== "TEXTAREA") return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [input]);
  useEffect(() => { eligiendoTareaRef.current = !!pendingEvidence; }, [pendingEvidence]);

  useEffect(() => {
    if (!pendingVoiceBlob) { setPendingVoiceUrl(null); return; }
    const url = URL.createObjectURL(pendingVoiceBlob);
    setPendingVoiceUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pendingVoiceBlob]);

  useEffect(() => { voiceTranscriptRef.current = voiceTranscript; }, [voiceTranscript]);
  useEffect(() => { pendingVoiceBlobRef.current = pendingVoiceBlob; }, [pendingVoiceBlob]);

  const send = async (rawText, options = {}) => {
    const text = (rawText ?? "").trim();
    if (!text && !options.callback_data) return;
    if (sending) return;
    followLatest();
    if (isDemo) {
      setInput("");
      const at = new Date().toISOString();
      setMessages(prev => [...prev,{id:`tmp-demo-${Date.now()}`,role:"user",content:text,occurred_at:at},{id:`ai-demo-${Date.now()}`,role:"ai",content:demoCopilotReply(text, demoContext),occurred_at:at}]);
      return;
    }
    const cb = options.callback_data || "";

    // ── La persona dice qué es la captura de pago que acaba de mandar ──
    // No va al cerebro: es una decisión de UI, se resuelve acá y abre el formulario.
    if (cb.startsWith("cajapick:")) {
      const cual = cb.slice("cajapick:".length);
      if (cual === "__cancel__") {
        cajaPathRef.current = null;
        setCajaForm(null);
        setMessages((prev) => [...prev, {
          id: `ai-${Date.now()}`, role: "ai",
          content: "Listo, la dejo guardada. Si después quieres registrarla, mándamela de nuevo.",
          occurred_at: new Date().toISOString(),
        }]);
        return;
      }
      // La imagen es la EVIDENCIA de una tarea → se pregunta a cuál, igual que
      // en marketing. Nunca se pega a ciegas a "la última tarea hecha": ese bug
      // ya lo tuvimos y la foto caía en la tarea equivocada.
      if (cual === "__evidencia__") {
        const path = cajaPathRef.current;
        setCajaForm(null);
        const { data: cands } = await supabase.rpc("mkt_evidence_candidates");
        const list = Array.isArray(cands) ? cands : [];
        if (!list.length) {
          setMessages((prev) => [...prev, {
            id: `ai-${Date.now()}`, role: "ai",
            content: "La imagen quedó guardada, pero no encontré tareas tuyas recientes para vincularla. Dime primero «ya terminé [la tarea]» y mándamela de nuevo.",
            occurred_at: new Date().toISOString(),
          }]);
          return;
        }
        setPendingEvidence({ path, tipo: "foto" });
        const buttons = list.slice(0, 6).map((c) => ({
          label: c.tiene_evidencia ? `${c.titulo} · reemplazar` : c.titulo,
          action: `mktevidpick:${c.task_id}`,
        }));
        buttons.push({ label: "Ninguna / cancelar", action: "mktevidpick:__cancel__" });
        setMessages((prev) => [...prev, {
          id: `evpick-${Date.now()}`, role: "ai",
          content: "¿A cuál de tus tareas pertenece?", buttons,
          occurred_at: new Date().toISOString(),
        }]);
        return;
      }
      const leido = cajaLeidoRef.current;
      setCajaForm({
        path: cajaPathRef.current,
        tipo: cual === "ingreso" ? "ingreso" : "egreso",
        amount: leido?.monto || "",
        category: cual === "ingreso" ? "Nómina" : "Servicios",
        description: leido?.concepto || "",
      });
      cajaLeidoRef.current = null;
      return;
    }

    // ── Feedback del líder sobre una evidencia (determinista, NO pasa por el cerebro n8n) ──
    // El líder APRUEBA una evidencia → avisa al responsable.
    if (cb.startsWith("mktapprove:")) {
      const taskId = cb.slice("mktapprove:".length);
      setErrBanner(null); setSending(true);
      const { data, error } = await supabase.rpc("mkt_approve_evidence", { p_task_id: taskId });
      setSending(false);
      const reply = (!error && typeof data === "string" && data.trim()) ? data : "Evidencia aprobada.";
      setMessages((prev) => [...prev, { id: `ai-${Date.now()}`, role: "ai", content: reply, occurred_at: new Date().toISOString() }]);
      return;
    }
    // El líder toca "Comentar" → queda en escucha; su próximo mensaje será el comentario.
    // OJO: el callback es "mktcomment:<uuid>:<nombre>" (3 partes). El task_id es SOLO el UUID
    // (parts[1]); el UUID no lleva ":", así que split es seguro. (Bug: antes tomaba "<uuid>:<nombre>"
    // como task_id → Postgres no podía castear a uuid → "No se pudo enviar el comentario".)
    if (cb.startsWith("mktcomment:")) {
      const parts = cb.split(":");
      const taskId = parts[1] || "";
      const fromName = parts.slice(2).join(":") || "";
      setCommenting({ taskId, fromName });
      setErrBanner(null);
      setMessages((prev) => [...prev, { id: `sys-${Date.now()}`, role: "ai", content: `Escribe tu comentario${fromName ? ` para ${fromName}` : ""} y se lo hago llegar. (Toca la X para cancelar.)`, occurred_at: new Date().toISOString() }]);
      setTimeout(() => inputRef.current?.focus(), 50);
      return;
    }
    // El usuario ELIGE a cuál tarea pertenece la foto que envió (evita adjuntarla a la tarea equivocada).
    if (cb.startsWith("mktevidpick:")) {
      const taskId = cb.slice("mktevidpick:".length);
      const pend = pendingEvidence;
      if (taskId === "__cancel__") {
        setPendingEvidence(null);
        setMessages((prev) => [...prev, { id: `ai-${Date.now()}`, role: "ai", content: "Listo, no la vinculé. Cuando quieras, envíala de nuevo y elige la tarea.", occurred_at: new Date().toISOString() }]);
        return;
      }
      if (!pend?.path) {
        setMessages((prev) => [...prev, { id: `ai-${Date.now()}`, role: "ai", content: "Se perdió la foto pendiente. Vuelve a enviarla, por favor.", occurred_at: new Date().toISOString() }]);
        return;
      }
      setPendingEvidence(null); setSending(true);
      const { data, error } = await supabase.rpc("mkt_attach_evidence_to", { p_task_id: taskId, p_path: pend.path, p_tipo: pend.tipo });
      setSending(false);
      const reply = (!error && typeof data === "string" && data.trim())
        ? data
        : (error ? "No se pudo vincular la evidencia. Intenta de nuevo." : "Evidencia vinculada.");
      setMessages((prev) => [...prev, { id: `ai-${Date.now()}`, role: "ai", content: reply, occurred_at: new Date().toISOString() }]);
      // Persistir la foto del que la envía (con su tarea) para que se siga viendo al recargar.
      try {
        await supabase.rpc("copilot_log_msg_media", { p_role: "user", p_content: pend.tipo === "video" ? "🎬 Evidencia enviada (video)." : "📸 Evidencia enviada (foto).", p_media_path: pend.path, p_media_type: pend.tipo });
        await supabase.rpc("copilot_log_msg", { p_role: "ai", p_content: reply });
      } catch { /* logging best-effort */ }
      return;
    }

    setErrBanner(null);
    setInput("");
    setVoiceTranscript("");
    setPendingVoiceBlob(null);

    const tmpId = `tmp-${Date.now()}`;
    lastSendRef.current = Date.now();
    setMessages((prev) => [...prev, { id: tmpId, role: "user", content: text || "Acción seleccionada", occurred_at: new Date().toISOString(), pending: true }]);
    setSending(true);

    // ── Si estamos comentando una evidencia, el texto va como COMENTARIO al responsable ──
    if (commenting?.taskId && text) {
      const taskId = commenting.taskId;
      setCommenting(null);
      const { data, error } = await supabase.rpc("mkt_comment_evidence", { p_task_id: taskId, p_comment: text });
      setSending(false);
      const reply = (!error && typeof data === "string" && data.trim())
        ? data
        : (error ? "No se pudo enviar el comentario. Intenta de nuevo." : "Comentario enviado.");
      setMessages((prev) => {
        const updated = prev.map(m => m.id === tmpId ? { ...m, pending: false } : m);
        return [...updated, { id: `ai-${Date.now()}`, role: "ai", content: reply, occurred_at: new Date().toISOString() }];
      });
      inputRef.current?.focus();
      return;
    }

    const r = await sendCopilotMessage(text, { ...options, actorId, organizationId: orgId });
    if (!mountedRef.current) return;
    setSending(false);

    // Sin identidad de chat no hay a dónde mandar el mensaje. Antes esto llamaba
    // a un no-op: el usuario escribía y NO PASABA NADA, ni una palabra en pantalla.
    if (r.error === "not_paired") {
      onUnpaired();
      setMessages((prev) => prev.map(m => m.id === tmpId ? { ...m, pending: false } : m));
      setErrBanner("Tu cuenta todavía no tiene el asistente activado. Pídele al administrador que lo habilite.");
      setAsistenteCaido(true);
      return;
    }
    if (r.error) {
      // «no_llego» = el POST murió en la red y el motor nunca recibió el mensaje:
      // reenviar es seguro (nada se guardó). Decirlo es mejor que el silencio.
      // «sesion_expirada» = no hay a quién atribuirle el mensaje. Reenviar no
      // sirve hasta volver a entrar, así que se dice eso y no "intenta de nuevo",
      // que solo lo haría chocar contra la misma pared.
      setMessages((prev) => prev.map(m => m.id === tmpId ? { ...m, pending: false } : m));
      setErrBanner(
        r.error === "no_llego"
          ? "No pude confirmar la entrega. Conservé tu mensaje; revisa la conversación antes de volver a enviarlo."
        : r.error === "sesion_expirada"
          ? "Necesitas volver a iniciar sesión para seguir con el asistente. Tu mensaje sigue visible en esta conversación."
        : r.error === "reminder_response_unconfirmed"
          ? "No pudimos confirmar tu respuesta al recordatorio. Recarga la conversación para comprobar su estado."
        : r.error === "profile_unavailable"
          ? "No pudimos consultar tu cuenta porque el servicio no respondió. Tu mensaje no se envió al asistente. Intenta de nuevo."
          : "No se pudo enviar. Intenta de nuevo.");
      // Solo "no_llego" es de verdad un problema de conexión. Una sesión vencida
      // o un rechazo del motor no significan que el asistente esté caído.
      setAsistenteCaido(r.error === "no_llego" || r.error === "profile_unavailable");
      return;
    }

    // Lo que el asistente diga que guardó tiene que verse ya en el pipeline,
    // aunque el aviso en vivo se haya perdido en una reconexión del teléfono.
    announceLeadsChanged();

    // Si el backend devolvió una respuesta directa, inyectarla al chat sin leer la DB
    // (la DB de stratos-prod puede tener viejos "No conozco esa acción" que taparían la respuesta real)
    if (r.reply) {
      setAsistenteCaido(false);   // contestó: está en línea, se diga lo que se diga abajo
      const aiMsg = {
        id: `ai-${Date.now()}`,
        role: "ai",
        content: r.reply,
        buttons: r.buttons || [],
        occurred_at: new Date().toISOString(),
      };
      setMessages((prev) => {
        // Marcar el mensaje del usuario como confirmado (quitar pending)
        const updated = prev.map(m => m.id === tmpId ? { ...m, pending: false } : m);
        return [...updated, aiMsg];
      });
    } else if (r.slow) {
      // El motor no devolvió texto: puede que siga trabajando y DEJE la respuesta
      // en el historial, o que se haya quedado sin contestar. Recargamos con
      // merge hasta traerla.
      //
      // ⚠️ Y si a los 35 segundos no llegó nada, HAY QUE DECIRLO. Antes acá no se
      // mostraba absolutamente nada: el usuario escribía, veía los puntitos
      // desaparecer y se quedaba mirando la pantalla sin saber si su mensaje
      // había servido de algo (captura de Ángel en Mueblaria, 12-ago: escribió
      // dos veces y hasta un «?» sin recibir una palabra). El silencio es la peor
      // respuesta posible: parece que el sistema está roto aunque haya hecho el
      // trabajo. Preferimos decir la verdad antes que callar.
      setMessages((prev) => prev.map(m => m.id === tmpId ? { ...m, pending: false } : m));
      const envioAt = lastSendRef.current;
      const avisoId = `ai-sin-respuesta-${envioAt}`;
      [4000, 10000, 20000, 35000].forEach(ms => {
        setTimeout(() => { if (mountedRef.current) { reload({ merge: true }); announceLeadsChanged(); } }, ms);
      });
      setTimeout(() => {
        if (!mountedRef.current) return;
        setMessages((prev) => {
          // ¿Llegó alguna respuesta del asistente después de este envío?
          const yaContesto = prev.some(m =>
            m.role === "ai" && new Date(m.occurred_at || 0).getTime() >= envioAt);
          // (el id fijo evita que se duplique si esto corre dos veces)
          if (yaContesto || prev.some(m => m.id === avisoId)) return prev;
          return [...prev, {
            id: avisoId,
            role: "ai",
            content: "Recibí tu mensaje pero no alcancé a contestarte a tiempo. Si era una tarea o un recordatorio, revísalo en tu agenda por las dudas; y si no aparece, vuelve a escribírmelo.",
            occurred_at: new Date().toISOString(),
          }];
        });
      }, 38000);
    }
    inputRef.current?.focus();
  };

  sendRef.current = send;   // se actualiza en cada render (ver sendRef arriba)

  /* ── Captura de un PAGO desde el Copilot → queda registrada en la Caja ──
     Pedido de Ángel (27-jul): «con una captura de pantalla que enviamos de lo que
     Iván me manda, que se la mande al Copilot y se registre el pago y quede el
     soporte en Caja». Funciona como en Vega: mandás la imagen y te pregunta si es
     un gasto o un ingreso.

     A propósito NO se intenta leer el monto de la imagen: preferimos preguntarlo a
     inventarlo. La captura queda SIEMPRE como soporte, aunque después se corrija
     el monto. */
  const handlePickCaja = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (e.target) e.target.value = "";
    if (!file) return;
    if (!orgId) { setErrBanner("No pude identificar tu organización. Actualiza la página."); return; }
    if (attaching || sending) return;
    setErrBanner(null);
    setAttaching(true);

    const previewUrl = URL.createObjectURL(file);
    setMessages((prev) => [...prev, {
      id: `cju-${Date.now()}`, role: "user", content: "Captura del pago",
      imageUrl: previewUrl, occurred_at: new Date().toISOString(),
    }]);

    try {
      const ext = (String(file.name || "").split(".").pop() || "jpg").toLowerCase().slice(0, 5);
      const path = `caja/${orgId}/copilot-${Date.now()}.${ext}`;
      const { error: upErr } = await supabase.storage.from("evidencia").upload(path, file);
      if (upErr) throw upErr;
      cajaPathRef.current = path;

      // OCR: se le pide a Claude que LEA el comprobante para no hacerle escribir
      // el monto a mano (pedido de Ángel). Es best-effort a propósito: si el
      // lector no contesta o no está seguro, el formulario sale vacío y la
      // persona lo escribe. Nunca se rellena una cifra "aproximada".
      try {
        const { data: firmada } = await supabase.storage.from("evidencia").createSignedUrl(path, 600);
        if (firmada?.signedUrl) {
          const r = await fetch(OCR_COMPROBANTE_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: firmada.signedUrl }),
            signal: AbortSignal.timeout(25000),
          });
          const leido = await r.json();
          // Solo se usa si el lector quedó CONFORME con lo que vio.
          if (leido?.monto && leido.confianza !== "baja") {
            cajaLeidoRef.current = {
              monto: String(leido.monto),
              // Acá casi todo es en dólares (Ángel, 27-jul): si no se ve la
              // moneda, se asume USD en vez de dejarlo en blanco.
              moneda: leido.moneda || "USD",
              concepto: leido.concepto || "",
            };
          }
        }
      } catch { /* sin OCR se sigue a mano; no es un error para el usuario */ }

      const leido = cajaLeidoRef.current;
      setMessages((prev) => [...prev, {
        id: `cjq-${Date.now()}`, role: "ai",
        content: leido
          ? `Leí el comprobante: $${leido.monto}${leido.concepto ? ` · ${leido.concepto}` : ""}. ¿Qué registro?`
          : "Guardé la imagen. ¿Qué hago con ella?",
        buttons: [
          { label: "Entró plata (ingreso)",    action: "cajapick:ingreso" },
          { label: "Salió plata (gasto)",      action: "cajapick:egreso" },
          // Iván en la llamada del 24-jul: el seguimiento tiene que ir
          // «pidiendo evidencia». Reusa el mismo motor que ya usa marketing
          // (mkt_evidence_candidates / mkt_attach_evidence, ambos org-scoped).
          { label: "Es evidencia de una tarea", action: "cajapick:__evidencia__" },
          { label: "Solo guardala",             action: "cajapick:__cancel__" },
        ],
        occurred_at: new Date().toISOString(),
      }]);
    } catch (err) {
      setErrBanner("No pude subir la captura. Prueba con otra imagen.");
    } finally {
      setAttaching(false);
    }
  };

  // Registra el movimiento con la captura pegada como soporte.
  const guardarCaja = async () => {
    if (!cajaForm || !orgId) return;
    const monto = Number(String(cajaForm.amount).replace(",", "."));
    if (!monto || monto <= 0) { setErrBanner("Pon el monto para poder registrarlo."); return; }
    setSending(true);
    try {
      const { error } = await supabase.from("team_expenses").insert({
        organization_id: orgId,
        tipo: cajaForm.tipo,
        amount: monto,
        currency: "USD",
        category: cajaForm.category || null,
        description: cajaForm.description?.trim() || (cajaForm.tipo === "ingreso" ? "Ingreso registrado desde el Copilot" : "Gasto registrado desde el Copilot"),
        spent_at: new Date().toISOString().slice(0, 10),
        source: "web",
        evidence_path: cajaForm.path || null,
      });
      if (error) throw error;
      setMessages((prev) => [...prev, {
        id: `cjok-${Date.now()}`, role: "ai",
        content: `Listo. Quedó registrado en la Caja: ${cajaForm.tipo === "ingreso" ? "entraron" : "salieron"} $${monto.toFixed(2)} USD` +
                 `${cajaForm.category ? ` · ${cajaForm.category}` : ""}, con la captura como soporte.`,
        occurred_at: new Date().toISOString(),
      }]);
      setCajaForm(null);
      cajaPathRef.current = null;
    } catch (err) {
      setErrBanner("No pude registrarlo en la Caja. Prueba de nuevo.");
    } finally {
      setSending(false);
    }
  };

  /* ── Evidencia foto/video desde el Copilot (solo marketing) ──
     Sube al bucket "evidencia" (mismo que el módulo) y la vincula a la última
     tarea completada del propio usuario vía RPC mkt_attach_evidence (determinista,
     se resuelve por auth.uid()). Muestra una burbuja de confirmación. */
  const handlePickEvidence = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (e.target) e.target.value = "";
    if (!file) return;
    if (!orgId) { setErrBanner("No pude identificar tu organización. Actualiza la página."); return; }
    if (attaching || sending) return;
    setErrBanner(null);
    setAttaching(true);
    const tipo = String(file.type || "").startsWith("video") ? "video" : "foto";
    // La evidencia SE VE en el chat (pedido de Ángel: "le mandé la foto y no se ve
    // dónde está"): burbuja del usuario con la miniatura al instante, estilo WhatsApp.
    const previewUrl = URL.createObjectURL(file);
    setMessages((prev) => [...prev, {
      id: `evu-${Date.now()}`,
      role: "user",
      content: tipo === "video" ? "Evidencia enviada (video)" : "Evidencia enviada (foto)",
      imageUrl: tipo === "foto" ? previewUrl : null,
      videoUrl: tipo === "video" ? previewUrl : null,
      occurred_at: new Date().toISOString(),
    }]);
    try {
      const safe = String(file.name || "archivo").replace(/[^a-zA-Z0-9._-]/g, "_").slice(-60);
      /* La carpeta decide el permiso: `mkt/` exige rol de marketing y el asesor
         de ventas era rechazado con «No se pudo subir la evidencia» (Ángel,
         4-ago). `tarea/` acepta a cualquier rol, aislada por organización
         (mig 289). Marketing sigue por su carpeta de siempre. */
      const carpeta = isMarketing ? 'mkt' : 'tarea';
      const path = `${carpeta}/${orgId}/copilot/${Date.now()}-${safe}`;
      const { error: upErr } = await supabase.storage.from("evidencia").upload(path, file);
      if (upErr) throw upErr;
      // NO adjuntar a ciegas: la foto se pegaba a "la última tarea hecha sin evidencia" y caía en la
      // tarea equivocada (bug de Ángel). Ahora preguntamos A CUÁL tarea pertenece y el usuario elige.
      const { data: cands, error: cErr } = await supabase.rpc("mkt_evidence_candidates");
      if (cErr) throw cErr;
      const list = Array.isArray(cands) ? cands : [];
      if (list.length === 0) {
        setMessages((prev) => [...prev, {
          id: `ev-${Date.now()}`, role: "ai",
          content: "Subí tu foto, pero no encontré tareas tuyas recientes para vincularla. Dime primero «ya terminé [la tarea]» y vuelve a enviarla.",
          occurred_at: new Date().toISOString(),
        }]);
        return;
      }
      setPendingEvidence({ path, tipo });
      const buttons = list.slice(0, 6).map((c) => ({
        label: c.tiene_evidencia ? `${c.titulo} · reemplazar` : c.titulo,
        action: `mktevidpick:${c.task_id}`,
      }));
      buttons.push({ label: "Ninguna / cancelar", action: "mktevidpick:__cancel__" });
      setMessages((prev) => [...prev, {
        id: `evpick-${Date.now()}`, role: "ai",
        content: "¿A cuál de tus tareas pertenece esta foto? Tócala para vincularla:",
        buttons,
        occurred_at: new Date().toISOString(),
      }]);
    } catch (err) {
      setErrBanner("No se pudo subir la evidencia. Intenta de nuevo.");
    } finally {
      setAttaching(false);
      inputRef.current?.focus();
    }
  };

  /* ── Grabación de audio ── */
  const stopRecTracks = (rec) => { try { rec?.stream?.getTracks?.().forEach((t) => t.stop()); } catch { /* noop */ } };

  const finishRecording = useCallback(() => {
    const session = recorderRef.current;
    const rec = recognitionRef.current;
    recorderRef.current = null;
    if (recordTimerRef.current) { clearInterval(recordTimerRef.current); recordTimerRef.current = null; }
    setRecording(false);
    setRecordSecs(0);

    // El dictado del telefono DEVUELVE el texto al pararlo. Antes se llamaba a
    // stop() y se leia el transcript enseguida: una carrera que se perdia casi
    // siempre, porque el ultimo tramo de voz llega despues del stop. Ahora se
    // espera esa respuesta y recien ahi se decide que hacer con ella.
    let resultado;
    try { resultado = rec?.stop(); } catch { /* noop */ }
    try { session?.finish(); } catch { /* noop */ }

    if (resultado && typeof resultado.then === "function") {
      resultado.then((texto) => {
        if (!mountedRef.current) return;
        texto = texto || voiceTranscriptRef.current;
        // Se limpia SIEMPRE, incluso si no se entendio nada: dejarlo en true
        // haria que la proxima grabacion se enviara sola sin que nadie lo pida.
        const eraAutomatico = autoSendVoiceRef.current;
        autoSendVoiceRef.current = false;
        setVoiceTranscript("");
        voiceTranscriptRef.current = "";

        if (!texto) {
          // Sin texto no hay nada que mandar. Se dice, en vez de dejar al
          // usuario mirando un campo vacio sin saber si lo escucho.
          setErrBanner("No te escuché. Vuelve a intentarlo hablando un poco más cerca del teléfono.");
          return;
        }
        // Si el cierre vino de Enter, se manda solo. Si vino del boton, el
        // texto queda en el campo de escritura para leerlo y corregirlo antes
        // de enviarlo — igual que el microfono del teclado.
        if (eraAutomatico) {
          sendRef.current?.(texto);
        } else {
          setInput((prev) => (prev ? prev + " " + texto : texto));
          inputRef.current?.focus();
        }
      }).catch(() => { /* el aviso del dictado ya se mostro al arrancar */ });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancelRecording = useCallback(() => {
    const session = recorderRef.current;
    recorderRef.current = null;
    if (recordTimerRef.current) { clearInterval(recordTimerRef.current); recordTimerRef.current = null; }
    setRecording(false);
    setRecordSecs(0);
    setVoiceTranscript("");
    try { recognitionRef.current?.stop(); } catch { /* noop */ }
    try { session?.cancel(); } catch { /* noop */ }
  }, []);

  const startRecording = useCallback(async () => {
    if (recording || sending) return;
    setErrBanner(null);
    setVoiceTranscript("");
    setSpeechDown(false);

    // ── DICTADO ────────────────────────────────────────────────────────────
    // Dos motores, en este orden:
    //
    //   1. EL DEL SISTEMA OPERATIVO (app nativa). El navegador que corre dentro
    //      de una app NO trae SpeechRecognition — ni WKWebView en iPhone ni el
    //      WebView de Android. Hasta el 25-ago-2026 eso dejaba el micrófono del
    //      Copilot inservible en la app: grababa y descartaba el audio, con el
    //      cartel "No pude convertir tu voz en texto". Ahora lo transcribe el
    //      teléfono, el mismo motor del micrófono del teclado: gratis, en vivo,
    //      y el audio no sale del dispositivo.
    //
    //   2. EL DEL NAVEGADOR (web). Sigue igual que siempre. En Brave se define
    //      pero el servicio se corta al arrancar, y eso se avisa en vivo.
    //
    // El objeto nativo expone .stop() a propósito: misma forma que el del
    // navegador, así el resto del componente no distingue cuál le tocó.
    let usandoNativo = false;
    try {
      const sesionNativa = await startNativeDictation({
        onText: (t) => { if (mountedRef.current) setVoiceTranscript(t); },
        onError: () => { if (mountedRef.current) setSpeechDown(true); },
      });
      if (sesionNativa) { recognitionRef.current = sesionNativa; usandoNativo = true; }
    } catch { /* sigue por el camino del navegador */ }

    transcribirAfueraRef.current = !usandoNativo;

    // ── PLAN B: que lo transcriba el servidor ──────────────────────────────
    //
    // Si el aparato no sabe convertir voz en texto, ya NO se abandona. Antes se
    // mostraba un cartel y listo: la persona tocaba el micrófono, hablaba, y no
    // pasaba nada. Ahora se graba igual y al soltar se manda a transcribir.
    //
    // Pasa de verdad, y en dos lugares distintos:
    //   · Android sin los servicios de voz de Google. El teléfono contesta
    //     "Speech recognition service is not available" — reportado el
    //     26-ago-2026 por Ángel, con el diagnóstico de la versión anterior.
    //   · Brave, que define la API del navegador pero le corta el servicio.
    //
    // Sigue siendo el plan B: el motor del aparato es gratis, instantáneo y no
    // saca la voz de ahí. Este cuesta y tarda unos segundos. El orden es una
    // decisión, no un descuido.
    if (!usandoNativo && isNativeApp()) {
      transcribirAfueraRef.current = true;
    }

    if (!usandoNativo && !isNativeApp()) {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec) {
        transcribirAfueraRef.current = true;
      } else {
      try {
        const recSpeech = new SpeechRec();
        recSpeech.lang = "es-MX";
        recSpeech.continuous = true;
        recSpeech.interimResults = true;
        recSpeech.onresult = (e) => {
          let t = "";
          for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript;
          if (mountedRef.current) setVoiceTranscript(t);
        };
        // Brave SÍ define webkitSpeechRecognition pero corta el servicio al arrancar
        // (error network/service-not-allowed) → el transcript queda vacío para siempre.
        // Se marca para avisarlo EN VIVO en la barra de grabación.
        recSpeech.onerror = () => { transcribirAfueraRef.current = true; if (mountedRef.current) setSpeechDown(true); };
        recSpeech.start();
        recognitionRef.current = recSpeech;
      } catch { transcribirAfueraRef.current = true; setSpeechDown(true); }
      }
    }

    // ⛔ EN LA APP NO SE GRABA AUDIO. Es el arreglo de fondo del dictado.
    //
    // En un telefono el microfono es EXCLUSIVO: el segundo que lo pide se lo
    // quita al primero, sin error y sin aviso. Aca se arrancaba el dictado del
    // sistema y un instante despues getUserMedia pedia el mismo microfono para
    // MediaRecorder — asi que el motor de voz se quedaba escuchando silencio.
    // Por eso arrancaba bien, no daba ningun error, y el texto llegaba vacio:
    // el sintoma que sobrevivio a seis versiones (Angel, 25/26-ago-2026).
    //
    // Y el audio no hacia falta para nada: el blob NUNCA se sube al servidor,
    // solo servia para una vista previa. Lo que viaja al asistente es el TEXTO.
    // En web se sigue grabando igual que siempre.
    if (usandoNativo) {
      recorderRef.current = { finish: () => {}, cancel: () => {} };
      setRecording(true);
      setRecordSecs(0);
      recordTimerRef.current = setInterval(() => {
        setRecordSecs((s) => { const next = s + 1; if (next >= REC_MAX_SECS) queueMicrotask(finishRecording); return next; });
      }, 1000);
      return;
    }

    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch { setErrBanner("Sin permiso de micrófono."); return; }
    if (!mountedRef.current) { try { stream.getTracks().forEach((t) => t.stop()); } catch { /* noop */ } return; }

    const mime = (window.MediaRecorder && ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((m) => MediaRecorder.isTypeSupported(m))) || "";
    let rec;
    try { rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined); }
    catch { stream.getTracks().forEach((t) => t.stop()); setErrBanner("Grabación no soportada."); return; }

    const chunks = [];
    let cancelled = false;
    rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };
    rec.onstop = () => {
      stopRecTracks(rec);
      if (cancelled || chunks.length === 0) return;
      const blob = new Blob(chunks, { type: rec.mimeType || mime || "audio/webm" });
      if (mountedRef.current) setPendingVoiceBlob(blob);
    };

    recorderRef.current = {
      finish: () => { try { if (rec.state !== "inactive") rec.stop(); } catch { /* noop */ } },
      cancel: () => { cancelled = true; try { if (rec.state !== "inactive") rec.stop(); } catch { /* noop */ } stopRecTracks(rec); },
    };

    setRecording(true);
    setRecordSecs(0);
    rec.start(250);
    recordTimerRef.current = setInterval(() => {
      setRecordSecs((s) => { const next = s + 1; if (next >= REC_MAX_SECS) queueMicrotask(finishRecording); return next; });
    }, 1000);
  }, [recording, sending, finishRecording]);

  /* Enviar la nota de voz pendiente: si hay transcript va al cerebro; si no,
     la verdad de siempre (sin inventar texto). Lo usan el botón del preview,
     el auto-envío por Enter durante la grabación y el Enter del compositor. */
  const sendVoiceNote = async () => {
    const t = (voiceTranscriptRef.current || "").trim();
    if (t) { sendRef.current?.(t); inputRef.current?.focus(); return; }

    // Sin texto pero CON audio: este aparato no supo transcribir, así que lo
    // hace el servidor. Antes acá se tiraba la grabación y se mostraba un
    // cartel — la persona hablaba y no pasaba nada.
    const blob = pendingVoiceBlobRef.current;
    if (blob) {
      if (transcribiendo) return;
      setTranscribiendo(true);
      const r = await transcribirEnServidor(blob);
      if (!mountedRef.current) return;
      setTranscribiendo(false);
      if (r.texto) {
        setPendingVoiceBlob(null);
        setVoiceTranscript("");
        voiceTranscriptRef.current = "";
        sendRef.current?.(r.texto);
        inputRef.current?.focus();
        return;
      }
      setErrBanner(r.error || "No pude transcribir todavía. Conservé tu audio: puedes volver a intentarlo.");
      inputRef.current?.focus();
      return;
    }

    setErrBanner("No escuché palabras. Toca el micrófono y vuelve a intentarlo, o escribe tu mensaje.");
    inputRef.current?.focus();
  };

  /* El cierre vino de Enter: cuando el audio queda listo se envía SOLO. La
     pausa breve deja que el dictado suelte las últimas palabras dichas. */
  useEffect(() => {
    if (!pendingVoiceBlob || recording) return;

    // Si este aparato no supo transcribir, se manda SOLO, sin esperar a que la
    // persona toque nada. No tendria sentido mostrarle una vista previa para
    // que "revise" un texto que todavia no existe: lo unico que hay es el audio.
    if (transcribirAfueraRef.current) {
      autoSendVoiceRef.current = false;
      const t = setTimeout(() => { sendVoiceNote(); }, 150);
      return () => clearTimeout(t);
    }

    if (!autoSendVoiceRef.current) return;
    const t = setTimeout(() => { autoSendVoiceRef.current = false; sendVoiceNote(); }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingVoiceBlob, recording]);

  /* ── Enter envía la grabación / Escape la cancela (global) ─────────────────
     El input está deshabilitado mientras se graba, así que Enter caía en el
     botón del mic (que quedaba con el foco) y lo RE-disparaba: cortaba la
     grabación y arrancaba OTRA — el «falla» que reportó Ángel. Listener global
     con función nombrada + removeEventListener (regla de performance).
     ⚠️ Este efecto DEBE vivir DESPUÉS de finishRecording/cancelRecording: su
     array de deps los evalúa en el render y un const todavía no inicializado
     revienta con «Cannot access before initialization» (pasó en producción,
     30-jul: la pantalla «Algo salió mal» al abrir el Copilot). */
  useEffect(() => {
    if (!recording) return;
    const onRecKeyDown = (e) => {
      const el = e.target;
      const tag = (el?.tagName || "").toLowerCase();
      // Si está escribiendo en OTRO campo habilitado (ej. el formulario de la
      // Caja), ese Enter es de ese campo — no se roba.
      const enOtroCampo = (tag === "input" || tag === "textarea" || tag === "select" || el?.isContentEditable) && !el?.disabled;
      if (e.key === "Enter" && !e.shiftKey && !enOtroCampo) {
        e.preventDefault();
        if (!recorderRef.current) return; // Enter sostenido: la grabación ya se cerró
        document.activeElement?.blur?.(); // que el botón del mic no re-dispare con el próximo Enter
        autoSendVoiceRef.current = true;
        finishRecording();
      } else if (e.key === "Escape" && !enOtroCampo) {
        e.preventDefault();
        cancelRecording();
      }
    };
    document.addEventListener("keydown", onRecKeyDown);
    return () => document.removeEventListener("keydown", onRecKeyDown);
  }, [recording, finishRecording, cancelRecording]);

  const onKeyDown = (e) => {
    // isComposing: Enter that closes an accent or autocorrect suggestion must not send.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent?.isComposing) {
      e.preventDefault();
      // Con una nota de voz esperando y nada escrito, Enter la envía — el mismo
      // gesto que durante la grabación, por si tocaron «Listo» con el mouse.
      if (!input.trim() && pendingVoiceBlob) { sendVoiceNote(); return; }
      send(input);
    }
  };

  /* ── Colores burbujas ── */
  // Neutral, like Claude: color is reserved for the action buttons.
  const bubbleUserBg = isLight ? "#EEF1F5" : "rgba(255,255,255,0.075)";
  const bubbleUserTxt = T.txt;
  const bubbleAiBg = isLight ? "#FFFFFF" : `${T.bg3}D1`;
  const bubbleAiBd = isLight ? "rgba(15,23,42,0.08)" : "rgba(255,255,255,0.08)";
  const bgArea = isLight ? "#F8FAFC" : T.bg;
  const composerBg = isLight ? "#FFFFFF" : `${T.surface}F2`;
  const neutralSurface = isLight ? "rgba(15,23,42,0.045)" : "rgba(255,255,255,0.06)";
  const neutralBorder = isLight ? "rgba(15,23,42,0.10)" : "rgba(255,255,255,0.10)";
  const neutralBorderStrong = isLight ? "rgba(15,23,42,0.22)" : "rgba(255,255,255,0.22)";

  // El motion del avatar solo vive en la ÚLTIMA respuesta del asistente (la
  // más reciente); las burbujas anteriores quedan estáticas. Se recalcula en
  // cada render, así el movimiento "salta" solo a la burbuja nueva.
  let lastAiId = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== "user") { lastAiId = messages[i].id; break; }
  }

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, background: bgArea, overflow: "hidden" }}>
      {/* ── Header compacto (estilo WhatsApp) ── */}
      <div style={{
        display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", flexShrink: 0,
        // Header inmersivo (estilo WhatsApp): reemplaza al header de la app en
        // móvil → lleva el safe-area-top para no quedar bajo el reloj del iPhone.
        paddingTop: "calc(10px + var(--safe-area-inset-top, env(safe-area-inset-top, 0px)))",
        background: isLight ? "#FFFFFF" : `${T.surface}F2`,
        borderBottom: `1px solid ${T.border}`, zIndex: 10,
        boxShadow: isLight ? "0 1px 3px rgba(15,23,42,0.06)" : "0 1px 3px rgba(0,0,0,0.3)"
      }}>
        {/* Flecha "‹ volver" (solo cuando hay onBack = app móvil inmersiva).
            Blanca en oscuro, verde de marca en claro (como la referencia de
            WhatsApp que mandó Ángel). Al lado, el SCORE del asesor (badge tipo
            el "180" de WhatsApp). */}
        {showBackBtn && (
          <button type="button" onClick={onBack} aria-label="Volver" style={{
            display: "flex", alignItems: "center", gap: 1, minWidth: 44, minHeight: 44, padding: "4px 6px 4px 2px", marginRight: 2,
            background: "transparent", border: "none", cursor: "pointer", flexShrink: 0,
            WebkitTapHighlightColor: "transparent",
          }}>
            <ChevronLeft size={26} strokeWidth={2.4} color={isLight ? T.accent : "#FFFFFF"} />
            {Number.isFinite(score) && score > 0 && (
              <span title="Score de tu cartera" style={{
                fontSize: 13, fontWeight: 700, fontFamily: fontDisp, lineHeight: 1,
                color: isLight ? T.accent : "#FFFFFF", minWidth: 18, textAlign: "center",
              }}>{score}</span>
            )}
          </button>
        )}
        <div style={{
          width: 34, height: 34, borderRadius: 10, flexShrink: 0,
          background: `linear-gradient(135deg, ${T.accent}38 0%, ${T.accent}1F 100%)`,
          border: `1px solid ${T.accent}4D`, display: "flex", alignItems: "center", justifyContent: "center"
        }}>
          <CopilotMark size={22} isLight={isLight} />
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: chatType.title, fontWeight: 600, color: T.txt, fontFamily: fontDisp, lineHeight: 1.2 }}>Copilot AI</div>
            {/* Mira asistenteCaido y NO errBanner: errBanner es el cajón de todos
                los errores, así que un fallo del micrófono apagaba el indicador
                del asistente. Se pone en gris solo cuando el asistente está de
                verdad inalcanzable — sin activar, o el mensaje no llegó. */}
            <div style={{ fontSize: chatType.meta, color: asistenteCaido ? T.txt3 : T.success, fontFamily: font, marginTop: 1, display: "flex", alignItems: "center", gap: 4 }}>
              <span style={{
                width: 6, height: 6, borderRadius: "50%",
                background: asistenteCaido ? T.txt3 : T.success,
                boxShadow: asistenteCaido ? "none" : `0 0 6px ${T.success}`,
              }} />{isDemo ? "Demostración" : asistenteCaido ? "Sin conexión con el asistente" : "En línea"}
          </div>
        </div>
        {!isMarketing && !puedeCajaFoto && <button type="button" aria-label="Qué puede hacer el Copilot" title="Qué puede hacer" aria-expanded={capabilitiesOpen} onClick={() => setCapabilitiesOpen(o => !o)} style={{ width: 36, height: 36, borderRadius: 8, background: "transparent", border: "none", color: T.accent, cursor: "pointer" }}><BookOpen size={18} /></button>}
        <button type="button" aria-label="Configurar insistencia" title="Insistencia" aria-expanded={reminderSettingsOpen} onClick={() => setReminderSettingsOpen(open => !open)}
          style={{ width: 36, height: 36, borderRadius: 8, background: reminderSettingsOpen ? `${T.accent}18` : "transparent", border: "none", color: reminderSettingsOpen ? T.accent : T.txt3, cursor: "pointer", display: "grid", placeItems: "center" }}><Bell size={17} /></button>
        <button type="button" onClick={() => reload({ merge: true })} title="Refrescar"
          style={{ width: 30, height: 30, borderRadius: 8, background: "transparent", border: "none", color: T.txt3, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <RefreshCw size={14} strokeWidth={2} />
        </button>
        <button type="button" onClick={() => setShowSuggestions(!showSuggestions)}
          style={{ width: 30, height: 30, borderRadius: 8, background: "transparent", border: "none", color: T.txt3, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
          {showSuggestions ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>

      {capabilitiesOpen && createPortal(<><div onClick={() => setCapabilitiesOpen(false)} style={{position:"fixed",inset:0,zIndex:100001,background:"rgba(0,0,0,.25)"}} /><CopilotCapabilities T={T} isLight={isLight} features={guidance?.capabilities} onClose={() => setCapabilitiesOpen(false)} onPrefill={prompt => {setInput(prompt);setCapabilitiesOpen(false);inputRef.current?.focus();}} /></>, document.body)}

      {/* ── Banner "Activar notificaciones" (push) ── */}
      {reminderSettingsOpen && <CopilotReminderSettings T={T} compact />}
      {!isDemo && <NotifBanner T={T} isLight={isLight} message={guidance?.notificationText} />}

      {/* ── Sugerencias colapsables ── */}
      {showSuggestions && (
        <div style={{ display: "flex", gap: 6, padding: "8px 16px", flexWrap: "wrap", flexShrink: 0, background: composerBg, borderBottom: `1px solid ${T.border}` }}>
          {suggestions.map((s) => (
            <button key={s.text} type="button" onClick={() => send(s.text)} disabled={sending}
              style={{
                padding: "5px 12px", borderRadius: 999, fontSize: chatType.chip, fontFamily: font,
                background: isLight ? "#F1F5F9" : "rgba(255,255,255,0.06)",
                border: `1px solid ${isLight ? "rgba(15,23,42,0.10)" : "rgba(255,255,255,0.12)"}`,
                color: T.txt2, cursor: sending ? "default" : "pointer"
              }}>
              <Bot size={11} color={T.accent} style={{ marginRight: 4, verticalAlign: "middle" }} />{s.label}
            </button>
          ))}
        </div>
      )}

      {/* ── Mensajes (área expansiva) ──
          El Copilot ocupa TODO el ancho (full-bleed como el Pipeline) — decisión de
          Ángel 24-jul. Antes iba en una columna centrada de 920px (fix del 21-jul);
          se revierte para que en web llene la pantalla igual que el resto de la plataforma. */}
      <div style={{ flex: 1, minHeight: 0, position: "relative", display: "flex", flexDirection: "column" }}>
      <div ref={scrollRef} onScroll={onScroll} role="log" aria-label="Conversación de Copilot" style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "12px 14px" }}>
        <div style={{ width: "100%", maxWidth: "none", minHeight: "100%", display: "flex", flexDirection: "column", gap: 8 }}>
          {loading ? (
            <div style={{ margin: "auto", color: T.txt3, fontSize: 12.5, fontFamily: font }}>Cargando conversación…</div>
          ) : errorCarga && messages.length === 0 ? (
            /* Solo cuando el intento se venció Y no hay nada que mostrar. Antes,
               este caso era el cartel de "Cargando conversación…" para siempre. */
            <div style={{ margin: "auto", display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center", padding: "0 24px" }}>
              <div style={{ color: T.txt2, fontSize: 13, fontFamily: font, lineHeight: 1.5 }}>
                El servicio no respondió a tiempo.<br />Tu internet puede estar bien.
              </div>
              <button type="button"
                onClick={() => { setErrorCarga(false); setLoading(true); reload(); }}
                style={{
                  padding: "9px 20px", borderRadius: 999, border: "none", cursor: "pointer",
                  background: T.accent, color: T.onAccent,
                  fontSize: 13, fontWeight: 600, fontFamily: font,
                }}>
                Reintentar
              </button>
            </div>
          ) : messages.length === 0 ? (
            <EmptyState T={T} isLight={isLight} onPick={send} guidance={guidance} suggestions={suggestions} />
          ) : (
            messages.map((m) => <Bubble key={m.id} m={m} isLast={m.id === lastAiId} T={T} isLight={isLight} userBg={bubbleUserBg} userTxt={bubbleUserTxt} aiBg={bubbleAiBg} aiBd={bubbleAiBd} onPick={send} sending={sending} />)
          )}
          {sending && <Typing T={T} isLight={isLight} aiBg={bubbleAiBg} aiBd={bubbleAiBd} />}
        </div>
      </div>

      {showLatest && messages.length > 0 && <button type="button" onClick={followLatest} style={{ position: "absolute", right: 16, bottom: 12, minHeight: 44, padding: "8px 14px", borderRadius: 24, border: `1px solid ${T.border}`, background: composerBg, color: T.accent, fontFamily: font, fontSize: chatType.chip, boxShadow: `0 2px 8px ${T.border}`, display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}><ChevronDown size={16} />Ir al último mensaje</button>}
      </div>

      {/* ── Banner de error ── */}
      {errBanner && (
        <div style={{ margin: "0 14px 4px", padding: "8px 12px", borderRadius: 8, fontSize: 12.5, background: isLight ? "rgba(225,29,72,0.08)" : "rgba(248,113,113,0.10)", border: `1px solid ${isLight ? "rgba(225,29,72,0.22)" : "rgba(248,113,113,0.22)"}`, color: isLight ? "#B91C3A" : "#FCA5A5", fontFamily: font, flexShrink: 0 }}>
          {errBanner}
        </div>
      )}

      {/* ── Audio pendiente (reproductor custom, sin la caja blanca nativa) ── */}
      {pendingVoiceBlob && !recording && pendingVoiceUrl && (
        <VoiceNote
          url={pendingVoiceUrl}
          transcript={voiceTranscript}
          T={T}
          isLight={isLight}
          onDiscard={() => { setPendingVoiceBlob(null); setVoiceTranscript(""); }}
          // Sin transcript NO se inventa texto (el placeholder viejo "mis clientes"
          // convertía la voz en esa frase cuando el navegador no dictaba — Iván,
          // Brave, 29-jul): sendVoiceNote dice la verdad y deja escribir.
          onSend={sendVoiceNote}
        />
      )}

      {/* ── Convirtiendo la voz en texto (solo cuando lo hace el servidor) ──
          Tarda unos segundos. Sin este aviso parece que el botón no hizo nada y
          la persona lo vuelve a tocar. */}
      {transcribiendo && (
        <div style={{ margin: "0 14px 6px", padding: "8px 12px", borderRadius: 12, background: neutralSurface, border: `1px solid ${neutralBorder}`, display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
          <span style={{ width: 7, height: 7, borderRadius: "50%", background: T.txt3, flexShrink: 0, animation: "pulse 1.2s ease-in-out infinite" }} />
          <span style={{ flex: 1, fontSize: 12.5, fontWeight: 500, color: T.txt2, fontFamily: fontDisp }}>
            Convirtiendo tu voz en texto…
          </span>
        </div>
      )}

      {/* ── Barra de grabación ── */}
      {recording && (
        <div style={{ margin: "0 14px 6px", padding: "10px 12px", borderRadius: 14, background: neutralSurface, border: `1px solid ${neutralBorder}`, display: "flex", alignItems: "flex-start", gap: 10, flexShrink: 0 }}>
          <span style={{ width: 7, height: 7, borderRadius: "50%", background: T.txt2, flexShrink: 0, marginTop: 6, animation: "pulse 1.2s ease-in-out infinite" }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 11.5, fontWeight: 600, color: T.txt3, fontFamily: fontDisp, fontVariantNumeric: "tabular-nums", letterSpacing: "0.01em" }}>
              Escuchando · {fmtRecSecs(recordSecs)}
            </div>
            {voiceTranscript
              ? <div style={{ marginTop: 3, fontSize: 14, lineHeight: 1.45, color: T.txt, fontFamily: fontDisp, maxHeight: 132, overflowY: "auto", wordBreak: "break-word" }}>{voiceTranscript}</div>
              : <div style={{ marginTop: 3, fontSize: 13, color: T.txt3, fontFamily: fontDisp }}>{speechDown ? "Al terminar convertiré tu audio en texto." : "Habla con naturalidad; aquí verás lo que voy entendiendo."}</div>}
          </div>
          <div style={{ display: "flex", gap: 6, flexShrink: 0, alignSelf: "flex-end" }}>
            <button onClick={cancelRecording} title="Esc" style={{ height: 30, padding: "0 10px", borderRadius: 9, background: "transparent", border: `1px solid ${neutralBorder}`, color: T.txt2, fontSize: 12.5, fontFamily: fontDisp, cursor: "pointer" }}>Cancelar</button>
            <button onClick={finishRecording} title="Listo (con Enter se envía directo)" style={{ height: 30, padding: "0 12px", borderRadius: 9, border: "none", background: T.accent, color: T.onAccent, fontSize: 12.5, fontWeight: 600, fontFamily: fontDisp, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 5 }}><Square size={9} fill="currentColor" /> Listo</button>
          </div>
        </div>
      )}

      {/* ── Aviso: comentando una evidencia (el próximo mensaje va como comentario) ── */}
      {commenting && (
        <div style={{ margin: "0 14px 4px", padding: "7px 12px", borderRadius: 10, background: `${T.accent}14`, border: `1px solid ${T.accent}40`, display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
          <span style={{ flex: 1, fontSize: 12.5, fontWeight: 500, color: T.accent, fontFamily: font }}>
            Comentando la evidencia{commenting.fromName ? ` de ${commenting.fromName}` : ""} — escribe y se lo hago llegar
          </span>
          <button onClick={() => setCommenting(null)} title="Cancelar comentario" style={{ padding: "3px 8px", borderRadius: 6, background: "transparent", border: `1px solid ${T.border}`, color: T.txt2, fontSize: 12, fontFamily: font, cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}><X size={11} /> Cancelar</button>
        </div>
      )}

      {/* ── Registrar el pago de la captura (pedido de Ángel: como en Vega) ──
          No se lee el monto de la imagen: se pregunta. Preferimos preguntar a
          inventar una cifra. La captura ya está guardada como soporte. ── */}
      {cajaForm && (
        <div style={{ margin: "0 12px 6px", padding: 12, borderRadius: 12, background: `${T.accent}0F`, border: `1px solid ${T.accent}3A`, flexShrink: 0 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 9 }}>
            <span style={{ fontSize: 12.5, fontWeight: 600, color: T.accent, fontFamily: font }}>
              {cajaForm.tipo === "ingreso" ? "Entró plata" : "Salió plata"} · con la captura de soporte
            </span>
            <button onClick={() => setCajaForm(null)} title="Cancelar"
              style={{ background: "transparent", border: "none", cursor: "pointer", color: T.txt3, display: "flex" }}>
              <X size={14} />
            </button>
          </div>
          <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
            <input autoFocus type="number" step="0.01" inputMode="decimal" placeholder="¿Cuánto?"
              value={cajaForm.amount}
              onChange={(e) => setCajaForm(f => ({ ...f, amount: e.target.value }))}
              onKeyDown={(e) => { if (e.key === "Enter") guardarCaja(); }}
              style={{ width: 108, height: 36, padding: "0 11px", borderRadius: 10, border: `1px solid ${T.border}`, background: isLight ? "#FFF" : "rgba(255,255,255,0.05)", color: T.txt, fontSize: 13.5, fontFamily: font, outline: "none" }} />
            <select value={cajaForm.category}
              onChange={(e) => setCajaForm(f => ({ ...f, category: e.target.value }))}
              style={{ height: 36, padding: "0 9px", borderRadius: 10, border: `1px solid ${T.border}`, background: isLight ? "#FFF" : "rgba(255,255,255,0.05)", color: T.txt, fontSize: 13, fontFamily: font, outline: "none" }}>
              <option value="Nómina">Nómina</option>
              <option value="Servicios">Servicios</option>
              <option value="Cliente">Cliente</option>
              <option value="">Otro</option>
            </select>
            <input type="text" placeholder="¿De qué es? (opcional)"
              value={cajaForm.description}
              onChange={(e) => setCajaForm(f => ({ ...f, description: e.target.value }))}
              onKeyDown={(e) => { if (e.key === "Enter") guardarCaja(); }}
              style={{ flex: 1, minWidth: 130, height: 36, padding: "0 11px", borderRadius: 10, border: `1px solid ${T.border}`, background: isLight ? "#FFF" : "rgba(255,255,255,0.05)", color: T.txt, fontSize: 13.5, fontFamily: font, outline: "none" }} />
            <button onClick={guardarCaja} disabled={sending}
              style={{ height: 36, padding: "0 16px", borderRadius: 10, border: "none", background: T.accent, color: T.onAccent, fontSize: 13, fontWeight: 700, fontFamily: font, cursor: sending ? "wait" : "pointer" }}>
              Registrar
            </button>
          </div>
        </div>
      )}

      {/* ── Composer compacto (estilo WhatsApp) — full-width, misma caja que los mensajes ── */}
      {onReturnToLead && <button type="button" onClick={onReturnToLead}
        style={{
          alignSelf: "flex-start", margin: "6px 12px", padding: "0 12px", minHeight: 40, maxWidth: "calc(100% - 24px)",
          overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: T.txt, fontFamily: font,
          background: T.glass, border: `1px solid ${T.border}`, borderRadius: 8, cursor: "pointer",
        }}>Regresar al expediente de {leadContext.name}</button>}
      <div style={{ padding: "8px 12px calc(10px + var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))", background: composerBg, flexShrink: 0 }}>
       <div
        onClick={(e) => { if (e.target === e.currentTarget) inputRef.current?.focus(); }}
        style={{
          display: "flex", alignItems: "flex-end", gap: 4, width: "100%", padding: "5px 5px 5px 6px", borderRadius: 22,
          background: isLight ? "#FFFFFF" : "rgba(255,255,255,0.045)",
          border: `1px solid ${composerFocused ? neutralBorderStrong : neutralBorder}`,
          boxShadow: isLight ? "0 1px 2px rgba(15,23,42,0.04), 0 4px 14px rgba(15,23,42,0.05)" : "none",
          transition: "border-color .15s",
        }}>
        {/* Adjuntar: evidencia de tarea (marketing) o captura de un pago (tenants
            con copilotGastoFoto, hoy NSG). Es el mismo botón; cambia a dónde va
            la imagen. */}
        {!isDemo && (
          <>
            <button type="button"
              title={(isMarketing || !puedeCajaFoto) ? "Adjuntar foto o video de evidencia" : "Mandar la captura de un pago"}
              aria-label="Adjuntar"
              onClick={() => evInputRef.current?.click()} disabled={attaching || sending}
              style={{ ...{ width: 34, height: 34, borderRadius: 10, flexShrink: 0, border: "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "center" }, color: T.txt3, cursor: (attaching || sending) ? "default" : "pointer" }}>
              {attaching
                ? <RefreshCw size={17} strokeWidth={2} style={{ animation: "spin 1s linear infinite" }} />
                : (isMarketing || !puedeCajaFoto) ? <Camera size={18} strokeWidth={1.9} /> : <Paperclip size={18} strokeWidth={1.9} />}
            </button>
            <input ref={evInputRef} type="file"
              accept={(isMarketing || !puedeCajaFoto) ? "image/*,video/*" : "image/*"}
              onChange={(isMarketing || !puedeCajaFoto) ? handlePickEvidence : handlePickCaja}
              style={{ display: "none" }} />
          </>
        )}

        {/* Texto: crece con lo que escribes o dictas, hasta seis renglones */}
        <textarea
          ref={inputRef} rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown}
          onFocus={() => setComposerFocused(true)} onBlur={() => setComposerFocused(false)}
          placeholder={commenting ? "Escribe tu comentario…" : "Escríbele al asistente…"} disabled={sending || recording}
          enterKeyHint="send" aria-label="Mensaje para el asistente"
          style={{
            flex: 1, minWidth: 0, minHeight: 34, maxHeight: 150, padding: "7px 6px", resize: "none", overflowY: "auto",
            background: "transparent", border: "none", outline: "none", boxShadow: "none",
            color: T.txt, fontSize: chatType.input, lineHeight: 1.4, fontFamily: fontDisp,
          }}
        />

        {/* Dictar */}
        <button type="button" onClick={recording ? finishRecording : startRecording} disabled={sending || isDemo}
          title={isDemo ? "Voz disponible en tu cuenta" : recording ? "Terminar dictado" : "Dictar mensaje"} aria-label="Dictar"
          style={{ ...{ width: 34, height: 34, borderRadius: 10, flexShrink: 0, border: "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "center" }, color: recording ? T.txt : T.txt3, background: recording ? neutralSurface : "transparent", cursor: sending ? "default" : "pointer" }}>
          <Mic size={18} strokeWidth={1.9} />
        </button>

        {/* Enviar: el único elemento con color */}
        <button type="button" onClick={() => send(input)} disabled={sending || !input.trim()} aria-label="Enviar"
          style={{
            width: 34, height: 34, borderRadius: "50%", flexShrink: 0, border: "none",
            background: (sending || !input.trim()) ? neutralSurface : T.accent,
            color: (sending || !input.trim()) ? T.txt3 : T.onAccent,
            cursor: (sending || !input.trim()) ? "default" : "pointer", display: "flex", alignItems: "center", justifyContent: "center",
            transition: "background .15s, color .15s"
          }}>
          {sending ? <RefreshCw size={15} strokeWidth={2.2} style={{ animation: "spin 1s linear infinite" }} /> : <ArrowUp size={17} strokeWidth={2.4} />}
        </button>
       </div>
      </div>
    </div>
  );
}

/* ── Burbuja de mensaje ── */
/* Convierte el texto en nodos con links clicables: markdown [label](url) y URLs sueltas.
   Así los Drive del catálogo/recomendación se abren con un toque (antes se veían crudos). */
/* Trozo de línea con **negrita** y enlaces. La negrita se renderiza porque el
   modelo la produce sola al armar listas y planes — antes se veía el `**` crudo
   en pantalla, que es exactamente lo contrario de lo que pidió Iván. */
/* Red de seguridad contra asteriscos visibles.
   Un texto como «**Asesor Prueba**» —comillas de menta CON negrita adentro— se
   pintaba en menta y dejaba los `**` a la vista: el resaltado de comillas nunca
   miraba dentro de sí mismo (Ángel, 3-ago: «tiene asterisco, doble asterisco, y
   eso se ve feo»). En vez de perseguir cada función del cerebro que combine las
   dos marcas, se limpia acá, que es por donde pasa TODO lo que se muestra.
   También barre un `**` suelto que quedó sin cerrar. */
function sinAsteriscos(t) {
  return String(t).replace(/\*\*/g, "");
}

function renderInline(text, linkColor, key) {
  const partes = [];
  let resto = String(text), i = 0;
  // **negrita** → negrita real · «lo importante» (tarea, nombre) → verde menta.
  // Estándar de Iván (28-jul): jamás asteriscos visibles; lo importante resalta.
  const rx = /\*\*([^*\n]+)\*\*|«([^»\n]+)»/;
  let m;
  while ((m = rx.exec(resto)) !== null) {
    if (m.index > 0) partes.push(renderRichText(sinAsteriscos(resto.slice(0, m.index)), linkColor));
    if (m[1] !== undefined) {
      partes.push(<strong key={`b${key}-${i++}`} style={{ fontWeight: 600 }}>{m[1]}</strong>);
    } else {
      // Sin las comillas «»: Iván pidió quitarlas — queda solo el resaltado.
      // Si adentro venía **negrita**, se limpia: ya está resaltado por el color.
      partes.push(
        <span key={`q${key}-${i++}`} style={{ color: linkColor, fontWeight: 600 }}>{sinAsteriscos(m[2])}</span>
      );
    }
    resto = resto.slice(m.index + m[0].length);
  }
  if (resto) partes.push(renderRichText(sinAsteriscos(resto), linkColor));
  return partes;
}

/* Da forma de LISTA a lo que llega como texto: numeradas (1.), viñetas
   (· - •) y encabezados de persona (▸ Yazmin Ledesma).
   Iván, 28-jul: «que el sistema le organice, le seccione, le separe por
   párrafos, para que todo quede claro, bonito, entendible». Con `pre-wrap` a
   secas los renglones existían pero no se leían como una lista: sin sangría
   colgante, un título largo volvía al margen y se mezclaba con el siguiente. */
function renderBloques(text, linkColor, accent) {
  if (typeof text !== "string" || !text) return text;
  const lineas = text.split("\n");
  return lineas.map((ln, i) => {
    const l = ln.trimEnd();
    if (l.trim() === "") return <div key={`e${i}`} style={{ height: 8 }} />;

    // Encabezado de persona: «▸ Nombre» del cerebro, o «**Nombre**» solito en
    // su línea cuando el modelo reescribe el plan — mismo look, sin asteriscos.
    const persona = l.match(/^\s*▸\s*(.+)$/) || l.match(/^\s*\*\*([^*]+)\*\*\s*$/)
      || l.match(/^\s*«\s*\*\*([^*»]+)\*\*\s*»\s*$/);
    if (persona) return (
      <div key={`p${i}`} style={{ marginTop: i === 0 ? 0 : 10, marginBottom: 3, fontWeight: 600, color: accent }}>
        {sinAsteriscos(persona[1])}
      </div>
    );

    /* «**Nombre** · Etapa» — el encabezado de cada cliente en las listas. Antes
       solo se pintaba en menta el nombre que estaba SOLO en su línea, así que en
       la lista de clientes el nombre salía igual de apagado que el resto y no se
       podía leer de un vistazo (Ángel, 31-jul, grabando). El nombre va en menta y
       en negrita; lo que sigue (etapa, «caliente») queda en tinta normal. */
    const encabezado = l.match(/^\s*\*\*([^*]+)\*\*(.*)$/);
    if (encabezado) return (
      <div key={`h${i}`} style={{ marginTop: i === 0 ? 0 : 10, marginBottom: 1 }}>
        <span style={{ fontWeight: 700, color: accent }}>{sinAsteriscos(encabezado[1])}</span>
        {encabezado[2] ? renderInline(encabezado[2], linkColor, i) : null}
      </div>
    );

    /* La línea de detalle de cada cliente (teléfono · score · próxima) viene
       indentada a propósito: se pinta un punto más tenue para que el nombre
       mande y la lista tenga jerarquía en vez de un bloque plano. */
    if (/^\s{2,}\S/.test(ln)) return (
      <div key={`d${i}`} style={{ marginBottom: 2, opacity: 0.72, paddingLeft: 2 }}>
        {renderInline(l.trim(), linkColor, i)}
      </div>
    );

    const num = l.match(/^\s*(\d{1,2})[.)]\s+(.*)$/);
    if (num) return (
      <div key={`n${i}`} style={{ display: "flex", gap: 8, marginBottom: 2 }}>
        <span style={{ flexShrink: 0, opacity: 0.65, minWidth: 16, textAlign: "right" }}>{num[1]}.</span>
        <span style={{ minWidth: 0 }}>{renderInline(num[2], linkColor, i)}</span>
      </div>
    );

    /* Iván, 30-jul: «puntos de color menta, fuerte brillante, que vayan a la
       izquierda como para indicar algunas cosas». El punto pasa de gris tenue
       al acento de la marca — es lo que hace que la lista se lea de un vistazo. */
    const vin = l.match(/^\s*[·•▪\-]\s+(.*)$/);
    if (vin) return (
      <div key={`v${i}`} style={{ display: "flex", gap: 8, marginBottom: 3 }}>
        <span style={{ flexShrink: 0, color: accent, fontWeight: 700 }}>•</span>
        <span style={{ minWidth: 0 }}>{renderInline(vin[1], linkColor, i)}</span>
      </div>
    );

    return <div key={`t${i}`} style={{ marginBottom: 2 }}>{renderInline(l, linkColor, i)}</div>;
  });
}

function renderRichText(text, linkColor) {
  if (typeof text !== "string" || !text) return text;
  const rx = /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)|(https?:\/\/[^\s)]+)/g;
  const out = [];
  let last = 0, m, key = 0;
  while ((m = rx.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const url = m[2] || m[3];
    const label = m[1] || m[3];
    out.push(
      <a key={`lnk${key++}`} href={url} target="_blank" rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        style={{ color: linkColor || "inherit", textDecoration: "underline", fontWeight: 600, wordBreak: "break-all" }}>{label}</a>
    );
    last = rx.lastIndex;
  }
  if (last === 0) return text;
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Bubble({ m, T, isLight, userBg, userTxt, aiBg, aiBd, onPick, sending, isLast }) {
  const isUser = m.role === "user";
  const [zoom, setZoom] = useState(false); // visor a pantalla completa de la evidencia (estilo WhatsApp)
  /* La burbuja mostraba SOLO la hora. Los avisos que se repiten todos los días
     a la misma hora (el radar de tareas vencidas sale 10:00 a.m. cada mañana)
     quedaban idénticos uno debajo del otro y parecían el MISMO mensaje enviado
     tres veces — Ángel lo leyó como spam el 3-ago. No era spam: eran tres días.
     Cuando el mensaje no es de hoy, se dice de cuándo es. */
  const time = fmtCuando(m.occurred_at || m.created_at);

  /* ── Detección de botones inline (misma lógica que Telegram y botones explícitos) ── */
  let inlineButtons = [];
  if (!isUser) {
    if (m.meta?.kind === "copilot_followup" && m.meta?.copilot_followup_id) {
      inlineButtons = followupButtons(m.meta.copilot_followup_id);
    } else if (m.meta?.can_comment && m.meta?.task_id) {
      // Evidencia recibida por el líder: puede comentarla (feedback al que la hizo) o aprobarla.
      inlineButtons = [
        { label: "Comentar", action: `mktcomment:${m.meta.task_id}:${m.meta.from_name || ""}`, primary: true },
        { label: "Aprobar", action: `mktapprove:${m.meta.task_id}`, primary: false },
      ];
    } else if (m.meta?.kind === "team_action") {
      // La base declara qué aviso es (mig 224). Los botones de estado van en los
      // RECORDATORIOS (1 hora antes, 10 minutos antes y a la hora) — el aviso de
      // «nueva actividad asignada» se queda limpio, a pedido de Ángel (30-jul).
      if (["60", "10", "0"].includes(String(m.meta.fase))) {
        inlineButtons = [
          { label: "Hecho", action: "Ya la hice", primary: true },
          { label: "En proceso", action: "En proceso", primary: false },
          { label: "No la hice", action: "No la hice", primary: false }
        ];
      }
    } else if (Array.isArray(m.buttons) && m.buttons.length > 0) {
      inlineButtons = m.buttons;
    } else if (m.content && typeof m.content === "string") {
      const text = m.content.trim();
      const lower = text.toLowerCase();
      
      // 1) Confirmaciones explícitas o de cambio de etapa (tienen prioridad, no se limitan por longitud)
      if (
        lower.includes("¿confirmas?") || lower.includes("confirmas el registro") ||
        lower.includes("voy a registrar") || lower.includes("staged_action") ||
        lower.includes("¿procedo?") || lower.includes("confirmas mover") ||
        lower.includes("confirmas el cambio") || lower.includes("deseas confirmar") ||
        (lower.includes("he preparado el cambio") && lower.includes("confirmas"))
      ) {
        inlineButtons = [
          { label: "Sí, confirmar", action: "si", primary: true },
          { label: "Cancelar", action: "cancelar", primary: false }
        ];
      }
      // 2) Guía o manual del asistente
      else if (
        lower.includes("guía del asistente") || lower.includes("guia del asistente") ||
        lower.includes("manual del asistente") || lower.includes("este es tu asistente operativo") ||
        (lower.includes("aquí tienes la guía") && lower.includes("telegram")) ||
        lower.includes("puedes consultar el manual completo")
      ) {
        inlineButtons = [
          { label: "Abrir Manual web", action: "https://app.stratoscapitalgroup.com/manual-asistente-telegram", isUrl: true, primary: true },
          { label: "¿Cómo agendar Zooms?", action: "¿Cómo agendar un zoom con el asistente?", primary: false },
          { label: "Ver comandos de voz", action: "¿Cómo registrar un cliente por voz?", primary: false }
        ];
      }
      // 3) Otros botones contextuales de notificaciones y seguimiento (si no es un reporte masivo)
      else {
        const bulletCount = (text.match(/^[•\-*]\s/gm) || []).length;
        const isMassiveReport = bulletCount > 3 || text.length > 550;
        if (!isMassiveReport) {
          if (lower.includes("días sin movimiento") || lower.includes("lead abandonado") || lower.includes("sin movimiento")) {
            // Un aviso de UN cliente y el resumen de TODA la cartera no llevan los mismos
            // botones. Con 43 clientes sin movimiento, «Ya lo contacté» no significa nada:
            // ¿a los 43? (Ángel, 31-jul: «cuando son muchos clientes, les voy a poner "ya
            // los contacté a todos", no tiene sentido»). En el resumen se ofrece abrir la
            // lista; los tres botones de acción quedan para el aviso de un cliente puntual.
            const cuantos = parseInt((text.match(/(\d+)\s+clientes?\s+sin\s+movimiento/i) || [])[1] || "1", 10);
            const esResumen = cuantos > 1 || /\sy\s\d+\s+más/i.test(text);
            inlineButtons = esResumen
              ? [{ label: "Ver mis clientes", action: "mis clientes", primary: true }]
              : [
                  { label: "Ya lo contacté", action: "Ya lo contacté", primary: true },
                  { label: "Definir acción", action: "Definir próxima acción", primary: false },
                  { label: "Ver ficha", action: "Ver ficha del cliente", primary: false }
                ];
          } else if (lower.includes("antes de tu zoom") || lower.includes("plan sugerido") || lower.includes("zooms en 3 horas")) {
            inlineButtons = [
              { label: "Ya lo estudié", action: "Ya estudié, este es mi plan", primary: true },
              { label: "Reagendar", action: "Reagendar", primary: false },
              { label: "Expediente", action: "Ver expediente", primary: false }
            ];
          } else if (lower.includes("ya hiciste esta acción") || lower.includes("lista de acción") || lower.includes("tarea pendiente")) {
            inlineButtons = [
              { label: "Hecho", action: "Ya la hice", primary: true },
              { label: "En proceso", action: "En proceso", primary: false },
              { label: "No la hice", action: "No la hice", primary: false }
            ];
          }
        }
      }
    }
  }

  return (
    <div style={{ display: "flex", justifyContent: isUser ? "flex-end" : "flex-start", gap: 8, alignItems: "flex-end" }}>
      {!isUser && (
        <div style={{ width: 24, height: 24, borderRadius: 7, background: `${T.accent}15`, border: `1px solid ${T.accent}28`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, marginBottom: 2 }}>
          <CopilotMark size={15} isLight={isLight} animated={!!isLast && !sending} />
        </div>
      )}
      <div style={{
        /* Ancho de LECTURA, no de pantalla. En un monitor ancho el 82% daba
           renglones de ~1.400px y el ojo se pierde al volver al principio de la
           línea. ~74 caracteres es el ancho cómodo de lectura — es lo que hace
           que ChatGPT/Codex (la referencia que mandó Iván) se lean bien. */
        maxWidth: "min(82%, 62ch)", padding: "10px 14px", borderRadius: 14,
        borderBottomRightRadius: isUser ? 3 : 14, borderBottomLeftRadius: isUser ? 14 : 3,
        background: isUser ? userBg : aiBg, border: isUser ? "none" : `1px solid ${aiBd}`,
        /* La tipografía del wordmark «Stratos AI» que pidió Iván: es la misma
           Inter, pero con el tracking apretado del logo — eso es lo que la hace
           verse «más redondita». */
        color: isUser ? userTxt : T.txt, fontSize: chatType.body, lineHeight: chatType.bodyLh, fontFamily: fontDisp,
        letterSpacing: "-0.02em",
        wordBreak: "break-word", opacity: m.pending ? 0.7 : 1,
        boxShadow: isLight && !isUser ? "0 1px 4px rgba(15,23,42,0.03)" : "none"
      }}>
        {/* Evidencia adjunta: la miniatura SE VE en el chat y se abre a pantalla completa (estilo WhatsApp) */}
        {m.imageUrl && (
          <>
            <img
              src={m.imageUrl}
              alt="Evidencia"
              onClick={() => setZoom(true)}
              loading="lazy"
              style={{ display: "block", maxWidth: 220, maxHeight: 220, borderRadius: 10, marginBottom: 6, objectFit: "cover", cursor: "zoom-in" }}
            />
            {zoom && createPortal(
              <div onClick={() => setZoom(false)}
                /* Fondo SÓLIDO y sin `backdropFilter` inline, por el mismo motivo
                   que el velo de llamada: en modo seguro (`html[data-lowfx]`)
                   `mobile-perf.css` le fuerza un fondo al 72% a todo lo que tenga
                   blur inline, y el comprobante quedaba mirándose con el chat de
                   fondo. Un visor de imágenes tiene que tapar. [guard:CALL-OPAQUE] */
                style={{ position: "fixed", inset: 0, zIndex: 100000, background: "#000000", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, cursor: "zoom-out" }}>
                <img src={m.imageUrl} alt="Evidencia" onClick={(e) => e.stopPropagation()}
                  style={{ maxWidth: "94vw", maxHeight: "92vh", borderRadius: 12, objectFit: "contain", boxShadow: "0 24px 80px rgba(0,0,0,0.6)" }} />
                <button onClick={() => setZoom(false)} aria-label="Cerrar"
                  style={{ position: "fixed", top: 18, right: 18, width: 40, height: 40, borderRadius: 12, border: "none", background: "rgba(255,255,255,0.14)", color: "#fff", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <X size={20} />
                </button>
              </div>,
              document.body
            )}
          </>
        )}
        {m.videoUrl && (
          <video src={m.videoUrl} controls style={{ display: "block", maxWidth: 240, maxHeight: 240, borderRadius: 10, marginBottom: 6, background: "#000" }} />
        )}
        {renderBloques(m.content, isUser ? "inherit" : T.accent, isUser ? "inherit" : T.accent)}
        {inlineButtons.length > 0 && (
          <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginTop: 8, paddingTop: 7, borderTop: `1px solid ${isLight ? "rgba(15,23,42,0.06)" : "rgba(255,255,255,0.06)"}` }}>
            {inlineButtons.map((btn, idx) => (
              <button key={btn.action || idx} type="button"
                onClick={() => {
                  if (sending) return;
                  if (btn.isUrl) {
                    window.open(btn.action, "_blank", "noopener,noreferrer");
                  } else if (onPick) {
                    if (typeof btn.action === 'string' && (btn.action.startsWith('pickdis:') || btn.action.startsWith('cancel:') || btn.action.startsWith('confirm:') || btn.action.includes(':'))) {
                      onPick(btn.label, { callback_data: btn.action });
                    } else {
                      onPick(btn.action);
                    }
                  }
                }}
                disabled={sending && !btn.isUrl}
                style={{
                  padding: "4px 10px", borderRadius: 7, border: btn.primary ? "none" : `1px solid ${T.border}`,
                  background: btn.primary ? T.accent : (isLight ? "#FFFFFF" : "rgba(255,255,255,0.06)"),
                  color: btn.primary ? T.onAccent : T.txt, fontSize: chatType.chip, fontWeight: btn.primary ? 600 : 500,
                  fontFamily: font, cursor: (sending && !btn.isUrl) ? "default" : "pointer"
                }}>{btn.label}</button>
            ))}
          </div>
        )}
        {time && <span style={{ display: "block", marginTop: 4, fontSize: chatType.time, opacity: 0.55, textAlign: "right" }}>{time}</span>}
      </div>
    </div>
  );
}

/* ── Nota de voz: reproductor custom (reemplaza al <audio controls> nativo) ── */
/* Barras tipo waveform + play/pause + tiempo, con la paleta de marca. La
   transcripción se muestra debajo (se mantiene, funciona bien). */
const VOICE_BARS = [7, 12, 20, 14, 26, 34, 22, 30, 16, 24, 38, 28, 18, 32, 40, 26, 20, 34, 14, 24, 30, 18, 12, 22, 28, 16, 10, 8];
const fmtClock = (s) => {
  if (!isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
};

function VoiceNote({ url, transcript, T, isLight, onDiscard, onSend }) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [cur, setCur] = useState(0);
  const [dur, setDur] = useState(0);

  useEffect(() => { setPlaying(false); setCur(0); setDur(0); }, [url]);

  const onLoaded = () => {
    const a = audioRef.current;
    if (!a) return;
    // Blobs de MediaRecorder (webm) reportan duration=Infinity hasta que se
    // fuerza un seek. Truco estándar para obtener la duración real.
    if (!isFinite(a.duration)) {
      const fix = () => {
        a.currentTime = 0;
        setDur(isFinite(a.duration) ? a.duration : 0);
        a.removeEventListener("timeupdate", fix);
      };
      a.addEventListener("timeupdate", fix);
      a.currentTime = 1e101;
    } else {
      setDur(a.duration);
    }
  };

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) { a.play(); setPlaying(true); }
    else { a.pause(); setPlaying(false); }
  };

  const seekTo = (frac) => {
    const a = audioRef.current;
    if (!a || !isFinite(a.duration) || a.duration <= 0) return;
    a.currentTime = Math.max(0, Math.min(1, frac)) * a.duration;
    setCur(a.currentTime);
  };

  const progress = dur > 0 ? cur / dur : 0;
  const accent = T.accent;
  const trackOff = isLight ? "rgba(15,23,42,0.16)" : "rgba(255,255,255,0.20)";

  return (
    <div style={{
      margin: "0 14px 4px", padding: "10px 12px", borderRadius: 14, flexShrink: 0,
      background: isLight ? "rgba(0,111,145,0.055)" : "rgba(0,209,255,0.06)",
      border: `1px solid ${accent}33`,
    }}>
      <audio
        ref={audioRef} src={url} preload="metadata"
        onLoadedMetadata={onLoaded}
        onTimeUpdate={(e) => setCur(e.currentTarget.currentTime)}
        onEnded={() => { setPlaying(false); setCur(0); }}
        style={{ display: "none" }}
      />
      {/* Fila reproductor */}
      <div style={{ display: "flex", alignItems: "center", gap: 11 }}>
        <button
          type="button" onClick={toggle} aria-label={playing ? "Pausar" : "Reproducir"}
          style={{
            width: 36, height: 36, borderRadius: "50%", flexShrink: 0, border: "none", cursor: "pointer",
            background: `linear-gradient(135deg, ${accent}, ${isLight ? T.accentDark : T.accentSoft})`,
            color: T.onAccent,
            display: "flex", alignItems: "center", justifyContent: "center",
            boxShadow: `0 4px 12px ${accent}44`,
          }}
        >
          {playing ? <Pause size={16} strokeWidth={2.4} fill="currentColor" /> : <Play size={16} strokeWidth={2.4} fill="currentColor" style={{ marginLeft: 2 }} />}
        </button>

        {/* Waveform clicable */}
        <div
          onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); seekTo((e.clientX - r.left) / r.width); }}
          style={{ flex: 1, minWidth: 0, height: 34, display: "flex", alignItems: "center", gap: 3, cursor: "pointer" }}
        >
          {VOICE_BARS.map((h, i) => {
            const barFrac = (i + 0.5) / VOICE_BARS.length;
            const on = barFrac <= progress;
            return (
              <span key={i} style={{
                flex: 1, minWidth: 2, height: `${h}%`, borderRadius: 99,
                background: on ? accent : trackOff,
                transition: "background 0.12s linear",
              }} />
            );
          })}
        </div>

        <span style={{ flexShrink: 0, fontSize: 12, fontWeight: 500, fontFamily: fontDisp, fontVariantNumeric: "tabular-nums", color: T.txt2, minWidth: 66, textAlign: "right" }}>
          {fmtClock(cur)} / {fmtClock(dur)}
        </span>

        <button type="button" onClick={onDiscard} aria-label="Descartar audio"
          style={{ flexShrink: 0, width: 28, height: 28, borderRadius: 8, background: "transparent", border: "none", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", color: T.txt3 }}>
          <X size={15} />
        </button>
      </div>

      {/* Transcripción + enviar */}
      {(transcript || true) && (
        <div style={{ display: "flex", alignItems: "flex-end", gap: 10, marginTop: transcript ? 9 : 8, paddingTop: transcript ? 9 : 0, borderTop: transcript ? `1px solid ${accent}1F` : "none" }}>
          {transcript ? (
            <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 1.4, color: T.txt, fontFamily: font, fontStyle: "italic" }}>
              "{transcript}"
            </span>
          ) : (
            <span style={{ flex: 1, minWidth: 0, fontSize: 12, color: T.txt3, fontFamily: font }}>Nota de voz lista para enviar</span>
          )}
          <button type="button" onClick={onSend}
            style={{ flexShrink: 0, display: "inline-flex", alignItems: "center", gap: 6, padding: "6px 14px", borderRadius: 9, border: "none", background: accent, color: T.onAccent, fontSize: 12.5, fontWeight: 600, fontFamily: fontDisp, cursor: "pointer" }}>
            <Send size={13} strokeWidth={2.4} /> Enviar
          </button>
        </div>
      )}
    </div>
  );
}

/* ── Indicador de escritura ── */
function Typing({ T, isLight, aiBg, aiBd }) {
  return (
    <div style={{ display: "flex", justifyContent: "flex-start", gap: 8, alignItems: "flex-end" }}>
      <div style={{ width: 24, height: 24, borderRadius: 7, background: `${T.accent}15`, border: `1px solid ${T.accent}28`, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, marginBottom: 2 }}>
        <CopilotMark size={15} isLight={isLight} />
      </div>
      <div style={{ padding: "10px 14px", borderRadius: 14, borderBottomLeftRadius: 3, background: aiBg, border: `1px solid ${aiBd}`, display: "flex", gap: 5, alignItems: "center" }}>
        {[0, 1, 2].map((i) => (
          <span key={i} style={{ width: 5, height: 5, borderRadius: "50%", background: T.accent, display: "inline-block", animation: `copilotBlink 1.2s ${i * 0.18}s infinite ease-in-out` }} />
        ))}
      </div>
      <style>{`@keyframes copilotBlink { 0%,80%,100%{opacity:.25;transform:translateY(0)} 40%{opacity:1;transform:translateY(-3px)} }`}</style>
    </div>
  );
}

/* ── Estado vacío ── */
function EmptyState({ T, isLight, onPick, guidance, suggestions = SUGGESTIONS }) {
  return (
    <div style={{ margin: "auto", textAlign: "center", maxWidth: 340, padding: 12 }}>
      <div style={{ width: 48, height: 48, borderRadius: 14, margin: "0 auto 12px", background: `linear-gradient(135deg, ${T.accent}26 0%, ${T.accent}14 100%)`, border: `1px solid ${T.accent}33`, display: "flex", alignItems: "center", justifyContent: "center" }}>
        <CopilotMark size={30} isLight={isLight} />
      </div>
      <h3 style={{ margin: "0 0 4px", fontSize: 16, fontWeight: 600, color: T.txt, fontFamily: fontDisp }}>{guidance?.title || "Tu Asistente Operativo"}</h3>
      <p style={{ margin: "0 0 14px", fontSize: chatType.chip + 1, color: T.txt3, lineHeight: 1.5, fontFamily: font }}>
        {guidance?.description || "Escríbele o díctale por voz. Pídele clientes, agenda, métricas, o busca a alguien por nombre."}
      </p>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "center" }}>
        {suggestions.map((s) => (
          <button key={s.text} type="button" onClick={() => onPick(s.text)}
            style={{ padding: "6px 13px", borderRadius: 999, background: isLight ? "#FFFFFF" : "rgba(255,255,255,0.05)", border: `1px solid ${isLight ? "rgba(15,23,42,0.10)" : "rgba(255,255,255,0.12)"}`, color: T.txt2, fontSize: chatType.chip, fontFamily: font, cursor: "pointer" }}>
            <Bot size={13} color={T.accent} style={{ marginRight: 4, verticalAlign: "middle" }} />{s.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ── Banner de activación de notificaciones push ──
   El Copilot ya recibe TODO en el historial; esto es para que además llegue el
   aviso al teléfono (con la app cerrada), reemplazando la dependencia de Telegram.
   Auto-suscribe corre en App.jsx si el permiso ya está concedido; este banner
   cubre el caso que necesita gesto del usuario (permiso 'default'). */
function NotifBanner({ T, isLight, message }) {
  const { user } = useAuth();
  const [show, setShow] = useState(false);
  const [needsInstall, setNeedsInstall] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (sessionStorage.getItem("stratos_notif_dismissed") === "1") return;
        const st = await getPushStatus();
        if (!alive) return;
        // Ocultar si no soporta, si el user bloqueó, o si ya está activo (suscrito)
        if (!st.supported || st.permission === "denied" || st.isActive) return;
        setNeedsInstall(!!st.needsInstall);
        setShow(true);
      } catch { /* noop */ }
    })();
    return () => { alive = false; };
  }, []);

  if (!show) return null;

  const dismiss = () => {
    try { sessionStorage.setItem("stratos_notif_dismissed", "1"); } catch { /* noop */ }
    setShow(false);
  };

  const enable = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await enablePushNotifications(user?.id);
      if (r.success) { setShow(false); }
      else if (r.permission === "denied") { setErr("Bloqueaste las notificaciones. Actívalas desde los Ajustes del teléfono."); }
      else { setErr("No se pudo activar. Intenta de nuevo."); }
    } catch { setErr("No se pudo activar. Intenta de nuevo."); }
    setBusy(false);
  };

  return (
    <div style={{
      display: "flex", alignItems: "center", gap: 10, padding: "9px 14px", flexShrink: 0,
      background: isLight ? "rgba(0,111,145,0.07)" : "rgba(0,209,255,0.07)",
      borderBottom: `1px solid ${T.accent}22`,
    }}>
      <Bell size={16} color={T.accent} strokeWidth={2} style={{ flexShrink: 0 }} />
      <div style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: T.txt2, fontFamily: font, lineHeight: 1.35 }}>
        {needsInstall
          ? <>Para recibir avisos con la app cerrada, instalala: <strong style={{ color: T.txt }}>botón Compartir → Agregar a inicio</strong>.</>
          : (err
              ? <span style={{ color: isLight ? "#B91C3A" : "#FCA5A5" }}>{err}</span>
              : <>{message || "Activa las notificaciones para enterarte de tus Zooms, tareas y recordatorios aunque tengas la app cerrada."}</>)}
      </div>
      {!needsInstall && (
        <button type="button" onClick={enable} disabled={busy}
          style={{ flexShrink: 0, padding: "6px 12px", borderRadius: 8, border: "none", background: busy ? `${T.accent}66` : T.accent, color: T.onAccent, fontSize: 12.5, fontWeight: 600, fontFamily: fontDisp, cursor: busy ? "default" : "pointer" }}>
          {busy ? "Activando…" : "Activar"}
        </button>
      )}
      <button type="button" onClick={dismiss} title="Ahora no"
        style={{ flexShrink: 0, width: 26, height: 26, borderRadius: 7, background: "transparent", border: "none", color: T.txt3, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <X size={14} />
      </button>
    </div>
  );
}

/* ── Prompt de conexión (cuando no está pareado) ── */
function ConnectPrompt({ T, isLight, botUsername, manualPairing, onPaired, onBack }) {
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState(null);
  const [err, setErr] = useState(null);
  const pollRef = useRef(null);
  const deepLinkMode = !!botUsername && !manualPairing;
  const botName = botUsername || "Strato_sasistente_crm_bot";

  useEffect(() => () => { if (pollRef.current) clearInterval(pollRef.current); }, []);

  const startPoll = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    if (document.hidden) return;
    pollRef.current = setInterval(async () => {
      const r = await getPairingStatus();
      if (r.paired) { clearInterval(pollRef.current); pollRef.current = null; onPaired(r.pairedAt); }
    }, 4000);
  };

  const connect = async () => {
    setBusy(true); setErr(null);
    const r = await requestPairingCode();
    setBusy(false);
    if (r.error || !r.code) { setErr("No se pudo generar el código. Intenta en un minuto."); return; }
    if (deepLinkMode) window.open(`https://t.me/${botUsername}?start=${r.code}`, "_blank", "noopener,noreferrer");
    setCode(r.code);
    startPoll();
  };

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 24, position: "relative" }}>
      {/* Flecha volver — en el modo inmersivo (sin header/nav de la app) es la
          única salida si el asesor cae en esta pantalla sin parear. */}
      {onBack && (
        <button type="button" onClick={onBack} aria-label="Volver" style={{
          position: "absolute", top: "calc(10px + var(--safe-area-inset-top, env(safe-area-inset-top, 0px)))", left: 12,
          width: 40, height: 40, borderRadius: 12, background: "transparent", border: "none", cursor: "pointer",
          display: "flex", alignItems: "center", justifyContent: "center", WebkitTapHighlightColor: "transparent",
        }}>
          <ChevronLeft size={26} strokeWidth={2.4} color={isLight ? T.accent : "#FFFFFF"} />
        </button>
      )}
      <G T={T} style={{ padding: 28, textAlign: "center", borderRadius: 18, maxWidth: 400, width: "100%", boxShadow: isLight ? "0 8px 32px rgba(15,23,42,0.06)" : "0 12px 40px rgba(0,0,0,0.3)" }}>
        <div style={{ width: 52, height: 52, borderRadius: 14, margin: "0 auto 16px", background: `linear-gradient(135deg, ${T.accent}26 0%, ${T.accent}14 100%)`, border: `1px solid ${T.accent}33`, display: "flex", alignItems: "center", justifyContent: "center" }}>
          <CopilotMark size={32} isLight={isLight} />
        </div>
        <h2 style={{ margin: "0 0 6px", fontSize: 19, fontWeight: 600, color: T.txt, fontFamily: fontDisp }}>Activa tu Copilot AI</h2>
        <p style={{ margin: "0 0 20px", fontSize: 13, color: T.txt2, lineHeight: 1.5, fontFamily: font }}>
          Conecta tu Telegram una vez y tendrás a tu asistente operativo del CRM en esta pantalla.
        </p>

        {!code ? (
          <>
            {!deepLinkMode && (
              <div style={{ textAlign: "left", margin: "0 auto 16px", maxWidth: 320, fontSize: 12.5, color: T.txt3, display: "flex", flexDirection: "column", gap: 4, fontFamily: font }}>
                <span>1. Busca en Telegram <strong style={{ color: T.txt2 }}>@{botName}</strong> y toca <strong>/start</strong></span>
                <span>2. Toca "Conectar mi Telegram"</span>
                <span>3. Envíale el código al bot</span>
              </div>
            )}
            <button type="button" onClick={connect} disabled={busy}
              style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "11px 24px", borderRadius: 12, background: busy ? `${T.accent}44` : T.accent, border: "none", color: T.onAccent, fontSize: 14, fontWeight: 600, fontFamily: fontDisp, cursor: busy ? "default" : "pointer" }}>
              {busy ? "Conectando…" : "Conectar mi Telegram"}
            </button>
          </>
        ) : (
          <div>
            <p style={{ margin: "0 0 8px", fontSize: 12, fontWeight: 600, letterSpacing: "0.10em", textTransform: "uppercase", color: T.txt3, fontFamily: fontDisp }}>Tu código</p>
            <div style={{ padding: "16px 20px", background: `${T.accent}0C`, border: `1px solid ${T.accent}2A`, borderRadius: 14, fontSize: "clamp(26px,7vw,36px)", fontWeight: 400, letterSpacing: "0.10em", fontFamily: fontDisp, color: T.txt, fontVariantNumeric: "tabular-nums", marginBottom: 14 }}>{code}</div>
            <p style={{ margin: "0 0 10px", fontSize: 12.5, color: T.txt2, fontFamily: font }}>Envía a <strong>@{botName}</strong>:</p>
            <code style={{ display: "block", padding: "10px 12px", background: isLight ? "#F1F5F9" : "rgba(255,255,255,0.04)", border: `1px solid ${T.border}`, borderRadius: 8, fontSize: 14, fontFamily: "ui-monospace, SF Mono, monospace", color: T.txt }}>/conectar {code}</code>
            {botUsername && (
              <button type="button" onClick={() => window.open(`https://t.me/${botUsername}?start=${code}`, "_blank", "noopener,noreferrer")}
                style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 12, padding: "8px 14px", borderRadius: 10, background: "transparent", border: `1px solid ${T.accent}33`, color: T.txt, fontSize: 12.5, fontWeight: 500, fontFamily: fontDisp, cursor: "pointer" }}>
                <Send size={13} strokeWidth={2} /> Abrir en Telegram
              </button>
            )}
            <p style={{ margin: "12px 0 0", fontSize: 12, color: T.txt3, fontFamily: font }}>Esta pantalla se activa sola al conectar.</p>
          </div>
        )}

        {err && (
          <div style={{ marginTop: 16, padding: "10px 12px", background: isLight ? "rgba(225,29,72,0.06)" : "rgba(248,113,113,0.08)", border: `1px solid ${isLight ? "rgba(225,29,72,0.22)" : "rgba(248,113,113,0.22)"}`, borderRadius: 10, fontSize: 12.5, color: isLight ? "#B91C3A" : "#FCA5A5", fontFamily: font }}>{err}</div>
        )}
      </G>
    </div>
  );
}
