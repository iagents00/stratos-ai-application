import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import * as delivery from '../supabase/functions/copilot-deliver/delivery.mjs';
import { campaignTurn, mentionsCampaigns } from '../supabase/functions/copilot-deliver/campaign-turn.mjs';
import { reviewCampaign, fingerprint, formatMoney, toMinor, metaAds } from '../supabase/functions/copilot-deliver/meta-ads.mjs';

const now = new Date('2040-03-01T18:00:00Z');
const account = { id: 'act_10001', currency: 'MXN', account_status: 1, timezone_name: 'America/Mexico_City' };
const config = { account: '10001', currency: 'MXN', max_daily_minor: 10000, live: true, open: null };
const ad = (extra = {}) => ({ id: '901', name: 'Video', status: 'ACTIVE', effective_status: 'CAMPAIGN_PAUSED', ...extra });
const set = (extra = {}) => ({ id: '801', name: 'Conjunto', status: 'ACTIVE', effective_status: 'CAMPAIGN_PAUSED', daily_budget: '5000', end_time: '2040-03-31T18:00:00+0000', ads: { data: [ad()] }, ...extra });
const campaign = (extra = {}) => ({ id: '700001', name: 'Diagnóstico Norte', account_id: '10001', objective: 'OUTCOME_TRAFFIC', status: 'PAUSED', effective_status: 'PAUSED', adsets: { data: [set()] }, ...extra });
const review = (extra, limit = null) => reviewCampaign({ campaign: campaign(extra), account, config, now, limit });
const uuid = '30000000-0000-4000-a000-000000000001';

test('only messages about switching or listing campaigns open the agent', () => {
  for (const text of ['Activa la campaña de diagnóstico', 'Copilot, prende los anuncios del norte', '¿Qué campañas tengo activas?', 'la campaña del webinar, páusala', '¿Cómo van las campañas?', 'Para la campaña del norte'])
    assert.equal(mentionsCampaigns(text), true, text);
  for (const text of ['Registra a Juan Pérez, llegó por la campaña Norte', 'Hola', 'activa la insistencia', 'Recuérdame las actividades para la campaña', 'Sí', 'Llama a los de la campaña mañana', 'Crear 9 publicaciones y armar campañas'])
    assert.equal(mentionsCampaigns(text), false, text);
});

test('what a campaign can spend per day is calculated, never guessed', () => {
  assert.deepEqual([review().daily, review().blockers], [5000, []]);
  assert.equal(review({ adsets: { data: [set(), set({ id: '802', daily_budget: '4000' }), set({ id: '803', status: 'PAUSED', daily_budget: '90000' })] } }).daily, 9000);
  assert.equal(review({ daily_budget: '7000', adsets: { data: [set({ daily_budget: undefined })] } }).daily, 7000);
  // A total budget is spread over the days left, and under one day it can all go out.
  assert.equal(review({ adsets: { data: [set({ daily_budget: undefined, lifetime_budget: '150000', budget_remaining: '150000' })] } }).daily, 5000);
  assert.equal(review({ adsets: { data: [set({ daily_budget: undefined, lifetime_budget: '9000', budget_remaining: '9000', end_time: '2040-03-01T20:00:00+0000' })] } }).daily, 9000);
  assert.equal(formatMoney(5000, 'MXN'), 'MXN 50');
  assert.equal(formatMoney(5000, 'COP'), 'COP 5,000');
  assert.deepEqual([toMinor(50, 'MXN'), toMinor(50, 'COP')], [5000, 50]);
});

