import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleRpc, INSTRUCTIONS, PROTOCOL_VERSIONS } from '../supabase/functions/stratos-mcp/protocol.mjs';
import { TOOLS, cleanTerm } from '../supabase/functions/stratos-mcp/tools.mjs';

// Cliente de Supabase de mentira: registra cada llamada encadenada y responde
// con lo que el test configuró por tabla (o por RPC).
function fakeDb(tables = {}, rpcs = {}) {
  const calls = [];
  const builder = (table, entry) => {
    const proxy = new Proxy({}, {
      get(_target, method) {
        if (method === 'then') {
          const answer = typeof tables[table] === 'function' ? tables[table](entry) : (tables[table] ?? { data: [], error: null });
          return (resolve, reject) => Promise.resolve(answer).then(resolve, reject);
        }
        return (...args) => {
          entry.steps.push([method, ...args]);
          if (method === 'maybeSingle') entry.single = true;
          return proxy;
        };
      },
    });
    return proxy;
  };
  return {
    calls,
    from(table) { const entry = { table, steps: [] }; calls.push(entry); return builder(table, entry); },
    rpc(name, args) { calls.push({ rpc: name, args }); return Promise.resolve(rpcs[name] ?? { data: null, error: null }); },
  };
}

const profile = { id: 'u1', name: 'Ana', role: 'asesor', organization_id: 'o1', timezone: 'America/Cancun', scope: 'propios' };
const context = (db, extra = {}) => ({ db, profile, now: new Date('2026-12-10T18:00:00Z'), ...extra });
const call = (name, args, ctx) => handleRpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: args } }, ctx);
const payload = reply => JSON.parse(reply.result.content[0].text);
const stepsOf = (db, table) => db.calls.filter(c => c.table === table).flatMap(c => c.steps);
const LEAD = '11111111-2222-3333-4444-555555555555';

test('initialize negotiates the version and ships the working instructions', async () => {
  const reply = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, context(fakeDb()));
  assert.equal(reply.result.protocolVersion, '2025-03-26');
  assert.equal(reply.result.instructions, INSTRUCTIONS);
  assert.deepEqual(Object.keys(reply.result.capabilities).sort(), ['prompts', 'tools']);
  const unknown = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, context(fakeDb()));
  assert.equal(unknown.result.protocolVersion, PROTOCOL_VERSIONS[0]);
});

test('tools/list exposes schemas without handlers and only one tool that writes', async () => {
  const reply = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, context(fakeDb()));
  const tools = reply.result.tools;
  assert.equal(tools.length, TOOLS.length);
  for (const tool of tools) {
    assert.equal(tool.run, undefined);
    assert.equal(tool.inputSchema.type, 'object');
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.match(tool.name, /^[a-z_]{3,40}$/);
  }
  assert.deepEqual(tools.filter(t => !t.annotations.readOnlyHint).map(t => t.name), ['agregar_nota']);
  assert.ok(tools.every(t => t.annotations.destructiveHint === false));
});

test('notifications get no reply; batches answer only the requests', async () => {
  const ctx = context(fakeDb());
  assert.equal(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx), null);
  const batch = await handleRpc([{ jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 3, method: 'ping' }], ctx);
  assert.deepEqual(batch, [{ jsonrpc: '2.0', id: 3, result: {} }]);
  assert.equal((await handleRpc({ nope: true }, ctx)).error.code, -32600);
  assert.equal((await handleRpc({ jsonrpc: '2.0', id: 4, method: 'sampling/createMessage' }, ctx)).error.code, -32601);
  assert.equal((await handleRpc([], ctx)).error.code, -32600);
});

test('unknown tools are protocol errors; database failures never leak their text', async () => {
  assert.equal((await call('borrar_todo', {}, context(fakeDb()))).error.code, -32602);
  const db = fakeDb({ leads: { data: null, error: { message: 'secret row of another tenant' } } });
  const reply = await call('buscar_clientes', {}, context(db));
  assert.equal(reply.result.isError, true);
  assert.doesNotMatch(reply.result.content[0].text, /secret|tenant/);
  const thrown = fakeDb({ leads: () => { throw new Error('boom: internal detail'); } });
  const crashed = await call('buscar_clientes', {}, context(thrown));
  assert.equal(crashed.result.isError, true);
  assert.doesNotMatch(crashed.result.content[0].text, /boom|internal/);
});

