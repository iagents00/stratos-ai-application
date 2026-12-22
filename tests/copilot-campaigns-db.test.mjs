import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { PGlite } = await import(process.env.STRATOS_PGLITE_MODULE || '@electric-sql/pglite');

const org = '10000000-0000-4000-a000-000000000001', other = '10000000-0000-4000-a000-000000000002';
const boss = '20000000-0000-4000-a000-000000000001', partner = '20000000-0000-4000-a000-000000000002', seller = '20000000-0000-4000-a000-000000000003', stranger = '20000000-0000-4000-a000-000000000004';
const receipts = { [boss]: '30000000-0000-4000-a000-000000000001', [partner]: '30000000-0000-4000-a000-000000000002', [seller]: '30000000-0000-4000-a000-000000000003', [stranger]: '30000000-0000-4000-a000-000000000004' };
const migration = readFileSync('supabase/migrations/342_ads_agent.sql', 'utf8');

async function database() {
  const db = new PGlite();
  await db.exec(`
   create role anon; create role authenticated; create role service_role;
   create table organizations(id uuid primary key,active boolean default true);
   create table profiles(id uuid primary key,organization_id uuid,role text,telegram_chat_id bigint,active boolean default true);
   create table copilot_deliveries(id uuid primary key,organization_id uuid,profile_id uuid,status text default 'processing',created_at timestamptz default now());
   create table tg_bot_activity(id bigserial primary key,organization_id uuid,telegram_chat_id bigint,role text,content text,created_at timestamptz default clock_timestamp());
   insert into organizations(id) values('${org}'),('${other}');
   insert into profiles(id,organization_id,role,telegram_chat_id) values('${boss}','${org}','super_admin',-1),('${partner}','${org}','admin',-2),('${seller}','${org}','asesor',-3),('${stranger}','${other}','admin',-4);
   insert into copilot_deliveries(id,organization_id,profile_id) values('${receipts[boss]}','${org}','${boss}'),('${receipts[partner]}','${org}','${partner}'),('${receipts[seller]}','${org}','${seller}'),('${receipts[stranger]}','${other}','${stranger}');`);
  // Applying it twice changes nothing.
  await db.exec(migration); await db.exec(migration);
  const call = async (name, ...args) => (await db.query(`select ${name}(${args.map(value => (value === null ? 'null' : typeof value === 'boolean' ? value : `'${(typeof value === 'object' ? JSON.stringify(value) : value).replaceAll("'", "''")}'`)).join(',')}) r`)).rows[0].r;
  return { db, call,
    context: (who, company = org) => call('fn_ads_agent_context', company, who, receipts[who]),
    propose: (who, extra = {}) => call('fn_ads_agent_propose', org, who, receipts[who], { action: 'activar', campaign_id: '700001', campaign_name: "Campaña d'Oro", daily_minor: 5000, fingerprint: 'a'.repeat(64), card: 'tarjeta', ...extra }),
    claim: (who, id, accept = true) => call('fn_ads_agent_claim', org, who, receipts[who], id, accept),
    status: async id => (await db.query(`select status from ads_agent_proposals where id='${id}'`)).rows[0].status };
}
const enable = (db, extra = '') => db.exec(`insert into ads_agent_config(organization_id,enabled,live,ad_account_id,currency,max_daily_minor,approver_ids) values('${org}',true,true,'10001','MXN',10000,'{${boss},${partner},${seller}}');${extra}`);

test('it ships off, and once on it answers only approvers with an administrative role in their own company', async () => {
  const w = await database();
  assert.equal(await w.context(boss), null);
  await assert.rejects(w.propose(boss), /Not an approver/);
  await enable(w.db);
  assert.deepEqual(await w.context(boss), { account: '10001', currency: 'MXN', max_daily_minor: 10000, live: true, open: null });
  assert.equal(await w.context(seller), null);
  assert.equal(await w.context(stranger), null);
  assert.equal(await w.context(stranger, other), null);
  await assert.rejects(w.propose(seller), /Not an approver/);
  // Without a request in progress there is nothing to answer.
  await w.db.exec(`update copilot_deliveries set status='completed' where profile_id='${boss}'`);
  assert.equal(await w.context(boss), null);
  await w.db.exec(`update copilot_deliveries set status='processing',created_at=now()-interval '10 minutes' where profile_id='${boss}'`);
  assert.equal(await w.context(boss), null);
});

test('a card is taken once, by the person who saw it, before it expires', async () => {
  const w = await database();
  await enable(w.db);
  const id = await w.propose(boss);
  assert.equal(await w.claim(partner, id), null);
  const taken = await w.claim(boss, id);
  assert.deepEqual([taken.campaign_id, taken.campaign_name, taken.action, taken.live], ['700001', "Campaña d'Oro", 'activar', true]);
  assert.equal(await w.claim(boss, id), null);
  assert.equal(await w.call('fn_ads_agent_finish', org, partner, id, 'hecha', 'x'), false);
  assert.equal(await w.call('fn_ads_agent_finish', org, boss, id, 'hecha', 'ACTIVE'), true);
  assert.equal(await w.call('fn_ads_agent_finish', org, boss, id, 'rechazada', 'x'), false);
  assert.equal(await w.status(id), 'hecha');
  const old = await w.propose(boss);
  await w.db.exec(`update ads_agent_proposals set expires_at=now()-interval '1 second' where id='${old}'`);
  assert.equal(await w.claim(boss, old), null);
  const first = await w.propose(boss), second = await w.propose(boss);
  assert.equal(await w.claim(boss, first), null);
  assert.equal(await w.status(first), 'reemplazada');
  await w.claim(boss, second, false);
  assert.equal(await w.status(second), 'cancelada');
  assert.equal(await w.claim(boss, second), null);
});

test('the daily limit holds in the database too, and a change of settings voids an open card', async () => {
  const w = await database();
  await enable(w.db);
  await assert.rejects(w.propose(boss, { daily_minor: 10001 }), /Over the daily limit/);
  await assert.rejects(w.propose(boss, { daily_minor: null }), /Over the daily limit/);
  await assert.rejects(w.propose(boss, { action: 'borrar' }));
  assert.ok(await w.propose(boss, { action: 'pausar', daily_minor: null }));
  for (const change of ["max_daily_minor=4000", "live=false", "ad_account_id='20002'", 'enabled=false', `approver_ids='{${partner}}'`]) {
    await w.db.exec(`update ads_agent_config set enabled=true,live=true,ad_account_id='10001',max_daily_minor=10000,approver_ids='{${boss},${partner}}'`);
    const id = await w.propose(boss);
    await w.db.exec(`update ads_agent_config set ${change}`);
    assert.equal(await w.claim(boss, id), null, change);
  }
});

test('a written yes counts only while the card is the last thing the Copilot said', async () => {
  const w = await database();
  await enable(w.db);
  const id = await w.propose(boss);
  const say = (role, content) => w.db.exec(`insert into tg_bot_activity(organization_id,telegram_chat_id,role,content) values('${org}',-1,'${role}','${content}')`);
  assert.equal((await w.context(boss)).open, null);
  await say('ai', 'tarjeta'); await say('user', 'sí');
  assert.deepEqual((await w.context(boss)).open, { id });
  assert.equal((await w.context(partner)).open, null);
  await say('ai', '▸ Recordatorio');
  assert.equal((await w.context(boss)).open, null);
});

test('no signed-in account reaches the tables or the functions directly', async () => {
  const w = await database();
  const { rows } = await w.db.query(`select r.rolname||' '||f.proname x from pg_proc f cross join pg_roles r where (f.proname like 'fn_ads_agent%' or f.proname like '\\_ads_agent%') and r.rolname in ('anon','authenticated') and has_function_privilege(r.rolname,f.oid,'execute')
    union all select r.rolname||' '||t from unnest(array['ads_agent_config','ads_agent_proposals']) t cross join pg_roles r where r.rolname in ('anon','authenticated') and has_table_privilege(r.rolname,t,'select,insert,update,delete')`);
  assert.deepEqual(rows, []);
  assert.equal((await w.db.query("select count(*)::int n from pg_class where relname in ('ads_agent_config','ads_agent_proposals') and relrowsecurity")).rows[0].n, 2);
});