test('a campaign that cannot run, or costs more than allowed, is not offered', () => {
  const blocked = (extra, pattern, limit) => assert.match(review(extra, limit).blockers.join(' '), pattern);
  blocked({ adsets: { data: [set({ daily_budget: '10100' })] } }, /MXN 101 al día y tu límite por campaña es MXN 100/);
  blocked({}, /más de los MXN 40 que me dijiste/, 4000);
  blocked({ adsets: { data: [] } }, /ningún conjunto/);
  blocked({ adsets: { data: [set({ status: 'PAUSED' })] } }, /ningún conjunto/);
  blocked({ adsets: { data: [set({ end_time: '2040-02-01T00:00:00+0000' })] } }, /ningún conjunto/);
  blocked({ adsets: { data: [set({ ads: { data: [ad({ effective_status: 'DISAPPROVED' })] } })] } }, /ningún anuncio encendido y aprobado/);
  blocked({ adsets: { data: [set({ daily_budget: undefined, lifetime_budget: '9000', end_time: undefined })] } }, /No pude calcular/);
  blocked({ adsets: { data: [set()], paging: { next: 'x' } } }, /demasiados/);
  blocked({ effective_status: 'WITH_ISSUES' }, /reporta un problema/);
  assert.match(reviewCampaign({ campaign: campaign(), account: { ...account, account_status: 3 }, config, now }).blockers.join(), /no está activa en Meta/);
  assert.match(reviewCampaign({ campaign: campaign(), account: { ...account, currency: 'USD' }, config, now }).blockers.join(), /en USD y el límite se configuró en MXN/);
  assert.match(review({ adsets: { data: [set({ end_time: undefined })] } }).warnings.join(), /No tiene fecha de fin/);
});

// A company whose database and Meta live in memory. It records every write that reached Meta.
function world({ settings = config, meta = campaign(), intent = {}, posts = () => ({ success: true }), claim } = {}) {
  const w = { meta: structuredClone(meta), writes: [], calls: [], finished: null, saved: null, auth: new Set(), models: 0 };
  w.fetcher = async (address, options = {}) => {
    const url = new URL(address);
    if (url.hostname === 'api.openai.com') {
      w.models++;
      if (intent instanceof Error) return Response.json({}, { status: 500 });
      return Response.json({ status: 'completed', output: [{ content: [{ type: 'output_text', text: JSON.stringify({ intent: 'activar', positions: [1], daily_limit: 0, ...intent }) }] }] });
    }
    assert.equal(url.hostname, 'graph.facebook.com');
    assert.equal(url.searchParams.has('access_token'), false);
    w.auth.add(options.headers.Authorization);
    if (options.method === 'POST') {
      const sent = JSON.parse(options.body);
      w.writes.push(sent);
      const answer = posts(sent, w);
      if (answer instanceof Response) return answer;
      if (!sent.execution_options) w.meta.status = w.meta.effective_status = sent.status;
      return Response.json(answer);
    }
    if (url.pathname.endsWith('/act_10001')) return Response.json(account);
    if (url.pathname.endsWith('/campaigns')) return Response.json({ data: [w.meta, { ...campaign(), id: '700002', name: 'Diagnóstico Sur' }] });
    return Response.json(url.pathname.endsWith('/700002') ? campaign({ id: '700002' }) : w.meta);
  };
  w.call = async (name, args) => {
    w.calls.push(name);
    if (name === 'fn_ads_agent_context') return settings;
    if (name === 'fn_ads_agent_propose') { w.saved = args.p_proposal; return uuid; }
    if (name === 'fn_ads_agent_finish') { w.finished = args.p_status; return true; }
    if (claim !== undefined) return claim;
    if (!args.p_accept) return { id: uuid };
    return { id: uuid, live: settings.live, ...w.saved };
  };
  w.turn = (text, callback = '') => campaignTurn({ text, callback, actor: { organization_id: 'o', profile_id: 'p' }, receipt: 'r', token: 'secreto', key: 'k', call: w.call, fetcher: w.fetcher, now, wait: async () => {} });
  return w;
}

test('asking shows the exact card and changes nothing; one tap on yes activates and checks it in Meta', async () => {
  const w = world();
  const card = await w.turn('Activa la campaña de diagnóstico norte');
  assert.match(card.text, /«Diagnóstico Norte»[\s\S]*hasta MXN 50 al día[\s\S]*31 de marzo de 2040[\s\S]*1 anuncio en 1 conjunto[\s\S]*empieza a cobrar[\s\S]*¿La activo\?$/);
  assert.deepEqual(card.keyboard[0].map(button => button.callback_data), [`ads_agent:si:${uuid}`, `ads_agent:no:${uuid}`]);
  assert.deepEqual([w.writes, w.saved.daily_minor, w.saved.card === card.text], [[], 5000, true]);
  const done = await w.turn('Sí, activar', card.keyboard[0][0].callback_data);
  assert.match(done.text, /está activa en Meta/);
  assert.deepEqual([w.writes, w.finished, w.models], [[{ status: 'ACTIVE' }], 'hecha', 1]);
  assert.deepEqual([...w.auth], ['Bearer secreto']);
});

