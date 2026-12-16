-- The Copilot organizes the person's own day.
-- «Organízame el día de mañana: …» reached the team-task tool, which asked «¿para quién registro…?»
-- and did not understand «para mí» either (16-dic-2026). Now every activity is saved on its own in the
-- person's agenda (Mi Espacio), at its hour, with one reminder.

-- Null for every other task. {minutes,min,max,fixed,remind,zone,sure}: what is needed to move the day later.
alter table public.team_actions add column if not exists day_plan jsonb;
comment on column public.team_actions.day_plan is 'Actividad del plan del día armado por el Copilot: duración, si su hora es fija, aviso previo y zona horaria con la que se dictó. Nulo en las demás tareas.';
create index if not exists idx_team_actions_day_plan on public.team_actions(organization_id,asesor_id,due_at) where day_plan is not null and not done;

create or replace function public._copilot_zone_label(p_zone text)
returns text language sql immutable set search_path = public, pg_temp
as $fn$
 select case
  when p_zone='America/Cancun' then 'hora de Cancún'
  when p_zone in ('America/Mexico_City','America/Merida','America/Monterrey') then 'hora del centro de México'
  when p_zone in ('America/Tijuana','America/Los_Angeles') then 'hora del Pacífico'
  when p_zone='America/New_York' then 'hora del Este'
  when p_zone='America/Bogota' then 'hora de Colombia'
  else 'hora de '||replace(regexp_replace(p_zone,'^.*/',''),'_',' ') end;
$fn$;

-- A planned activity is told in the hours of its plan; any other task, in the hours of the account.
create or replace function public._copilot_task_when(p_at timestamptz, p_zone text, p_plan jsonb)
returns text language sql stable set search_path = public, pg_temp
as $fn$
 select public.fn_fmt_cuando_legible(p_at,coalesce(p_plan->>'zone',p_zone))
  ||case when p_at is not null and coalesce(p_plan->>'zone',p_zone)<>p_zone then ' ('||public._copilot_zone_label(p_plan->>'zone')||')' else '' end;
$fn$;

-- The reminder follows its activity, wherever it is changed: here, in Mi Espacio or by the engine. Before this,
-- a personal reminder was still sent after its activity had been completed or deleted.
create or replace function public.fn_team_action_reminder_sync()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare v_was text; v_key text; v_notice timestamptz; v_zone text; v_before int;
begin
 if tg_op<>'INSERT' and old.due_at is not null then
  v_was:='personal_action:'||old.id||':'||to_char(old.due_at at time zone 'UTC','YYYYMMDDHH24MISS');
 end if;
 if tg_op<>'DELETE' and not coalesce(new.done,false) and new.due_at>now() then
  v_key:='personal_action:'||new.id||':'||to_char(new.due_at at time zone 'UTC','YYYYMMDDHH24MISS');
 end if;
 -- Another task keeps its own rules when its hour changes; what is done or deleted never rings.
 if v_was is not null and v_was is distinct from v_key and (tg_op='DELETE' or new.done or new.day_plan is not null) then
  update public.proactive_reminders set status='cancelled' where dedupe_key=v_was and organization_id=old.organization_id and status='pending';
 end if;
 if v_key is null then return null; end if;
 if new.day_plan is null then
  -- Unchecked by mistake and checked back before its hour: the reminder returns.
  if tg_op='UPDATE' and old.done then
   update public.proactive_reminders set status='pending' where dedupe_key=v_key and organization_id=new.organization_id and status='cancelled' and scheduled_at>now();
  end if;
  return null;
 end if;
 if new.asesor_id is null then return null; end if;
 v_zone:=coalesce(new.day_plan->>'zone','America/Cancun'); v_before:=coalesce((new.day_plan->>'remind')::int,0);
 v_notice:=case when new.due_at-make_interval(mins=>v_before)>now() then new.due_at-make_interval(mins=>v_before) else new.due_at end;
 insert into public.proactive_reminders(organization_id,lead_id,asesor_id,asesor_name,tipo,scheduled_at,dedupe_key,payload,ignore_quiet)
 values(new.organization_id,null,new.asesor_id,new.asesor_name,'personal',v_notice,v_key,jsonb_build_object('action_id',new.id,'due_at',new.due_at,
   'text',new.text||case when v_notice<new.due_at then ' · a '||public.fn_hora_humana(new.due_at,v_zone) else '' end),true)
 on conflict(dedupe_key) do update set status='pending',scheduled_at=excluded.scheduled_at,payload=excluded.payload,asesor_id=excluded.asesor_id,asesor_name=excluded.asesor_name
  where proactive_reminders.status in ('pending','cancelled');
 return null;
