import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import { planCrmTurn } from '../supabase/functions/copilot-deliver/crm-turn.mjs';
import { planRegistrationTurn, registrationArgs } from '../supabase/functions/copilot-deliver/registration-turn.mjs';
import { MODELS, modelRequest } from '../supabase/functions/copilot-deliver/model.mjs';
import { cleanActionText } from '../supabase/functions/copilot-deliver/action-text.mjs';
import { planAssistantTurn, composeAssistantReply, engineOwnsTurn, repliesToAssistant, cleanReply, assistantContext } from '../supabase/functions/copilot-deliver/assistant-turn.mjs';
import { wantsDayPlan, planDayTurn } from '../supabase/functions/copilot-deliver/plan-turn.mjs';
import { routes, classifyDelivery, failure, isRegistrationAcceptance, isBareAnswer } from '../supabase/functions/copilot-deliver/delivery.mjs';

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
    routes, classifyDelivery, failure, isRegistrationAcceptance, isBareAnswer, repliesToAssistant, wantsDayPlan, planRegistrationTurn, registrationArgs, Response, AbortSignal, console,
    planCrmTurn: (args) => planCrmTurn({ ...args, now: new Date('2026-12-05T17:30:00Z'), fetcher: async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      const body = JSON.parse(options.body);
      assert.equal(body.store, false);
      assert.equal(body.text.format.strict, true);
      const input = JSON.parse(body.input);
      assert.equal(input.ahora, '2026-12-05T17:30:00.000Z');
      assert.match(input.ahora_local, /sábado, 5 de diciembre de 2026.*12:30/);
      assert.equal(input.proximos_dias[2], 'lunes 2026-12-07');
      assert.deepEqual(input.contexto, context);
      assert.equal(input.mensaje_actual, dictation);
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

test('the planner moves to the second model after a temporary failure and tolerates a long transcription', async () => {
  const text = dictation + (' Hay más detalles del Discovery y del viaje, sin más órdenes.'.repeat(200));
  let attempts = 0;
  const result = await planCrmTurn({ key: 'mock-key', text, context: {}, wait: async () => {}, fetcher: async (_url, request) => {
    assert.equal(JSON.parse(JSON.parse(request.body).input).mensaje_actual, text);
    if (++attempts === 1) return Response.json({}, { status: 429 });
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(plan) }] }] });
  } });
  assert.deepEqual(result, plan);
  assert.equal(attempts, 2);
  attempts = 0;
  await assert.rejects(planCrmTurn({ key: 'mock-key', text, context: {}, wait: async () => {}, fetcher: async () => {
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
    routes, classifyDelivery, failure, isRegistrationAcceptance, isBareAnswer, repliesToAssistant, wantsDayPlan, planRegistrationTurn, registrationArgs, Response, AbortSignal, console,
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


const emptyPlan = { intent: 'other', new_person: false, name: '', phone: '', email: '', business: '', stage: '', project: '', campaign: '', advisor: '',
  budget_amount: 0, budget_currency: '', no_budget: false, notes: '', next_action: '', pending: '', time_for: '', local_time: '', timezone: '', in_minutes: 0 };
const elenaDraft = { name: 'Elena Prueba', payload: { name: 'Elena Prueba', phone: '5500001234', stage: 'RS Contactado' } };

async function runTurn({ text, context, plan: registrationPlan, crmPlan, answers = {}, model = [], now, timezone, route = 'crm', crm = true }) {
  const source = readFileSync('supabase/functions/copilot-deliver/index.ts', 'utf8').replace(/^import .*;\r?\n/gm, '');
  let handler;
  const calls = [];
  const actor = { organization_id: '410570d9-2ce4-46eb-b77b-4a732861e238', profile_id: 'own-user', chat_id: -9001, crm_context_enabled: crm };
  // What the assistant's model was asked, and which interpreters ran.
  const asked = [], planners = [];
  const fetcher = async (url, options) => {
    const body = JSON.parse(options.body);
    asked.push({ name: body.text.format.name, input: JSON.parse(body.input), instructions: body.instructions });
    return Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(model.shift()) }] }] });
  };
  const quiet = async () => {};
  runInNewContext(stripTypeScriptTypes(source), {
    routes, classifyDelivery, failure, isRegistrationAcceptance, isBareAnswer, repliesToAssistant, wantsDayPlan, registrationArgs, Response, AbortSignal, setTimeout, clearTimeout,
    console: { error() {}, warn() {} },
    planRegistrationTurn: async () => { planners.push('registro'); if (registrationPlan instanceof Error) throw registrationPlan; return { ...emptyPlan, ...registrationPlan }; },
    planCrmTurn: async () => { planners.push('crm'); if (crmPlan instanceof Error) throw crmPlan; return crmPlan; },
    planAssistantTurn: args => planAssistantTurn({ ...args, fetcher, wait: quiet }),
    composeAssistantReply: args => composeAssistantReply({ ...args, fetcher, wait: quiet }),
    engineOwnsTurn,
    planDayTurn: args => planDayTurn({ ...args, now, fetcher, wait: quiet }),
    Deno: { env: { get: k => ({ SB_URL: 'https://db.invalid', SB_ANON_KEY: 'public', SB_SERVICE_ROLE_KEY: 'service', OPENAI_API_KEY: 'mock-key' }[k]) }, serve: h => { handler = h; } },
    fetch: async (url, options) => {
      const method = url.split('/').at(-1);
      const args = JSON.parse(options.body);
      calls.push({ method, args, token: options.headers.Authorization });
      if (method === 'copilot_ingress_actor') return Response.json(actor);
      if (method === 'copilot_delivery_begin') return Response.json({ run: true, id: args.p_id });
      if (method === 'copilot_delivery_waiting') return Response.json(false);
      if (method === 'fn_copilot_crm_turn_context') return Response.json({ history: [], ...context });
      if (method === 'fn_copilot_day_context' && !(method in answers)) return Response.json(null);
      if (method === 'fn_copilot_delivery_finish') return Response.json(true);
      if (answers[method] instanceof Response) return answers[method];
      return Response.json(method in answers ? answers[method] : { ok: true, reply: { text: method } });
    },
  });
  const response = await handler({ method: 'POST', headers: new Headers({ Authorization: 'Bearer user' }),
    json: async () => ({ route, chat_id: actor.chat_id, request_id: '30000000-0000-4000-8000-000000000003', text, timezone }) });
  return { calls, asked, planners, body: await response.json(), call: name => calls.find(c => c.method === name) };
}