test('free text cannot inject PostgREST filter syntax', () => {
  assert.equal(cleanTerm('ana),id.neq.0,(name.ilike.*'), 'ana id.neq.0 name.ilike.');
  assert.doesNotMatch(cleanTerm('a,b(c)d*e%f\\g"h\'i:j'), /[,()*%\\"':]/);
  assert.equal(cleanTerm(null), '');
  assert.equal(cleanTerm('x'.repeat(500)).length, 80);
});

test('buscar_clientes always hides deleted rows, caps the page and reports the total', async () => {
  const db = fakeDb({ leads: { data: [{ id: LEAD, name: 'Luis', stage: 'Seguimiento', hot_auto: true, opt_out: false }], count: 41, error: null } });
  const reply = await call('buscar_clientes', { texto: 'luis),x', limite: 9999, solo_calientes: true, etapa: 'Seguimiento' }, context(db));
  const data = payload(reply);
  assert.equal(data.total, 41);
  assert.deepEqual(data.clientes, [{ id: LEAD, nombre: 'Luis', etapa: 'Seguimiento', caliente: true }]);
  const steps = stepsOf(db, 'leads');
  assert.ok(steps.some(s => s[0] === 'is' && s[1] === 'deleted_at' && s[2] === null));
  assert.deepEqual(steps.find(s => s[0] === 'range').slice(1), [0, 49]);
  const or = steps.find(s => s[0] === 'or')[1];
  assert.match(or, /^name\.ilike\.\*luis x\*,/);
  assert.doesNotMatch(or, /\)/);
});

test('ver_cliente rejects ids that are not uuids and reports missing or hidden clients', async () => {
  const bad = await call('ver_cliente', { cliente_id: "1; drop table leads" }, context(fakeDb()));
  assert.equal(bad.result.isError, true);
  const hidden = await call('ver_cliente', { cliente_id: LEAD }, context(fakeDb({ leads: { data: null, error: null } })));
  assert.equal(hidden.result.isError, true);
  assert.match(hidden.result.content[0].text, /no tienes acceso/);
});

test('ver_cliente assembles the file and only reads WhatsApp when asked', async () => {
  const tables = {
    leads: { data: { id: LEAD, name: 'Luis', stage: 'Zoom Agendado', bio: 'Inversionista', tasks: [{ text: 'Enviar brochure' }], action_history: Array.from({ length: 30 }, (_, i) => ({ i })) }, error: null },
    expediente_items: { data: [{ tipo: 'nota', titulo: 'Nota', descripcion: 'Quiere 2 recámaras', created_at: '2026-12-01' }], error: null },
    whatsapp_messages: { data: [{ direction: 'out', content: 'Hola', sender_name: 'Ana', message_created_at: '2' }, { direction: 'in', content: 'Me interesa', message_created_at: '1' }], error: null },
  };
  const quiet = fakeDb(tables);
  const file = payload(await call('ver_cliente', { cliente_id: LEAD }, context(quiet)));
  assert.equal(file.perfil, 'Inversionista');
  assert.equal(file.historial_reciente.length, 10);
  assert.equal(file.notas[0].texto, 'Quiere 2 recámaras');
  assert.equal(file.conversacion_whatsapp, undefined);
  assert.equal(quiet.calls.some(c => c.table === 'whatsapp_messages'), false);
  const full = payload(await call('ver_cliente', { cliente_id: LEAD, incluir_conversacion: true }, context(fakeDb(tables))));
  assert.deepEqual(full.conversacion_whatsapp.map(m => m.de), ['cliente', 'Ana']);
});

test('resumen_pipeline counts by stage in pipeline order and hides the team from advisors', async () => {
  const rows = [
    { stage: 'Seguimiento', asesor_name: 'Ana', hot: true, presupuesto: 100, next_action_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-09T00:00:00Z', created_at: '2026-12-08T00:00:00Z' },
    { stage: 'Contáctame Ya', asesor_name: 'Ana', presupuesto: 50, next_action_at: null, updated_at: '2026-10-01T00:00:00Z', created_at: '2026-09-01T00:00:00Z' },
    { stage: 'Contáctame Ya', asesor_name: 'Beto', opt_out: true, next_action_at: null, updated_at: '2026-10-01T00:00:00Z', created_at: '2026-09-01T00:00:00Z' },
  ];
  const tables = { leads: { data: rows, error: null }, org_stages: { data: [{ nombre: 'Contáctame Ya', orden: 1 }, { nombre: 'Seguimiento', orden: 9 }], error: null } };
  const mine = payload(await call('resumen_pipeline', {}, context(fakeDb(tables))));
  assert.deepEqual(mine.por_etapa.map(s => [s.etapa, s.clientes]), [['Contáctame Ya', 2], ['Seguimiento', 1]]);
  assert.deepEqual(mine.totales, { clientes: 3, calientes: 1, nuevos_7_dias: 1, acciones_vencidas: 1, sin_proxima_accion: 1, sin_cambios_14_dias: 1, no_contactar: 1 });
  assert.equal(mine.por_asesor, undefined);
  const admin = payload(await call('resumen_pipeline', {}, { ...context(fakeDb(tables)), profile: { ...profile, scope: 'organizacion' } }));
  assert.deepEqual(admin.por_asesor.map(a => a.asesor), ['Ana', 'Beto']);
});

test('clientes_por_atender uses the local day of the user and skips do-not-contact', async () => {
  const db = fakeDb({ leads: { data: [], error: null } });
  const data = payload(await call('clientes_por_atender', {}, context(db)));
  assert.equal(data.fecha_local, '2026-12-10');
  const steps = stepsOf(db, 'leads');
  // 18:00Z en Cancún (UTC-5) → el día local empieza a las 05:00Z.
  assert.ok(steps.some(s => s[0] === 'gte' && s[1] === 'next_action_at' && s[2] === '2026-12-10T05:00:00.000Z'));
  assert.ok(steps.some(s => s[0] === 'lt' && s[1] === 'next_action_at' && s[2] === '2026-12-11T05:00:00.000Z'));
  assert.equal(steps.filter(s => s[0] === 'not' && s[1] === 'do_not_contact').length, 4);
  assert.equal(steps.filter(s => s[0] === 'not' && s[1] === 'opt_out').length, 4);
});

test('agregar_nota writes only to a client the user can see, through the CRM rpc', async () => {
  const hidden = fakeDb({ leads: { data: null, error: null } });
  const refused = await call('agregar_nota', { cliente_id: LEAD, texto: 'Llamar el lunes' }, context(hidden));
  assert.equal(refused.result.isError, true);
  assert.equal(hidden.calls.some(c => c.rpc), false);

  const db = fakeDb({ leads: { data: { id: LEAD, name: 'Luis' }, error: null } }, { add_expediente_item: { data: 'note-1', error: null } });
  const saved = payload(await call('agregar_nota', { cliente_id: LEAD, texto: '  Llamar el lunes  ' }, context(db)));
  assert.deepEqual(saved, { guardada: true, nota_id: 'note-1', cliente: 'Luis', titulo: 'Nota desde el asistente de IA' });
  const rpc = db.calls.find(c => c.rpc);
  assert.equal(rpc.rpc, 'add_expediente_item');
  assert.equal(rpc.args.p_tipo, 'nota');
  assert.equal(rpc.args.p_descripcion, 'Llamar el lunes');
  assert.deepEqual(rpc.args.p_metadata, { source: 'mcp' });

  for (const texto of ['', 'x'.repeat(4001)]) {
    const invalid = fakeDb();
    assert.equal((await call('agregar_nota', { cliente_id: LEAD, texto }, context(invalid))).result.isError, true);
    assert.equal(invalid.calls.length, 0);
  }
});

test('prompts are listed and rendered with the client name', async () => {
  const ctx = context(fakeDb());
  const list = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'prompts/list' }, ctx);
  assert.deepEqual(list.result.prompts.map(p => p.name), ['plan_del_dia', 'preparar_seguimiento', 'revision_del_pipeline']);
  const prompt = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'prompts/get', params: { name: 'preparar_seguimiento', arguments: { cliente: 'Luis Pérez' } } }, ctx);
  assert.match(prompt.result.messages[0].content.text, /Luis Pérez/);
});

