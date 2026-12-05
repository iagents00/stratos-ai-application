import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { planCrmTurn } from '../supabase/functions/copilot-deliver/crm-turn.mjs';
import { routes, classifyDelivery, failure, isRegistrationAcceptance } from '../supabase/functions/copilot-deliver/delivery.mjs';

const dictation = 'Me llegó Nicolás barrón o algo así. Es de California y busca second home o unidad de negocio. Quiere viajar al Caribe en marzo o abril. Presupuesto 400 mil dólares, 30% de enganche. Agenda el Zoom el lunes a las 12 de California, tres de la tarde en Cancún. Recuérdame un día antes y una hora antes. Pásalo al siguiente ciclo, guárdame el Discovery. Busca villas de tres recámaras o un departamento cerca de la playa. Hay que mandar la liga de Zoom.';
const plan = {
  actions: [
    { kind: 'note', evidence: 'guárdame el Discovery', reference: 'Nicolás', text: 'Second home o unidad de negocio. Viaje en marzo o abril. USD 400 000 y 30% de enganche. Villa de tres recámaras o departamento cerca de la playa.' },
    { kind: 'move', evidence: 'Pásalo al siguiente ciclo', reference: 'Nicolás', stage: 'Zoom Agendado', local_time: '2026-12-07T12:00', timezone: 'America/Los_Angeles' },
    { kind: 'reminder', evidence: 'Recuérdame un día antes y una hora antes', reference: 'Nicolás', text: 'Zoom con Nicolás', local_time: '2026-12-07T12:00', timezone: 'America/Los_Angeles', before_days: 1 },
    { kind: 'reminder', evidence: 'Recuérdame un día antes y una hora antes', reference: 'Nicolás', text: 'Zoom con Nicolás', local_time: '2026-12-07T12:00', timezone: 'America/Los_Angeles', before_minutes: 60 },
  ],
  clarification: '', zoom_link_requested: true,
};

test('voice transcription and typed input reach the same structured CRM path with the complete current message', async () => {
  const source = readFileSync('supabase/functions/copilot-deliver/index.ts', 'utf8').replace(/^import .*;\r?\n/gm, '');
  let handler;
  const calls = [];
  const context = { timezone: 'America/Cancun', pipeline: ['Contáctame Ya', 'Zoom Agendado'], history: [], pending: [] };
  const actor = { organization_id: '00000000-0000-0000-0000-000000000001', profile_id: 'own-user', chat_id: -1 };
  const requestId = '30000000-0000-4000-8000-000000000001';
  runInNewContext(stripTypeScriptTypes(source), {
    routes, classifyDelivery, failure, isRegistrationAcceptance, Response, AbortSignal, console,
    planCrmTurn: (args) => planCrmTurn({ ...args, now: new Date('2026-12-05T17:30:00Z'), fetcher: async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      const body = JSON.parse(options.body);
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      assert.deepEqual(JSON.parse(body.input), { ahora: '2026-12-05T17:30:00.000Z', contexto: context, mensaje_actual: dictation });
      return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(plan) }] }] });
    } }),
    Deno: { env: { get: k => ({ SB_URL: 'https://db.invalid', SB_ANON_KEY: 'public', SB_SERVICE_ROLE_KEY: 'service', OPENAI_API_KEY: 'mock-key' }[k]) }, serve: h => { handler = h; } },
    fetch: async (url, options) => {
      const method = url.split('/').at(-1);
      calls.push(method);
      const args = JSON.parse(options.body);
      if (method === 'copilot_ingress_actor') return Response.json(actor);
      if (method === 'copilot_delivery_begin') return Response.json({ run: true, id: args.p_id });
      if (method === 'copilot_delivery_waiting') return Response.json(false);
      if (method === 'fn_copilot_crm_turn_context') return Response.json(context);
      if (method === 'fn_copilot_apply_crm_turn') {
        assert.equal(args.p_actor, actor.profile_id);
        assert.equal(args.p_id, requestId);
        assert.equal(args.p_text, dictation);
        assert.deepEqual(args.p_plan, plan);
        return Response.json({ ok: true, reply: { text: 'Guardé la nota, agendé el Zoom y programé 2 avisos. La liga queda pendiente.' } });
      }
      throw new Error('Unexpected route ' + method);
    },
  });
  const response = await handler({ method: 'POST', headers: new Headers({ Authorization: 'Bearer user' }),
    json: async () => ({ route: 'crm', chat_id: actor.chat_id, request_id: requestId, text: dictation }) });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).persisted, true);
  assert.deepEqual(calls, ['copilot_ingress_actor', 'copilot_delivery_begin', 'copilot_delivery_waiting', 'fn_copilot_crm_turn_context', 'fn_copilot_apply_crm_turn']);
});