test('a follow-up with a date completes the open draft instead of searching for an existing client', async () => {
  const turn = await runTurn({ text: 'Regístrala para el lunes 14 de diciembre a las 12 del mediodía',
    context: { registration: elenaDraft, crm_intent: false, registration_intent: true },
    plan: { intent: 'register', next_action: 'Buscar propiedades y presentarlas', time_for: 'next_action', local_time: '2026-12-14T12:00' } });
  const { p_args } = turn.call('bot_stage_create_lead').args;
  assert.equal(p_args.name, 'Elena Prueba');
  assert.equal(p_args._merge_pending, true);
  assert.equal(p_args.local_time, '2026-12-14T12:00');
  assert.equal(p_args.next_action, 'Buscar propiedades y presentarlas');
  assert.equal(turn.call('copilot-transcribe'), undefined);
});

test('a natural acceptance confirms as the signed-in person and a rejection reason reaches them', async () => {
  const question = { ok: false, needs_input: 'date', reply: { text: 'Todavía no lo registré. ¿Cuándo es?' } };
  const turn = await runTurn({ text: 'sí, regístrala así por favor', context: { registration: elenaDraft, crm_intent: false }, plan: { intent: 'confirm' },
    answers: { copilot_confirm_registration: question } });
  assert.equal(turn.call('copilot_confirm_registration').token, 'Bearer user');
  assert.equal(turn.body.reply.text, question.reply.text);
  assert.equal(turn.call('fn_copilot_delivery_finish').args.p_status, 'completed');
});

test('another topic leaves the draft untouched and reaches its own engine', async () => {
  const query = await runTurn({ text: '¿Qué tengo hoy?', context: { registration: elenaDraft, crm_intent: false }, plan: { intent: 'other' } });
  assert.ok(query.call('copilot-transcribe'));
  assert.equal(query.call('bot_stage_create_lead'), undefined);
  const crm = await runTurn({ text: 'De Mario Ejemplo agrega próxima acción', context: { registration: elenaDraft, crm_intent: true }, plan: { intent: 'other' }, crmPlan: plan });
  assert.ok(crm.call('fn_copilot_apply_crm_turn'));
});

test('a saturated or unpaid interpreter hands the turn to the original engine instead of failing', async () => {
  const down = Object.assign(new Error('busy'), { status: 429, planning: true });
  const fresh = await runTurn({ text: 'Registra a Dana', context: { registration_intent: true, crm_intent: false }, plan: down });
  assert.ok(fresh.call('copilot-transcribe'));
  const unpaid = Object.assign(new Error('Model quota exhausted'), { status: 429, quota: true, final: true, planning: true });
  // A registration that also looks like a CRM order: both interpreters are out of credit.
  const both = await runTurn({ text: 'Registra a Dana, 998 000 0000, próxima acción Zoom mañana a las 3', context: { registration_intent: true, crm_intent: true }, plan: unpaid, crmPlan: unpaid });
  assert.ok(both.call('copilot-transcribe'));
  assert.equal(both.call('fn_copilot_apply_crm_turn'), undefined);
  const crm = await runTurn({ text: 'Pon próxima acción', context: { crm_intent: true }, crmPlan: down });
  assert.ok(crm.call('copilot-transcribe'));
  assert.equal(crm.call('fn_copilot_apply_crm_turn'), undefined);
  assert.doesNotMatch(crm.body.reply.text ?? '', /no está disponible/);
});

test('card arguments keep only dictated phones, real names and the appointment date', () => {
  const context = { appointment_stages: ['RS Reunión'], history: [{ role: 'user', text: 'su número es más 1-202-555-0173' }, { role: 'ai', text: 'Tel 5500000000' }] };
  const args = extra => registrationArgs({ plan: { ...emptyPlan, intent: 'register', name: 'Dana', ...extra }, text: 'Da de alta a Dana', context });
  assert.equal(args({ phone: '+12025550173' }).phone, '+12025550173');
  assert.equal(args({ phone: '5500000000' }).phone, undefined);
  assert.equal(args({ name: 'Nuevo Cliente' }).name, undefined);
  const message = { stage: 'RS Reunión', next_action: 'Mandar mensaje', local_time: '2026-12-09T10:00' };
  assert.equal(args({ ...message, time_for: 'next_action' }).local_time, undefined);
  assert.equal(args({ ...message, time_for: 'appointment' }).local_time, '2026-12-09T10:00');
  const other = registrationArgs({ plan: { ...emptyPlan, new_person: true, name: 'Dana' }, text: 'Dana', context: { ...context, registration: elenaDraft } });
  assert.equal(other._new_draft, true); assert.equal(other._merge_pending, undefined);
});

test('the interpreter cannot accept a draft that does not exist and each attempt uses another model', async () => {
  const models = [];
  const result = await planRegistrationTurn({ key: 'k', text: 'sí', context: {}, wait: async () => {}, fetcher: async (_url, request) => {
    models.push(JSON.parse(request.body).model);
    if (models.length === 1) return Response.json({}, { status: 404 });
    return Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify({ ...emptyPlan, intent: 'confirm' }) }] }] });
  } });
  assert.equal(result.intent, 'other');
  assert.deepEqual(models, MODELS);
});

test('an exhausted balance stops at once instead of trying every model', async () => {
  const models = [];
  await assert.rejects(planRegistrationTurn({ key: 'k', text: 'x', context: {}, wait: async () => {}, fetcher: async (_url, request) => {
    models.push(JSON.parse(request.body).model);
    return Response.json({ error: { code: 'credit_balance_exhausted' } }, { status: 429 });
  } }), error => error.quota === true && error.planning === true && error.status === 429);
  assert.deepEqual(models, [MODELS[0]]);
});

