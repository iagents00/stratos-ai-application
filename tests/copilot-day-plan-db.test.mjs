import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schedulePlan, wantsDayPlan } from '../supabase/functions/copilot-deliver/plan-turn.mjs';
const { PGlite } = await import(process.env.STRATOS_PGLITE_MODULE || '@electric-sql/pglite');

const org = '10000000-0000-4000-a000-000000000001', other = '10000000-0000-4000-a000-000000000002';
const me = '20000000-0000-4000-a000-000000000001', mate = '20000000-0000-4000-a000-000000000002', stranger = '20000000-0000-4000-a000-000000000003';
const migration = name => readFileSync(`supabase/migrations/${name}`, 'utf8');

// The functions 341 changes by one expression, reduced to the part it touches.
const everyone = [`create function _copilot_crm_enabled(uuid) returns boolean language sql stable as $$select false$$`,
  `create function bot_agenda_personal_create(p_chat bigint,p_args jsonb) returns jsonb language sql as $$select jsonb_build_object('reply',jsonb_build_object('text','Tarea suelta'))$$`,
  `create function copilot_agenda_create_from_text(p_text text,p_category text default null) returns jsonb language plpgsql as $$
   declare v_profile profiles%rowtype; v_chat_id bigint;
   begin
    select * into v_profile from profiles where id=current_setting('test.user')::uuid; v_chat_id:=v_profile.telegram_chat_id;
  if public._copilot_assistant_enabled(v_profile.organization_id) then return null; end if;
    return bot_agenda_personal_create(v_chat_id,'{}');
   end $$`,
  `create function fn_proactive_check_report(jsonb) returns jsonb language sql as $$select '{"has_report":true}'::jsonb$$`,
  `create function copilot_handle_pending(p_text text) returns text language plpgsql as $$
   declare v_org uuid; v_check jsonb;
   begin
    select organization_id into v_org from profiles where id=current_setting('test.user')::uuid;
  v_check := public.fn_proactive_check_report(jsonb_build_object('text', p_text));
    return 'Guardé tu plan del Zoom';
   end $$`,
  `create function fn_copilot_followup_bounded(p_org uuid) returns boolean language sql stable as $$select coalesce((select meta_config #> '{crm,copilotFollowupScheduleMinutes}'='[3,30,60]'::jsonb from organizations where id=p_org),false)$$`,
  `create table chased(reminder uuid)`,
  `create function fn_copilot_followup_capture() returns trigger language plpgsql as $$
   declare v_now timestamptz;
   begin
    if new.status<>'sent' or old.status='sent' then return new; end if;
 v_now:=coalesce(new.sent_at,now());
    insert into chased values(new.id);
    return new;
   end $$`,
  `create trigger copilot_followup_capture after update of status on proactive_reminders for each row execute function fn_copilot_followup_capture()`];

