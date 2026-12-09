/**
 * Realtime only delivers what happens while the socket is connected. A phone
 * that locks, switches apps or loses signal reconnects without the changes it
 * missed: a client the Copilot registered, a lead from WhatsApp. The app then
 * reads the rows that changed in the meantime and merges them with this.
 */

// How far back a catch-up reads, beyond the last moment it knows it was current.
export const CATCH_UP_MARGIN_MS = 2 * 60 * 1000;
// A gap with more changes than this is read again in full.
export const CATCH_UP_LIMIT = 500;
// Any screen that just changed the CRM on the server (the Copilot) announces it.
export const LEADS_STALE_EVENT = 'stratos:leads-stale';

export function announceLeadsChanged() {
  try { window.dispatchEvent(new Event(LEADS_STALE_EVENT)); } catch (_) { /* no window: nothing listens */ }
}

const createdAt = (lead) => {
  const time = Date.parse(lead?.created_at ?? '');
  return Number.isFinite(time) ? time : 0;
};

/**
 * Applies rows read after a gap to the portfolio on screen.
 * - `fresh`: normalized rows that are active (deleted_at is null).
 * - `removedIds`: ids that were sent to the trash during the gap.
 * Returns `prev` itself when nothing changed, so React does not re-render.
 */
export function mergeChangedLeads(prev, fresh, removedIds = []) {
  const removed = new Set(removedIds);
  const pending = new Map(fresh.map(row => [row.id, row]));
  let changed = false;
  const next = [];
  for (const lead of prev) {
    if (removed.has(lead.id)) { changed = true; continue; }
    const row = pending.get(lead.id);
    if (row) {
      pending.delete(lead.id);
      if (row !== lead) changed = true;
      next.push(row);
    } else {
      next.push(lead);
    }
  }
  if (pending.size === 0) return changed ? next : prev;
  // The portfolio is ordered by arrival, newest first: new rows go on top.
  const added = [...pending.values()].sort((a, b) => createdAt(b) - createdAt(a));
  return [...added, ...next];
}