test('sample evaluations are rejected for a signed-in person', async () => {
  const source = readFileSync('supabase/functions/copilot-deliver/index.ts', 'utf8').replace(/^import .*;\r?\n/gm, '');
  let handler;
  let evaluated = 0;
  runInNewContext(stripTypeScriptTypes(source), { Response, atob, planRegistrationTurn: async () => { evaluated++; return { intent: 'other' }; },
    Deno: { env: { get: k => ({ SB_SERVICE_ROLE_KEY: 'service' }[k] ?? 'x') }, serve: h => { handler = h; } } });
  const jwt = role => 'Bearer x.' + Buffer.from(JSON.stringify({ role })).toString('base64url') + '.sig';
  for (const token of ['Bearer user', jwt('anon'), jwt('authenticated')]) {
    const response = await handler({ method: 'POST', headers: new Headers({ Authorization: token }), json: async () => ({ evaluate: 'registration', text: 'x' }) });
    assert.equal(response.status, 403, token);
  }
  assert.equal(evaluated, 0);
  const allowed = await handler({ method: 'POST', headers: new Headers({ Authorization: jwt('service_role') }), json: async () => ({ evaluate: 'registration', text: 'x', context: {}, now: '2026-12-08T00:00:00Z' }) });
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), { plan: { intent: 'other' } });
});

test('a turn the interpreter cannot act on goes to the original engine; a question or an action stays', async () => {
  const empty = { actions: [], clarification: '', zoom_link_requested: false, continues_pending: false };
  const query = await runTurn({ text: 'Pásame el estatus de Andy en propuesta enviada', context: { crm_intent: true }, crmPlan: empty });
  assert.ok(query.call('copilot-transcribe'));
  assert.equal(query.call('fn_copilot_apply_crm_turn'), undefined);
  const asks = await runTurn({ text: 'Lo de Flor, llamarle', context: { crm_intent: true },
    crmPlan: { ...empty, clarification: '¿Lo guardo como nota de Flor o como su próxima acción?' } });
  assert.ok(asks.call('fn_copilot_apply_crm_turn'));
  assert.equal(asks.call('copilot-transcribe'), undefined);
});

test('answering what the assistant asked completes that open action, and a new request never borrows a position', async () => {
  const action = { kind: 'next_action', evidence: 'mañana a las 10:30', discovery: false, pending_position: 1, reference: 'Marco Valerio', phone_suffix: '',
    current_stage: '', newest: false, stage: '', text: 'Enviar cotización', local_time: '2026-12-09T10:30', timezone: '', in_minutes: 0, before_minutes: 0, before_days: 0 };
  const model = plan => async () => Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(plan) }] }] });
  const raw = { actions: [action], clarification: '', zoom_link_requested: false, continues_pending: false };
  const pending = [{ kind: 'next_action', reference: 'Marco Valerio', text: 'Enviar cotización' }];
  const answered = await planCrmTurn({ key: 'mock-key', text: 'mañana a las 10:30', context: { pending }, fetcher: model(raw) });
  assert.equal(answered.continues_pending, true);
  assert.equal(answered.actions[0].pending_position, 1);
  const fresh = await planCrmTurn({ key: 'mock-key', text: 'mañana a las 10:30', context: { pending: [] }, fetcher: model({ ...raw, continues_pending: true }) });
  assert.equal(fresh.continues_pending, false);
  assert.equal(fresh.actions[0].pending_position, 0);
  const otherKind = await planCrmTurn({ key: 'mock-key', text: 'mañana a las 10:30', context: { pending: [{ kind: 'move' }] }, fetcher: model(raw) });
  assert.equal(otherKind.continues_pending, false);
});

const person = { name: 'Gerardo Cárdenas', role: 'admin', company: 'Empresa de prueba', last_reply_by: null, engine_waiting: false };
// A turn no wording gate recognized, in a company with the assistant.
const unrecognized = { crm_intent: false, registration_intent: false, assistant: person };
const says = (kind, reply = '', lookups = []) => ({ kind, reply, lookups });

test('a greeting is answered by the assistant: no engine, no CRM write, and one saved reply without decoration', async () => {
  const turn = await runTurn({ text: 'Hola, buenas tardes', context: unrecognized, model: [says('respuesta', '¡Hola, Gerardo! 👋 **¿En qué te ayudo?**')] });
  assert.equal(turn.body.reply.text, '¡Hola, Gerardo! ¿En qué te ayudo?');
  assert.equal(turn.call('copilot-transcribe'), undefined);
  assert.equal(turn.call('fn_copilot_apply_crm_turn'), undefined);
  assert.deepEqual(turn.planners, []);
  const finish = turn.call('fn_copilot_delivery_finish').args;
  assert.equal(finish.p_status, 'completed');
  assert.equal(finish.p_response.source, 'assistant');
  assert.equal(finish.p_response.reply.text, '¡Hola, Gerardo! ¿En qué te ayudo?');
  // The model knows who it talks to and reads the current message, not the interpreters' working data.
  assert.equal(turn.asked[0].input.contexto.assistant.name, 'Gerardo Cárdenas');
  assert.equal(turn.asked[0].input.mensaje_actual, 'Hola, buenas tardes');
  assert.deepEqual(turn.asked[0].input.ya_intentado, []);
});

test('a question about the CRM is answered from read-only lookups made inside that person\'s own turn', async () => {
  const results = [{ consulta: 'contacto', buscado: 'Flor', resultado: { total: 1, coincidencias: [{ nombre: 'Flor Nogueda', etapa: 'RS Contactado' }] } }];
  const turn = await runTurn({ text: '¿Cómo va Flor?', context: unrecognized, answers: { fn_copilot_assistant_lookup: results },
    model: [says('consulta', '', [{ name: 'contacto', query: 'Flor' }]), { reply: 'Flor Nogueda está en RS Contactado.' }] });
  const lookup = turn.call('fn_copilot_assistant_lookup');
  assert.deepEqual(lookup.args, { p_org: '410570d9-2ce4-46eb-b77b-4a732861e238', p_actor: 'own-user', p_id: '30000000-0000-4000-8000-000000000003', p_lookups: [{ name: 'contacto', query: 'Flor' }] });
  assert.equal(lookup.token, 'Bearer service');
  assert.deepEqual(turn.asked[1].input.resultados, results);
  assert.equal(turn.body.reply.text, 'Flor Nogueda está en RS Contactado.');
  assert.equal(turn.call('fn_copilot_delivery_finish').args.p_response.source, 'assistant');
  assert.equal(turn.call('copilot-transcribe'), undefined);
  assert.equal(turn.call('fn_copilot_apply_crm_turn'), undefined);
  // If the CRM cannot be read, the original engine answers instead of a guess.
  const unread = await runTurn({ text: '¿Cómo va Flor?', context: unrecognized, answers: { fn_copilot_assistant_lookup: new Response('', { status: 500 }) },
    model: [says('consulta', '', [{ name: 'contacto', query: 'Flor' }])] });
  assert.ok(unread.call('copilot-transcribe'));
});