end $fn$;
revoke all on function public.fn_team_action_reminder_sync() from public,anon,authenticated;
drop trigger if exists team_action_reminder_sync on public.team_actions;
create trigger team_action_reminder_sync after insert or delete or update of done,due_at,text,asesor_id,day_plan on public.team_actions
 for each row execute function public.fn_team_action_reminder_sync();

-- The plan this person still has open, for the interpreter of this exact message.
create or replace function public.fn_copilot_day_plan(p_org uuid, p_actor uuid, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $fn$
begin
 if not public._copilot_assistant_enabled(p_org) or not exists(select 1 from public.copilot_deliveries d
   join public.profiles p on p.id=d.profile_id and p.organization_id=d.organization_id and p.active is true
   where d.id=p_id and d.profile_id=p_actor and d.organization_id=p_org and d.status='processing' and d.created_at>now()-interval '3 minutes') then
  raise exception 'Day plan outside this receipt' using errcode='42501';
 end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',x.id,'text',x.text,'at',to_char(x.due_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'minutes',x.day_plan->'minutes','min',x.day_plan->'min','max',x.day_plan->'max','fixed',x.day_plan->'fixed',
    'remind',x.day_plan->'remind','zone',x.day_plan->>'zone','sure',x.day_plan->'sure') order by x.due_at,x.id),'[]'::jsonb)
  from (select a.id,a.text,a.due_at,a.day_plan from public.team_actions a
   where a.organization_id=p_org and a.asesor_id=p_actor and a.day_plan is not null and not coalesce(a.done,false)
    and a.due_at>now()-interval '18 hours' order by a.due_at,a.id limit 60) x);
end $fn$;

