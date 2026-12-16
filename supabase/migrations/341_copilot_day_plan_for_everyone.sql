-- 341 · Organizing one's own day works in every company and from every side of the Copilot, and its reminders ring.
-- Before: only companies with the CRM assistant had it, and only Stratos and the companies of the company worker
-- had something that sent a personal reminder at its hour. Everywhere else it stayed pending until it expired.
-- organizations.meta_config -> crm.copilotDayPlan = false turns the planner off for one company.

create or replace function public._copilot_day_plan_enabled(p_org uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $fn$
 select exists(select 1 from public.organizations o where o.id=p_org and coalesce(o.active,true)
  and coalesce(o.meta_config#>>'{crm,copilotDayPlan}','true')<>'false');
$fn$;

-- The same gate as wantsDayPlan() in plan-turn.mjs (a test compares both): older shortcuts must let these turns through.
create or replace function public._copilot_day_plan_wording(p_text text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $fn$
 select t !~ '\y(?:organi[cz]|plane|planifi[cq]|acomod|arm|orden|program|distribu|repart)[a-z]*(?:le|les|selo|selos)\y|\y(?:equipo|asesores|vendedores|asesoras|vendedoras)\y'
  and (t ~ '\y(?:organi[cz]|plane[ae]|planifi[cq]|acomod|arm[ae](?:me|r|rme)?\y|orden[ae]|program[ae]|distribu|repart|estructur)[a-z]*\y.{0,18}\y(?:dia|jornada|rutina|semana|agenda|horario|calendario|itinerario|actividades|pendientes|mi manana|mi tarde|mi noche)\y'
   or t ~ '\y(?:pon|met[ae]|agreg|guard|anot|apunt|agend|pas[ae]|sub[ea])[a-z]*\y.{0,60}\y(?:mi calendario|my ?space|mi ?space|mi espacio)\y'
   or t ~ '\y(?:quit|elimin|borr|cancel|muev|mov|cambi|recorr|agreg|anad|atras|adelant|empiez|empez|reacomod)[a-z]*\y.{0,80}\y(?:mi plan|el plan|plan del? (?:dia|hoy|manana)|mi dia|mi itinerario|mi horario)\y')
 from (select btrim(regexp_replace(public.unaccent(lower(coalesce(p_text,''))),'\s+',' ','g')) t) x;
$fn$;

-- Asked by its wording, or said right after the Copilot answered about the plan.
create or replace function public._copilot_day_plan_turn(p_org uuid, p_chat bigint, p_text text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $fn$
 select public._copilot_day_plan_enabled(p_org) and (public._copilot_day_plan_wording(p_text) or coalesce((
  select h.role<>'user' and h.content ~ '^(?:Organicé|Actualicé) tu |^Quité de tu día|¿Qué actividades quieres que acomode'
  from public.tg_bot_activity h where h.organization_id=p_org and h.telegram_chat_id=p_chat and h.created_at>now()-interval '2 hours'
   and coalesce(h.meta->>'kind','') in ('','copilot_delivery') and h.content<>p_text and nullif(btrim(h.content),'') is not null
  order by h.created_at desc,h.id desc limit 1),false));
$fn$;

-- A receipt is signed with its text and the side of the Copilot that received it.
create or replace function public._copilot_receipt_matches(p_hash text, p_text text) returns boolean
language sql immutable set search_path = public, pg_temp as $fn$
 select p_hash in (select md5(p_text||E'\n\n'||r) from unnest(array['crm','marketing','tenant','nsg','dental']) r);
$fn$;

-- What the planner needs where the CRM interpreters do not run: the person's zone and their own recent conversation.
create or replace function public.fn_copilot_day_context(p_org uuid, p_actor uuid, p_id uuid, p_text text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $fn$
declare v_chat bigint; v_start timestamptz;
begin
 select p.telegram_chat_id,d.created_at into v_chat,v_start from public.copilot_deliveries d
  join public.profiles p on p.id=d.profile_id and p.organization_id=d.organization_id and p.active is true
  where d.id=p_id and d.profile_id=p_actor and d.organization_id=p_org and d.status='processing'
   and d.created_at>now()-interval '3 minutes' and public._copilot_receipt_matches(d.input_hash,p_text);
 if v_chat is null or not public._copilot_day_plan_enabled(p_org) then return null; end if;
 return jsonb_build_object('timezone',coalesce(public.fn_user_tz(p_org,v_chat),'America/Cancun'),
  'history',(select coalesce(jsonb_agg(jsonb_build_object('role',x.role,'text',left(x.content,2500)) order by x.created_at,x.id),'[]'::jsonb) from (
    select h.id,h.role,h.content,h.created_at from public.tg_bot_activity h
    where h.organization_id=p_org and h.telegram_chat_id=v_chat and h.created_at<=v_start and h.created_at>v_start-interval '2 hours'
     and coalesce(h.meta->>'kind','') in ('','copilot_delivery') and h.content<>p_text and nullif(btrim(h.content),'') is not null
    order by h.created_at desc,h.id desc limit 14) x));
end $fn$;

-- Sends each personal reminder at its hour, in any company, without depending on an outside worker.
-- Whoever is linked to Telegram in a company with that worker keeps it; this one steps in only if it is late.
create or replace function public.fn_copilot_personal_reminders_tick() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare r record; v_sent int:=0; v_failures int:=0;
begin
 if not pg_try_advisory_xact_lock(794115041) then return jsonb_build_object('ok',true,'sent',0,'reason','busy'); end if;
 -- «Agéndame… mañana a las 10» answers «te lo recuerdo» in every company, but the agenda worker only covers those with
 -- follow-up turned on. In the rest, one's own activity with its hour gets its reminder here, under the same key.
 insert into public.proactive_reminders(organization_id,lead_id,asesor_id,asesor_name,tipo,scheduled_at,dedupe_key,payload,ignore_quiet)
 select ta.organization_id,null,ta.asesor_id,ta.asesor_name,'personal',ta.due_at,'personal_action:'||ta.id||':'||to_char(ta.due_at at time zone 'UTC','YYYYMMDDHH24MISS'),
   jsonb_build_object('text',ta.text,'action_id',ta.id,'due_at',ta.due_at),true
  from public.team_actions ta
  join public.profiles p on p.id=ta.asesor_id and p.organization_id=ta.organization_id and p.active is true and p.telegram_chat_id is not null
  join public.organizations o on o.id=ta.organization_id and coalesce(o.active,true) and coalesce(o.meta_config->>'mkt_persecucion','off')<>'on'
  left join public.proactive_config c on c.organization_id=ta.organization_id
  where ta.category in ('personal','profesional') and ta.created_by=ta.asesor_id and not coalesce(ta.done,false) and ta.due_at between now()-interval '3 minutes' and now()
   and ta.source_task_id is null and ta.source_request_id is null and not coalesce(c.enabled,false)
  on conflict(dedupe_key) do nothing;
 for r in select pr.id,pr.organization_id,p.telegram_chat_id,pr.payload->>'text' txt
  from public.proactive_reminders pr
  join public.profiles p on p.id=pr.asesor_id and p.organization_id=pr.organization_id and p.active is true and p.telegram_chat_id is not null
  join public.organizations o on o.id=pr.organization_id and coalesce(o.active,true)
  left join public.proactive_config c on c.organization_id=pr.organization_id
  where pr.status='pending' and pr.tipo='personal' and pr.dedupe_key like 'personal\_action:%' and nullif(btrim(pr.payload->>'text'),'') is not null
   and pr.scheduled_at<=now()-case when p.telegram_chat_id>0 and coalesce(c.enabled,false) then interval '2 minutes' else interval '0' end
   and pr.scheduled_at>now()-interval '6 hours'
  order by pr.scheduled_at,pr.id limit 200 for update of pr skip locked
 loop
  begin
   -- The existing trigger sends the push on this pending -> sent change.
   update public.proactive_reminders set status='sent',sent_at=now() where id=r.id and status='pending';
   if not found then continue; end if;
   insert into public.tg_bot_activity(organization_id,telegram_chat_id,role,content,meta)
   values(r.organization_id,r.telegram_chat_id,'ai','▸ Recordatorio'||chr(10)||'· '||r.txt,jsonb_build_object('kind','personal'));
   v_sent:=v_sent+1;
  exception when others then v_failures:=v_failures+1;
  end;
 end loop;
 return jsonb_build_object('ok',v_failures=0,'sent',v_sent,'failures',v_failures);
end $fn$;

revoke all on function public._copilot_day_plan_enabled(uuid) from public,anon,authenticated;
revoke all on function public._copilot_day_plan_wording(text) from public,anon,authenticated;
revoke all on function public._copilot_day_plan_turn(uuid,bigint,text) from public,anon,authenticated;
revoke all on function public._copilot_receipt_matches(text,text) from public,anon,authenticated;
revoke all on function public.fn_copilot_day_context(uuid,uuid,uuid,text) from public,anon,authenticated;
revoke all on function public.fn_copilot_personal_reminders_tick() from public,anon,authenticated;
grant execute on function public._copilot_day_plan_enabled(uuid) to service_role;
grant execute on function public._copilot_day_plan_wording(text) to service_role;
grant execute on function public._copilot_day_plan_turn(uuid,bigint,text) to service_role;
grant execute on function public._copilot_receipt_matches(text,text) to service_role;
grant execute on function public.fn_copilot_day_context(uuid,uuid,uuid,text) to service_role;
grant execute on function public.fn_copilot_personal_reminders_tick() to service_role;

-- The functions already in place change one expression each; everything else in them stays as it is.
do $patch$
declare r record; v_def text;
begin
 for r in select * from (values
  ('public.fn_copilot_day_plan(uuid,uuid,uuid)',
   $a$not public._copilot_assistant_enabled(p_org)$a$,$b$not public._copilot_day_plan_enabled(p_org)$b$),
  ('public.fn_copilot_apply_day_plan(uuid,uuid,uuid,text,jsonb)',
   $a$not public._copilot_assistant_enabled(p_org)$a$,$b$not public._copilot_day_plan_enabled(p_org)$b$),
  ('public.fn_copilot_apply_day_plan(uuid,uuid,uuid,text,jsonb)',
   $a$input_hash=md5(p_text||E'\n\ncrm')$a$,$b$public._copilot_receipt_matches(input_hash,p_text)$b$),
  -- The app's shortcut for one dated task took «agrega el dentista a las 6» out of the plan.
  ('public.copilot_agenda_create_from_text(text,text)',
   $a$if public._copilot_assistant_enabled(v_profile.organization_id) then return null; end if;$a$,
   $b$if public._copilot_assistant_enabled(v_profile.organization_id) or public._copilot_day_plan_turn(v_profile.organization_id,v_chat_id,p_text) then return null; end if;$b$),
  -- «Organízame el día…» is never the plan of a client's Zoom that was left open.
  ('public.copilot_handle_pending(text)',
   $a$v_check := public.fn_proactive_check_report($a$,
   $b$IF public._copilot_day_plan_enabled(v_org) AND public.unaccent(lower(p_text)) ~ '^.{0,25}\y(?:organi[cz]a|acomoda|planea|planifica|arma|ordena|programa|distribuye|reparte)me(?:l[oa]s?)?\y.{0,18}\y(?:dia|jornada|rutina|semana|agenda|horario|calendario|actividades|pendientes)\y' THEN RETURN NULL; END IF;
  v_check := public.fn_proactive_check_report($b$),
  -- Without the 3/30/60 schedule the chase has no end: there, a personal reminder rings once.
  ('public.fn_copilot_followup_capture()',
   $a$v_now:=coalesce(new.sent_at,now());$a$,
   $b$v_now:=coalesce(new.sent_at,now());
 if new.dedupe_key like 'personal\_action:%' and not public.fn_copilot_followup_bounded(new.organization_id) then return new; end if;$b$)
 ) t(fn,was,now_is)
 loop
  if to_regprocedure(r.fn) is null then raise notice 'Not in this database: %',r.fn; continue; end if;
  v_def:=pg_get_functiondef(to_regprocedure(r.fn));
  if strpos(v_def,r.now_is)>0 then continue; end if;
  if strpos(v_def,r.was)=0 then raise exception '% does not have the expected text',r.fn; end if;
  execute replace(v_def,r.was,r.now_is);
 end loop;
end $patch$;

do $cron$
begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
  perform cron.schedule('copilot-personal-reminders-tick','30 seconds','select public.fn_copilot_personal_reminders_tick();');
 end if;
end $cron$;