test('a request the wording gates missed still reaches its interpreter, and no interpreter is asked twice', async () => {
  const note = await runTurn({ text: 'A Flor déjale apuntado que quiere casa con alberca', context: unrecognized, crmPlan: plan, model: [says('crm')] });
  assert.ok(note.call('fn_copilot_apply_crm_turn'));
  assert.deepEqual(note.planners, ['crm']);
  const fresh = await runTurn({ text: 'Me escribió una señora, Rosa Elena, su cel es 984 123 4567', context: unrecognized,
    plan: { intent: 'register', name: 'Rosa Elena', phone: '9841234567' }, model: [says('registro')] });
  assert.equal(fresh.call('bot_stage_create_lead').args.p_args.name, 'Rosa Elena');
  assert.equal(fresh.call('bot_stage_create_lead').args.p_args.phone, '9841234567');
  assert.deepEqual(fresh.planners, ['registro']);
  // The gate opened and the interpreter found nothing to do: the assistant asks instead of sending it back.
  const empty = { actions: [], clarification: '', zoom_link_requested: false, continues_pending: false };
  const vague = await runTurn({ text: 'Lo de siempre con Flor', context: { ...unrecognized, crm_intent: true }, crmPlan: empty,
    model: [says('crm', '¿Qué hago con Flor: una nota, moverla de etapa o programar algo?')] });
  assert.deepEqual(vague.planners, ['crm']);
  assert.deepEqual(vague.asked[0].input.ya_intentado, ['crm']);
  assert.equal(vague.body.reply.text, '¿Qué hago con Flor: una nota, moverla de etapa o programar algo?');
  assert.equal(vague.call('copilot-transcribe'), undefined);
});

test('what belongs to another flow stays with the original engine, and so does every turn when the assistant cannot answer', async () => {
  const task = await runTurn({ text: 'Encárgale a Luis revisar los contratos mañana', context: unrecognized, model: [says('motor')] });
  assert.ok(task.call('copilot-transcribe'));
  assert.equal(task.call('fn_copilot_delivery_finish').args.p_response.source, undefined);
  // Another flow is waiting for this message: the model is not even asked.
  const plan = await runTurn({ text: 'Mi plan es llamarle y ofrecerle dos opciones', context: { ...unrecognized, assistant: { ...person, engine_waiting: true } },
    model: [says('respuesta', 'No me toca contestar')] });
  assert.ok(plan.call('copilot-transcribe'));
  assert.equal(plan.asked.length, 0);
  const question = [{ role: 'user', text: 'Muéstrame opciones para Ana' }, { role: 'ai', text: 'Tengo estas dos. ¿Cuál de estas le mando?' }];
  const pick = await runTurn({ text: 'la segunda', context: { ...unrecognized, history: question, assistant: { ...person, last_reply_by: 'motor' } }, model: [says('respuesta', 'No me toca')] });
  assert.ok(pick.call('copilot-transcribe'));
  assert.equal(pick.asked.length, 0);
  // The same short answer after the assistant's own question is the assistant's.
  const own = await runTurn({ text: 'la de Flor', context: { ...unrecognized, history: [{ role: 'ai', text: '¿De qué contacto quieres ver la ficha?' }], assistant: { ...person, last_reply_by: 'assistant' } },
    answers: { fn_copilot_assistant_lookup: [] }, model: [says('consulta', '', [{ name: 'contacto', query: 'Flor' }]), { reply: 'No encontré a Flor en tu cartera.' }] });
  assert.equal(own.call('copilot-transcribe'), undefined);
  assert.equal(own.body.reply.text, 'No encontré a Flor en tu cartera.');
  // The model is unavailable: the person still gets an answer from the engine.
  const down = await runTurn({ text: 'Hola', context: unrecognized, model: [] });
  assert.ok(down.call('copilot-transcribe'));
  assert.equal(down.asked.length, MODELS.length);
  // A company without the assistant behaves as before.
  const off = await runTurn({ text: 'Hola', context: { crm_intent: false, registration_intent: false }, model: [says('respuesta', 'Hola')] });
  assert.ok(off.call('copilot-transcribe'));
  assert.equal(off.asked.length, 0);
});

