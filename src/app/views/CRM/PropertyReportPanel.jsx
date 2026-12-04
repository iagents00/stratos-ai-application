import { useState } from "react";
import { descargarArchivo } from "../../../lib/native";
import { initialReportPeriod, propertyReport } from "./property-report";

export default function PropertyReportPanel({ properties, leads, T }) {
  const [property, setProperty] = useState("");
  const [period, setPeriod] = useState(initialReportPeriod);
  const [draft, setDraft] = useState("");
  const field = { display: "grid", gap: 4, minWidth: 0 };
  const input = {
    minHeight: 42, maxWidth: "100%", boxSizing: "border-box", width: "100%", padding: "8px 14px",
    border: `1px solid ${T.border}`, borderRadius: 8, background: T.bg, color: T.txt, font: "inherit",
  };
  const button = { ...input, width: "auto", cursor: "pointer" };
  const updatePeriod = (key, value) => { setPeriod(previous => ({ ...previous, [key]: value })); setDraft(""); };
  return (
    <section aria-label="Informe al propietario" style={{ padding: 16, display: "grid", gap: 12, color: T.txt }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 160px), 1fr))", gap: 10 }}>
        <label style={field}>Propiedad
          <select value={property} onChange={event => { setProperty(event.target.value); setDraft(""); }} style={{ ...input, paddingRight: 30 }}>
            <option value="">Selecciona una propiedad</option>
            {properties.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label style={field}>Desde <input type="date" value={period.from} max={period.to} onChange={e => updatePeriod("from", e.target.value)} style={input} /></label>
        <label style={field}>Hasta <input type="date" value={period.to} min={period.from} onChange={e => updatePeriod("to", e.target.value)} style={input} /></label>
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        <button type="button" disabled={!property || !period.from || !period.to || period.from > period.to}
          onClick={() => setDraft(propertyReport({ property, leads, ...period }))} style={button}>Preparar borrador</button>
        {draft && <button type="button" onClick={() => descargarArchivo(`informe-propiedad-${period.to}.txt`, draft, "text/plain;charset=utf-8")} style={button}>
          Descargar texto
        </button>}
      </div>
      {draft && <textarea aria-label="Borrador para el propietario" rows={12} value={draft} onChange={e => setDraft(e.target.value)} style={{ ...input, resize: "vertical" }} />}
    </section>
  );
}
