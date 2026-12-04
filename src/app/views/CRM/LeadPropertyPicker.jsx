import { useState } from "react";
import { useAuth } from "../../../hooks/useAuth";
import { readAllRows } from "../../../lib/read-all-rows.js";
import { supabase } from "../../../lib/supabase";
import { uniqueCatalogNames } from "./property-report.js";

export default function LeadPropertyPicker({ lead, onSaved, T }) {
  const { user } = useAuth();
  const organizationId = user?.organizationId;
  const current = lead.project ?? lead.p ?? null;
  const [catalog, setCatalog] = useState(null);
  const [selected, setSelected] = useState("");
  const [status, setStatus] = useState("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const busy = status === "loading" || status === "saving";
  const control = {
    minHeight: 42, padding: "0 13px", borderRadius: 8, background: T.glass,
    border: `1px solid ${T.border}`, color: T.txt, font: "inherit",
  };

  const openCatalog = async () => {
    if (busy) return;
    setStatus("loading");
    setErrorMessage("");
    const { data, error } = await readAllRows(() => supabase.from("catalogo_proyectos")
      .select("id,desarrollo").eq("organization_id", organizationId).eq("visible", true).order("id"));
    if (error) {
      setErrorMessage("No se pudo abrir el catálogo. Puedes reintentar.");
    } else {
      const names = uniqueCatalogNames(data);
      setSelected(names.includes(current) ? current : "");
      setCatalog(names);
    }
    setStatus("idle");
  };

  const save = async () => {
    if (busy || !selected || selected === current || !catalog?.includes(selected)) return;
    setStatus("saving");
    setErrorMessage("");
    try {
      const query = supabase.from("leads").update({ project: selected })
        .eq("organization_id", organizationId).eq("id", lead.id).is("deleted_at", null);
      const { data, error } = await (current === null ? query.is("project", null) : query.eq("project", current))
        .select("id,organization_id,project,updated_at").maybeSingle();
      if (error || data?.id !== lead.id || data.organization_id !== organizationId || data.project !== selected) {
        throw new Error("property_save_unconfirmed");
      }
      onSaved(data);
      setCatalog(null);
      setStatus("saved");
    } catch {
      setErrorMessage("No se confirmó el cambio. Si otra persona actualizó la ficha, vuelve a abrirla antes de reintentar.");
      setStatus("idle");
    }
  };

  if (!organizationId || user?.isDemo || user?._offline || !onSaved) return null;
  return (
    <section aria-label="Propiedad vinculada" style={{ display: "grid", gap: 8, color: T.txt, fontSize: 13 }}>
      <div><strong>Propiedad vinculada</strong>{current && <div>{current}</div>}</div>
      {catalog === null ? (
        <button type="button" disabled={busy} onClick={openCatalog} style={{ ...control, justifySelf: "start" }}>
          {busy ? "Cargando catálogo…" : current ? "Cambiar propiedad" : "Vincular del catálogo"}
        </button>
      ) : catalog.length === 0 ? (
        <div>No hay propiedades con nombre único en el catálogo.</div>
      ) : (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          <select aria-label="Propiedad del catálogo" value={selected} disabled={busy}
            onChange={event => setSelected(event.target.value)} style={{ ...control, paddingRight: 28, flex: "1 1 170px", maxWidth: "100%" }}>
            <option value="">Selecciona una propiedad</option>
            {catalog.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
          <button type="button" disabled={busy || !selected || selected === current} onClick={save} style={control}>
            {busy ? "Guardando…" : "Guardar vínculo"}
          </button>
        </div>
      )}
      {errorMessage && <div role="alert">{errorMessage}</div>}
      {status === "saved" && <div role="status">Propiedad vinculada.</div>}
    </section>
  );
}