test('the assistant\'s turn is normalized before anything acts on it', async () => {
  const model = turn => async () => Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify(turn) }] }] });
  const ask = (turn, tried = []) => planAssistantTurn({ key: 'mock-key', text: 'x', context: { assistant: person }, tried, fetcher: model(turn) });
  assert.deepEqual(await ask(says('respuesta', '')), says('motor'));
  assert.deepEqual(await ask(says('consulta', '', [])), says('motor'));
  assert.deepEqual(await ask(says('consulta', '', [{ name: 'contacto', query: '  Flor  ' }, { name: 'borrar', query: 'todo' }])), says('consulta', '', [{ name: 'contacto', query: 'Flor' }]));
  assert.deepEqual(await ask(says('registro'), ['registro']), says('motor'));
  assert.deepEqual(await ask(says('crm', 'x', [{ name: 'agenda', query: '' }])), says('crm'));
  await assert.rejects(ask({ kind: 'otra', reply: '', lookups: [] }), /Invalid assistant turn/);
  assert.equal(cleanReply('## Agenda\n- **Flor** ✅ mañana\n* Marco\n\n\n\nListo 😀'), 'Agenda\n• Flor mañana\n• Marco\n\nListo');
  // Long histories and the draft's working data are trimmed before they reach the model.
  const trimmed = assistantContext({ assistant: { ...person, team: ['Cecilia', 'Luis'] }, history: Array.from({ length: 30 }, (_, i) => ({ role: 'user', text: String(i).repeat(2000) })),
    registration: { name: 'Elena', payload: { phone: '55' }, summary: 'Elena Prueba' }, business_lines: [{ label: 'Bienes raíces', stages: ['RS Reunión'] }] });
  assert.equal(trimmed.history.length, 12);
  assert.equal(trimmed.history[0].text.length, 700);
  assert.deepEqual(trimmed.registration, { name: 'Elena', summary: 'Elena Prueba' });
  assert.deepEqual(trimmed.business_lines, ['Bienes raíces']);
  assert.deepEqual(trimmed.assistant.team, ['Cecilia', 'Luis']);
  assert.equal(engineOwnsTurn({ text: 'sí', context: { assistant: { ...person, last_reply_by: 'motor' }, history: [{ role: 'ai', text: 'Entendí 2 acciones. ¿Confirmas?' }] } }), true);
  assert.equal(engineOwnsTurn({ text: '¿Cuántos contactos tengo en reunión y quiénes son los más recientes de esta semana?', context: { assistant: { ...person, last_reply_by: 'motor' }, history: [{ role: 'ai', text: '¿Confirmas?' }] } }), false);
  assert.equal(engineOwnsTurn({ text: 'sí', context: { assistant: person, history: [{ role: 'ai', text: '¿Confirmas?' }] } }), false);
});

test('a short reply answers the assistant\'s own question, never an older registration card', async () => {
  const asked = [{ role: 'user', text: '¿Cómo va Diana?' }, { role: 'ai', text: 'Diana Prueba está en Seguimiento y su llamada está vencida. ¿Le reprogramo la llamada?' }];
  const afterQuestion = { ...unrecognized, registration: elenaDraft, history: asked, assistant: { ...person, last_reply_by: 'assistant' } };
  // «sí» accepts the assistant's proposal: Elena's open card is not confirmed.
  const yes = await runTurn({ text: 'sí', context: afterQuestion, crmPlan: plan, model: [says('crm')] });
  assert.equal(yes.call('copilot_confirm_registration'), undefined);
  assert.equal(yes.call('bot_stage_create_lead'), undefined);
  assert.ok(yes.call('fn_copilot_apply_crm_turn'));
  assert.deepEqual(yes.planners, ['crm']);
  // When the assistant asked about the card itself, the same «sí» does confirm it.
  const card = await runTurn({ text: 'sí', context: afterQuestion, plan: { intent: 'confirm' }, model: [says('registro')],
    answers: { copilot_confirm_registration: { ok: true, reply: { text: 'Registré a Elena Prueba.' } } } });
  assert.equal(card.call('copilot_confirm_registration').args.p_text, 'si');
  assert.equal(card.body.reply.text, 'Registré a Elena Prueba.');
  // «no» does not discard the card either.
  const no = await runTurn({ text: 'no', context: afterQuestion, plan: { intent: 'cancel' }, model: [says('respuesta', 'De acuerdo, la dejo como está.')] });
  assert.equal(no.call('bot_cancel_latest_pending'), undefined);
  assert.equal(no.body.reply.text, 'De acuerdo, la dejo como está.');
  // If the assistant cannot read the answer, no other flow gets to guess what «sí» accepted.
  const down = await runTurn({ text: 'sí', context: afterQuestion, model: [] });
  assert.equal(down.call('copilot-transcribe'), undefined);
  assert.equal(down.call('copilot_confirm_registration'), undefined);
  assert.match(down.body.reply.text, /Dímelo completo/);
  // After any other flow's card, «sí» keeps confirming the registration as before.
  const usual = await runTurn({ text: 'sí', context: { ...unrecognized, registration: elenaDraft, history: [{ role: 'ai', text: 'Voy a registrar a Elena Prueba. ¿Confirmas?' }],
    assistant: { ...person, last_reply_by: 'motor' } }, answers: { copilot_confirm_registration: { ok: true, reply: { text: 'Registré a Elena Prueba.' } } } });
  assert.equal(usual.call('copilot_confirm_registration').args.p_text, 'sí');
  assert.equal(usual.asked.length, 0);
  // A longer message is a new request, and pending engine work does not capture a short answer to the assistant.
  assert.equal(repliesToAssistant({ text: 'Registra también a su esposo Carlos con el mismo teléfono', context: afterQuestion }), false);
  assert.equal(engineOwnsTurn({ text: 'sí', context: { ...afterQuestion, assistant: { ...afterQuestion.assistant, engine_waiting: true } } }), false);
  for (const reply of ['sí', 'No.', 'ok', 'dale', 'mejor no', 'va', 'sí, por favor']) assert.equal(isBareAnswer(reply), true, reply);
  for (const reply of ['sí, para mañana a las 10', 'menú', 'no la muevas todavía']) assert.equal(isBareAnswer(reply), false, reply);
});

test('the next action keeps the task and leaves the day and time to the exact date', () => {
  assert.equal(cleanActionText('Agendar un Zoom para mañana a las tres de la tarde', { meeting: true }), 'Zoom');
  assert.equal(cleanActionText('Llamarle mañana a las 10 de la mañana para confirmar'), 'Llamarle para confirmar');
  assert.equal(cleanActionText('Llamar el próximo lunes a las 4'), 'Llamar');
  assert.equal(cleanActionText('Mandar la propuesta hoy'), 'Mandar la propuesta');
  assert.equal(cleanActionText('Enviar las tres opciones de casas que cumplan lo que busca'), 'Enviar las tres opciones de casas que cumplan lo que busca');
  assert.equal(cleanActionText('Revisar las opciones de la mañana'), 'Revisar las opciones de la mañana');
  assert.equal(cleanActionText('Agendar zoom'), 'Agendar zoom');
});

