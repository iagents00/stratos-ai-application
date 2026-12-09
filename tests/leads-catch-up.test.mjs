import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mergeChangedLeads, LEADS_STALE_EVENT } from '../src/lib/leads-catch-up.js';

const lead = (id, created_at, extra = {}) => ({ id, created_at, ...extra });

test('a client created while realtime was disconnected appears on top after the catch-up', () => {
  const old = [lead('b', '2026-12-09T20:00:00Z'), lead('a', '2026-12-09T19:00:00Z')];
  const manuel = lead('m', '2026-12-09T21:54:29Z', { stage: 'Zoom Agendado' });
  const next = mergeChangedLeads(old, [manuel]);
  assert.deepEqual(next.map(l => l.id), ['m', 'b', 'a']);
});

test('changed rows replace their old copy in place and trashed rows leave the board', () => {
  const a = lead('a', '2026-12-09T19:00:00Z', { stage: 'Contáctame Ya' });
  const b = lead('b', '2026-12-09T20:00:00Z');
  const moved = { ...a, stage: 'Zoom Agendado' };
  const next = mergeChangedLeads([b, a], [moved], ['b']);
  assert.deepEqual(next, [moved]);
});

test('nothing new keeps the same array so the board does not re-render', () => {
  const a = lead('a', '2026-12-09T19:00:00Z');
  const prev = [a];
  assert.equal(mergeChangedLeads(prev, [a], []), prev);
  assert.equal(mergeChangedLeads(prev, [], ['missing']), prev);
});

test('the portfolio catches up after reconnecting, on return to the app and when the Copilot answers', () => {
  const app = readFileSync('src/app/App.jsx', 'utf8');
  assert.match(app, /if \(joinedOnce\) scheduleCatchUp\(0\)/);
  assert.match(app, /document\.addEventListener\('visibilitychange', onLeadsVisibility\)/);
  assert.match(app, /document\.removeEventListener\('visibilitychange', onLeadsVisibility\)/);
  assert.match(app, /window\.removeEventListener\(LEADS_STALE_EVENT, onLeadsStale\)/);
  const copilot = readFileSync('src/app/views/Copilot.jsx', 'utf8');
  assert.match(copilot, /announceLeadsChanged\(\);/);
  assert.equal(LEADS_STALE_EVENT, 'stratos:leads-stale');
});
