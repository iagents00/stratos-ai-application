import { useState, useMemo, useEffect, useCallback } from "react";
import { P, font, fontDisp } from "../../design-system/tokens";
import { G, KPI, Pill } from "../SharedComponents";
import {
  Building2, MapPin, FolderOpen, Search, Phone, HardDrive,
  Map as MapIcon, Layers, Briefcase, X, Wallet, SlidersHorizontal, LayoutGrid, Table as TableIcon, Send, Plus,
} from "lucide-react";
import { CATALOGO_SECCIONES } from "../data/catalogoProyectos";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../hooks/useAuth";
import PropertyReportPanel from "./CRM/PropertyReportPanel";
import { uniqueCatalogNames } from "./CRM/property-report.js";
import { commercialLeads } from "./CRM/command-metrics.js";

// Solo se MUESTRAN estas secciones del catálogo (control = pestaña "DRIVES DC" del Sheet).
// Las demás propiedades quedan guardadas en la data pero ocultas en la UI (y en el bot de Telegram).
const VISIBLE_SECCIONES = ["top-desarrollos"];
const DUKE_ORGANIZATION_ID = "00000000-0000-0000-0000-000000000001";
const DUKE_FALLBACK_SECTIONS = CATALOGO_SECCIONES.filter((s) => VISIBLE_SECCIONES.includes(s.id));

/* Color por rango de ticket */
const ticketColor = (t, T) => {
  const s = (t || "").toLowerCase();
  if (s.includes("450") || s.includes("500") || s.includes("800") || s.includes("luxury")) return T.violet;
  if (s.includes("250") || s.includes("350")) return T.amber;
  if (s.includes("150")) return T.emerald;
  return T.blue;
};

/* Normaliza la ubicación a una zona canónica (corrige typos: CANUCN/CANNCUN → Cancún). */
const canonZona = (raw) => {
  const s = (raw || "").trim().toLowerCase();
  if (!s) return "";
  if (s.startsWith("can")) return "Cancún";               // cancun / canucn / canncun
  if (s.includes("playa")) return "Playa del Carmen";
  if (s.includes("tulum")) return "Tulum";
  if (s.includes("puerto morelos")) return "Puerto Morelos";
  if (s.includes("costa mujeres")) return "Costa Mujeres";
  if (s.includes("country")) return "Country Club";
  return raw.trim().replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
};

/* Convierte el "ticket" (formato libre: "3.2 A 6.4 MDP", "235 K USD", "0 a 150 k", "TERRENOS"…)
   a un rango aproximado en USD, para agrupar por presupuesto en pocos rangos limpios. Peso≈17.5/USD. */
const parseTicketUSD = (raw) => {
  if (!raw) return null;
  const s = String(raw).toUpperCase();
  if (s.includes("TERRENO") || s.includes("LOTE")) return { land: true, min: 0, max: Infinity };
  const t = s.replace(/(\d),(\d{3})(?!\d)/g, "$1$2").replace(/(\d),(\d{1,2})(?!\d)/g, "$1.$2");
  const nums = (t.match(/\d+(?:\.\d+)?/g) || []).map(Number);
  if (!nums.length) return null;
  const MDP = t.includes("MDP");
  const USD = t.includes("USD") || t.includes("DLL");
  const K = t.includes("K");
  const M_USD = USD && /\dM/.test(t);
  const toUSD = (n) => {
    if (MDP) return (n * 1e6) / 17.5;                 // millones de pesos → USD
    if (M_USD && n <= 50) return n * 1e6;             // "2M USD" → 2,000,000
    if (USD) return n >= 5000 ? n : n * 1e3;          // 581,241 USD absoluto ; "235 K USD" → 235k
    if (K) return n * 1e3;                            // miles USD
    return n <= 50 ? (n * 1e6) / 17.5 : n * 1e3;      // sin unidad: chico→MDP, grande→miles USD
  };
  const vals = nums.map(toUSD);
  return { land: false, min: Math.min(...vals), max: Math.max(...vals) };
};

/* Rangos de presupuesto (USD) — pocos y claros para un asesor. */
const BUCKETS = [
  { id: "b1", label: "Hasta $250k", lo: 0, hi: 250000 },
  { id: "b2", label: "$250k – $500k", lo: 250000, hi: 500000 },
  { id: "b3", label: "$500k – $1M", lo: 500000, hi: 1000000 },
  { id: "b4", label: "Más de $1M", lo: 1000000, hi: Infinity },
];
const bucketMatch = (p, b) => !!p && !p.land && p.min <= b.hi && p.max >= b.lo;

/* Rango de presupuesto a medida (sliders). */
const RANGE_MAX = 2000000;   // tope del slider en USD (el catálogo llega ~$2M)
const RANGE_STEP = 25000;
const fmtMoney = (v) => {
  if (v >= 1e6) return "$" + (v / 1e6).toFixed(v % 1e6 === 0 ? 0 : 1).replace(/\.0$/, "") + "M";
  if (v >= 1e3) return "$" + Math.round(v / 1e3) + "k";
  return "$" + v;
};