test('a dictated meeting with a day and time becomes the appointment and its stage', () => {
  const plan = { ...emptyPlan, intent: 'register', name: 'Juan Demo', next_action: 'Agendar un Zoom para mañana a las tres de la tarde', time_for: 'appointment', local_time: '2026-12-10T15:00' };
  const stratos = { appointment_stages: ['Zoom Agendado'], business_lines: [] };
  const args = registrationArgs({ plan, text: 'Registra a Juan Demo, zoom mañana a las tres', context: stratos });
  assert.equal(args.stage, 'Zoom Agendado');
  assert.equal(args.next_action, 'Zoom');
  assert.equal(args.local_time, '2026-12-10T15:00');
  // A stage the user named wins, and without a time nothing is moved.
  assert.equal(registrationArgs({ plan: { ...plan, stage: 'Seguimiento' }, text: 'x', context: stratos }).stage, 'Seguimiento');
  assert.equal(registrationArgs({ plan: { ...plan, local_time: '' }, text: 'x', context: stratos }).stage, undefined);
  // Two businesses with their own meeting stage: the stage follows the business, never a guess.
  const gerardo = { appointment_stages: ['RS Reunión', 'M Reunión'], business_lines: [{ label: 'Bienes raíces', stages: ['RS Primer contacto', 'RS Reunión'] }, { label: 'Medicina', stages: ['M Primer Contacto', 'M Reunión'] }] };
  assert.equal(registrationArgs({ plan, text: 'x', context: gerardo }).stage, undefined);
  assert.equal(registrationArgs({ plan: { ...plan, business: 'Medicina' }, text: 'x', context: gerardo }).stage, 'M Reunión');
});

test('reasoning models get an effort level instead of a temperature', () => {
  assert.deepEqual(modelRequest('gpt-4.1'), { model: 'gpt-4.1', temperature: 0 });
  assert.deepEqual(modelRequest('gpt-5.4-mini'), { model: 'gpt-5.4-mini', reasoning: { effort: 'none' } });
  assert.deepEqual(modelRequest('gpt-6-luna:low'), { model: 'gpt-6-luna', reasoning: { effort: 'low' } });
  // Nothing in the live list relies on a model that OpenAI has already retired.
  assert.ok(MODELS.every(model => !/^gpt-4/.test(model)));
});

test('a dictated Zoom stays the appointment; another errand becomes a pending note, never the Zoom\'s time', () => {
  const stratos = { appointment_stages: ['Zoom Agendado'], business_lines: [] };
  const dictated = 'Acabo de hablar con este cliente, se llama Manuel Ejemplo, quiere invertir en Cancún o Tulum. Tengo un zoom mañana a las tres de la tarde y recuérdame enviarle unas propiedades. Su número es 686-000-0000';
  const mixed = { ...emptyPlan, intent: 'register', name: 'Manuel Ejemplo', phone: '6860000000', notes: 'Quiere invertir en Cancún o Tulum.',
    next_action: 'Enviar propiedades', time_for: 'appointment', local_time: '2026-12-10T15:00' };
  const args = registrationArgs({ plan: mixed, text: dictated, context: stratos });
  assert.equal(args.stage, 'Zoom Agendado');
  assert.equal(args.next_action, 'Zoom');
  assert.equal(args.local_time, '2026-12-10T15:00');
  assert.equal(args.notas, 'Quiere invertir en Cancún o Tulum.\nPendiente: enviar propiedades.');
  // The interpreter already wrote the errand in the notes: it is not repeated.
  const noted = registrationArgs({ plan: { ...mixed, notes: 'Quiere invertir en Cancún o Tulum. Pendiente: enviar propiedades.' }, text: dictated, context: stratos });
  assert.equal(noted.notas, 'Quiere invertir en Cancún o Tulum. Pendiente: enviar propiedades.');
  // A real meeting is kept as it was said.
  assert.equal(registrationArgs({ plan: { ...mixed, next_action: 'Visita al desarrollo' }, text: dictated, context: stratos }).next_action, 'Visita al desarrollo');
  // Not an appointment stage: the errand keeps its own date.
  const other = registrationArgs({ plan: { ...mixed, time_for: 'next_action' }, text: dictated, context: { appointment_stages: [] } });
  assert.equal(other.next_action, 'Enviar propiedades');
});

test('an errand dictated with the Zoom is kept as a pending note even when the interpreter left it out of the notes', () => {
  const stratos = { appointment_stages: ['Zoom Agendado'], business_lines: [] };
  const dictated = 'Se llama Manuel Ejemplo, tengo un zoom mañana a las tres y recuérdame enviarle unas propiedades. Su número es 686-000-0000';
  const plan = { ...emptyPlan, intent: 'register', name: 'Manuel Ejemplo', phone: '6860000000', notes: 'Quiere invertir en Cancún o Tulum.',
    next_action: 'Zoom', pending: 'Enviarle propiedades.', time_for: 'appointment', local_time: '2026-12-10T15:00' };
  const args = registrationArgs({ plan, text: dictated, context: stratos });
  assert.equal(args.next_action, 'Zoom');
  assert.equal(args.local_time, '2026-12-10T15:00');
  assert.equal(args.notas, 'Quiere invertir en Cancún o Tulum.\nPendiente: enviarle propiedades.');
  // Already in the notes, or nothing pending: the notes stay as they are.
  assert.equal(registrationArgs({ plan: { ...plan, notes: 'Pendiente: enviarle propiedades.' }, text: dictated, context: stratos }).notas, 'Pendiente: enviarle propiedades.');
  assert.equal(registrationArgs({ plan: { ...plan, pending: '' }, text: dictated, context: stratos }).notas, 'Quiere invertir en Cancún o Tulum.');
});

test('«regístralo» keeps the earlier dictation as the source of the expediente', () => {
  const dictated = 'Acabo de hablar con este cliente se llama Manuel Ejemplo, su número es 686-000-0000';
  const context = { appointment_stages: [], history: [{ role: 'user', text: dictated }, { role: 'ai', text: 'No encontré en tu cartera una ficha de «Manuel Ejemplo».' }] };
  const plan = { ...emptyPlan, intent: 'register', name: 'Manuel Ejemplo', phone: '6860000000' };
  const args = registrationArgs({ plan, text: 'Regístralo', context });
  assert.equal(args.input_text, 'Regístralo');
  assert.equal(args._dictation_source, dictated);
  assert.equal(args.phone, '6860000000');
  // A complete dictation is its own source.
  assert.equal(registrationArgs({ plan, text: dictated, context })._dictation_source, undefined);
});