-- Saves the plan, its reminders and the reply in one transaction: either everything the reply says is there, or nothing is.
create or replace function public.fn_copilot_apply_day_plan(p_org uuid, p_actor uuid, p_id uuid, p_text text, p_plan jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $fn$
declare p public.profiles%rowtype; v_receipt_at timestamptz; v_zone text:=p_plan->>'zone'; v_new boolean:=coalesce(p_plan->>'replace','false')='true';
 i jsonb; v_id uuid; v_text text; v_at timestamptz; v_minutes int; v_remind int; v_meta jsonb;
 v_dates date[]:=array[]::date[]; v_removed text[]:=array[]::text[]; v_row record; v_day date; v_lines text[]; v_blocks text[]:=array[]::text[];
 v_note text; v_saved int:=0; v_others text; v_reply text; v_result jsonb;
begin
 if not public._copilot_assistant_enabled(p_org) then raise exception 'Day plan is not enabled here' using errcode='42501'; end if;
 select created_at into v_receipt_at from public.copilot_deliveries where id=p_id and profile_id=p_actor and organization_id=p_org
  and status='processing' and created_at>now()-interval '3 minutes' and input_hash=md5(p_text||E'\n\ncrm') for update;
 if not found then raise exception 'Day plan outside this receipt' using errcode='42501'; end if;
 -- One plan of the same person at a time.
 select * into p from public.profiles where id=p_actor and organization_id=p_org and active is true for update;
 if not found then raise exception 'Actor outside this organization' using errcode='42501'; end if;
 if not exists(select 1 from pg_timezone_names z where z.name=v_zone) then raise exception 'Unknown time zone' using errcode='22023'; end if;
 if jsonb_typeof(p_plan->'items') is distinct from 'array' or jsonb_array_length(p_plan->'items')>60
  or jsonb_typeof(p_plan->'removed') is distinct from 'array' or jsonb_array_length(p_plan->'removed')>60
  or jsonb_array_length(p_plan->'items')+jsonb_array_length(p_plan->'removed')=0 then
  raise exception 'Invalid day plan' using errcode='22023';
 end if;

 -- Only activities of this person's own plan can be taken out. Their reminders go with them (trigger above).
 for v_row in delete from public.team_actions a using jsonb_array_elements_text(p_plan->'removed') r(id)
   where a.id=r.id::uuid and a.organization_id=p_org and a.asesor_id=p_actor and a.day_plan is not null and not coalesce(a.done,false)
   returning a.id,a.text,a.due_at
 loop
  v_removed:=array_append(v_removed,v_row.text);
  v_dates:=array_append(v_dates,(v_row.due_at at time zone v_zone)::date);
 end loop;

 for i in select e.value from jsonb_array_elements(p_plan->'items') with ordinality e(value,ord) order by e.ord
 loop
  v_text:=nullif(btrim(left(i->>'text',300)),''); v_minutes:=(i->>'minutes')::int; v_remind:=coalesce((i->>'remind')::int,0);
  if v_text is null or coalesce(i->>'local','') !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-2][0-9]:[0-5][0-9]$' or v_minutes is null or v_minutes not between 1 and 1440
   or v_remind not between 0 and 1440 then raise exception 'Invalid activity' using errcode='22023'; end if;
  v_at:=(i->>'local')::timestamp at time zone v_zone;
  v_meta:=jsonb_build_object('minutes',v_minutes,'min',coalesce((i->>'min')::int,v_minutes),'max',coalesce((i->>'max')::int,v_minutes),
   'fixed',coalesce((i->>'fixed')::boolean,false),'remind',v_remind,'zone',v_zone,'sure',coalesce((p_plan->>'sure')::boolean,false));
  v_id:=nullif(i->>'id','')::uuid;
  if v_id is null then
   -- The same pending of that day, written earlier by the same person, becomes part of the plan instead of appearing twice.
   select a.id into v_id from public.team_actions a where a.organization_id=p_org and a.asesor_id=p_actor and a.created_by=p_actor
    and a.day_plan is null and not coalesce(a.done,false) and a.source_task_id is null and a.source_request_id is null
    and public._copilot_msg_norm(a.text)=public._copilot_msg_norm(v_text)
    and (a.due_at at time zone v_zone)::date=(v_at at time zone v_zone)::date
    order by a.created_at desc,a.id limit 1;
  end if;
  -- Mi Espacio sorts by order_idx: below zero the plan goes first, in the order of the day, also in installed apps.
  if v_id is null then
   insert into public.team_actions(organization_id,text,asesor_id,asesor_name,category,priority,due_at,created_by,status,order_idx,day_plan)
   values(p_org,v_text,p_actor,p.name,'personal','normal',v_at,p_actor,'pending',(extract(epoch from v_at)/60)::int-1000000000,v_meta)
   returning id into v_id;
  else
   v_dates:=v_dates||coalesce((select array_agg((a.due_at at time zone v_zone)::date) from public.team_actions a
    where a.id=v_id and a.organization_id=p_org and a.asesor_id=p_actor and a.day_plan is not null),array[]::date[]);
   update public.team_actions set text=v_text,due_at=v_at,category='personal',day_plan=v_meta,order_idx=(extract(epoch from v_at)/60)::int-1000000000
    where id=v_id and organization_id=p_org and asesor_id=p_actor and not coalesce(done,false)
     and (day_plan is not null or created_by=p_actor);
   if not found then raise exception 'The plan changed while it was being read' using errcode='40001'; end if;
  end if;
  v_saved:=v_saved+1;
  v_dates:=array_append(v_dates,(v_at at time zone v_zone)::date);
 end loop;
 if v_saved=0 and cardinality(v_removed)=0 then raise exception 'The plan changed while it was being read' using errcode='40001'; end if;

 -- The reply is read back from what was saved, never from what was asked.
 for v_day in select distinct d from unnest(v_dates) d order by d
 loop
  select array_agg('• '||to_char(a.due_at at time zone v_zone,'FMHH12:MI')||case when extract(hour from a.due_at at time zone v_zone)<12 then ' a.m. ' else ' p.m. ' end||a.text
    ||case when (a.day_plan->>'remind')::int>0 then ' (aviso '||(a.day_plan->>'remind')||' min antes)' else '' end order by a.due_at,a.id) into v_lines
  from public.team_actions a where a.organization_id=p_org and a.asesor_id=p_actor and a.day_plan is not null and not coalesce(a.done,false)
   and (a.due_at at time zone v_zone)::date=v_day;
  if v_lines is null then continue; end if;
  v_blocks:=array_append(v_blocks,case when cardinality(v_blocks)=0 then case when v_new then 'Organicé tu ' else 'Actualicé tu ' end||public.fn_fecha_humana(v_day)
     ||' ('||public._copilot_zone_label(v_zone)||'):' else initcap(split_part(public.fn_fecha_humana(v_day),' ',1))||substr(public.fn_fecha_humana(v_day),length(split_part(public.fn_fecha_humana(v_day),' ',1))+1)||':' end
   ||E'\n'||array_to_string(v_lines,E'\n'));
 end loop;
 if cardinality(v_removed)>0 then
  select string_agg('«'||t||'»',', ') into v_note from unnest(v_removed) t where not v_new or not exists(
   select 1 from jsonb_array_elements(p_plan->'items') e where public._copilot_msg_norm(e.value->>'text')=public._copilot_msg_norm(t));
  if cardinality(v_blocks)=0 then
   v_blocks:=array_append(v_blocks,'Quité de tu día: '||v_note||'. Ya no te avisaré de eso.');
  elsif v_new then
   v_blocks:=array_append(v_blocks,'Este plan reemplaza al que ya tenías para ese día.');
  else
   v_blocks:=array_append(v_blocks,'Quité '||v_note||'.');
  end if;
 end if;
 for v_note in select left(x,500) from jsonb_array_elements_text(case when jsonb_typeof(p_plan->'notes')='array' then p_plan->'notes' else '[]'::jsonb end) with ordinality n(x,ord) where ord<=6 order by ord
 loop v_blocks:=array_append(v_blocks,v_note); end loop;
 if v_new and v_saved>0 then
  -- What the person already had that day is said, not moved.
  select string_agg(o.line,E'\n' order by o.at) into v_others from (
   select q.at,'• '||to_char(q.at at time zone v_zone,'FMHH12:MI')||case when extract(hour from q.at at time zone v_zone)<12 then ' a.m. ' else ' p.m. ' end||q.what line from (
    select a.due_at at,a.text what from public.team_actions a where a.organization_id=p_org and a.asesor_id=p_actor and a.day_plan is null
      and not coalesce(a.done,false) and a.due_at>now() and (a.due_at at time zone v_zone)::date=any(v_dates)
    union all
    select l.next_action_at,coalesce(nullif(btrim(l.next_action),''),'Seguimiento')||' ('||l.name||')' from public.leads l where l.organization_id=p_org
      and l.asesor_id=p_actor and l.deleted_at is null and l.next_action_at>now() and (l.next_action_at at time zone v_zone)::date=any(v_dates)
   ) q order by q.at limit 6) o;
  if v_others is not null then v_blocks:=array_append(v_blocks,'Además ya tenías en tu agenda:'||E'\n'||v_others); end if;
  v_blocks:=array_append(v_blocks,'Todo está en Mi Espacio y te aviso a la hora de cada actividad. Para ajustarlo, dime por ejemplo «empieza a las 8» o «quita la última».');
 elsif v_saved>0 then
  v_blocks:=array_append(v_blocks,'Ya quedó en Mi Espacio, con sus avisos al día.');
 end if;
 v_reply:=array_to_string(v_blocks,E'\n\n');
 v_result:=jsonb_build_object('ok',true,'source','assistant','day_plan',true,'reply',jsonb_build_object('text',v_reply,'inline_keyboard','[]'::jsonb));
 insert into public.tg_bot_activity(organization_id,telegram_chat_id,role,content)
 select p_org,p.telegram_chat_id,'user',p_text where not exists(select 1 from public.tg_bot_activity
  where organization_id=p_org and telegram_chat_id=p.telegram_chat_id and role='user' and content=p_text and created_at>=v_receipt_at-interval '5 seconds');
 if not public.fn_copilot_delivery_finish(p_org,p_actor,p_id,'completed',v_result) then
  raise exception 'Day plan receipt did not close' using errcode='40001';
 end if;
 return v_result;
