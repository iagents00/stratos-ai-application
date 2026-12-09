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
  clarification: '', zoom_link_requested: true, continues_pending: false,
};

test('voice transcription and typed input reach the same structured CRM path with the complete current message', async () => {
  const source = readFileSync('supabase/functions/copilot-deliver/index.ts', 'utf8').replace(/^import .*;\r?\n/gm, '');
  let handler;
  const calls = [];
  const context = { timezone: 'America/Cancun', pipeline: ['Contáctame Ya', 'Zoom Agendado'], history: [], pending: [] };
  const actor = { organization_id: '00000000-0000-0000-0000-000000000001', profile_id: 'own-user', chat_id: -1, crm_context_enabled: true };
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

test('the planner retries temporary provider failures once and tolerates a long transcription', async () => {
  const text = dictation + (' Hay más detalles del Discovery y del viaje, sin más órdenes.'.repeat(200));
  let attempts = 0;
  const result = await planCrmTurn({ key: 'mock-key', text, context: {}, fetcher: async (_url, request) => {
    assert.equal(JSON.parse(JSON.parse(request.body).input).mensaje_actual, text);
    if (++attempts === 1) return Response.json({}, { status: 429 });
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(plan) }] }] });
  } });
  assert.deepEqual(result, plan);
  assert.equal(attempts, 2);
  attempts = 0;
  await assert.rejects(planCrmTurn({ key: 'mock-key', text, context: {}, fetcher: async () => {
    attempts++;
    return Response.json({}, { status: 401 });
  } }), { status: 401 });
  assert.equal(attempts, 1);
});

test('a lost write response recovers the authenticated receipt without replaying writes', async () => {
  const source = readFileSync('supabase/functions/copilot-deliver/index.ts', 'utf8').replace(/^import .*;\r?\n/gm, '');
  let handler;
  let attemptedWrites = 0;
  let readbacks = 0;
  const actor = { organization_id: '00000000-0000-0000-0000-000000000001', profile_id: 'own-user', chat_id: -1, crm_context_enabled: true };
  const requestId = '30000000-0000-4000-8000-000000000001';
  const saved = { ok: true, reply: { text: 'Guardé la nota y el recordatorio.' } };
  runInNewContext(stripTypeScriptTypes(source), {
    routes, classifyDelivery, failure, isRegistrationAcceptance, Response, AbortSignal, console,
    planCrmTurn: async () => plan,
    Deno: { env: { get: k => ({ SB_URL: 'https://db.invalid', SB_ANON_KEY: 'public', SB_SERVICE_ROLE_KEY: 'service', OPENAI_API_KEY: 'mock-key' }[k]) }, serve: h => { handler = h; } },
    fetch: async (url, options) => {
      switch (url.split('/').at(-1)) {
        case 'copilot_ingress_actor': return Response.json(actor);
        case 'copilot_delivery_begin': return Response.json({ run: true, id: requestId });
        case 'copilot_delivery_waiting': return Response.json(false);
        case 'fn_copilot_crm_turn_context': return Response.json({ history: [] });
        case 'fn_copilot_apply_crm_turn': attemptedWrites++; throw new Error('Connection lost after commit');
        case 'fn_copilot_delivery_finish': return Response.json(false);
        case 'copilot_delivery_status':
          assert.equal(options.headers.Authorization, 'Bearer user');
          assert.equal(JSON.parse(options.body).p_id, requestId);
          readbacks++;
          return Response.json({ status: 'completed', response: saved });
        default: throw new Error('Unexpected fallback for an uncertain write');
      }
    },
  });
  const response = await handler({ method: 'POST', headers: new Headers({ Authorization: 'Bearer user' }),
    json: async () => ({ route: 'crm', chat_id: actor.chat_id, request_id: requestId, text: dictation }) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ...saved, persisted: true, request_id: requestId });
  assert.equal(attemptedWrites, 1);
  assert.equal(readbacks, 1);
});

test('an open registration continues on its draft instead of searching for an existing lead', async () => {
  const source = readFileSync('supabase/functions/copilot-deliver/index.ts', 'utf8').replace(/^import .*;\r?\n/gm, '');
  let handler;
  const calls = [];
  const actor = { organization_id: '410570d9-2ce4-46eb-b77b-4a732861e238', profile_id: 'gerardo', chat_id: -9001, crm_context_enabled: true };
  const text = 'Próxima acción es buscar las propiedades y presentarlas en un lapso o mayor de una semana a la cliente Flor Nogueda';
  const requestId = '30000000-0000-4000-8000-000000000003';
  runInNewContext(stripTypeScriptTypes(source), {
    routes, classifyDelivery, failure, isRegistrationAcceptance, Response, AbortSignal, console,
    planCrmTurn: async () => { throw new Error('An open registration should use its draft'); },
    Deno: { env: { get: k => ({ SB_URL: 'https://db.invalid', SB_ANON_KEY: 'public', SB_SERVICE_ROLE_KEY: 'service', OPENAI_API_KEY: 'mock-key' }[k]) }, serve: h => { handler = h; } },
    fetch: async (url, options) => {
      const method = url.split('/').at(-1);
      calls.push(method);
      const args = JSON.parse(options.body);
      if (method === 'copilot_ingress_actor') return Response.json(actor);
      if (method === 'copilot_delivery_begin') return Response.json({ run: true, id: args.p_id });
      if (method === 'copilot_delivery_waiting') return Response.json(false);
      if (method === 'fn_copilot_crm_turn_context') return Response.json({ registration: { name: 'Flor Nogueda', payload: { _ready: false }, next_action_at: '2040-12-20T20:00:00Z' } });
      if (method === 'bot_stage_create_lead_pre_tarjeta') {
        assert.equal(args.p_telegram_chat_id, actor.chat_id);
        assert.equal(args.p_args.name, 'Flor Nogueda');
        assert.equal(args.p_args.next_action_at, '2040-12-20T20:00:00Z');
        assert.equal(args.p_args.next_action, 'buscar las propiedades y presentarlas en un lapso o mayor de una semana');
        return Response.json({ ok: true, reply: { text: 'Anoté la próxima acción para Flor Nogueda. ¿Para qué fecha y hora la agendo?' } });
      }
      if (method === 'fn_copilot_delivery_finish') return Response.json(true);
      throw new Error('Unexpected route ' + method);
    },
  });
  const response = await handler({ method: 'POST', headers: new Headers({ Authorization: 'Bearer user' }),
    json: async () => ({ route: 'crm', chat_id: actor.chat_id, request_id: requestId, text }) });
  assert.equal(response.status, 200);
  const saved = await response.json();
  assert.match(saved.reply.text, /¿Para qué fecha y hora/, JSON.stringify({ saved, calls }));
  assert.deepEqual(calls, ['copilot_ingress_actor', 'copilot_delivery_begin', 'copilot_delivery_waiting', 'fn_copilot_crm_turn_context', 'bot_stage_create_lead_pre_tarjeta', 'fn_copilot_delivery_finish']);
});