async function database() {
  const db = new PGlite();
  await db.exec(`
   create role anon; create role authenticated; create role service_role;
   create table organizations(id uuid primary key,name text,active boolean default true,meta_config jsonb default '{}');
   create table profiles(id uuid primary key,organization_id uuid,name text,role text,telegram_chat_id bigint,active boolean default true,timezone text default 'America/Cancun',work_tz text,updated_at timestamptz default now());
   create table leads(id uuid primary key default gen_random_uuid(),organization_id uuid,asesor_id uuid,asesor_name text,name text,phone text,email text,stage text,budget text,presupuesto numeric,budget_currency text,project text,campaign text,next_action text,next_action_at timestamptz,selected_time timestamptz,visita_at timestamptz,notas text,created_at timestamptz default now(),updated_at timestamptz default now(),deleted_at timestamptz);
   create table team_actions(id uuid primary key default gen_random_uuid(),organization_id uuid not null,text text not null,asesor_id uuid,asesor_name text,category text default 'General',priority text not null default 'normal',
     done boolean not null default false,due_at timestamptz,completed_at timestamptz,nota text,assignee_type text not null default 'human',order_idx int not null default 0,created_by uuid,created_at timestamptz not null default now(),
     updated_at timestamptz not null default now(),evidence_at timestamptz,last_response_at timestamptz,status text,source_request_id uuid,source_task_id uuid);
   create table proactive_reminders(id uuid primary key default gen_random_uuid(),organization_id uuid not null,lead_id uuid,asesor_id uuid,asesor_name text,tipo text not null,scheduled_at timestamptz not null default now(),
     status text not null default 'pending',payload jsonb not null default '{}',dedupe_key text unique,ignore_quiet boolean not null default false,sent_at timestamptz,created_at timestamptz default now());
   create table proactive_config(organization_id uuid,team_notify_on_assign boolean,team_requires_evidence boolean,enabled boolean);
   create table expediente_items(organization_id uuid,lead_id uuid,titulo text,descripcion text,created_at timestamptz,deleted_at timestamptz);
   create table copilot_deliveries(id uuid primary key default gen_random_uuid(),organization_id uuid not null,profile_id uuid not null,input_hash text not null,status text not null default 'processing',response jsonb,error_code text,created_at timestamptz not null default now(),finished_at timestamptz);
   create table tg_bot_activity(id bigserial primary key,organization_id uuid,telegram_chat_id bigint,role text,content text,created_at timestamptz default now(),meta jsonb);
   create table sent_notices(tipo text,texto text,dedupe text unique);
   create function unaccent(text) returns text language sql immutable as $$select translate($1,'áéíóúñÁÉÍÓÚÑ','aeiounAEIOUN')$$;
   create function _copilot_assistant_enabled(uuid) returns boolean language sql stable as $$select $1='${org}'$$;
   create function _copilot_msg_norm(p_text text) returns text language sql immutable as $$select btrim(regexp_replace(translate(lower(coalesce(p_text,'')),'áéíóúüñ','aeiouun'),'\\s+',' ','g'))$$;
   create function _copilot_msg_same(text,text) returns boolean language sql as $$select $1=$2$$;
   create function fn_copilot_ops_report(uuid,text,text) returns void language sql as $$select$$;
   create function fn_tz_de(uuid) returns text language sql stable as $$select 'America/Cancun'::text$$;
   create function fn_user_tz(p_org uuid,p_tg bigint) returns text language sql stable as $$select timezone from profiles where organization_id=p_org and telegram_chat_id=p_tg$$;
   create function fn_mkt_in_window(uuid,timestamptz) returns boolean language sql as $$select true$$;
   create function _mkt_notify(uuid,uuid,text,bigint,p_tipo text,p_texto text,p_dedupe text) returns void language sql as $$insert into sent_notices values(p_tipo,p_texto,p_dedupe) on conflict do nothing$$;
   create function _ventas_find_profile(p_org uuid,p_name text) returns setof profiles language sql as $$select * from profiles where organization_id=p_org and name ilike '%'||p_name||'%' limit 1$$;
   create function fn_due_ventas(uuid,text,text) returns timestamptz language sql as $$select now()+interval '1 day'$$;
   create function fn_titulo_limpio(text) returns text language sql as $$select $1$$;
   create function fn_titulo_sin_el_nombre(text,text) returns text language sql as $$select $1$$;
   create function fn_quitar_tiempo(text) returns text language sql as $$select $1$$;
   create function fn_fmt_fecha_legible(timestamptz,text) returns text language sql as $$select $1::text$$;
   create function fn_hora_humana(p_ts timestamptz,p_tz text) returns text language sql stable as $$select 'las '||to_char(p_ts at time zone p_tz,'FMHH12:MI')||case when extract(hour from p_ts at time zone p_tz)<12 then ' a.m.' else ' p.m.' end$$;
   create function fn_fecha_humana(p_d date) returns text language sql stable as $$select (array['domingo','lunes','martes','miércoles','jueves','viernes','sábado'])[extract(dow from p_d)::int+1]||' '||extract(day from p_d)::int||' de '||
     (array['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'])[extract(month from p_d)::int]$$;
   create function fn_fecha_humana(p_ts timestamptz,p_tz text,p_h boolean) returns text language sql stable as $$select fn_fecha_humana((p_ts at time zone p_tz)::date)||' a '||fn_hora_humana(p_ts,p_tz)$$;
   create function fn_proactive_scan_team_actions(payload jsonb) returns bigint language sql as $$select count(*) from public.team_actions a where position('copilot_personal_reminder' in coalesce(a.nota,''))=0 and not a.done$$;
   create function fn_proactive_scan_team_overdue(payload jsonb) returns bigint language sql as $$select count(*) from public.team_actions a where position('copilot_personal_reminder' in coalesce(a.nota,''))=0 and not a.done$$;
   create function fn_crm_business_for_stage(uuid,text) returns jsonb language sql as $$select null::jsonb$$;
   create function fn_org_stages_list(uuid) returns text[] language sql as $$select array[]::text[]$$;
   create function fn_effective_org_stages(uuid) returns table(nombre text,orden int) language sql as $$select null::text,0 where false$$;
   create function _copilot_words(text) returns text language sql immutable as $$select lower($1)$$;
  `);
  await db.exec(migration('338_copilot_exact_dates_everywhere.sql').split('$function$;')[0] + '$function$;');
  await db.exec(`
   create function fn_copilot_delivery_finish(p_org uuid,p_profile uuid,p_id uuid,p_status text,p_response jsonb,p_code text default null) returns boolean language plpgsql as $$
   begin
    update copilot_deliveries set status=p_status,response=p_response,error_code=p_code,finished_at=now() where id=p_id and organization_id=p_org and profile_id=p_profile and status='processing';
    if not found then return false; end if;
    insert into tg_bot_activity(organization_id,telegram_chat_id,role,content) select p_org,telegram_chat_id,'ai',p_response#>>'{reply,text}' from profiles where id=p_profile;
    return true;
   end $$;`);
  const lookup = migration('339_copilot_finds_new_contacts.sql');
  await db.exec(lookup.slice(lookup.indexOf('create or replace function public._copilot_assistant_lookup(')));
  await db.exec(migration('340_copilot_organizes_own_day.sql'));
  // Applying it twice changes nothing.
  await db.exec(migration('340_copilot_organizes_own_day.sql'));
  for (const statement of everyone) await db.exec(statement);
  for (let twice = 0; twice < 2; twice++) await db.exec(migration('341_copilot_day_plan_for_everyone.sql'));
  await db.query("insert into organizations(id,name,meta_config) values($1,'Propia','{\"mkt_persecucion\":\"on\"}'),($2,'Ajena','{}')", [org, other]);
  await db.query("insert into profiles(id,organization_id,name,role,telegram_chat_id) values($1,$2,'Operador Uno','super_admin',-71),($3,$2,'Mía Compañera','asesor',-72),($4,$5,'Persona Ajena','admin',-73)", [me, org, mate, stranger, other]);
  return db;
}