end $fn$;

revoke all on function public.fn_copilot_day_plan(uuid,uuid,uuid) from public,anon,authenticated;
revoke all on function public.fn_copilot_apply_day_plan(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
revoke all on function public._copilot_task_when(timestamptz,text,jsonb) from public,anon,authenticated;
revoke all on function public._copilot_zone_label(text) from public,anon,authenticated;
grant execute on function public.fn_copilot_day_plan(uuid,uuid,uuid) to service_role;
grant execute on function public.fn_copilot_apply_day_plan(uuid,uuid,uuid,text,jsonb) to service_role;
grant execute on function public._copilot_task_when(timestamptz,text,jsonb) to service_role;
grant execute on function public._copilot_zone_label(text) to service_role;

-- One activity of the plan, one notice. This worker would add «falta 1 hora», «en 10 minutos» and «es la hora» to each.
CREATE OR REPLACE FUNCTION public.fn_agenda_recordatorios_tick()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r record; v_n int := 0; v_min int; v_txt text; v_tz text;
begin
  for r in
    select ta.id, ta.text, ta.due_at, ta.organization_id, ta.asesor_id, ta.category,
           p.name, p.telegram_chat_id,
           round(extract(epoch from (ta.due_at - now()))/60)::int as faltan,
           extract(epoch from (ta.due_at - now()))::int           as faltan_seg
      from public.team_actions ta
      join public.profiles p on p.id = ta.asesor_id and coalesce(p.active,true)
      join public.organizations o on o.id = ta.organization_id
     where coalesce(ta.done,false) = false
       and ta.due_at is not null
       and ta.due_at between now() - interval '3 minutes' and now() + interval '65 minutes'
       and coalesce(o.meta_config->>'mkt_persecucion','off') = 'on'
       -- ⭐ UNA TAREA, UN SOLO DUEÑO DEL AVISO: las filas ESPEJO (las que vienen
       -- de una tarea o una solicitud) ya las persigue su motor de origen.
       and ta.source_task_id is null
       and ta.source_request_id is null
       -- Una actividad del plan del día ya tiene su único aviso, a su hora.
       and ta.day_plan is null
  loop
    v_min := case when r.faltan between 56 and 60 then 60
                  when r.faltan between  8 and 10 then 10
                  -- ⭐ v3: en SEGUNDOS y nunca antes de tiempo. Dispara cuando
                  -- el momento LLEGÓ (5 s de tolerancia) y hasta 3 min después.
                  when r.faltan_seg between -180 and 5 then 0 end;
    continue when v_min is null;
    -- El recordatorio personal ya sale en ese mismo instante por su propia vía:
    -- sin esto llegaban dos mensajes iguales con segundos de diferencia.
    continue when v_min = 0 and exists (select 1 from public.proactive_reminders pr
      where pr.dedupe_key = 'personal_action:'||r.id||':'||to_char(r.due_at at time zone 'UTC','YYYYMMDDHH24MISS')
        and pr.status in ('pending','sent'));
    -- La jornada laboral solo manda en lo del trabajo.
    continue when coalesce(r.category,'') <> 'personal'
              and not public.fn_mkt_in_window(r.asesor_id, now());

    v_tz := coalesce(public.fn_tz_de(r.asesor_id),'America/Cancun');
    v_txt := case when v_min = 60 then 'Falta 1 hora para «'||r.text||'»'
                  when v_min = 10 then 'En 10 minutos: «'||r.text||'»'
                  else 'Es la hora: «'||r.text||'»' end
          || case when v_min = 0 then ''
                  else coalesce(' — ' || nullif(public.fn_fmt_cuando_legible(r.due_at, v_tz),''), '') end;
    perform public._mkt_notify(r.organization_id, r.asesor_id, r.name, r.telegram_chat_id,
      'personal', v_txt, 'ta_lead:'||r.id::text||':'||v_min::text);
    v_n := v_n + 1;
  end loop;
  return jsonb_build_object('ok', true, 'avisos', v_n);
end
$function$;

-- «Para mí» answers «¿para quién registro…?» also on Telegram, where the engine reads it.
CREATE OR REPLACE FUNCTION public.bot_create_team_action(p_telegram_chat_id bigint, p_text text, p_due_at_text text DEFAULT NULL::text, p_responsable text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_asesor record; v_tz text; v_due timestamptz; v_resp_id uuid; v_resp_name text; v_row public.team_actions;
  v_txt text := nullif(btrim(coalesce(p_text,'')),'');
  v_asg record;
  v_dice_todos boolean;
BEGIN
  SELECT id, name, coalesce(role,'asesor') AS role, organization_id INTO v_asesor
  FROM public.profiles WHERE telegram_chat_id = p_telegram_chat_id AND coalesce(active,true)=true
  ORDER BY updated_at DESC NULLS LAST LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok',false,'reply',jsonb_build_object('text','No estás conectado al CRM. Usá /conectar ########.','inline_keyboard','[]'::jsonb)); END IF;
  -- mig 281: un asesor SÍ puede ponerse tareas a sí mismo; lo que no puede
  -- es asignárselas a otro. Se le fuerza su propio nombre.
  IF v_asesor.role NOT IN ('super_admin','admin','ceo','director') THEN
    p_responsable := v_asesor.name;
  END IF;
  IF v_txt IS NULL THEN RETURN jsonb_build_object('ok',true,'reply',jsonb_build_object('text','¿Qué acción de equipo registro? Dime el texto.','inline_keyboard','[]'::jsonb)); END IF;

  v_tz := public.fn_user_tz(v_asesor.organization_id, p_telegram_chat_id);

  -- ¿El mensaje dice EXPLÍCITAMENTE que es para todos?
  v_dice_todos := translate(lower(coalesce(v_txt,'')),'áéíóú','aeiou')
                  ~ '\m(todos|todo el equipo|el equipo|los vendedores|los asesores|todas)\M';

  IF p_responsable IS NOT NULL AND lower(public.unaccent(btrim(p_responsable))) IN ('todos','todo el equipo','equipo','todo','all','los vendedores','todos los vendedores') THEN
    v_resp_name := 'Todos'; v_resp_id := NULL;
  ELSIF public._copilot_msg_norm(p_responsable) ~ '^((es|son) )?(para mi( mism[oa])?|a mi|mi|mi[oa]s?|yo( mism[oa])?|conmigo|uno mismo)[.!]*$' THEN
    -- «Para mí» es quien escribe, no una persona del equipo que se llame así.
    v_resp_id := v_asesor.id; v_resp_name := v_asesor.name;
  ELSIF nullif(btrim(coalesce(p_responsable,'')),'') IS NOT NULL THEN
    SELECT * INTO v_asg FROM public._ventas_find_profile(v_asesor.organization_id, p_responsable);
    IF v_asg.id IS NULL THEN
      RETURN jsonb_build_object('ok',true,'reply',jsonb_build_object(
        'text','No encontré a «'||btrim(p_responsable)||'» en el equipo. Puede que el nombre esté distinto o que la persona esté dada de baja — dime con quién registro «'||v_txt||'», o dime «todos» si es para todo el equipo.',
        'inline_keyboard','[]'::jsonb));
    END IF;
    v_resp_id := v_asg.id; v_resp_name := v_asg.name;
  ELSIF v_dice_todos THEN
    v_resp_name := 'Todos'; v_resp_id := NULL;
  ELSE
    -- mig 194: antes acá decía «v_resp_name := ''Todos''» y la actividad le
    -- llegaba a TODO el equipo sin que nadie lo hubiera pedido. Preguntar
    -- cuesta un mensaje; equivocarse le cuesta a los 5 asesores.
    RETURN jsonb_build_object('ok',true,'reply',jsonb_build_object(
      'text','Listo — ¿para quién registro «'||v_txt||'»? Dime el nombre, o «todos» si es para todo el equipo.',
      'inline_keyboard','[]'::jsonb));
  END IF;

  v_due := public.fn_due_ventas(coalesce(v_resp_id, v_asesor.id), p_due_at_text, v_tz);
  IF v_due IS NULL THEN RETURN jsonb_build_object('ok',true,'reply',jsonb_build_object('text','Listo — ¿para cuándo necesitas que quede «'||v_txt||'»? (por ejemplo «mañana 10 a.m.» o «en 3 horas»)','inline_keyboard','[]'::jsonb)); END IF;

  v_txt := public.fn_titulo_sin_el_nombre(public.fn_titulo_limpio(v_txt), coalesce(v_resp_name,''));
  v_txt := public.fn_quitar_tiempo(v_txt);

  IF EXISTS (SELECT 1 FROM public.team_actions a
             WHERE a.organization_id = v_asesor.organization_id
               AND lower(btrim(a.text)) = lower(btrim(v_txt))
               AND a.due_at = v_due
               AND coalesce(a.asesor_id::text,'') = coalesce(v_resp_id::text,'')
               AND coalesce(a.done,false) = false) THEN
    RETURN jsonb_build_object('ok',true,'reply',jsonb_build_object(
      'text','"'||v_txt||'" ya estaba registrada para '||coalesce(v_resp_name,'Todos')||' (vence '||public.fn_fmt_fecha_legible(v_due, v_tz)||'). No la dupliqué.',
      'inline_keyboard','[]'::jsonb));
  END IF;

  INSERT INTO public.team_actions (organization_id, text, due_at, priority, category, asesor_id, asesor_name, created_by)
  VALUES (v_asesor.organization_id, v_txt, v_due, 'normal', 'General', v_resp_id, v_resp_name, v_asesor.id)
  RETURNING * INTO v_row;

  IF coalesce((SELECT team_notify_on_assign OR team_requires_evidence FROM public.proactive_config WHERE organization_id=v_asesor.organization_id), false) THEN
    INSERT INTO public.proactive_reminders (organization_id, lead_id, asesor_id, asesor_name, tipo, scheduled_at, dedupe_key, ignore_quiet, payload)
    SELECT v_asesor.organization_id, NULL, m.id, m.name, 'team_action', now(),
           'team_assigned:'||v_row.id::text||':'||m.id::text, true,
           jsonb_build_object('action_id',v_row.id,'text',v_txt,'due_at',v_due,'fase','asignada','scope', case when v_resp_id is null then 'all' else '' end)
    FROM public.profiles m
    WHERE m.organization_id=v_asesor.organization_id AND m.telegram_chat_id IS NOT NULL AND coalesce(m.active,true)=true
      AND ( (v_resp_id IS NOT NULL AND m.id=v_resp_id) OR (v_resp_id IS NULL AND lower(coalesce(v_resp_name,''))='todos') )
    ON CONFLICT (dedupe_key) DO NOTHING;
  END IF;

  RETURN jsonb_build_object('ok',true,'reply',jsonb_build_object(
    'text', '▸ Actividad asignada' || chr(10) || '· «' || v_txt || '»' || chr(10) || '· Responsable: «' || coalesce(v_resp_name,'Todos') || '»' || chr(10) || '· Vence «' || public.fn_fmt_fecha_legible(v_due, v_tz) || '»' || chr(10) || chr(10) || 'Ya está en su agenda y le llega el aviso.',
    'inline_keyboard','[]'::jsonb));
END;
$function$;

-- The remaining readers and scanners change one expression each; everything else in them stays as it is.
do $patch$
declare r record; v_def text;
begin
 for r in select * from (values
  -- The team scanners skip the plan like they already skip personal reminders.
  ('public.fn_proactive_scan_team_actions(jsonb)',
   $a$position('copilot_personal_reminder' in coalesce(a.nota,''))=0$a$,$b$a.day_plan is null and position('copilot_personal_reminder' in coalesce(a.nota,''))=0$b$),
  ('public.fn_proactive_scan_team_overdue(jsonb)',
   $a$position('copilot_personal_reminder' in coalesce(a.nota,''))=0$a$,$b$a.day_plan is null and position('copilot_personal_reminder' in coalesce(a.nota,''))=0$b$),
  -- «¿Qué tengo mañana?» tells the plan in its own hours, and old overdue tasks no longer push it out of the list.
  ('public._copilot_assistant_lookup(uuid,uuid,jsonb)',
   $a$'cuando',public.fn_fmt_cuando_legible(a.due_at,v_zone)$a$,$b$'cuando',public._copilot_task_when(a.due_at,v_zone,a.day_plan)$b$),
  ('public._copilot_assistant_lookup(uuid,uuid,jsonb)',
   $a$a.due_at>now()-interval '30 days' order by a.due_at limit 12) x)$a$,$b$a.due_at>now()-interval '30 days' order by (a.due_at<now()),abs(extract(epoch from a.due_at-now())) limit 30) x)$b$),
  ('public.bot_proximas_acciones(bigint)',
   $a$public.fn_fecha_humana(ta.due_at,v_tz,true)$a$,$b$public._copilot_task_when(ta.due_at,v_tz,ta.day_plan)$b$)
 ) t(fn,was,now_is)
 loop
  if to_regprocedure(r.fn) is null then raise notice 'Not in this database: %',r.fn; continue; end if;
  v_def:=pg_get_functiondef(to_regprocedure(r.fn));
  if strpos(v_def,r.now_is)>0 then continue; end if;
  if strpos(v_def,r.was)=0 then raise exception '% does not have the expected text',r.fn; end if;
  execute replace(v_def,r.was,r.now_is);
 end loop;
end $patch$;