test('the edge function runs as the signed-in user and never with service_role', () => {
  const source = ['index.ts', 'tools.mjs', 'protocol.mjs'].map(f => readFileSync(new URL(`../supabase/functions/stratos-mcp/${f}`, import.meta.url), 'utf8')).join('\n');
  assert.doesNotMatch(source, /SERVICE_ROLE_KEY|service_role_key|sb_secret_/);
  assert.match(source, /WWW-Authenticate/);
  assert.match(source, /resource_metadata=/);
  assert.match(source, /user\.role !== 'authenticated'/);
  // Las escrituras del conector se limitan a la nota del expediente.
  assert.doesNotMatch(source, /\.(update|delete|upsert|insert)\(/);
  assert.deepEqual([...source.matchAll(/\.rpc\('([a-z_]+)'/g)].map(m => m[1]), ['add_expediente_item']);
});

test('the branded /mcp address reaches the function before the SPA catch-all', () => {
  const { rewrites } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const index = source => rewrites.findIndex(r => r.source === source);
  const catchAll = rewrites.findIndex(r => r.destination === '/index.html');
  for (const source of ['/mcp', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
    assert.ok(index(source) >= 0 && index(source) < catchAll, source);
    assert.match(rewrites[index(source)].destination, /^https:\/\/glulgyhkrqpykxmujodb\.supabase\.co\/functions\/v1\/stratos-mcp(\/\.well-known\/oauth-protected-resource)?\?h=app$/);
  }
});