const activity = (text, extra = {}) => ({ position: 0, text, date: '2040-12-19', start: '', end: '', minutes: 0, remind_before: -1, ...extra });
const request = extra => ({ intent: 'plan', mode: 'new', date: '', activities: [], removed: [], relayout: false, day_start: '', minutes_min: 0, minutes_max: 0, timezone: '', clarification: '', ...extra });
const now = new Date('2040-12-19T07:47:00Z');
const dictated = request({ minutes_min: 60, minutes_max: 80, activities: [activity('Levantarme y alistarme'), activity('Textear lo del sistema'), activity('Reunión con Mario'), activity('Ir con mi papá', { start: '17:00' })] });

test('the dictated day becomes one activity and one reminder each, only for the person who wrote it', async () => {
  const db = await database();
  try {
    const receipt = async (text, owner = me, company = org) => (await db.query("insert into copilot_deliveries(profile_id,organization_id,input_hash) values($1,$2,md5($3||E'\\n\\ncrm')) returning id", [owner, company, text])).rows[0].id;
    const apply = async (plan, { text = 'Organízame el día', owner = me, company = org, id } = {}) => {
      const receiptId = id ?? await receipt(text, owner, company);
      return (await db.query('select fn_copilot_apply_day_plan($1,$2,$3,$4,$5) r', [company, owner, receiptId, text, plan])).rows[0].r;
    };
    const saved = async () => {
      const id = await receipt('leer');
      const rows = (await db.query('select fn_copilot_day_plan($1,$2,$3) r', [org, me, id])).rows[0].r;
      await db.query("update copilot_deliveries set status='completed' where id=$1", [id]);
      return rows;
    };
    const local = rows => rows.map((row, index) => ({ ...row, position: index + 1, date: '2040-12-19', start: new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit' }).format(new Date(row.at)) }));
    const actions = async () => (await db.query('select * from team_actions where day_plan is not null order by due_at')).rows;
    const pending = async () => (await db.query("select scheduled_at,payload from proactive_reminders where status='pending' order by scheduled_at")).rows;

    await db.query("insert into leads(organization_id,asesor_id,name,next_action,next_action_at) values($1,$2,'Ana Prueba','Llamarle','2040-12-19T20:00Z'),($1,$3,'De otra persona','Llamarle','2040-12-19T20:00Z')", [org, me, mate]);
    const schedule = { ...schedulePlan({ plan: dictated, now, zone: 'America/Los_Angeles' }), sure: true };
    const id = await receipt('Organízame el día');
    const first = await apply(schedule, { id });
    assert.equal(first.source, 'assistant');
    assert.match(first.reply.text, /^Organicé tu miércoles 19 de diciembre \(hora del Pacífico\):\n• 7:00 a\.m\. Levantarme y alistarme\n/);
    assert.match(first.reply.text, /• 5:00 p\.m\. Ir con mi papá/);
    assert.match(first.reply.text, /Además ya tenías en tu agenda:\n• 12:00 p\.m\. Llamarle \(Ana Prueba\)/);
    assert.doesNotMatch(first.reply.text, /De otra persona/);
    let rows = await actions();
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.equal(row.asesor_id, me); assert.equal(row.created_by, me); assert.equal(row.organization_id, org); assert.equal(row.category, 'personal'); assert.equal(row.nota, null);
    }
    // 5 p.m. on the person's phone, not on the account's default zone.
    assert.equal(rows[3].due_at.toISOString(), '2040-12-20T01:00:00.000Z');
    assert.deepEqual(rows.map(r => r.order_idx), [...rows.map(r => r.order_idx)].sort((a, b) => a - b));
    assert.deepEqual((await pending()).map(r => r.scheduled_at.toISOString()), rows.map(r => r.due_at.toISOString()));
    // The reply, the user's turn and the receipt were saved with it, and the same receipt cannot write twice.
    assert.equal((await db.query('select status from copilot_deliveries where id=$1', [id])).rows[0].status, 'completed');
    assert.deepEqual((await db.query('select role from tg_bot_activity order by id')).rows.map(r => r.role).sort(), ['ai', 'user']);
    await assert.rejects(apply(schedule, { id }), /outside this receipt/);
    assert.equal((await actions()).length, 4);

    // The same dictation again updates the same rows.
    const ids = rows.map(r => r.id).sort();
    const again = await apply({ ...schedulePlan({ plan: dictated, current: local(await saved()), now, zone: 'America/Los_Angeles' }), sure: true });
    assert.deepEqual((await actions()).map(r => r.id).sort(), ids);
    assert.equal((await pending()).length, 4);
    assert.doesNotMatch(again.reply.text, /reemplaza/);

    // «Quita lo de Mario» and «empieza a las 8».
    const without = await apply(schedulePlan({ plan: request({ mode: 'change', date: '2040-12-19', removed: [3] }), current: local(await saved()), now, zone: 'America/Los_Angeles' }));
    assert.match(without.reply.text, /^Actualicé tu|^Quité de tu día/);
    const later = await apply(schedulePlan({ plan: request({ mode: 'change', date: '2040-12-19', relayout: true, day_start: '08:00' }), current: local(await saved()), now, zone: 'America/Los_Angeles' }));
    assert.match(later.reply.text, /^Actualicé tu miércoles 19 de diciembre[^]*• 8:00 a\.m\. Levantarme/);
    assert.doesNotMatch(later.reply.text, /Mario/);
    rows = await actions();
    assert.equal(rows.length, 3);
    assert.deepEqual((await pending()).map(r => r.scheduled_at.toISOString()), rows.map(r => r.due_at.toISOString()));
    // Moving back to an earlier hour brings its cancelled reminder back instead of losing it.
    await apply(schedulePlan({ plan: request({ mode: 'change', date: '2040-12-19', relayout: true, day_start: '07:00' }), current: local(await saved()), now, zone: 'America/Los_Angeles' }));
    rows = await actions();
    assert.deepEqual((await pending()).map(r => r.scheduled_at.toISOString()), rows.map(r => r.due_at.toISOString()));

    // Nobody else reads or changes this plan, neither a colleague nor another company.
    const foreign = { zone: 'America/Cancun', replace: false, items: [], removed: [rows[0].id], notes: [] };
    await assert.rejects(apply(foreign, { owner: mate }), /plan changed/);
    await assert.rejects(apply({ ...foreign, removed: [], items: [{ id: rows[0].id, text: 'Tomado', local: '2040-12-19T10:00', minutes: 30 }] }, { owner: mate }), /plan changed/);
    await assert.rejects(apply(foreign, { owner: stranger, company: other }), /plan changed/);
    await assert.rejects(apply({ ...foreign, zone: 'Marte/Olimpo' }), /time zone/);
    assert.equal((await actions()).length, 3);
    for (const role of ['anon', 'authenticated']) for (const fn of ['fn_copilot_apply_day_plan(uuid,uuid,uuid,text,jsonb)', 'fn_copilot_day_plan(uuid,uuid,uuid)', 'fn_copilot_day_context(uuid,uuid,uuid,text)',
      'fn_copilot_personal_reminders_tick()', '_copilot_day_plan_turn(uuid,bigint,text)', '_copilot_day_plan_enabled(uuid)', '_copilot_day_plan_wording(text)', '_copilot_receipt_matches(text,text)']) {
      assert.equal((await db.query('select has_function_privilege($1,$2,$3) r', [role, 'public.' + fn, 'execute'])).rows[0].r, false);
    }

    // «¿Qué tengo mañana?» tells the plan in its own hours and says which ones they are.
    const agenda = (await db.query(`select _copilot_assistant_lookup($1,$2,'[{"name":"agenda","query":"mañana"}]') r`, [org, me])).rows[0].r[0].resultado.tareas;
    assert.deepEqual(agenda, []); // beyond the eight days this lookup covers
    const soon = new Date(Date.now() + 26 * 3600_000).toISOString().slice(0, 10);
    await apply({ zone: 'America/Los_Angeles', replace: false, sure: true, removed: [], notes: [], items: [{ id: null, text: 'Gimnasio', local: `${soon}T10:00`, minutes: 60, min: 60, max: 60, fixed: true, remind: 15 }] });
    const near = (await db.query(`select _copilot_assistant_lookup($1,$2,'[{"name":"agenda","query":"mañana"}]') r`, [org, me])).rows[0].r[0].resultado.tareas;
    assert.equal(near.length, 1);
    assert.match(near[0].cuando, /a las 10:00 a\.m\. \(hora del Pacífico\)$/);
    const early = (await db.query("select scheduled_at,payload from proactive_reminders where payload->>'text' like 'Gimnasio%'")).rows[0];
    assert.equal(new Date(early.payload.due_at) - early.scheduled_at, 15 * 60_000);

    // Done, unchecked, renamed, moved or deleted in Mi Espacio: the reminder follows the activity.
    const last = (await actions()).at(-1);
    const bell = async () => (await db.query("select scheduled_at,payload->>'text' as text from proactive_reminders where status='pending' and payload->>'action_id'=$1", [last.id])).rows;
    assert.equal((await bell()).length, 1);
    await db.query('update team_actions set done=true where id=$1', [last.id]);
    assert.equal((await bell()).length, 0);
    await db.query('update team_actions set done=false where id=$1', [last.id]);
    await db.query("update team_actions set text='Visitar a mi papá' where id=$1", [last.id]);
    assert.deepEqual((await bell()).map(r => r.text), ['Visitar a mi papá']);
    await db.query("update team_actions set due_at=due_at+interval '1 hour' where id=$1", [last.id]);
    assert.deepEqual((await bell()).map(r => +r.scheduled_at), [+last.due_at + 3600_000]);
    await db.query('delete from team_actions where id=$1', [last.id]);
    assert.equal((await bell()).length, 0);

    // Cancelling everything leaves no reminder behind.
    const all = await saved();
    const gone = await apply({ zone: 'America/Los_Angeles', replace: false, items: [], notes: [], removed: all.map(x => x.id) });
    assert.match(gone.reply.text, /^Quité de tu día: .*Ya no te avisaré de eso\.$/);
    assert.equal((await pending()).length, 0);
  } finally { await db.close(); }
});

test('a planned activity gets its own reminder only, and a personal reminder is not announced twice at its hour', async () => {
  const db = await database();
  try {
    const add = async (text, minutes, plan) => (await db.query(`insert into team_actions(organization_id,text,asesor_id,asesor_name,category,due_at,created_by,day_plan) values($1,$2,$3,'Operador Uno','personal',now()+make_interval(mins=>$4),$3,$5) returning id,due_at`, [org, text, me, minutes, plan])).rows[0];
    for (const minutes of [0, 9, 58]) await add(`Plan ${minutes}`, minutes, { minutes: 60 });
    const reminder = await add('Recordatorio propio', 0, null);
    await db.query(`insert into proactive_reminders(organization_id,asesor_id,tipo,status,dedupe_key) values($1,$2,'personal','sent','personal_action:'||$3||':'||to_char($4::timestamptz at time zone 'UTC','YYYYMMDDHH24MISS'))`, [org, me, reminder.id, reminder.due_at]);
    const later = await add('Recordatorio de más tarde', 90, null);
    await db.query(`insert into proactive_reminders(organization_id,asesor_id,tipo,scheduled_at,dedupe_key) values($1,$2,'personal',$4,'personal_action:'||$3||':'||to_char($4::timestamptz at time zone 'UTC','YYYYMMDDHH24MISS'))`, [org, me, later.id, later.due_at]);
    const state = async () => (await db.query("select status from proactive_reminders where dedupe_key like 'personal_action:'||$1||'%'", [later.id])).rows[0].status;
    await db.query('update team_actions set done=true where id=$1', [later.id]);
    assert.equal(await state(), 'cancelled');
    await db.query('update team_actions set done=false where id=$1', [later.id]);
    assert.equal(await state(), 'pending');
    await db.query('delete from team_actions where id=$1', [later.id]);
    assert.equal(await state(), 'cancelled');
    await add('Tarea del equipo', 0, null);
    await db.query('select fn_agenda_recordatorios_tick()');
    assert.deepEqual((await db.query('select texto from sent_notices')).rows.map(r => r.texto), ['Es la hora: «Tarea del equipo»']);
    // The team scanners do not chase the plan either.
    assert.equal(Number((await db.query("select fn_proactive_scan_team_actions('{}') n")).rows[0].n), 2);
    assert.equal(Number((await db.query("select fn_proactive_scan_team_overdue('{}') n")).rows[0].n), 2);
  } finally { await db.close(); }
});

test('«para mí» assigns the task to whoever writes, never to a colleague with a similar name', async () => {
  const db = await database();
  try {
    const create = async who => (await db.query("select bot_create_team_action(-71,'Revisar contratos','mañana',$1) r", [who])).rows[0].r.reply.text;
    for (const who of ['para mí', 'Yo', 'mí', 'A mí.', 'conmigo']) assert.match(await create(who), /Operador Uno/, who);
    assert.equal((await db.query('select count(distinct asesor_id)::int n from team_actions')).rows[0].n, 1);
    assert.match(await create('Mía'), /Operador Uno/);
    assert.match(await create('Mía Compañera'), /Responsable: «Mía Compañera»/);
    assert.match(await create(null), /¿para quién registro/);
  } finally { await db.close(); }
});

test('any company gets the plan from any side of the Copilot, and only inside its own receipt', async () => {
  const db = await database();
  try {
    const receipt = async (text, route) => (await db.query("insert into copilot_deliveries(profile_id,organization_id,input_hash) values($1,$2,md5($3||E'\\n\\n'||$4)) returning id", [stranger, other, text, route])).rows[0].id;
    const context = async (id, text, owner = stranger, company = other) => (await db.query('select fn_copilot_day_context($1,$2,$3,$4) r', [company, owner, id, text])).rows[0].r;
    await db.query("insert into tg_bot_activity(organization_id,telegram_chat_id,role,content,created_at,meta) values($1,-73,'user','tengo gym y banco',now()-interval '5 minutes',null),($1,-73,'ai','▸ Recordatorio',now()-interval '4 minutes','{\"kind\":\"personal\"}'),($2,-71,'user','de otra empresa',now()-interval '3 minutes',null)", [other, org]);
    const text = 'Organízame el día';
    for (const route of ['crm', 'marketing', 'tenant', 'nsg', 'dental']) {
      const id = await receipt(text, route);
      const { timezone, history } = await context(id, text);
      assert.equal(timezone, 'America/Cancun');
      assert.deepEqual(history[0], { role: 'user', text: 'tengo gym y banco' });
      assert.ok(history.slice(1).every(turn => turn.role === 'ai' && /^Organicé tu /.test(turn.text)));
      assert.equal(await context(id, 'otro texto'), null);
      assert.equal(await context(id, text, me, org), null);
      const plan = { ...schedulePlan({ plan: dictated, now, zone: 'America/Cancun' }), sure: false };
      const done = (await db.query('select fn_copilot_apply_day_plan($1,$2,$3,$4,$5) r', [other, stranger, id, text, plan])).rows[0].r;
      assert.match(done.reply.text, /^Organicé tu /);
      assert.equal(await context(id, text), null);
    }
    const rows = (await db.query('select organization_id,asesor_id,count(*)::int n from team_actions group by 1,2')).rows;
    assert.ok(rows.every(row => row.organization_id === other && row.asesor_id === stranger));
    const tampered = await receipt(text, 'desconocida');
    assert.equal(await context(tampered, text), null);
    // One company can turn it off.
    await db.query(`update organizations set meta_config='{"crm":{"copilotDayPlan":false}}' where id=$1`, [other]);
    const off = await receipt(text, 'tenant');
    assert.equal(await context(off, text), null);
    await assert.rejects(db.query('select fn_copilot_day_plan($1,$2,$3)', [other, stranger, off]), /outside this receipt/);
    await assert.rejects(db.query(`select fn_copilot_apply_day_plan($1,$2,$3,$4,'{}')`, [other, stranger, off, text]), /not enabled/);
  } finally { await db.close(); }
});

test('older shortcuts leave the plan to the planner, with the same wording gate on both sides', async () => {
  const db = await database();
  try {
    const opens = ['Organízame el día de mañana: gym a las 7', 'planea mi semana', 'Agrega el dentista a mi plan', 'pónmelas en mi calendario, en mi MySpace', 'ármame la agenda de hoy', 'quita el banco del plan de mañana', 'Acomoda  mis\npendientes', 'programame el día de mañana', 'reacomoda mi día', 'ORGANIZA MI JORNADA'];
    const stays = ['Agéndame llamada con Luis mañana a las 3', 'Organízale el día a Luis', 'organiza la semana del equipo', '¿Qué tengo hoy?', 'ponme una tarea para mañana', 'hola', '', 'armario para el martes', 'Registra a Ana Prueba, presupuesto 3 millones'];
    for (const text of [...opens, ...stays]) {
      const sql = (await db.query('select _copilot_day_plan_wording($1) r', [text])).rows[0].r;
      assert.equal(sql, opens.includes(text), text);
      assert.equal(wantsDayPlan({ text, context: {} }), sql, text);
    }
    await db.query("select set_config('test.user',$1,false)", [stranger]);
    const shortcut = async text => (await db.query('select copilot_agenda_create_from_text($1) r', [text])).rows[0].r;
    const pending = async text => (await db.query('select copilot_handle_pending($1) r', [text])).rows[0].r;
    assert.equal(await shortcut('prográmame el día de mañana: gym y banco'), null);
    assert.ok(await shortcut('agrega el dentista a las 6'));
    await db.query("insert into tg_bot_activity(organization_id,telegram_chat_id,role,content) values($1,-73,'ai','Organicé tu jueves 17 de diciembre (hora de Cancún):')", [other]);
    assert.equal(await shortcut('agrega el dentista a las 6'), null);
    assert.equal(await pending('Organízame el día de mañana: gym y banco'), null);
    assert.equal(await pending('Voy a cambiar el plan de pago y organizar la agenda de visitas'), 'Guardé tu plan del Zoom');
  } finally { await db.close(); }
});

test('a personal reminder rings at its hour in every company, once, and a late worker does not silence it', async () => {
  const db = await database();
  try {
    const company = '10000000-0000-4000-a000-000000000003', linked = '20000000-0000-4000-a000-000000000004';
    await db.query(`insert into organizations(id,name,meta_config) values($1,'Con motor','{"crm":{"copilotFollowupScheduleMinutes":[3,30,60]}}')`, [company]);
    await db.query("insert into profiles(id,organization_id,name,role,telegram_chat_id) values($1,$2,'Con Telegram','admin',74)", [linked, company]);
    await db.query('insert into proactive_config(organization_id,enabled) values($1,true),($2,false)', [company, org]);
    const remind = async (company, owner, text, seconds, extra = {}) => (await db.query(`insert into proactive_reminders(organization_id,asesor_id,tipo,scheduled_at,payload,dedupe_key,status) values($1,$2,'personal',now()-make_interval(secs=>$3),jsonb_build_object('text',$4::text),$5,$6) returning id`,
      [company, owner, seconds, text, `${extra.key ?? 'personal_action:'}${text}`, extra.status ?? 'pending'])).rows[0].id;
    await remind(other, stranger, 'Sin motor', 1);
    await remind(org, me, 'Motor apagado', 1);
    await remind(other, stranger, 'Todavía no', -60);
    await remind(other, stranger, 'Cancelado', 1, { status: 'cancelled' });
    await remind(other, stranger, 'De otro proceso', 1, { key: 'otro:' });
    await remind(other, stranger, 'De ayer', 86400);
    await remind(company, linked, 'A tiempo por Telegram', 30);
    const late = await remind(company, linked, 'Telegram atrasado', 150);
    const tick = async () => (await db.query('select fn_copilot_personal_reminders_tick() r')).rows[0].r;
    assert.deepEqual(await tick(), { ok: true, sent: 3, failures: 0 });
    assert.equal((await tick()).sent, 0);
    const said = (await db.query("select organization_id,telegram_chat_id::int chat,content from tg_bot_activity order by content")).rows;
    assert.deepEqual(said, [{ organization_id: org, chat: -71, content: '▸ Recordatorio\n· Motor apagado' }, { organization_id: other, chat: -73, content: '▸ Recordatorio\n· Sin motor' }, { organization_id: company, chat: 74, content: '▸ Recordatorio\n· Telegram atrasado' }]);
    // Only the bounded 3/30/60 schedule chases it; elsewhere it rings once.
    assert.deepEqual((await db.query('select reminder from chased')).rows, [{ reminder: late }]);

    // «Agéndame…» promises a reminder too: it rings where no other worker covers the person's agenda, once.
    const task = (company, owner, text, seconds, category = 'personal') => db.query(`insert into team_actions(organization_id,text,asesor_id,category,due_at,created_by) values($1,$2,$3,$4,now()-make_interval(secs=>$5),$3)`, [company, text, owner, category, seconds]);
    await task(other, stranger, 'Sacar copias', 1, 'profesional');
    await task(other, stranger, 'Más tarde', -600);
    await task(other, stranger, 'Tarea general', 1, 'General');
    await task(org, me, 'La cubre el motor de agenda', 1);
    await task(company, linked, 'La cubre el motor externo', 1);
    assert.equal((await tick()).sent, 1);
    assert.equal((await tick()).sent, 0);
    assert.equal((await db.query('select content from tg_bot_activity order by id desc limit 1')).rows[0].content, '▸ Recordatorio\n· Sacar copias');
  } finally { await db.close(); }
});