const summary = (it) => [
  it.desarrollo,
  it.ubicacion && `Ubicación: ${it.ubicacion}`,
  it.ticket && `Ticket: ${it.ticket}`,
  it.clasificacion && `Clasificación: ${it.clasificacion}`,
  it.tipologia && `Tipología: ${it.tipologia}`,
  it.masterbroker && `Masterbroker: ${it.masterbroker}`,
  it.contacto && `Contacto: ${it.contacto}`,
  it.drive && `Drive: ${it.drive}`,
].filter(Boolean).join(" · ");

/* Campos del formulario «Añadir propiedad» — mismos nombres que la tabla
   `catalogo_proyectos` (fuente del bot de Telegram). */
const ADD_EMPTY = {
  desarrollo: "", ubicacion: "", ticket: "", clasificacion: "", tipologia: "",
  entrega: "", masterbroker: "", contacto: "", drive: "", maps: "",
};

const ERP = ({ oc, T: _T, reportLeads, nonCommercialStages }) => {
  const isLight = !!_T && _T?.bg !== P.bg;
  const T = _T || P;
  const { user } = useAuth();

  /* ── Propiedades AGREGADAS EN LA APP (pedido de Ángel 29-jul): cualquier
     usuario —ventas o marketing— puede añadir; NADIE puede borrar (la política
     de DELETE no existe en la base, ni para admins). Viven en la tabla
     `catalogo_proyectos` con origen='app' y se mezclan con las del Sheet. ── */
  const [catalogRows, setCatalogRows] = useState([]);
  const [catalogError, setCatalogError] = useState("");
  const [loadedCatalogOrgId, setLoadedCatalogOrgId] = useState("");
  const [showAdd, setShowAdd] = useState(false);
  const [addForm, setAddForm] = useState(ADD_EMPTY);
  const [addSaving, setAddSaving] = useState(false);
  const [addError, setAddError] = useState("");

  const orgId = user?.organizationId;
  useEffect(() => {
    if (!orgId) return;
    let vivo = true;
    setCatalogError("");
    supabase.from("catalogo_proyectos")
      .select("id, seccion, seccion_nombre, desarrollo, ubicacion, zona, masterbroker, ticket, clasificacion, tipologia, entrega, financiamiento, entrega_como, highlights, mantenimiento, contacto, asesor, drive, maps, origen")
      .eq("organization_id", orgId).eq("visible", true)
      .order("created_at", { ascending: false })
      .then(({ data, error }) => {
        if (!vivo) return;
        if (!error && data) setCatalogRows(data.map(r => ({ ...r, entregaComo: r.entrega_como, _app: r.origen === "app" || String(r.origen || "").startsWith("admin-append:") })));
        else { setCatalogRows([]); setCatalogError("No se pudo cargar el catálogo. Vuelve a abrir Proyectos para reintentar."); }
        setLoadedCatalogOrgId(orgId);
      }).catch(() => { if (vivo) setCatalogError("No se pudo cargar el catálogo. Vuelve a abrir Proyectos para reintentar."); });
    return () => { vivo = false; };
  }, [orgId]);

  const guardarPropiedad = useCallback(async () => {
    const desarrollo = addForm.desarrollo.trim();
    if (!desarrollo || !orgId || addSaving) return;
    setAddSaving(true); setAddError("");
    const fila = {
      organization_id: orgId, seccion: "top-desarrollos", seccion_nombre: "Top Desarrollos",
      visible: true, origen: "app",
      desarrollo,
      ubicacion: addForm.ubicacion.trim() || null,
      ticket: addForm.ticket.trim() || null,
      clasificacion: addForm.clasificacion.trim() || null,
      tipologia: addForm.tipologia.trim() || null,
      entrega: addForm.entrega.trim() || null,
      masterbroker: addForm.masterbroker.trim() || null,
      contacto: addForm.contacto.trim() || null,
      drive: addForm.drive.trim() || null,
      maps: addForm.maps.trim() || null,
    };
    const { data, error } = await supabase.from("catalogo_proyectos").insert(fila).select("id").single();
    setAddSaving(false);
    if (error) { setAddError("No se pudo guardar. Revisa tu conexión y prueba de nuevo."); return; }
    setCatalogRows(prev => [{ ...fila, id: data?.id, seccion_nombre: "Top Desarrollos", _app: true }, ...prev]);
    setLoadedCatalogOrgId(orgId);
    setAddForm(ADD_EMPTY); setShowAdd(false);
  }, [addForm, orgId, addSaving]);

  const activeCatalogRows = useMemo(
    () => loadedCatalogOrgId === orgId ? catalogRows : [],
    [catalogRows, loadedCatalogOrgId, orgId]
  );

  const sections = useMemo(() => {
    if (activeCatalogRows.length) {
      const grouped = new Map();
      activeCatalogRows.forEach(row => {
        const id = row.seccion || "catalogo";
        if (!grouped.has(id)) grouped.set(id, { id, nombre: row.seccion_nombre || "Catálogo", items: [] });
        grouped.get(id).items.push(row);
      });
      return [...grouped.values()];
    }
    if (loadedCatalogOrgId === orgId && orgId === DUKE_ORGANIZATION_ID) return DUKE_FALLBACK_SECTIONS;
    return [{ id: "top-desarrollos", nombre: "Catálogo", items: [] }];
  }, [activeCatalogRows, loadedCatalogOrgId, orgId]);

  const [showReport, setShowReport] = useState(false);
  const [secId, setSecId] = useState("top-desarrollos");
  const [q, setQ] = useState("");
  const [zona, setZona] = useState("");             // zona canónica seleccionada ("" = todas)
  const [zonaLibre, setZonaLibre] = useState("");   // zona escrita a mano por el asesor
  const [presu, setPresu] = useState("");           // id de bucket, "terrenos", "custom" o "" (todos)
  const [rMin, setRMin] = useState(0);              // rango a medida (USD)
  const [rMax, setRMax] = useState(RANGE_MAX);
  const [limit, setLimit] = useState(60);
  const [view, setView] = useState("cards"); // "cards" | "table"

  const sec = useMemo(
    () => sections.find((s) => s.id === secId) || sections[0],
    [secId, sections]
  );
  const secItems = useMemo(() => sec?.items || [], [sec]);
  const catalogOptions = useMemo(() => uniqueCatalogNames(sections.flatMap(group => group.items)), [sections]);


  const kpis = useMemo(() => {
    const all = sections.flatMap((s) => s.items);
    const conDrive = all.filter((i) => i.drive).length;
    const ubic = new Set(all.map((i) => canonZona(i.ubicacion)).filter(Boolean));
    const secciones = sections.filter((s) => s.items.length).length;
    return { total: all.length, conDrive, ubic: ubic.size, secciones };
  }, [sections]);

  // Zonas presentes (canónicas, ordenadas por cantidad) — para los botones de filtro.
  const zonas = useMemo(() => {
    const count = new Map();
    secItems.forEach((i) => {
      if (!i.drive && !i._app) return;
      const z = canonZona(i.ubicacion);
      if (z) count.set(z, (count.get(z) || 0) + 1);
    });
    return [...count.entries()].sort((a, b) => b[1] - a[1]).map(([z]) => z);
  }, [secItems]);

  // Rangos de presupuesto que realmente tienen proyectos (+ si hay terrenos).
  const buckets = useMemo(() => {
    const ps = secItems.filter((i) => i.drive || i._app).map((i) => parseTicketUSD(i.ticket)).filter(Boolean);
    return {
      ranges: BUCKETS.filter((b) => ps.some((p) => bucketMatch(p, b))),
      hasLand: ps.some((p) => p.land),
    };
  }, [secItems]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const zLibre = zonaLibre.trim().toLowerCase();
    const bucket = presu && presu !== "terrenos" && presu !== "custom" ? BUCKETS.find((b) => b.id === presu) : null;
    const hiCustom = rMax >= RANGE_MAX ? Infinity : rMax;
    return secItems.filter((i) => {
      if (!i.drive && !i._app) return false; // Del Sheet solo con carpeta Drive; las de la app entran siempre
      // Zona: la escrita a mano tiene prioridad; si no, la seleccionada.
      if (zLibre) {
        if (!`${i.ubicacion || ""} ${i.zona || ""}`.toLowerCase().includes(zLibre)) return false;
      } else if (zona && canonZona(i.ubicacion) !== zona) return false;
      // Presupuesto: preset, terrenos o rango a medida.
      if (presu) {
        const p = parseTicketUSD(i.ticket);
        if (!p) return false;
        if (presu === "terrenos") { if (!p.land) return false; }
        else if (presu === "custom") { if (p.land || !(p.min <= hiCustom && p.max >= rMin)) return false; }
        else if (!bucketMatch(p, bucket)) return false;
      }
      if (!needle) return true;
      return [
        i.desarrollo, i.masterbroker, i.contacto,
        i.clasificacion, i.tipologia, i.highlights, i.asesor,
      ].filter(Boolean).join(" ").toLowerCase().includes(needle);
    });
  }, [secItems, q, zona, zonaLibre, presu, rMin, rMax]);

  const shown = filtered.slice(0, limit);

  const pickSection = (id) => { setSecId(id); setQ(""); setZona(""); setZonaLibre(""); setPresu(""); setRMin(0); setRMax(RANGE_MAX); setLimit(60); };

  const btnStyle = (color) => ({
    display: "inline-flex", alignItems: "center", gap: 5,
    padding: "6px 11px", borderRadius: 9, textDecoration: "none",
    fontSize: 12, fontWeight: 500, fontFamily: fontDisp, letterSpacing: "-0.01em",
    color, background: `${color}14`, border: `1px solid ${color}2E`,
    whiteSpace: "nowrap", transition: "background 0.15s, border-color 0.15s",
  });

  const tdBase = {
    padding: "11px 13px", fontSize: 12.5, color: T.txt2, fontFamily: font,
    borderBottom: `1px solid ${T.border}`, verticalAlign: "middle", whiteSpace: "nowrap",
  };
  const iconLink = (color) => ({
    display: "inline-flex", alignItems: "center", justifyContent: "center",
    width: 28, height: 28, borderRadius: 8, textDecoration: "none",
    color, background: `${color}14`, border: `1px solid ${color}2E`, flexShrink: 0,
  });
  // Botón de filtro (Zona / Presupuesto): claro, grande y con estado activo evidente.
  const fBtn = (active, color) => ({
    display: "inline-flex", alignItems: "center", gap: 5, padding: "7px 13px", borderRadius: 99,
    cursor: "pointer", fontSize: 12, fontWeight: 500, fontFamily: fontDisp, whiteSpace: "nowrap",
    border: `1px solid ${active ? color : T.border}`,
    background: active ? `${color}1E` : (isLight ? "#FFFFFF" : "rgba(255,255,255,0.03)"),
    color: active ? color : T.txt2, transition: "all 0.15s",
  });
  const fLabel = {
    display: "inline-flex", alignItems: "center", gap: 5, minWidth: 96, flexShrink: 0,
    fontSize: 11, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase",
    color: T.txt3, fontFamily: fontDisp,
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {catalogError && <p role="alert" style={{ color: T.rose }}>{catalogError}</p>}
      {/* KPIs */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(150px, 100%), 1fr))", gap: 14 }}>
        {/* Los subtítulos explican por qué el número de arriba no coincide con el
            de la lista de abajo: arriba están TODOS los desarrollos y abajo solo
            los que ya tienen material. Sin esto se lee como una contradicción
            («93» arriba y «70 de 70» abajo). */}
        <KPI label="Desarrollos" value={kpis.total} sub="Todos los registrados" icon={Building2} color={T.blue} T={T} />
        <KPI label="Con carpeta Drive" value={kpis.conDrive} sub="Los que ya tienen material" icon={HardDrive} color={T.emerald} T={T} />
        <KPI label="Ubicaciones" value={kpis.ubic} sub="Zonas cubiertas" icon={MapPin} color={T.amber} T={T} />
        <KPI label="Secciones" value={kpis.secciones} sub="Grupos del catálogo" icon={Layers} color={T.violet} T={T} />
      </div>

      {/* Consulta del catálogo por Telegram */}
      {orgId === DUKE_ORGANIZATION_ID && <div style={{
        display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap",
        padding: "14px 18px", borderRadius: 16,
        background: isLight ? "rgba(126,184,240,0.08)" : "rgba(126,184,240,0.06)",
        border: `1px solid ${T.blue}2E`,
      }}>
        <div style={{ width: 40, height: 40, borderRadius: 12, flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", background: `${T.blue}18`, border: `1px solid ${T.blue}33` }}>
          <Send size={18} color={T.blue} />
        </div>
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          <p style={{ margin: 0, fontSize: 13.5, fontWeight: 500, color: T.txt, fontFamily: fontDisp }}>
            Pregúntale al catálogo por Telegram
          </p>
          <p style={{ margin: "3px 0 0", fontSize: 12, color: T.txt3, fontFamily: font }}>
            Por voz o texto en <span style={{ color: T.blue, fontWeight: 400 }}>@Strato_sasistente_crm_bot</span> — filtra por zona, precio o característica.
          </p>
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {["Top 5 destacados", "Propiedades en Cancún", "Villa cerca del mar"].map((ex) => (
            <span key={ex} style={{ fontSize: 11.5, color: T.txt2, fontFamily: font, padding: "5px 10px", borderRadius: 99, background: isLight ? "rgba(15,23,42,0.03)" : "rgba(255,255,255,0.03)", border: `1px solid ${T.border}`, whiteSpace: "nowrap" }}>
              “{ex}”
            </span>
          ))}
        </div>
      </div>}

      {Array.isArray(reportLeads) && (
        <G np T={T}>
          <button type="button" aria-expanded={showReport} onClick={() => setShowReport(open => !open)} style={{
            margin: 16, minHeight: 42, padding: "0 14px", borderRadius: 9, border: `1px solid ${T.border}`,
            background: T.glass, color: T.txt, fontFamily: fontDisp, cursor: "pointer",
          }}>Informe al propietario</button>
          {showReport && <PropertyReportPanel key={orgId} properties={catalogOptions}
            leads={commercialLeads(reportLeads, nonCommercialStages)} T={T} />}
        </G>
      )}

      {/* Catálogo */}
      <G np T={T}>
        {/* Header + secciones */}
        <div style={{ padding: "18px 22px 14px", borderBottom: `1px solid ${T.border}` }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
            <div>
              <p style={{ fontSize: 14, fontWeight: 500, color: T.txt, fontFamily: fontDisp, margin: 0 }}>Catálogo de Proyectos</p>
              <p style={{ fontSize: 11.5, color: T.txt3, fontFamily: font, margin: "3px 0 0" }}>
                {/* Antes decía «fuente: Google Sheet «DRIVES DUKE DEL CARIBE»»: el
                    nombre del archivo interno no le dice nada a quien lo lee, y
                    tampoco explicaba por qué acá aparecen menos que arriba. */}
                Catálogo privado de tu empresa · aquí están los proyectos publicados por el administrador
              </p>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <Pill color={T.blue} s isLight={isLight}>{filtered.length} de {secItems.filter((i) => i.drive || i._app).length}</Pill>
              {/* Añadir puede CUALQUIER usuario (ventas o marketing) — borrar, nadie. */}
              <button onClick={() => { setShowAdd(s => !s); setAddError(""); }} style={{
                display: "inline-flex", alignItems: "center", gap: 6, padding: "8px 14px", borderRadius: 10,
                cursor: "pointer", border: `1px solid ${T.accent}55`, background: showAdd ? "transparent" : `${T.accent}18`,
                color: T.accent, fontSize: 12.5, fontWeight: 600, fontFamily: fontDisp,
              }}>{showAdd ? <X size={13} /> : <Plus size={13} />} {showAdd ? "Cerrar" : "Añadir propiedad"}</button>
            </div>
          </div>

          {/* Section tabs (solo si hay más de una sección visible) */}
          <div style={{ display: sections.length > 1 ? "flex" : "none", gap: 7, overflowX: "auto", paddingBottom: 4 }}>
            {sections.map((s) => {
              const active = s.id === secId;
              return (
                <button
                  key={s.id}
                  onClick={() => pickSection(s.id)}
                  style={{
                    display: "flex", alignItems: "center", gap: 7, whiteSpace: "nowrap",
                    padding: "8px 13px", borderRadius: 10, cursor: "pointer",
                    border: `1px solid ${active ? `${T.accent}55` : T.border}`,
                    background: active ? `${T.accent}18` : (isLight ? "rgba(15,23,42,0.02)" : "rgba(255,255,255,0.02)"),
                    color: active ? T.accent : T.txt2,
                    fontSize: 12.5, fontWeight: active ? 700 : 500, fontFamily: fontDisp, letterSpacing: "-0.01em",
                    transition: "all 0.15s",
                  }}
                >
                  {s.nombre}
                  <span style={{
                    fontSize: 11, fontWeight: 500, padding: "1px 6px", borderRadius: 99,
                    background: active ? `${T.accent}26` : (isLight ? "rgba(15,23,42,0.06)" : "rgba(255,255,255,0.06)"),
                    color: active ? T.accent : T.txt3,
                  }}>{s.items.length}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Añadir propiedad — abierto a TODO el equipo. Se guarda en la base
            (catalogo_proyectos) y también la ve el bot de Telegram. */}
        {showAdd && (() => {
          const inp = {
            padding: "9px 12px", borderRadius: 10, fontSize: 13, fontFamily: font, outline: "none",
            border: `1px solid ${T.border}`, background: isLight ? "#FFFFFF" : "rgba(255,255,255,0.04)",
            color: T.txt, width: "100%", boxSizing: "border-box",
          };
          const campo = (key, ph, req) => (
            <input key={key} value={addForm[key]} placeholder={ph + (req ? " *" : "")} autoFocus={key === "desarrollo"}
              onChange={(e) => setAddForm(f => ({ ...f, [key]: e.target.value }))} style={inp} />
          );
          return (
            <div style={{ padding: "16px 22px", borderBottom: `1px solid ${T.border}`, display: "flex", flexDirection: "column", gap: 9 }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))", gap: 8 }}>
                {campo("desarrollo", "Nombre del desarrollo", true)}
                {campo("ubicacion", "Ubicación (Cancún, Tulum…)")}
                {campo("ticket", "Ticket (ej. 150k a 250k)")}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))", gap: 8 }}>
                {campo("clasificacion", "Clasificación (CONDO, STUDIO…)")}
                {campo("tipologia", "Tipología (2 HABS 2 BAÑOS…)")}
                {campo("entrega", "Entrega (INMEDIATA, dic 2027…)")}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))", gap: 8 }}>
                {campo("masterbroker", "Masterbroker")}
                {campo("contacto", "Contacto (tel y nombre)")}
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(260px, 100%), 1fr))", gap: 8 }}>
                {campo("drive", "Enlace de material comercial público (opcional)")}
                {campo("maps", "Link Google Maps (opcional)")}
              </div>
              <p style={{ margin: 0, color: T.txt3, fontSize: 11.5, lineHeight: 1.55 }}>
                Este enlace puede abrirse desde portafolios compartidos. Usa solo fotos, fichas y planos aprobados para clientes. Guarda escrituras, identificaciones, contratos y otros documentos privados en Drive con acceso limitado; no los agregues aquí.
              </p>
              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <button onClick={guardarPropiedad} disabled={addSaving || !addForm.desarrollo.trim()} style={{
                  padding: "10px 20px", borderRadius: 10, cursor: "pointer", border: `1px solid ${T.accent}`,
                  background: T.accent, color: isLight ? "#FFFFFF" : "#04140F", fontSize: 13, fontWeight: 600,
                  fontFamily: fontDisp, opacity: addSaving || !addForm.desarrollo.trim() ? 0.6 : 1,
                }}>{addSaving ? "Guardando…" : "Guardar propiedad"}</button>
                <span style={{ fontSize: 12, color: addError ? "#F87171" : T.txt3, fontFamily: font }}>
                  {addError || "La ve el equipo de tu empresa desde cualquier dispositivo. Las propiedades no se pueden eliminar."}
                </span>
              </div>
            </div>
          );
        })()}

        {/* Toolbar: buscador + filtros simples (Zona · Presupuesto) + vista */}
        {secItems.length > 0 && (
          <div style={{ padding: "14px 22px", borderBottom: `1px solid ${T.border}`, display: "flex", flexDirection: "column", gap: 11 }}>
            {/* Fila 1: buscador + toggle de vista */}
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flex: "1 1 240px", padding: "9px 13px", borderRadius: 11, background: isLight ? "#FFFFFF" : "rgba(255,255,255,0.04)", border: `1px solid ${q ? T.accent : T.border}` }}>
                <Search size={14} color={T.txt3} />
                <input
                  value={q}
                  onChange={(e) => { setQ(e.target.value); setLimit(60); }}
                  placeholder="Buscar por nombre, masterbroker o contacto…"
                  style={{ flex: 1, border: "none", background: "transparent", outline: "none", color: T.txt, fontSize: 13, fontFamily: font, minWidth: 0 }}
                />
                {q && <X size={13} color={T.txt3} style={{ cursor: "pointer" }} onClick={() => setQ("")} />}
              </div>
              <div style={{ marginLeft: "auto", display: "flex", gap: 3, padding: 3, borderRadius: 11, border: `1px solid ${T.border}`, background: isLight ? "rgba(15,23,42,0.02)" : "rgba(255,255,255,0.02)" }}>
                {[
                  { id: "cards", label: "Tarjetas", Icon: LayoutGrid },
                  { id: "table", label: "Tabla", Icon: TableIcon },
                ].map((v) => {
                  const active = view === v.id;
                  return (
                    <button key={v.id} onClick={() => setView(v.id)} title={v.label}
                      style={{
                        display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 12px", borderRadius: 9, cursor: "pointer",
                        border: "none", background: active ? `${T.accent}1E` : "transparent",
                        color: active ? T.accent : T.txt3, fontSize: 12.5, fontWeight: active ? 700 : 500, fontFamily: fontDisp, transition: "all 0.15s",
                      }}>
                      <v.Icon size={13} /> {v.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Fila 2: Zona */}
            {zonas.length > 0 && (
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span style={fLabel}><MapPin size={12} /> Zona</span>
                <div style={{ display: "flex", gap: 7, flexWrap: "wrap", alignItems: "center" }}>
                  <button style={fBtn(!zona && !zonaLibre, T.blue)} onClick={() => { setZona(""); setZonaLibre(""); setLimit(60); }}>Todas</button>
                  {zonas.map((z) => (
                    <button key={z} style={fBtn(zona === z && !zonaLibre, T.blue)} onClick={() => { setZonaLibre(""); setZona(zona === z ? "" : z); setLimit(60); }}>{z}</button>
                  ))}
                  <input
                    value={zonaLibre}
                    onChange={(e) => { setZonaLibre(e.target.value); if (e.target.value) setZona(""); setLimit(60); }}
                    placeholder="Otra zona…"
                    style={{ width: 118, padding: "6px 12px", borderRadius: 99, outline: "none", fontSize: 12, fontFamily: font, color: T.txt,
                      border: `1px solid ${zonaLibre ? T.blue : T.border}`, background: isLight ? "#FFFFFF" : "rgba(255,255,255,0.03)" }}
                  />
                </div>
              </div>
            )}

            {/* Fila 3: Presupuesto */}
            {(buckets.ranges.length > 0 || buckets.hasLand) && (
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <span style={fLabel}><Wallet size={12} /> Presupuesto</span>
                <div style={{ display: "flex", gap: 7, flexWrap: "wrap" }}>
                  <button style={fBtn(!presu, T.emerald)} onClick={() => { setPresu(""); setLimit(60); }}>Todos</button>
                  {buckets.ranges.map((b) => (
                    <button key={b.id} style={fBtn(presu === b.id, T.emerald)} onClick={() => { setPresu(presu === b.id ? "" : b.id); setLimit(60); }}>{b.label}</button>
                  ))}
                  {buckets.hasLand && (
                    <button style={fBtn(presu === "terrenos", T.emerald)} onClick={() => { setPresu(presu === "terrenos" ? "" : "terrenos"); setLimit(60); }}>Terrenos</button>
                  )}
                  <button style={fBtn(presu === "custom", T.emerald)} onClick={() => { setPresu(presu === "custom" ? "" : "custom"); setLimit(60); }}>
                    <SlidersHorizontal size={12} /> A mi medida
                  </button>
                </div>
                {(zona || zonaLibre || presu || q) && (
                  <button onClick={() => { setZona(""); setZonaLibre(""); setPresu(""); setRMin(0); setRMax(RANGE_MAX); setQ(""); setLimit(60); }}
                    style={{ marginLeft: "auto", display: "inline-flex", alignItems: "center", gap: 4, padding: "6px 10px", borderRadius: 8, cursor: "pointer", border: "none", background: "transparent", color: T.txt3, fontSize: 12, fontWeight: 400, fontFamily: font }}>
                    <X size={12} /> Limpiar
                  </button>
                )}

                {/* Rango de presupuesto a medida (2 sliders: Desde / Hasta) */}
                {presu === "custom" && (
                  <div style={{ flexBasis: "100%", maxWidth: 470, padding: "10px 2px 2px", display: "flex", flexDirection: "column", gap: 13 }}>
                    <style>{`
                      .erp-range { -webkit-appearance:none; appearance:none; height:6px; border-radius:6px; outline:none; cursor:pointer; }
                      .erp-range::-webkit-slider-thumb { -webkit-appearance:none; appearance:none; width:18px; height:18px; border-radius:50%; background:#fff; border:2px solid ${T.emerald}; box-shadow:0 1px 4px rgba(0,0,0,0.25); cursor:pointer; }
                      .erp-range::-moz-range-thumb { width:16px; height:16px; border-radius:50%; background:#fff; border:2px solid ${T.emerald}; cursor:pointer; }
                    `}</style>
                    {[
                      { key: "min", label: "Desde", val: rMin, set: (v) => setRMin(Math.min(v, rMax)), show: fmtMoney(rMin) },
                      { key: "max", label: "Hasta", val: rMax, set: (v) => setRMax(Math.max(v, rMin)), show: rMax >= RANGE_MAX ? "Sin límite" : fmtMoney(rMax) },
                    ].map((s) => {
                      const pct = Math.round((s.val / RANGE_MAX) * 100);
                      const trackBg = isLight ? "rgba(15,23,42,0.12)" : "rgba(255,255,255,0.14)";
                      return (
                        <div key={s.key}>
                          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 5 }}>
                            <span style={{ fontSize: 11, color: T.txt3, fontFamily: fontDisp, fontWeight: 500, letterSpacing: "0.06em", textTransform: "uppercase" }}>{s.label}</span>
                            <span style={{ fontSize: 13, color: T.emerald, fontFamily: fontDisp, fontWeight: 500 }}>{s.show}</span>
                          </div>
                          <input className="erp-range" type="range" min={0} max={RANGE_MAX} step={RANGE_STEP} value={s.val}
                            onChange={(e) => { s.set(Number(e.target.value)); setLimit(60); }}
                            style={{ width: "100%", background: `linear-gradient(to right, ${T.emerald} ${pct}%, ${trackBg} ${pct}%)` }} />
                        </div>
                      );
                    })}
                    <span style={{ fontSize: 12, color: T.txt3, fontFamily: font }}>
                      Mostrando propiedades entre <b style={{ color: T.txt2 }}>{fmtMoney(rMin)}</b> y <b style={{ color: T.txt2 }}>{rMax >= RANGE_MAX ? "sin límite" : fmtMoney(rMax)}</b>.
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Body */}
        <div style={{ padding: 18 }}>
          {secItems.length === 0 ? (
            <div style={{ textAlign: "center", padding: "48px 20px 40px" }}>
              <div style={{ width: 58, height: 58, borderRadius: 17, background: `${T.accent}0D`, border: `1px solid ${T.accent}1F`, display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 14px" }}>
                <FolderOpen size={25} color={T.accent} strokeWidth={1.6} style={{ opacity: 0.75 }} />
              </div>
              <p style={{ margin: "0 0 4px", fontSize: 14, fontWeight: 400, fontFamily: fontDisp, color: T.txt }}>Sección sin registros todavía</p>
              <p style={{ margin: 0, fontSize: 12.5, color: T.txt3, fontFamily: font }}>El administrador todavía no ha publicado el catálogo de esta empresa.</p>
            </div>
          ) : filtered.length === 0 ? (
            <div style={{ textAlign: "center", padding: "40px 20px", fontSize: 13, color: T.txt3, fontFamily: font }}>
              No hay desarrollos con esos filtros{q && ` para «${q}»`}. Prueba quitar alguno.
            </div>
          ) : (
            <>
              {view === "cards" ? (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(288px, 100%), 1fr))", gap: 12 }}>
                {shown.map((it, idx) => {
                  const c = ticketColor(it.ticket, T);
                  return (
                    <div
                      key={idx}
                      onClick={() => oc(summary(it))}
                      onMouseEnter={(e) => { e.currentTarget.style.borderColor = `${c}55`; e.currentTarget.style.transform = "translateY(-3px)"; e.currentTarget.style.boxShadow = isLight ? "0 8px 24px rgba(15,23,42,0.10)" : "0 12px 30px rgba(0,0,0,0.42)"; }}
                      onMouseLeave={(e) => { e.currentTarget.style.borderColor = T.border; e.currentTarget.style.transform = "translateY(0)"; e.currentTarget.style.boxShadow = isLight ? "0 1px 2px rgba(15,23,42,0.05), 0 4px 14px rgba(15,23,42,0.05)" : "none"; }}
                      style={{
                        display: "flex", flexDirection: "column", gap: 9, padding: "15px 16px",
                        borderRadius: 16, background: isLight ? "#FFFFFF" : "rgba(255,255,255,0.03)",
                        border: `1px solid ${T.border}`, cursor: "pointer",
                        boxShadow: isLight ? "0 1px 2px rgba(15,23,42,0.05), 0 4px 14px rgba(15,23,42,0.05)" : "none",
                        transition: "border-color 0.16s ease, transform 0.16s ease, box-shadow 0.16s ease",
                      }}
                    >
                      {/* Title row */}
                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                        <p style={{ margin: 0, fontSize: 14, fontWeight: 500, color: T.txt, fontFamily: fontDisp, letterSpacing: "-0.02em", lineHeight: 1.25 }}>{it.desarrollo}</p>
                        {it.ticket && <Pill color={c} s isLight={isLight}>{it.ticket}</Pill>}
                      </div>

                      {/* Meta */}
                      {(it.ubicacion || it.clasificacion) && (
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          {it.ubicacion && (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 12, color: T.txt2, fontFamily: font }}>
                              <MapPin size={11} color={T.txt3} /> {canonZona(it.ubicacion)}
                            </span>
                          )}
                          {it.clasificacion && (
                            <span style={{ fontSize: 11, color: T.txt3, fontFamily: font, textTransform: "uppercase", letterSpacing: "0.04em" }}>· {it.clasificacion}</span>
                          )}
                        </div>
                      )}

                      {/* Detail lines */}
                      {(it.tipologia || it.highlights || it.entrega) && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                          {it.tipologia && <span style={{ fontSize: 12, color: T.txt2, fontFamily: font }}>{it.tipologia}</span>}
                          {it.highlights && <span style={{ fontSize: 12, color: T.txt3, fontFamily: font, fontStyle: "italic" }}>“{it.highlights}”</span>}
                          {it.entrega && <span style={{ fontSize: 11.5, color: T.txt3, fontFamily: font }}>Entrega: {it.entrega}</span>}
                        </div>
                      )}

                      {/* Broker / asesor / contacto */}
                      {(it.masterbroker || it.asesor || it.contacto) && (
                        <div style={{ display: "flex", flexDirection: "column", gap: 3, paddingTop: 2 }}>
                          {it.masterbroker && (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: T.txt3, fontFamily: font }}>
                              <Briefcase size={10} /> {it.masterbroker}
                            </span>
                          )}
                          {it.asesor && (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: T.txt3, fontFamily: font }}>
                              <Building2 size={10} /> Asesor: {it.asesor}
                            </span>
                          )}
                          {it.contacto && (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11.5, color: T.txt3, fontFamily: font }}>
                              <Phone size={10} /> {it.contacto}
                            </span>
                          )}
                        </div>
                      )}

                      {/* Actions */}
                      {(it.drive || it.maps) && (
                        <div style={{ display: "flex", gap: 7, marginTop: "auto", paddingTop: 4 }}>
                          {it.drive && (
                            <a href={it.drive} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} style={btnStyle(T.emerald)}>
                              <HardDrive size={12} /> Drive
                            </a>
                          )}
                          {it.maps && (
                            <a href={it.maps} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} style={btnStyle(T.blue)}>
                              <MapIcon size={12} /> Maps
                            </a>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              ) : (
              <div style={{ overflowX: "auto", borderRadius: 12, border: `1px solid ${T.border}` }}>
                <table style={{ width: "100%", minWidth: 960, borderCollapse: "collapse", fontFamily: font }}>
                  <thead>
                    <tr>
                      {["Desarrollo", "Ubicación", "Ticket", "Clase", "Tipología", "Broker / Asesor", "Entrega", "Contacto", "Enlaces"].map((h) => (
                        <th key={h} style={{
                          textAlign: "left", padding: "11px 13px", fontSize: 10.5, fontWeight: 400, color: T.txt3,
                          textTransform: "uppercase", letterSpacing: "0.07em", fontFamily: fontDisp,
                          borderBottom: `1px solid ${T.border}`, whiteSpace: "nowrap",
                          background: isLight ? "rgba(15,23,42,0.03)" : "rgba(255,255,255,0.03)",
                        }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((it, idx) => {
                      const c = ticketColor(it.ticket, T);
                      return (
                        <tr
                          key={idx}
                          onClick={() => oc(summary(it))}
                          onMouseEnter={(e) => (e.currentTarget.style.background = isLight ? "rgba(15,23,42,0.03)" : "rgba(255,255,255,0.025)")}
                          onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                          style={{ cursor: "pointer", transition: "background 0.15s" }}
                        >
                          <td style={{ ...tdBase, color: T.txt, fontWeight: 500, fontFamily: fontDisp, whiteSpace: "normal", minWidth: 150 }}>{it.desarrollo}</td>
                          <td style={tdBase}>
                            {it.ubicacion
                              ? <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}><MapPin size={11} color={T.txt3} />{canonZona(it.ubicacion)}</span>
                              : <span style={{ color: T.txt3 }}>—</span>}
                          </td>
                          <td style={tdBase}>{it.ticket ? <Pill color={c} s isLight={isLight}>{it.ticket}</Pill> : <span style={{ color: T.txt3 }}>—</span>}</td>
                          <td style={{ ...tdBase, textTransform: "uppercase", fontSize: 11.5, letterSpacing: "0.03em" }}>{it.clasificacion || "—"}</td>
                          <td style={tdBase}>{it.tipologia || "—"}</td>
                          <td style={tdBase}>{it.masterbroker || it.asesor || "—"}</td>
                          <td style={tdBase}>{it.entrega || "—"}</td>
                          <td style={{ ...tdBase, maxWidth: 180, overflow: "hidden", textOverflow: "ellipsis" }}>{it.contacto || "—"}</td>
                          <td style={{ ...tdBase }}>
                            <div style={{ display: "flex", gap: 6 }}>
                              {it.drive && <a href={it.drive} target="_blank" rel="noopener noreferrer" title="Carpeta de Drive" onClick={(e) => e.stopPropagation()} style={iconLink(T.emerald)}><HardDrive size={13} /></a>}
                              {it.maps && <a href={it.maps} target="_blank" rel="noopener noreferrer" title="Google Maps" onClick={(e) => e.stopPropagation()} style={iconLink(T.blue)}><MapIcon size={13} /></a>}
                              {!it.drive && !it.maps && <span style={{ color: T.txt3 }}>—</span>}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}

              {filtered.length > limit && (
                <div style={{ textAlign: "center", marginTop: 16 }}>
                  <button
                    onClick={() => setLimit((l) => l + 60)}
                    style={{
                      padding: "10px 20px", borderRadius: 11, cursor: "pointer",
                      background: `${T.accent}14`, border: `1px solid ${T.accent}33`,
                      color: T.accent, fontSize: 12.5, fontWeight: 500, fontFamily: fontDisp,
                    }}
                  >
                    Ver más ({filtered.length - limit} restantes)
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </G>
    </div>
  );
};

export default ERP;
