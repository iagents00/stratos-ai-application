import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const { PGlite } = await import(process.env.STRATOS_PGLITE_MODULE || '@electric-sql/pglite');
const org='10000000-0000-4000-a000-000000000001',other='10000000-0000-4000-a000-000000000002';
const actor='20000000-0000-4000-a000-000000000001';
test('dictated contacts persist without phone, confirm once, keep notes and their own business',async()=>{
 const db=new PGlite();
 try {
  await db.exec(readFileSync('tests/sql/company-appointment-fixture.sql','utf8'));
  await db.exec(`
   alter table profiles add column if not exists crm_prefs jsonb default '{}';
   create table bot_pending_actions(id uuid default gen_random_uuid(),token text unique,asesor_id uuid,organization_id uuid,telegram_chat_id bigint,action_type text,payload jsonb,summary text,consumed_at timestamptz,expires_at timestamptz,created_at timestamptz default now());
   create table bot_pending_confirm(telegram_chat_id bigint,organization_id uuid,action text,payload jsonb,created_at timestamptz default now());
   create table expediente_items(id uuid default gen_random_uuid(),organization_id uuid,lead_id uuid,asesor_id uuid,tipo text,titulo text,descripcion text,metadata jsonb,created_at timestamptz default now(),deleted_at timestamptz);
   create table team_actions(organization_id uuid,created_by uuid,text text,asesor_name text,due_at timestamptz,created_at timestamptz default now(),done boolean);
   create or replace function unaccent(text) returns text language sql immutable as $$select translate($1,'áéíóúñÁÉÍÓÚÑ','aeiounAEIOUN')$$;
   create function fn_norm_nombre(text) returns text language sql immutable as $$select lower(unaccent(btrim($1)))$$;
   create function fn_uuid_o_nulo(text) returns uuid language plpgsql immutable as $$begin return $1::uuid;exception when invalid_text_representation then return null;end$$;
   create function fn_user_tz(uuid,bigint) returns text language sql as $$select 'America/Cancun'::text$$;
   create function parse_relative_or_abs_es(text,text) returns timestamptz language plpgsql as $$begin if $1='en dos horas' then return now()+interval '2 hours';end if;if $1 ~ '^20[0-9][0-9]-' then return $1::timestamptz;end if;return null;end$$;
   create function identify_asesor_by_telegram(bigint) returns jsonb language sql as $$select jsonb_build_object('paired',true,'organization_id',organization_id,'profile_id',id,'role',role) from profiles where telegram_chat_id=$1 and active$$;
   create function fn_org_stages_list(uuid) returns text[] language sql stable as $$select array_agg(nombre order by orden) from org_stages where organization_id=$1$$;
   create function fn_org_stage(uuid,text) returns text language sql stable as $$select nombre from org_stages where organization_id=$1 and (nombre ilike '%'||$2||'%' or $2='primera etapa') order by length(nombre),orden limit 1$$;
   create function fn_resolve_campaign(uuid,text) returns text language sql as $$select $2$$;
   create function fn_is_org_appointment_stage(uuid,text) returns boolean language sql as $$select $2 like '%Reunión'$$;
   create function _bot_fmt_phone(text) returns text language sql as $$select $1$$;
   create function _bot_fmt_money(bigint) returns text language sql as $$select $1::text$$;
   create function _bot_fmt_when(timestamptz) returns text language sql as $$select $1::text$$;
   create function _bot_kb_confirm(text) returns jsonb language sql as $$select '[[]]'::jsonb$$;
   create function _bot_kb_back() returns jsonb language sql as $$select '[]'::jsonb$$;
   create function _bot_err_envelope(jsonb) returns jsonb language sql as $$select jsonb_build_object('ok',false,'reply',jsonb_build_object('text',$1->>'error'))$$;
   create function fn_fmt_tarjeta_lead(text) returns text language sql as $$select $1$$;
   create function fn_fmt_hecho(text) returns text language sql as $$select 'Guardado: '||$1$$;
   create function fn_fecha_humana(timestamptz,text,boolean) returns text language sql as $$select $1::text$$;
   create function _bot_canonical_phone(uuid,uuid,text,text) returns text language sql as $$select $4$$;
   create function _bot_btn(text,text,text) returns jsonb language sql as $$select '{}'::jsonb$$;
  `);
  const baseline=readFileSync('supabase/migrations/288_business_lines_followup_score.sql','utf8');
  await db.exec(baseline.slice(0,baseline.indexOf('CREATE OR REPLACE FUNCTION public.fn_score_v2_row')));
  // The pending writer and note writer are existing production contracts, not mocked writes.
  await db.exec(`create function _bsc_upsert_pending(bigint,uuid,uuid,text,jsonb) returns text language plpgsql as $$declare t text:=coalesce($4,gen_random_uuid()::text);begin insert into bot_pending_actions(token,telegram_chat_id,asesor_id,organization_id,action_type,payload,expires_at) values(t,$1,$2,$3,'create_lead',$5,now()+interval '1 hour') on conflict(token) do update set payload=excluded.payload;return t;end$$;
   create function bot_add_expediente_note(bigint,text,text,text,text) returns jsonb language plpgsql as $$declare p record;begin select * into p from profiles where telegram_chat_id=$1;insert into expediente_items(organization_id,lead_id,asesor_id,titulo,descripcion) values(p.organization_id,$2::uuid,p.id,$3,$4);return '{"success":true}'::jsonb;end$$;`);
  await db.exec(`alter table team_actions add column id uuid default gen_random_uuid(),add column asesor_id uuid,add column category text,add column priority text,add column completed_at timestamptz,add column nota text,add column status text,add column last_response_at timestamptz,add column evidence_at timestamptz;
   create function _bot_agenda_extract_text(jsonb) returns text language sql as $$select $1->>'input_text'$$;
   create function _bot_agenda_parse_due_at(text,jsonb,text) returns jsonb language sql as $$select jsonb_build_object('ok',true,'due_at',($2->>'due_at')::timestamptz)$$;
   create function _bot_agenda_extract_title(text) returns text language sql as $$select $1$$;
   create function _bot_agenda_detect_category(text,jsonb) returns text language sql as $$select coalesce($2->>'category','personal')$$;
   create function _bot_agenda_norm(text) returns text language sql as $$select lower($1)$$;
   create function _bot_agenda_reply_date(timestamptz,text) returns text language sql as $$select $1::text$$;`);
  const agendaSource=readFileSync('supabase/migrations/099_copilot_agenda_title_logging_dedupe.sql','utf8');
  await db.exec(agendaSource.slice(agendaSource.indexOf('create or replace function public.bot_agenda_personal_create('),agendaSource.indexOf('create or replace function public.copilot_agenda_create_from_text(')));
  for(const f of ['293_copilot_conversation_helpers.sql','294_copilot_conversation_context.sql','295_copilot_pending_context_priority.sql','296_copilot_explicit_notes_precede_pending_tasks.sql','297_copilot_contact_operation_supersedes_old_draft.sql','298_copilot_original_dictation_and_visible_reminders.sql','299_copilot_personal_reminder_delivery_at_due.sql']) await db.exec(readFileSync('supabase/migrations/'+f,'utf8'));
  await db.exec(`create or replace function auth.role() returns text language sql stable as $$select ''::text$$;
    alter table leads add primary key(id);
    create unique index if not exists uniq_leads_org_phone on leads(organization_id,phone_normalized) where phone_normalized is not null and deleted_at is null;`);
  for(const f of ['301_copilot_business_contact_identity.sql','302_copilot_registration_contracts.sql','303_copilot_business_family_queries.sql','304_copilot_server_business_effect_guard.sql','305_copilot_all_typed_contact_multi_actions.sql','306_copilot_pending_business_identity_priority.sql','307_copilot_compound_registration_single_card.sql','308_copilot_pending_business_context_preserved.sql','309_copilot_explicit_copy_intent_in_upsert.sql','310_copilot_compact_card_and_dictated_next_action.sql','311_copilot_shared_phone_requires_business.sql','312_copilot_business_identity_archive_lifecycle.sql','313_copilot_keep_canonical_phone_resolution.sql']) await db.exec(readFileSync('supabase/migrations/'+f,'utf8'));
  const stages=['RS Primer contacto','RS Contactado','RS Reunión','RS Cliente Ganado','M Primer Contacto','M Contactado','M Reunión','M Cliente Ganado'];
  await db.exec(readFileSync('supabase/migrations/318_copilot_delivered_replies_are_conversation.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/323_copilot_registration_confirmation_boundary.sql','utf8'));
  const businessLines=[{id:'realestate',label:'Bienes raíces',entryStage:stages[0],stages:stages.slice(0,4),aliases:['bienes raíces']},{id:'medicine',label:'Medicina',entryStage:stages[4],stages:stages.slice(4),aliases:['medicina']}];
  await db.query("insert into organizations(id,name,slug,meta_config) values($1,'Own','own',$2),($3,'Other','other','{}')",[org,{crm:{businessLines,pipeline:stages.map(name=>({name}))}},other]);
  for(const [i,name] of stages.entries())await db.query('insert into org_stages(organization_id,orden,nombre) values($1,$2,$3)',[org,i+1,name]);
  await db.query("insert into profiles(id,organization_id,name,role,telegram_chat_id,active) values($1,$2,'Operator','admin',-771,true)",[actor,org]);
  await db.query("insert into tg_bot_activity(organization_id,telegram_chat_id,role,content,meta) values($1,-771,'ai','Jessica quedó registrada','{\"kind\":\"copilot_delivery\"}'),($1,-771,'ai','Recordatorio automático','{\"kind\":\"team_action\"}'),($1,-771,'ai','Estoy atendiendo tu solicitud. Te confirmaré aquí el resultado.',null)",[org]);
  const context=(await db.query('select fn_copilot_contexto(-771) result')).rows[0].result;
  assert.ok(context.ultimos_mensajes.some(m=>m.texto==='Jessica quedó registrada'));
  assert.ok(!context.ultimos_mensajes.some(m=>m.texto==='Recordatorio automático'||m.texto.startsWith('Estoy atendiendo')));
  assert.ok(!context.avisos_automaticos_recientes.some(m=>m.aviso==='Jessica quedó registrada'));
  const success=(await db.query("select fn_fmt_hecho($1) text",['Voy a registrar a Jessica\nPara que quede completo me falta: presupuesto. Pásamelo si lo tienes; o regístralo así con el botón de abajo.'])).rows[0].text;
  assert.match(success,/registré a Jessica/);assert.doesNotMatch(success,/regístralo así/);assert.match(success,/ya quedó registrado/);
  const call=async(tool,args)=>(await db.query('select bot_nlu_dispatch_gvintell(-771,$1,$2) result',[tool,args])).rows[0].result;
  let r=await call('upsert_lead',{name:'Marco Valerio Pérez Goya',notas:'Terreno casi 10 ha en Tequila. Revisa agua con un arquitecto.',business:'bienes raíces',input_text:'Dame de alta a Marco en bienes raíces, mañana revisa el agua.',_dictation_source:'Dictado con repeticiones sobre 10 ha y estudios de Conagua en el terreno.'});
  assert.equal(r.staged,true);assert.match(r.reply.text,/Confirmas/);const token=r.token;
  assert.match(r.reply.text,/Sin teléfono por ahora/);
  // An older team plan cannot steal a confirmation of this contact card.
  await db.query("insert into bot_pending_confirm(telegram_chat_id,organization_id,action,payload,created_at) values(-771,$1,'team_plan','{\"tareas\":[{}]}',now()-interval '1 hour')",[org]);
  assert.equal((await db.query('select fn_copilot_contexto(-771) result')).rows[0].result.plan_esperando_confirmacion,null);
  assert.equal((await db.query('select count(*)::int n from leads')).rows[0].n,0);
  // The classifier may choose creation again; the original short acceptance wins.
  r=await call('upsert_lead',{input_text:'crea a Marco en bienes raíces',_original_input_text:'si',name:'Marco Valerio Pérez Goya'});assert.equal(r.ok,true,JSON.stringify(r));
  const again=await call('create_lead',{input_text:'sí'});assert.equal(again.already_closed,true);assert.notEqual(again.staged,true);
  let saved=(await db.query('select * from leads where organization_id=$1',[org])).rows[0];
  assert.equal(saved.phone,null);assert.equal(saved.next_action_at,null);assert.equal(saved.stage,'RS Primer contacto');
  assert.match((await db.query('select descripcion from expediente_items where lead_id=$1',[saved.id])).rows[0].descripcion,/10 ha/);
  assert.match((await db.query('select descripcion from expediente_items where lead_id=$1',[saved.id])).rows[0].descripcion,/Dictado original:[\s\S]*Conagua/);
  assert.equal((await db.query('select _bot_execute_pending(-771,$1) result',[token])).rows[0].result.ok,false);
  r=await call('update_client',{lead_id:saved.id,second_surname:'Golán',stage:'Contactado'});assert.equal(r.ok,true,JSON.stringify(r));
  assert.equal((await db.query('select action from bot_pending_confirm where telegram_chat_id=-771')).rows[0].action,'team_plan_superseded');
  saved=(await db.query('select * from leads where organization_id=$1',[org])).rows[0];assert.equal(saved.name,'Marco Valerio Pérez Golán');assert.equal(saved.stage,'RS Contactado');
  r=await call('update_client',{lead_id:saved.id,phone:'3315201480'});assert.equal(r.ok,true);assert.equal((await db.query('select count(*)::int n from leads')).rows[0].n,1);
  r=await call('multi',{actions:[{tool_name:'update_client',args:{client_name:saved.name,nota:'La propietaria confirma el punto de encuentro; el arquitecto irá lunes o martes.'}},{tool_name:'add_expediente_note',args:{client_name:saved.name,nota:'La propietaria confirma el punto de encuentro; el arquitecto irá lunes o martes.'}}]});
  assert.equal(r.ok,true,JSON.stringify(r));
  // Explicit notes bypass old pending task plans and are written to the contact.
  r=await call('add_expediente_note',{client_name:saved.name,nota:'La propietaria confirma el punto de encuentro; el arquitecto irá lunes o martes.'});
  assert.equal(r.ok,true,JSON.stringify(r));
  assert.equal((await db.query("select count(*)::int n from expediente_items where lead_id=$1 and descripcion like 'La propietaria%'",[saved.id])).rows[0].n,1);
  r=await call('add_expediente_note',{client_name:saved.name,nota:'Nueva información resumida',_dictation_source:'La persona describió que el arquitecto trabajó en Conagua y revisará el agua el lunes o martes. Entonces recuérdame en dos horas consultar a la propietaria.'});
  assert.equal(r.ok,true);assert.match((await db.query("select descripcion from expediente_items where lead_id=$1 and descripcion like 'Nueva información%'",[saved.id])).rows[0].descripcion,/arquitecto trabajó en Conagua/);
  // Read permissions do not grant the right to modify another company's explicit ID.
  const foreign=(await db.query("insert into leads(organization_id,name,stage) values($1,'Foreign','M Contactado') returning id",[other])).rows[0].id;
  assert.equal((await call('update_client',{lead_id:foreign,second_surname:'Changed'})).ok,false);
  assert.equal((await db.query('select name from leads where id=$1',[foreign])).rows[0].name,'Foreign');
  await db.query("insert into leads(organization_id,name,stage,asesor_id) values($1,'Marco Valerio Otro','RS Primer contacto',$2)",[org,actor]);
  assert.equal((await call('update_client',{client_name:'Marco Valerio',stage:'Contactado'})).needs_input,'client');
  assert.equal((await db.query("select fn_crm_stage_for_contact($1,'M Primer Contacto','Contactado') result",[org])).rows[0].result,'M Contactado');
  assert.equal((await db.query("select fn_crm_stage_for_contact($1,null,'Contactado') result",[org])).rows[0].result,null);
  assert.equal((await call('update_client',{lead_id:saved.id,stage:'RS Reunión'})).needs_input,'date');
  r=await call('create_personal_reminder',{input_text:'El arquitecto irá lunes o martes. Recuérdame en dos horas consultar a la propietaria.',text:'Consultar a la propietaria',when:'en dos horas'});
  assert.equal(r.ok,true,JSON.stringify(r));
  const reminder=(await db.query('select *,extract(epoch from(due_at-created_at))/3600 hours from team_actions where id=$1',[r.action_id])).rows[0];
  assert.equal(reminder.asesor_id,actor);assert.equal(reminder.organization_id,org);assert.equal(Number(reminder.hours),2);assert.equal(reminder.text,'Consultar a la propietaria');
  assert.equal((await db.query('select count(*)::int n from team_actions')).rows[0].n,1);
  assert.match(reminder.nota,/copilot_personal_reminder/);
  const queue=(await db.query("select * from proactive_reminders where organization_id=$1 and payload->>'action_id'=$2",[org,r.action_id])).rows;
  assert.equal(queue.length,1);assert.equal(queue[0].tipo,'personal');assert.equal(queue[0].asesor_id,actor);assert.equal(queue[0].scheduled_at.getTime(),reminder.due_at.getTime());
  r=await call('create_personal_reminder',{text:'Consultar a la propietaria',when:'en dos horas'});assert.equal(r.deduped,true);
  assert.equal((await db.query('select count(*)::int n from team_actions')).rows[0].n,1);assert.equal((await db.query('select count(*)::int n from proactive_reminders')).rows[0].n,1);
  await db.query("insert into proactive_config(organization_id,enabled,shadow_mode,timezone,team_reminder_offsets) values($1,true,false,'America/Cancun',array[0])",[org]);
  await db.query("update team_actions set due_at=now()+interval '1 minute' where id=$1",[r.action_id]);
  await db.query("insert into team_actions(organization_id,text,asesor_id,asesor_name,due_at,done) values($1,'Normal team work',$2,'Operator',now()+interval '1 minute',false)",[org,actor]);
  const scan=(await db.query('select fn_proactive_scan_team_actions(jsonb_build_object(\'organization_id\',$1::text)) result',[org])).rows[0].result;
  assert.equal(scan.enqueued,1);assert.equal((await db.query("select count(*)::int n from proactive_reminders where tipo='team_action'")).rows[0].n,1);
  // Missing names produce a question without a fake confirmation button.
  r=await call('upsert_lead',{phone:'5512345678'});assert.doesNotMatch(r.reply.text,/Confirmas/);
  // Explicit same-person business entries preserve the original, actual phone and currency.
  await db.query('update bot_pending_actions set consumed_at=now() where organization_id=$1',[org]);
  await db.query("update organizations set meta_config=jsonb_set(meta_config,'{crm,allowBusinessContactCopies}','true') where id=$1",[org]);
  const samara=(await db.query("insert into leads(organization_id,asesor_id,asesor_name,name,phone,phone_normalized,stage) values($1,$2,'Operator','Samara García Vázquez','8118809010','8118809010','M Contactado') returning id",[org,actor])).rows[0].id;
  r=await call('update_client',{lead_id:samara,name:'Samara uno García Vázquez',stage:'RS Contactado',input_text:'La misma Samara en bienes raíces, conservando la médica.'});
  assert.equal(r.staged,true,JSON.stringify(r));assert.match(r.reply.text,/conservaré la ficha original/);
  r=await call('upsert_lead',{name:'Samara uno García Vázquez',phone:'8118809010',business:'bienes raíces',stage:'RS Contactado',input_text:'Agrega la misma persona en otro negocio conservando la médica.'});
  assert.equal(r.staged,true);assert.match(r.reply.text,/conservaré la ficha original/);
  r=await call('update_client',{client_name:'Samara García Vázquez',name:'Samara García Vázquez',stage:'M Contactado',input_text:'Conserva la original en medicina.'});
  assert.equal(r.staged,true,JSON.stringify(r));assert.match(r.reply.text,/Samara uno/);assert.match(r.reply.text,/RS Contactado/);
  r=await call('update_client',{client_name:'Samara',budget_numeric:19000,budget_currency:'pesos',nota:'Selva Nova, Coto ocho; renta o renegociar contrato.',input_text:'De Samara, el presupuesto es 19,000 pesos y busca renta en Selva Nova.'});
  assert.equal(r.staged,true,JSON.stringify(r));assert.match(r.reply.text,/19,000 pesos/);assert.doesNotMatch(r.reply.text,/USD/);
  r=await call('multi',{actions:[{tool_name:'update_client',args:{client_name:'Samara García Vázquez',budget_numeric:19000,budget_currency:'pesos',nota:'Selva Nova, Coto ocho; renta o renegociar contrato.'}},{tool_name:'update_client',args:{client_name:'Samara uno García Vázquez',next_action:'Buscar departamento para renta.'}}]});
  assert.equal(r.staged,true,JSON.stringify(r));assert.equal((r.reply.text.match(/Confirmas/g)||[]).length,1);
  const confirmation=(await db.query('select bot_confirm_latest_pending(-771) result')).rows[0].result;
  assert.equal(confirmation.ok,true,JSON.stringify(confirmation));const copyId=confirmation.data.lead_id;
  assert.notEqual(copyId,samara);
  const original=(await db.query('select * from leads where organization_id=$1 and id=$2',[org,samara])).rows[0];
  const copy=(await db.query('select * from leads where organization_id=$1 and id=$2',[org,copyId])).rows[0];
  assert.equal(original.name,'Samara García Vázquez');assert.equal(original.stage,'M Contactado');assert.equal(Number(original.presupuesto||0),0);
  assert.equal(copy.name,'Samara uno García Vázquez');assert.equal(copy.stage,'RS Contactado');assert.equal(copy.business_entry_of,samara);
  assert.equal(copy.phone,original.phone);assert.equal(copy.phone_normalized,null);assert.equal(copy.presupuesto,19000);assert.equal(copy.budget_currency,'pesos');
  const note=(await db.query('select descripcion from expediente_items where organization_id=$1 and lead_id=$2',[org,copyId])).rows[0].descripcion;
  assert.match(note,/Selva Nova/);assert.match(note,/conservando la médica/);assert.match(note,/19,000 pesos/);
  r=await call('contact_business_status',{client_name:'Samara'});assert.match(r.reply.text,/M Contactado/);assert.match(r.reply.text,/RS Contactado/);
  r=await call('duplicate_client',{source_lead_id:samara,name:'Samara uno García Vázquez',business:'bienes raíces',stage:'RS Contactado'});
  assert.match(r.reply.text,/Así está registrado/);assert.match(r.reply.text,/M Contactado/);assert.match(r.reply.text,/RS Contactado/);
  r=await call('multi',{actions:[{tool_name:'duplicate_client',args:{source_lead_id:copyId,name:'Samara García Vázquez',business:'medicina',stage:'M Contactado'}},{tool_name:'contact_business_status',args:{client_name:'Samara uno García Vázquez'}}]});
  assert.equal(r.ok,true,JSON.stringify(r));assert.match(r.reply.text,/M Contactado/);assert.match(r.reply.text,/RS Contactado/);
  assert.equal((await db.query('select count(*)::int n from leads where business_entry_of=$1',[samara])).rows[0].n,1);
  assert.equal((await db.query("select bot_upsert_lead(-771,'8118809010','Different person',null,'M Contactado') result")).rows[0].result.error,'existing_contact_requires_explicit_update');
  assert.equal((await call('update_client',{client_name:'8118809010',nota:'Do not guess between businesses'})).needs_input,'client');
  assert.equal((await call('change_stage',{client_name:'8118809010',stage:'Contactado'})).needs_input,'client');
  assert.equal((await call('duplicate_client',{source_lead_id:foreign,name:'Foreign clone',business:'bienes raíces',stage:'RS Contactado'})).ok,false);
  await assert.rejects(db.query("insert into leads(organization_id,name,phone,stage,business_entry_of,business_line_id) values($1,'Cross company','8118809010','RS Contactado',$2,'realestate')",[other,samara]));
  await db.query('update leads set phone=$1 where organization_id=$2 and id=$3',['5512340987',org,samara]);
  assert.equal((await db.query('select phone from leads where organization_id=$1 and id=$2',[org,copyId])).rows[0].phone,'5512340987');
  await db.query('update leads set deleted_at=now() where organization_id=$1 and id=$2',[org,samara]);
  const promoted=(await db.query('select * from leads where organization_id=$1 and id=$2',[org,copyId])).rows[0];
  assert.equal(promoted.business_entry_of,null);assert.equal(promoted.stage,'RS Contactado');assert.equal(promoted.deleted_at,null);
  await db.query('update leads set deleted_at=null where organization_id=$1 and id=$2',[org,samara]);
  const restored=(await db.query('select * from leads where organization_id=$1 and id=$2',[org,samara])).rows[0];
  assert.equal(restored.business_entry_of,copyId);assert.equal(restored.stage,'M Contactado');assert.equal(restored.phone,promoted.phone);

  // The authenticated Stratos CRM route applies a compound turn under one receipt.
  await db.exec(`
   create table zoom_agendados(id uuid primary key default gen_random_uuid(),organization_id uuid,lead_id uuid,estatus text,fecha_zoom date,discovery text);
   create table copilot_deliveries(id uuid primary key,profile_id uuid,organization_id uuid,input_hash text,status text default 'processing',
    response jsonb,created_at timestamptz default clock_timestamp(),finished_at timestamptz);
   create function fn_copilot_delivery_finish(p_org uuid,p_actor uuid,p_id uuid,p_status text,p_response jsonb,p_code text default null)
    returns boolean language plpgsql as $$ begin
     update copilot_deliveries set status=p_status,response=p_response,finished_at=clock_timestamp() where id=p_id and profile_id=p_actor and organization_id=p_org;
     return found;
    end $$;
   create function _copilot_msg_norm(text) returns text language sql stable as $$select lower(public.unaccent($1))$$;
   create function copilot_handle_pending(p_text text) returns text language plpgsql as $$
    declare v_org uuid; v_check jsonb;
    begin
      v_check := public.fn_proactive_check_report('{}'); return null;
    end $$;
   create or replace function fn_is_org_appointment_stage(uuid,text) returns boolean language sql as $$select $2 like '%Reunión' or $2='Zoom Agendado'$$;
  `);
  await db.exec(readFileSync('supabase/migrations/331_copilot_compound_crm_turns.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/332_copilot_crm_delivery_reliability.sql','utf8'));
  await db.exec(readFileSync('supabase/migrations/333_copilot_registered_crm_context.sql','utf8'));
  const stratos='00000000-0000-0000-0000-000000000001', advisor='20000000-0000-4000-a000-000000000003';
  const pipeline=['Contáctame Ya','Segundo Intento','Zoom Agendado'].map(name=>({name}));
  await db.query("insert into organizations(id,name,slug,meta_config) values($1,'CRM Test','crm-test',$2)",[stratos,{crm:{pipeline,authenticatedCopilotBridge:true}}]);
  for(const [i,stage] of pipeline.entries()) await db.query('insert into org_stages(organization_id,orden,nombre) values($1,$2,$3)',[stratos,i+1,stage.name]);
  await db.query("insert into profiles(id,organization_id,name,role,telegram_chat_id,active) values($1,$2,'Advisor','asesor',-881,true)",[advisor,stratos]);
  const registrationText='Próxima acción es buscar las propiedades y presentarlas durante la semana a Flor Nogueda';
  const registrationReceipt=(await db.query("insert into copilot_deliveries(id,profile_id,organization_id,input_hash,status) values(gen_random_uuid(),$1,$2,md5($3||E'\\n\\ncrm'),'processing') returning id",[advisor,stratos,registrationText])).rows[0].id;
  await db.query("insert into bot_pending_actions(token,asesor_id,organization_id,telegram_chat_id,action_type,payload,summary,expires_at) values('flor-draft',$1,$2,-881,'create_lead',$3,'Flor Nogueda',now()+interval '1 hour')",[advisor,stratos,{name:'Flor Nogueda',_ready:false,_business_line:'realestate'}]);
  const registrationContext=(await db.query('select fn_copilot_crm_turn_context($1,$2,$3,$4) result',[stratos,advisor,registrationReceipt,registrationText])).rows[0].result;
  assert.equal(registrationContext.registration.name,'Flor Nogueda');
  assert.equal(registrationContext.registration.payload._business_line,'realestate');
  assert.equal(registrationContext.registration.payload._ready,false);
  const addContact=async(name,phone,owner=advisor)=>(await db.query("insert into leads(organization_id,asesor_id,name,phone,stage) values($1,$2,$3,$4,'Segundo Intento') returning id",[stratos,owner,name,phone])).rows[0].id;
  const lead=await addContact('Nicolás Barrera','5555500879');
  const otherLead=await addContact('Diana Primera','5555509876');
  const selectedLead=await addContact('Diana Segunda','5555504637');
  const unrelated=await addContact('Contacto Sin Relación','5555503456');
  await addContact('Nicolás Fuera de Cartera','5555500011',actor);
  const apply=async(text,actions,zoomLink=false,continuesPending=false)=>{
   const id=(await db.query("insert into copilot_deliveries(id,profile_id,organization_id,input_hash) values(gen_random_uuid(),$1,$2,md5($3||E'\\n\\ncrm')) returning id",[advisor,stratos,text])).rows[0].id;
   const args=[stratos,advisor,id,text,{actions,clarification:'',zoom_link_requested:zoomLink,continues_pending:continuesPending}];
   const statement='select fn_copilot_apply_crm_turn($1,$2,$3,$4,$5) result';
   return { result:(await db.query(statement,args)).rows[0].result, replay:()=>db.query(statement,args) };
  };
  const noteText='Busca una segunda casa o unidad de negocio, cerca de la playa. Viaje en marzo o abril. Presupuesto de USD 400 000 y 30% de enganche.';
  const text='Nicolás barrón o algo así busca una segunda casa o unidad de negocio, cerca de la playa. Viaja en marzo o abril, 400 mil dólares, 30% de enganche. Agenda el Zoom a las 12 de California, tres de Cancún, pásalo al siguiente ciclo, guárdame el Discovery, y recuérdame un día y una hora antes. Hay que mandar la liga de Zoom.';
  const when={reference:'Nicolás',local_time:'2040-12-03T12:00',timezone:'America/Los_Angeles'};
  await db.query("insert into zoom_agendados(organization_id,lead_id,estatus,fecha_zoom,discovery) values($1,$2,'Agendado','2040-12-03','Nota previa del presentador')",[stratos,lead]);
  const compound=await apply(text,[
   {kind:'move',...when,stage:'Zoom Agendado',evidence:'pásalo al siguiente ciclo'},
   {kind:'note',reference:'Nicolás',text:noteText,evidence:'guárdame el Discovery',discovery:true},
   {kind:'reminder',...when,before_days:1,text:'Zoom con Nicolás',evidence:'recuérdame un día y una hora antes'},
   {kind:'reminder',...when,before_minutes:60,text:'Zoom con Nicolás',evidence:'recuérdame un día y una hora antes'},
  ],true);
  assert.equal(compound.result.ok,true,JSON.stringify(compound.result));
  assert.match(compound.result.reply.text,/disponible en Control de Zooms/);
  const mirror=(await db.query('select discovery from zoom_agendados where lead_id=$1',[lead])).rows[0].discovery;
  assert.equal(mirror,'Nota previa del presentador\n\n'+noteText);
  assert.match(compound.result.reply.text,/liga de Zoom .* queda pendiente/);
  const changed=(await db.query('select stage,selected_time,next_action_at from leads where id=$1',[lead])).rows[0];
  assert.equal(changed.stage,'Zoom Agendado');
  assert.equal(changed.selected_time.toISOString(),'2040-12-03T20:00:00.000Z');
  assert.equal(changed.next_action_at.toISOString(),changed.selected_time.toISOString());
  assert.equal((await db.query('select descripcion from expediente_items where lead_id=$1',[lead])).rows[0].descripcion,noteText);
  const notices=(await db.query('select scheduled_at from proactive_reminders where asesor_id=$1 order by scheduled_at',[advisor])).rows;
  assert.deepEqual(notices.map(x=>x.scheduled_at.toISOString()),['2040-12-02T20:00:00.000Z','2040-12-03T19:00:00.000Z']);
  await assert.rejects(compound.replay(),/outside this receipt|already processed/);

  const ambiguous=await apply('Pasa a Diana a primer contacto y anota el Discovery de Nicolás: llamar después.',[
   {kind:'move',reference:'Diana',stage:'primera etapa',evidence:'Pasa a Diana a primer contacto'},
   {kind:'note',reference:'Nicolás',text:'Llamar después.',evidence:'anota el Discovery de Nicolás'},
   {kind:'move',reference:'Contacto Sin Relación',stage:'Contáctame Ya',evidence:'Pasa a Diana a primer contacto'},
  ]);
  assert.equal(ambiguous.result.ok,false);
  assert.equal(ambiguous.result.crm_pending.length,2);
  assert.match(ambiguous.result.reply.text,/más de una ficha de «Diana»/);
  assert.match(ambiguous.result.reply.text,/Guardé la nota/);
  const followup=await apply('4637',[{kind:'move',reference:'Diana',phone_suffix:'4637',stage:'Contáctame Ya',evidence:'4637',pending_position:1}],false,true);
  assert.equal(followup.result.crm_pending.length,1,JSON.stringify(followup.result));
  assert.equal(followup.result.crm_pending[0].reference,'Contacto Sin Relación');
  assert.match(followup.result.reply.text,/Actualicé a Diana Segunda/);
  for(const [id,stage] of [[otherLead,'Segundo Intento'],[selectedLead,'Contáctame Ya'],[unrelated,'Segundo Intento']]){
   assert.equal((await db.query('select stage from leads where id=$1',[id])).rows[0].stage,stage);
  }
  for(const [utterance,expected] of [
   ['Llámale a Daniel a las cinco y ponme un recordatorio una hora antes. Muéveme a ambos al primer contacto.',true],
   ['Agenda un Zoom con Nicolás el lunes a las doce de California',true],
   ['mételo como primer contacto',true], ['Me recuerdas llamar a Pedro en una hora',false],
   ['¿Cómo va el pipeline?',false], ['Mueve 30 clientes a segundo intento',false], ['Pídele a Luis que cambie a Diana de etapa',false],
  ]) assert.equal((await db.query('select _copilot_crm_turn_intent($1) result',[utterance])).rows[0].result,expected,utterance);
  for(const [when,expected] of [
   [{local_time:'2027-03-14T02:30'},null],
   [{local_time:'2027-11-07T01:30'},null],
   [{local_time:'2027-11-07T01:30',before_days:1},null],
   [{local_time:'2027-11-07T12:00',before_days:1},'2027-11-06T19:00:00.000Z'],
   [{local_time:'2027-11-07T12:00',before_minutes:60},'2027-11-07T19:00:00.000Z'],
   [{local_time:'2027-11-07T24:00'},null],
   [{local_time:'2027-11-07T12:00',in_minutes:20},null],
  ]) {
   const r=(await db.query("select _copilot_crm_action_time($1,'America/Los_Angeles') result",[when])).rows[0].result;
   assert.equal(r?.toISOString()??null,expected,JSON.stringify(when));
  }
  assert.equal((await db.query("select _copilot_crm_followup('12 p.m.') result")).rows[0].result,true);

  // 334: an open draft only receives its own details, and notices follow their appointment.
  // PGlite has no production date parser; this stub only recognizes the replies used here.
  await db.exec(`create function fn_due_ventas(uuid,text,text) returns timestamptz language sql stable as $$select case when $2 ilike '%3pm%' then '2040-12-20T20:00:00Z'::timestamptz end$$;`);
  const contextOf=async text=>{
   const id=(await db.query("insert into copilot_deliveries(id,profile_id,organization_id,input_hash) values(gen_random_uuid(),$1,$2,md5($3||E'\\n\\ncrm')) returning id",[advisor,stratos,text])).rows[0].id;
   const result=(await db.query('select fn_copilot_crm_turn_context($1,$2,$3,$4) result',[stratos,advisor,id,text])).rows[0].result;
   await db.query('delete from copilot_deliveries where id=$1',[id]);
   return result;
  };
  await db.query("update copilot_deliveries set response='{}'::jsonb where profile_id=$1",[advisor]);
  const links=readFileSync('supabase/migrations/334_copilot_drafts_and_linked_appointments.sql','utf8');
  await db.exec(links); await db.exec(links);
  for(const other of ['Mueve a Nicolás a Zoom Agendado mañana a las 3pm','A Nicolás pásalo a Segundo Intento','Pasa a Nicolás a Segundo Intento y guarda el Discovery de Flor Nogueda: quiere playa']) {
   const c=await contextOf(other); assert.ok(c,other); assert.equal(c.registration??null,null,other);
  }
  assert.equal(await contextOf('Próxima acción para Nicolás es llamarle mañana 3pm'),null);
  const dated=await contextOf('mañana 3pm');
  assert.equal(dated.registration.name,'Flor Nogueda'); assert.equal(dated.registration.next_action_at,'2040-12-20T20:00:00Z');
  const own=await contextOf('Guarda el Discovery de Flor: busca casa en la playa');
  assert.equal(own.registration.name,'Flor Nogueda'); assert.equal(own.registration.next_action_at,undefined);

  const unconfirmed=await apply('Pasa a Nicolás a Segundo Intento y guarda el Discovery de Flor Nogueda: quiere playa',[
   {kind:'note',reference:'Flor Nogueda',text:'Quiere playa.',evidence:'guarda el Discovery de Flor Nogueda'}]);
  assert.match(unconfirmed.result.reply.text,/alta de «Flor Nogueda» sigue sin confirmar/);
  await db.query("update bot_pending_actions set consumed_at=now() where token='flor-draft'");

  // Stage names come from each company; questions, negations and bulk moves stay out.
  for(const [utterance,expected] of [['Pasa a Samara a RS Contactado',true],['Reagenda la visita de Samara al martes a las 3',true],
   ['¿Cuántos hay en RS Contactado?',false],['No muevas a Samara a RS Contactado',false],['Pasa 30 clientes a RS Contactado',false]])
   assert.equal((await db.query('select _copilot_crm_turn_intent($1::uuid,$2) result',[org,utterance])).rows[0].result,expected,utterance);

  const zoomLead=await addContact('Mariana Solís','5555501111');
  const open=async()=>(await db.query("select r.scheduled_at from proactive_reminders r join copilot_appointment_notices n on r.payload->>'action_id'=n.action_id::text where n.lead_id=$1 and n.closed_at is null and r.status='pending' order by 1",[zoomLead])).rows.map(x=>x.scheduled_at.toISOString());
  const slot=t=>({reference:'Mariana',local_time:t,timezone:'America/Los_Angeles'});
  await apply('Agenda el Zoom con Mariana y recuérdame un día y una hora antes',[
   {kind:'move',...slot('2040-12-10T12:00'),stage:'Zoom Agendado',evidence:'Agenda el Zoom con Mariana'},
   {kind:'reminder',...slot('2040-12-10T12:00'),before_days:1,text:'Zoom con Mariana',evidence:'recuérdame un día y una hora antes'},
   {kind:'reminder',...slot('2040-12-10T12:00'),before_minutes:60,text:'Zoom con Mariana',evidence:'recuérdame un día y una hora antes'}]);
  assert.deepEqual(await open(),['2040-12-09T20:00:00.000Z','2040-12-10T19:00:00.000Z']);
  const moved=await apply('Reagenda el Zoom de Mariana y recuérdame una hora antes',[
   {kind:'move',...slot('2040-12-12T15:00'),stage:'Zoom Agendado',evidence:'Reagenda el Zoom de Mariana'},
   {kind:'reminder',...slot('2040-12-12T15:00'),before_minutes:60,text:'Zoom con Mariana',evidence:'recuérdame una hora antes'}]);
  assert.match(moved.result.reply.text,/avisos de la cita a su nuevo horario/,JSON.stringify(moved.result));
  assert.deepEqual(await open(),['2040-12-11T23:00:00.000Z','2040-12-12T22:00:00.000Z']);
  // The CRM screen only writes next_action_at. Returning to a previous time reuses its notice.
  for(const [at,expected] of [['2040-12-14T20:00:00Z',['2040-12-13T20:00:00.000Z','2040-12-14T19:00:00.000Z']],['2040-12-12T23:00:00Z',['2040-12-11T23:00:00.000Z','2040-12-12T22:00:00.000Z']]]) {
   await db.query('update leads set next_action_at=$2 where id=$1',[zoomLead,at]); assert.deepEqual(await open(),expected);
  }
  // A notice can be requested later without repeating the appointment time.
  const later=await apply('Recuérdame 30 minutos antes del Zoom de Mariana',[{kind:'reminder',reference:'Mariana',local_time:'',timezone:'',before_minutes:30,text:'Zoom con Mariana',evidence:'Recuérdame 30 minutos antes'}]);
  assert.equal(later.result.ok,true,JSON.stringify(later.result)); assert.equal((await open()).at(-1),'2040-12-12T22:30:00.000Z');
  // A call does not replace the appointment on the contact.
  const call2=await apply('Anota en las notas llamar a Mariana',[{kind:'next_action',...slot('2040-12-05T10:00'),text:'Llamar para confirmar',evidence:'llamar a Mariana'}]);
  assert.match(call2.result.reply.text,/Quedó en tu agenda/,JSON.stringify(call2.result));
  assert.equal((await db.query('select next_action_at from leads where id=$1',[zoomLead])).rows[0].next_action_at.toISOString(),'2040-12-12T23:00:00.000Z');
  // Leaving the appointment stage cancels only the linked notices.
  await db.query("update leads set stage='Segundo Intento' where id=$1",[zoomLead]);
  assert.deepEqual(await open(),[]);
  assert.equal((await db.query("select count(*)::int n from team_actions where text ilike '%Llamar para confirmar%' and not coalesce(done,false)")).rows[0].n,1);

  // Two follow-ups in one dictation are both kept, with the earliest one on the contact.
  const twice=await addContact('Ernesto Vidal','5555502222');
  const both=await apply('Pasa a Ernesto a Contáctame Ya, llámale el lunes y mándale el brochure el jueves',[
   {kind:'next_action',reference:'Ernesto',local_time:'2040-12-06T10:00',timezone:'America/Cancun',text:'Mandar brochure',evidence:'mándale el brochure el jueves'},
   {kind:'next_action',reference:'Ernesto',local_time:'2040-12-03T10:00',timezone:'America/Cancun',text:'Llamar',evidence:'llámale el lunes'}]);
  assert.equal(both.result.ok,true,JSON.stringify(both.result));
  assert.equal((await db.query('select next_action from leads where id=$1',[twice])).rows[0].next_action,'Llamar');
  assert.equal((await db.query("select count(*)::int n from team_actions where text ilike '%Mandar brochure%Ernesto Vidal%'")).rows[0].n,1);

  // Ambiguous names list only this advisor's contacts.
  await addContact('Diana Ajena','5555507777',actor);
  const pick=await apply('Pasa a Diana a Segundo Intento',[{kind:'move',reference:'Diana',stage:'Segundo Intento',evidence:'Pasa a Diana a Segundo Intento'}]);
  assert.match(pick.result.reply.text,/Diana Primera · 9876/); assert.match(pick.result.reply.text,/Diana Segunda · 4637/); assert.doesNotMatch(pick.result.reply.text,/Ajena|7777/);
 } finally { await db.close(); }
});