test('«no lo veo» right after a registration is checked in the CRM, not echoed back', async () => {
  const history = [
    { role: 'user', text: 'Se llama Manuel Ejemplo, Zoom mañana a las 3, su número es 686 000 0000' },
    { role: 'ai', text: '▸ Listo · registré a Manuel Ejemplo\n· Etapa: «Zoom Agendado»' },
  ];
  const results = [{ consulta: 'contacto', buscado: 'Manuel Ejemplo', resultado: { total: 1, coincidencias: [{ nombre: 'Manuel Ejemplo', etapa: 'Zoom Agendado', asesor: 'Admin Stratos' }] } }];
  const turn = await runTurn({ text: 'No lo veo en zoom agendado', context: { ...unrecognized, history }, answers: { fn_copilot_assistant_lookup: results },
    model: [says('consulta', '', [{ name: 'contacto', query: 'Manuel Ejemplo' }]), { reply: 'Sí está: Manuel Ejemplo quedó en Zoom Agendado a nombre de Admin Stratos.' }] });
  assert.deepEqual(turn.call('fn_copilot_assistant_lookup').args.p_lookups, [{ name: 'contacto', query: 'Manuel Ejemplo' }]);
  assert.match(turn.body.reply.text, /Sí está/);
  // The instructions the model receives say so explicitly.
  assert.match(turn.asked[0].instructions, /no lo veo en Zoom Agendado/);
  assert.match(turn.asked[1].instructions, /Nunca concluyas que alguien no está en una etapa/);
});

test('a budget currency the person never said is not guessed', () => {
  const plan = { ...emptyPlan, intent: 'register', name: 'Rodrigo Ejemplo', budget_amount: 800000, budget_currency: 'pesos' };
  const context = { appointment_stages: [] };
  // «800 k» for a client from Miami: the card asks for the currency instead of saying pesos.
  assert.equal(registrationArgs({ plan, text: 'Es de Miami y tiene presupuesto de 800 k', context }).budget_currency, undefined);
  assert.equal(registrationArgs({ plan, text: 'Tiene 800 mil pesos', context }).budget_currency, 'pesos');
  assert.equal(registrationArgs({ plan: { ...plan, budget_currency: 'USD' }, text: 'Usd', context }).budget_currency, 'USD');
  // Said in an earlier message of the same registration.
  const history = [{ role: 'user', text: 'Presupuesto de 2 millones de dólares' }];
  assert.equal(registrationArgs({ plan: { ...plan, budget_currency: 'USD' }, text: 'Regístralo', context: { ...context, history } }).budget_currency, 'USD');
});

test('«why is it not in the pipeline» is checked in the CRM and answered with how to refresh the screen', async () => {
  const turn = await runTurn({ text: '¿Por qué no aparece en el pipeline en Contáctame Ya?', context: { ...unrecognized, history: [{ role: 'ai', text: '▸ Listo · registré a Rodrigo Ejemplo' }] },
    answers: { fn_copilot_assistant_lookup: [{ consulta: 'contacto', buscado: 'Rodrigo Ejemplo', resultado: { total: 1, coincidencias: [{ nombre: 'Rodrigo Ejemplo', etapa: 'Contáctame Ya' }] } }] },
    model: [says('consulta', '', [{ name: 'contacto', query: 'Rodrigo Ejemplo' }]), { reply: 'Sí está guardado en Contáctame Ya. Cierra la app por completo y vuelve a abrirla.' }] });
  assert.deepEqual(turn.call('fn_copilot_assistant_lookup').args.p_lookups, [{ name: 'contacto', query: 'Rodrigo Ejemplo' }]);
  assert.match(turn.asked[0].instructions, /por qué no aparece en Contáctame Ya/);
  assert.match(turn.asked[0].instructions, /Nunca contestes que no tienes acceso al pipeline/);
  assert.match(turn.asked[1].instructions, /cierre la app por completo y la vuelva a abrir/);
  assert.match(turn.asked[1].instructions, /nunca menciones «resultados»/);
});

const dayPlan = { intent: 'plan', mode: 'new', date: '', removed: [], relayout: false, day_start: '', minutes_min: 60, minutes_max: 80, timezone: '', clarification: '',
  activities: [{ text: 'Levantarme y alistarme' }, { text: 'Reunión con Mario' }, { text: 'Ir con mi papá', start: '17:00' }].map(item => ({ position: 0, date: '2026-12-16', start: '', end: '', minutes: 0, remind_before: -1, ...item })) };
const planTime = new Date('2026-12-16T07:47:00Z');

test('organizing one\'s own day is saved by the planner and never reaches the tool that asks for whom', async () => {
  const done = { ok: true, source: 'assistant', day_plan: true, reply: { text: 'Organicé tu miércoles 16 de diciembre (hora del Pacífico):', inline_keyboard: [] } };
  const text = 'Organízame el día de mañana, levantarme, reunirme con Mario y después ir con mi papá a las cinco de la tarde';
  const turn = await runTurn({ text, context: { ...unrecognized, crm_intent: true, registration_intent: true }, model: [dayPlan], now: planTime, timezone: 'America/Los_Angeles',
    answers: { fn_copilot_day_plan: [], fn_copilot_apply_day_plan: done } });
  const applied = turn.call('fn_copilot_apply_day_plan');
  assert.equal(applied.token, 'Bearer service');
  assert.equal(applied.args.p_actor, 'own-user');
  assert.equal(applied.args.p_text, text);
  assert.equal(applied.args.p_plan.zone, 'America/Los_Angeles');
  assert.deepEqual(applied.args.p_plan.items.map(item => item.local), ['2026-12-16T07:00', '2026-12-16T08:20', '2026-12-16T17:00']);
  assert.equal(turn.body.reply.text, done.reply.text);
  assert.equal(turn.body.persisted, true);
  assert.deepEqual(turn.planners, []);
  for (const method of ['copilot-transcribe', 'fn_copilot_apply_crm_turn', 'bot_stage_create_lead', 'fn_copilot_delivery_finish']) assert.equal(turn.call(method), undefined, method);
});

