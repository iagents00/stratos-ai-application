import { parseFechaToTime } from "../../../lib/utils.js";

export function followUpState(lead, now) {
  if (!String(lead.nextAction ?? lead.next_action ?? "").trim()) return "missing";
  const date = parseFechaToTime(lead.next_action_at)
    ?? parseFechaToTime(lead.next_action_date)
    ?? parseFechaToTime(lead.nextActionDate);
  if (date === null) return "unscheduled";
  return date < now ? "overdue" : "scheduled";
}