test('in rehearsal Meta only validates', async () => {
  const w = world({ settings: { ...config, live: false } });
  assert.match((await w.turn('activa la campaña norte')).text, /Es un ensayo/);
  assert.match((await w.turn('x', `ads_agent:si:${uuid}`)).text, /Ensayo correcto/);
  assert.deepEqual([w.writes, w.meta.status, w.finished], [[{ status: 'ACTIVE', execution_options: ['validate_only'] }], 'PAUSED', 'ensayada']);
});

test('a yes stops counting if the campaign changed, was already used, or the person said no', async () => {
  const changed = world();
  await changed.turn('activa la campaña norte');
  changed.meta.adsets.data[0].daily_budget = '9000';
  assert.match((await changed.turn('x', `ads_agent:si:${uuid}`)).text, /cambió en Meta/);
  assert.deepEqual([changed.writes, changed.finished], [[], 'rechazada']);
  const used = world({ claim: null });
  assert.match((await used.turn('x', `ads_agent:si:${uuid}`)).text, /ya no es válida/);
  assert.deepEqual(used.writes, []);
  const no = world();
  assert.match((await no.turn('No', `ads_agent:no:${uuid}`)).text, /no cambié nada/);
  assert.deepEqual(no.writes, []);
});

test('an unclear answer from Meta is checked, never sent again', async () => {
  const lost = world({ posts: (sent, w) => { w.meta.status = w.meta.effective_status = sent.status; throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); } });
  await lost.turn('activa la campaña norte');
  assert.match((await lost.turn('x', `ads_agent:si:${uuid}`)).text, /está activa/);
  assert.deepEqual([lost.writes.length, lost.finished], [1, 'hecha']);
  const silent = world({ posts: () => { throw Object.assign(new Error('timeout'), { name: 'TimeoutError' }); } });
  await silent.turn('activa la campaña norte');
  assert.match((await silent.turn('x', `ads_agent:si:${uuid}`)).text, /No pude confirmar/);
  assert.deepEqual([silent.writes.length, silent.finished], [1, 'sin_confirmar']);
  const refused = world({ posts: () => Response.json({ error: { code: 100, error_user_msg: 'Falta un método de pago' } }, { status: 400 }) });
  await refused.turn('activa la campaña norte');
  assert.match((await refused.turn('x', `ads_agent:si:${uuid}`)).text, /sigue como estaba. Dice: Falta un método de pago/);
  assert.equal(refused.finished, 'rechazada');
});

test('pausing is never held back by a limit or by a problem in Meta', async () => {
  const w = world({ intent: { intent: 'pausar' }, meta: campaign({ status: 'ACTIVE', effective_status: 'WITH_ISSUES', adsets: { data: [set({ daily_budget: '99999' })] } }) });
  const card = await w.turn('pausa la campaña norte');
  assert.match(card.text, /¿La pauso\?$/);
  assert.match((await w.turn('x', card.keyboard[0][0].callback_data)).text, /está pausada/);
  assert.deepEqual(w.writes, [{ status: 'PAUSED' }]);
});

test('listing, doubts and requests it cannot do answer without touching Meta', async () => {
  const say = async (intent, text = 'activa la campaña') => { const w = world({ intent }); const answer = await w.turn(text); assert.deepEqual([w.writes, w.saved], [[], null]); return answer.text; };
  assert.match(await say({ intent: 'listar', positions: [] }, '¿Qué campañas tengo?'), /No tienes campañas activas de 2\.[\s\S]*Diagnóstico Sur/);
  assert.match(await say({ positions: [1, 2] }), /de una en una/);
  assert.match(await say({ positions: [] }), /No encontré esa campaña/);
  assert.match(await say({ positions: [99] }), /No encontré esa campaña/);
  assert.match(await say({ intent: 'crear' }), /solo activo o pauso/);
  assert.match(await say({ daily_limit: 40 }), /más de los MXN 40/);
  assert.match(await say(new Error('down')), /No pude leer tu mensaje/);
});

