import test from "node:test";
import assert from "node:assert/strict";
import { followUpState } from "../src/app/views/CRM/follow-up.js";
import { propertyReport } from "../src/app/views/CRM/property-report.js";

test("follow-up filters use real dates and disregard a leftover date on completed actions", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  assert.equal(followUpState({ nextAction: "", next_action_at: "2026-12-01" }, now), "missing");
  assert.equal(followUpState({ next_action: "Llamar", next_action_date: "Hoy" }, now), "unscheduled");
  assert.equal(followUpState({ next_action: "Llamar", next_action_at: "2026-12-04T09:00:00Z" }, now), "overdue");
  assert.equal(followUpState({ nextAction: "Llamar", nextActionDate: "2026-12-05 10:00" }, now), "scheduled");
});

test("owner report uses only dated activity linked to the property and omits CRM notes", () => {
  const leads = [
    { p: " Villa Tulum ", created_at: "2026-12-03T18:00:00Z", notas: "dato privado", actionHistory: [
      { type: "seguimiento", created_at: "2026-12-03T18:00:00Z" },
      { type: "etapa", action: "Etapa: Contactado → Visita Agendada", created_at: "2026-12-04T18:00:00Z" },
      { type: "seguimiento", created_at: "2026-10-03T18:00:00Z" },
    ] },
    { project: "Otra propiedad", created_at: "2026-12-03T18:00:00Z" },
    { project: "Villa Tulum", created_at: "2026-12-03T18:00:00Z", deleted_at: "2026-12-04" },
  ];
  const report = propertyReport({ property: "Villa Tulum", leads, from: "2026-12-01", to: "2026-12-31" });
  assert.match(report, /Consultas nuevas vinculadas: 1/);
  assert.match(report, /Seguimientos con registro fechado: 1/);
  assert.match(report, /Cambios registrados a Visita Agendada: 1/);
  assert.doesNotMatch(report, /dato privado|Otra propiedad/);
});

test("property choices omit duplicate names that would merge unrelated activity", async () => {
  const { uniqueCatalogNames } = await import("../src/app/views/CRM/property-report.js");
  assert.deepEqual(uniqueCatalogNames([
    { desarrollo: "Villa Tulum " }, { desarrollo: " villa  tulum" }, { desarrollo: "Terreno Tequila" }, {},
  ]), ["Terreno Tequila"]);
});