test('the assistant also sends a day to the planner, and a planner that finds another topic gives the turn back', async () => {
  const done = { ok: true, source: 'assistant', day_plan: true, reply: { text: 'Organicé tu día.', inline_keyboard: [] } };
  const chosen = await runTurn({ text: 'Mañana tengo gym, banco y comida con Ana, ayúdame', context: unrecognized, model: [says('plan'), dayPlan], now: planTime, answers: { fn_copilot_day_plan: [], fn_copilot_apply_day_plan: done } });
  assert.equal(chosen.body.reply.text, 'Organicé tu día.');
  // The account's zone is used when an installed app does not send the phone's.
  assert.equal(chosen.call('fn_copilot_apply_day_plan').args.p_plan.zone, 'America/Cancun');
  const afterPlan = { ...unrecognized, history: [{ role: 'user', text: 'organiza mi día' }, { role: 'ai', text: 'Organicé tu miércoles 16 de diciembre (hora de Cancún):' }], assistant: { ...person, last_reply_by: 'assistant' } };
  const thanks = await runTurn({ text: 'gracias', context: afterPlan, model: [{ ...dayPlan, intent: 'other', activities: [] }, says('respuesta', 'De nada.')], now: planTime, answers: { fn_copilot_day_plan: [] } });
  assert.equal(thanks.body.reply.text, 'De nada.');
  assert.deepEqual(thanks.asked[1].input.ya_intentado, ['plan']);
  assert.equal(thanks.call('fn_copilot_apply_day_plan'), undefined);
  const nothing = await runTurn({ text: 'Organízame el día', context: unrecognized, model: [{ ...dayPlan, activities: [] }], now: planTime, answers: { fn_copilot_day_plan: [] } });
  assert.match(nothing.body.reply.text, /¿Qué actividades quieres que acomode en tu día\?/);
  assert.equal(nothing.call('fn_copilot_delivery_finish').args.p_response.source, 'assistant');
});

test('if the planner is down the person hears that nothing was saved, and a company without the assistant is unchanged', async () => {
  const down = await runTurn({ text: 'Organízame el día: gym y banco', context: unrecognized, model: [{}, {}], now: planTime, answers: { fn_copilot_day_plan: [] } });
  assert.match(down.body.reply.text, /No guardé ni cambié nada/);
  assert.equal(down.call('copilot-transcribe'), undefined);
  assert.equal(down.call('fn_copilot_apply_day_plan'), undefined);
  const off = await runTurn({ text: 'Organízame el día: gym y banco', context: { crm_intent: false, registration_intent: false }, model: [dayPlan] });
  assert.ok(off.call('copilot-transcribe'));
  assert.equal(off.asked.length, 0);
});

test('every side of the Copilot organizes the person\'s day, and keeps its own engine for everything else', async () => {
  const done = { ok: true, source: 'assistant', day_plan: true, reply: { text: 'Organicé tu miércoles 16 de diciembre (hora de Cancún):', inline_keyboard: [] } };
  const day = { timezone: 'America/Cancun', history: [] };
  const text = 'Organízame el día de mañana, levantarme, reunirme con Mario y después ir con mi papá a las cinco de la tarde';
  for (const [route, engine] of [['crm', 'copilot-transcribe'], ['marketing', 'copilot-marketing'], ['tenant', 'copilot-tenant']]) {
    const turn = await runTurn({ text, route, crm: false, model: [dayPlan], now: planTime, timezone: 'America/Tijuana', answers: { fn_copilot_day_context: day, fn_copilot_day_plan: [], fn_copilot_apply_day_plan: done } });
    assert.equal(turn.body.reply.text, done.reply.text, route);
    assert.equal(turn.call(engine), undefined, route);
    assert.equal(turn.call('fn_copilot_day_context').token, 'Bearer service');
    assert.equal(turn.call('fn_copilot_apply_day_plan').args.p_plan.zone, 'America/Tijuana');
    assert.deepEqual(turn.planners, []);

    const other = await runTurn({ text: '¿Qué tareas tengo hoy?', route, crm: false, answers: { fn_copilot_day_context: day } });
    assert.equal(other.body.reply.text, engine);
    assert.equal(other.asked.length, 0);
  }
  // A content calendar, a planner that is down, an unreadable plan or a company that turned it off: the engine answers as before.
  const engineTurn = extra => runTurn({ text: 'Organiza el calendario de publicaciones de la semana', route: 'marketing', crm: false, now: planTime, ...extra });
  const content = await engineTurn({ model: [{ ...dayPlan, intent: 'other', activities: [] }], answers: { fn_copilot_day_context: day, fn_copilot_day_plan: [] } });
  const down = await engineTurn({ model: [{}, {}], answers: { fn_copilot_day_context: day, fn_copilot_day_plan: [] } });
  const unreadable = await engineTurn({ model: [], answers: { fn_copilot_day_context: day, fn_copilot_day_plan: new Response('{}', { status: 500 }) } });
  const noContext = await engineTurn({ answers: { fn_copilot_day_context: new Response('{}', { status: 500 }) } });
  for (const turn of [content, down, unreadable, noContext, await engineTurn({})]) {
    assert.equal(turn.body.reply.text, 'copilot-marketing');
    assert.equal(turn.call('fn_copilot_apply_day_plan'), undefined);
  }
  // Without a list it asks for one, except for the pending tasks those engines already know.
  const empty = { model: [{ ...dayPlan, activities: [] }], answers: { fn_copilot_day_context: day, fn_copilot_day_plan: [] } };
  assert.match((await engineTurn({ ...empty, text: 'Organízame el día' })).body.reply.text, /¿Qué actividades quieres que acomode/);
  assert.equal((await engineTurn({ model: [{ ...dayPlan, activities: [] }], answers: empty.answers, text: 'Organiza mis pendientes' })).body.reply.text, 'copilot-marketing');
});