test('everyone else keeps the Copilot they had', async () => {
  const outsider = world({ settings: null });
  assert.equal(await outsider.turn('activa la campaña norte'), null);
  assert.match((await outsider.turn('x', `ads_agent:si:${uuid}`)).text, /no puede confirmar/);
  assert.deepEqual([outsider.models, outsider.writes], [0, []]);
  // Other topics never even ask the database.
  const other = world();
  assert.equal(await other.turn('Registra a Ana, teléfono 9981234567'), null);
  assert.equal(await other.turn('x', 'team_action:done'), null);
  assert.deepEqual(other.calls, []);
  // A loose «sí» belongs to whatever was asked last; here no campaign card was.
  assert.equal(await other.turn('sí'), null);
  const open = world({ settings: { ...config, open: { id: uuid } } });
  open.saved = { action: 'activar', campaign_id: '700001', campaign_name: 'Diagnóstico Norte', fingerprint: await fingerprint(open.meta, 'activar') };
  assert.match((await open.turn('sí')).text, /está activa/);
  assert.equal(await world({ intent: { intent: 'otro' } }).turn('activa la campana de avisos'), null);
});

test('a campaign from another ad account is refused', async () => {
  const api = metaAds({ token: 't', account: '10001', fetcher: async () => Response.json(campaign({ account_id: '99999' })) });
  await assert.rejects(api.detail('700001'), { code: 'other_account' });
});

test('the Copilot answers about campaigns itself, and a failed tap never reaches another flow', async () => {
  const source = readFileSync('supabase/functions/copilot-deliver/index.ts', 'utf8').replace(/^import .*;\r?\n/gm, '');
  const send = async (body, turn) => {
    let handler, saved = null;
    const reached = [];
    runInNewContext(stripTypeScriptTypes(source), { ...delivery, campaignTurn: turn, Response, AbortSignal, setTimeout, clearTimeout, console: { error() {} },
      Deno: { env: { get: name => ({ SB_URL: 'https://db.invalid', SB_ANON_KEY: 'public', SB_SERVICE_ROLE_KEY: 'service' }[name]) }, serve: serve => { handler = serve; } },
      fetch: async (url, options) => {
        const name = url.split('/').at(-1);
        if (name === 'copilot_ingress_actor') return Response.json({ profile_id: 'own', organization_id: 'company', chat_id: -1 });
        if (name === 'copilot_delivery_begin') return Response.json({ run: true, id: JSON.parse(options.body).p_id });
        if (name === 'copilot_delivery_waiting') return Response.json(false);
        if (name === 'fn_copilot_day_context') return Response.json(null);
        if (name === 'fn_copilot_delivery_finish') { saved = JSON.parse(options.body); return Response.json(true); }
        reached.push(name);
        return Response.json({ ok: true, reply: { text: 'Motor de siempre' } });
      } });
    const response = await handler({ method: 'POST', headers: new Headers({ Authorization: 'Bearer own' }), json: async () => ({ request_id: '30000000-0000-4000-8000-000000000009', route: 'crm', chat_id: -1, background: true, ...body }) });
    return { body: await response.json(), reached, saved };
  };
  const card = await send({ text: 'activa la campaña norte' }, async () => ({ text: '¿La activo?', keyboard: [[{ text: 'Sí, activar', callback_data: 'ads_agent:si:x' }]] }));
  assert.deepEqual([card.body.reply.text, card.body.reply.inline_keyboard.length, card.reached, card.saved.p_status], ['¿La activo?', 1, [], 'completed']);
  // «sí» to a campaign is not the acceptance of an older registration card.
  assert.deepEqual((await send({ text: 'sí' }, async () => ({ text: 'Listo' }))).reached, []);
  const broken = await send({ text: 'Sí, activar', callback_data: 'ads_agent:si:x' }, async () => { throw new Error('rpc_500'); });
  assert.match(broken.body.reply.text, /No pude confirmar/);
  assert.deepEqual(broken.reached, []);
  // Any other message keeps its engine, also when this agent is not installed in the database.
  assert.equal((await send({ text: 'hola' }, async () => null)).body.reply.text, 'Motor de siempre');
  assert.equal((await send({ text: 'hola' }, async () => { throw new Error('rpc_404'); })).body.reply.text, 'Motor de siempre');
});
