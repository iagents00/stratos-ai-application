import { dateInputValue, resolveDateRange, timestampInRange } from "./date-range.js";

const propertyKey = name => String(name || "").normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase("es-MX");

export function uniqueCatalogNames(rows) {
  const counts = new Map();
  for (const row of rows) {
    const key = propertyKey(row.desarrollo);
    if (!key) continue;
    const previous = counts.get(key);
    counts.set(key, { name: row.desarrollo.trim(), count: (previous?.count ?? 0) + 1 });
  }
  return [...counts.values()].filter(row => row.count === 1).map(row => row.name)
    .sort((left, right) => left.localeCompare(right, "es-MX"));
}

export function propertyReport({ property, leads, from, to }) {
  if (!propertyKey(property) || !from || !to || from > to) return "";
  const range = resolveDateRange("custom", from, to);
  const linked = leads.filter(lead => !lead.deleted_at && propertyKey(lead.p ?? lead.project) === propertyKey(property));
  const received = linked.filter(lead => timestampInRange(lead.created_at, range)).length;
  let followUps = 0;
  let visits = 0;
  for (const lead of linked) {
    for (const event of lead.actionHistory ?? []) {
      if (!timestampInRange(event.created_at, range)) continue;
      if (event.type === "seguimiento" || event.type === "followup") followUps++;
      if (/^(?:Etapa:\s*.+?\s*(?:→|->)\s*)?Visita Agendada$/i.test(String(event.action).trim())) visits++;
    }
  }
  return [
    `Informe de actividad · ${property}`,
    `Periodo: ${from} a ${to}`,
    "",
    `Consultas nuevas vinculadas: ${received}`,
    `Seguimientos con registro fechado: ${followUps}`,
    `Cambios registrados a Visita Agendada: ${visits}`,
    "",
    linked.length
      ? "Fuente: fichas vinculadas por nombre de propiedad y actividad fechada en Stratos."
      : "Todavía no hay fichas vinculadas a esta propiedad en el CRM.",
    "Los totales reflejan la actividad registrada en Stratos.",
    "",
    "Observaciones y próximos pasos",
    "Completar antes de compartir.",
  ].join("\n");
}

export function initialReportPeriod(now = new Date()) {
  return { from: dateInputValue(new Date(now.getFullYear(), now.getMonth(), 1)), to: dateInputValue(now) };
}
