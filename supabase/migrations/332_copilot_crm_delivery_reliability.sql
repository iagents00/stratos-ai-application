-- Bound abandoned receipts so one stopped worker cannot block later CRM requests.
create or replace function public.copilot_delivery_waiting(p_id uuid) returns boolean
language plpgsql stable security definer set search_path=public,pg_temp as $fn$
declare d public.copilot_deliveries%rowtype;
begin
 select c.* into d from public.copilot_deliveries c join public.profiles p
  on p.id=auth.uid() and p.active is true and p.organization_id=c.organization_id
 where c.id=p_id and c.profile_id=p.id;
 if not found then raise exception 'Request does not belong to this session' using errcode='42501'; end if;
 return exists(select 1 from public.copilot_deliveries c where c.organization_id=d.organization_id
  and c.profile_id=d.profile_id and c.status='processing'
  and (c.created_at,c.id)<(d.created_at,d.id) and c.created_at>now()-interval '3 minutes');
end $fn$;
revoke all on function public.copilot_delivery_waiting(uuid) from public,anon;
grant execute on function public.copilot_delivery_waiting(uuid) to authenticated;

create or replace function public._copilot_crm_turn_intent(p_text text) returns boolean
language sql stable set search_path=public,pg_temp as $fn$
 with input as (select ltrim(public._copilot_msg_norm(p_text),'¿¡ ') as t)
 select coalesce(t !~ '^(no (lo |la )?|que |cual |cuantos? |como |donde |por que |quien )'
  and t !~ '\y(asignale|encargale|delegale|pidele|dile a|tarea para|reasigna|redistribuye|reparte|da de alta|dame de alta|registra (a|un|una)|registrame (a|un|una)|crea (un|una) (lead|cliente))\y'
  and t !~ '\y(toda (la|mi) cartera|todos (mis|los) (clientes|prospectos)|[0-9]+ (clientes|prospectos))\y'
  and (
   (t ~ '\y(mueve\w*|pasa\w*|mete\w*|cambia\w*|coloca\w*|deja\w*|pon\w*)\y'
    and t ~ '\y(etapa|pipeline|embudo|ciclo|contactame ya|primer contacto|segundo intento|tercer intento|rotacion|remarketing|zoom agendado|zoom concretado|reactivar zoom|visita agendada|seguimiento|largo plazo|aparto|cierre|postventa)\y')
   or (t ~ '\y(guarda\w*|anota\w*|apunta\w*|agrega\w*|pon\w*|escribe\w*)\y'
    and t ~ '\y(discovery|expediente|notas? del cliente|en (sus|las) notas)\y')
   or (t ~ '\y(guarda\w*|anota\w*|apunta\w*|agrega\w*|pon\w*)\y' and t ~ '\y(una nota|en notas)\y'
    and t ~ '\y(recuerd\w*|recordatorio|avisame)\y')
   or (t ~ '\y(agenda\w*|programa\w*)\y' and t ~ '\y(zoom|visita|recorrido)\y'
    and (t ~ '\y(discovery|expediente|nota|recuerd\w*|recordatorio|avisame)\y'
     or t ~ '\y(zoom|videollamada)\y'))
   or (t ~ '\y(recuerd\w*|recordatorio|avisame)\y' and t ~ '\y(dias?|horas?|minutos?) antes\y')
   or t ~ '\y(terminacion [0-9]{4,7}|el mas (nuevo|reciente) que se registro)\y'
  ),false) from input;
$fn$;
revoke all on function public._copilot_crm_turn_intent(text) from public,anon,authenticated;

create or replace function public._copilot_crm_followup(p_text text) returns boolean
language sql stable set search_path=public,pg_temp as $fn$
 select length(p_text)<=160 and public._copilot_msg_norm(p_text) ~
  '^(el|la|de|es|para|a|hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|mejor|perdon|terminacion|telefono)\y|^[0-9]{1,2}(:[0-5][0-9]|[ ]*(am|pm|a\.m\.|p\.m\.))|^[0-9]{4,7}[.! ]*$';
$fn$;
revoke all on function public._copilot_crm_followup(text) from public,anon,authenticated;

create or replace function public.fn_copilot_crm_turn_context(p_org uuid,p_actor uuid,p_id uuid,p_text text) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $fn$
declare v_chat bigint; v_start timestamptz; v_history jsonb; v_pending jsonb;
begin
 select p.telegram_chat_id,d.created_at into v_chat,v_start
 from public.copilot_deliveries d join public.profiles p on p.id=d.profile_id and p.organization_id=d.organization_id
 join public.organizations o on o.id=d.organization_id
 where d.id=p_id and d.profile_id=p_actor and d.organization_id=p_org and p.active and coalesce(o.active,true)
   and p_org='00000000-0000-0000-0000-000000000001' and d.status='processing'
   and d.created_at>now()-interval '3 minutes'
   and d.input_hash=md5(p_text||E'\n\ncrm');
 if v_chat is null then return null; end if;
 -- Only the immediately preceding completed exchange can have actions awaiting a detail.
 select d.response->'crm_pending' into v_pending from public.copilot_deliveries d
 where d.profile_id=p_actor and d.organization_id=p_org and d.created_at<v_start and d.finished_at>now()-interval '20 minutes'
 and d.status='completed' order by d.created_at desc,d.id desc limit 1;
 if not public._copilot_crm_turn_intent(p_text)
   and not (public._copilot_crm_followup(p_text) and coalesce(jsonb_array_length(v_pending),0)>0) then return null; end if;
 select coalesce(jsonb_agg(jsonb_build_object('role',a.role,'text',left(a.content,8000)) order by a.created_at,a.id),'[]')
 into v_history from (
  select h.id,h.role,h.content,h.created_at from public.tg_bot_activity h
  where h.organization_id=p_org and h.telegram_chat_id=v_chat and h.created_at<=v_start
   and h.created_at>v_start-interval '2 hours' and coalesce(h.meta->>'kind','') in ('','copilot_delivery')
   and h.content<>p_text and nullif(btrim(h.content),'') is not null
  order by h.created_at desc,h.id desc limit 14
 ) a;
 return jsonb_build_object('timezone',coalesce(public.fn_user_tz(p_org,v_chat),'America/Cancun'),
   'pipeline',to_jsonb(public.fn_org_stages_list(p_org)),'history',v_history,'pending',coalesce(v_pending,'[]'));
end $fn$;
revoke all on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) to service_role;

-- Resolve a wall-clock time only when it maps to one instant, including DST folds/gaps.
create or replace function public._copilot_unique_local_time(p_local timestamp,p_zone text) returns timestamptz
language sql stable set search_path=public,pg_temp as $fn$
 select case when (due at time zone p_zone)=p_local and not exists(
  select 1 from unnest(array[-120,-60,-30,-15,15,30,60,120]) AS offsets(minutes)
  where ((due + make_interval(mins=>offsets.minutes)) at time zone p_zone)=p_local)
 then due end from (select p_local at time zone p_zone as due) q;
$fn$;
revoke all on function public._copilot_unique_local_time(timestamp,text) from public,anon,authenticated;

create or replace function public._copilot_crm_action_time(p_action jsonb,p_timezone text) returns timestamptz
language plpgsql stable set search_path=public,pg_temp as $fn$
declare v_tz text:=coalesce(nullif(p_action->>'timezone',''),p_timezone); v_local timestamp; v_due timestamptz; v_anchor text:=nullif(p_action->>'local_time','');
 v_minutes int:=coalesce((p_action->>'in_minutes')::int,0);
 v_before int:=coalesce((p_action->>'before_minutes')::int,0); v_days int:=coalesce((p_action->>'before_days')::int,0);
begin
 if v_minutes not between 0 and 525600 or v_before not between 0 and 525600 or v_days not between 0 and 365
  or not exists(select 1 from pg_timezone_names where name=v_tz) then return null; end if;
 if v_anchor is not null then
  if v_minutes<>0 or v_anchor !~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]$' then return null; end if;
  v_local:=v_anchor::timestamp;
  v_due:=public._copilot_unique_local_time(v_local,v_tz);
  if v_due is null then return null; end if;
  if v_days>0 then v_due:=public._copilot_unique_local_time(v_local-make_interval(days=>v_days),v_tz); end if;
 elsif v_minutes>0 and v_days=0 then
  v_due:=now()+make_interval(mins=>v_minutes);
 end if;
 return v_due-make_interval(mins=>v_before);
exception when data_exception then return null;
end $fn$;
revoke all on function public._copilot_crm_action_time(jsonb,text) from public,anon,authenticated;

-- The active Zoom row can already contain a presenter's own Discovery.
create or replace function public._copilot_sync_crm_discoveries(p_org uuid,p_notes jsonb) returns text[]
language plpgsql set search_path=public,pg_temp as $fn$
declare n jsonb; l public.leads%rowtype; v_zoom_ids uuid[]; v_lines text[]:=array[]::text[];
begin
 for n in select value from jsonb_array_elements(p_notes) loop
  select * into l from public.leads where organization_id=p_org and id=(n->>'lead_id')::uuid and deleted_at is null
   and stage='Zoom Agendado' and coalesce(selected_time,next_action_at)>now();
  if not found then continue; end if;
  select array_agg(id) into v_zoom_ids from public.zoom_agendados z
   where z.organization_id=p_org and z.lead_id=l.id and z.estatus in ('Agendado','Confirmado','Reagendado')
   and z.fecha_zoom=(coalesce(l.selected_time,l.next_action_at) at time zone 'America/Cancun')::date;
  if coalesce(cardinality(v_zoom_ids),0)=1 then
   update public.zoom_agendados
   set discovery=concat_ws(E'\n\n',nullif(btrim(discovery),''),n->>'note')
   where id=v_zoom_ids[1] and organization_id=p_org and lead_id=l.id and estatus in ('Agendado','Confirmado','Reagendado')
    and strpos(coalesce(discovery,''),n->>'note')=0;
   v_lines:=array_append(v_lines,'Discovery de '||l.name||' disponible en Control de Zooms.');
  else
   v_lines:=array_append(v_lines,'El Discovery de '||l.name||' está en su expediente. Falta vincularlo en Control de Zooms.');
  end if;
 end loop;
 return v_lines;
end $fn$;
revoke all on function public._copilot_sync_crm_discoveries(uuid,jsonb) from public,anon,authenticated;

-- Preserve the existing atomic dispatcher and inject only the changed steps.
do $migration$
declare source text; a text; b text; i int; anchors text[]; replacements text[];
begin
 source:=pg_get_functiondef('public.fn_copilot_apply_crm_turn(uuid,uuid,uuid,text,jsonb)'::regprocedure);
 if strpos(source,'-- COPILOT_CRM_DELIVERY_332')=0 then
  anchors:=array[
   ' v_context jsonb; v_user_words text;',
   ' perform 1 from public.copilot_deliveries where id=p_id and profile_id=p_actor and organization_id=p_org and status=''processing'' for update;',
   ' v_zone:=v_context->>''timezone'';',
   '       v_reply:=''Guardé la nota',
   ' v_lines:=v_lines||v_zoom_links;',
   '''ok'',v_pending=''[]''::jsonb and cardinality(v_lines)>0,',
   ' insert into public.tg_bot_activity(organization_id,telegram_chat_id,role,content)'||chr(10)||' values(p_org,p.telegram_chat_id,''user'',p_text);'
  ];
  replacements:=array[
   ' v_discoveries jsonb:=''[]''; v_receipt_at timestamptz; v_carry jsonb; v_context jsonb; v_user_words text;',
   ' select created_at into v_receipt_at from public.copilot_deliveries where id=p_id and profile_id=p_actor and organization_id=p_org and status=''processing'' and created_at>now()-interval ''3 minutes'' for update;',
   $body$ -- COPILOT_CRM_DELIVERY_332
 if p_plan->>'continues_pending'='true' then
  if exists(select 1 from jsonb_array_elements(p_plan->'actions') x
   where coalesce(x->>'pending_position','0')!~ '^[1-9][0-9]?$'
    or x->>'kind' is distinct from (v_context->'pending'->((x->>'pending_position')::int-1)->>'kind'))
   or (select count(*) from jsonb_array_elements(p_plan->'actions'))<>
      (select count(distinct x->>'pending_position') from jsonb_array_elements(p_plan->'actions') x)
  then raise exception 'Invalid pending CRM continuation' using errcode='22023'; end if;
  select coalesce(jsonb_agg(e.action order by e.ord),'[]') into v_carry
  from jsonb_array_elements(v_context->'pending') with ordinality e(action,ord)
  where not exists(select 1 from jsonb_array_elements(p_plan->'actions') x where x->>'pending_position'=e.ord::text);
 end if;
 v_zone:=v_context->>'timezone';$body$,
   $body$       if a->>'discovery'='true' and (v_evidence~'\ydiscovery\y' or (p_plan->>'continues_pending'='true'
        and v_context->'pending'->((a->>'pending_position')::int-1)->>'discovery'='true')) then
        v_discoveries:=v_discoveries||jsonb_build_array(jsonb_build_object('lead_id',l.id,'note',v_text));
       end if;
       v_reply:='Guardé la nota$body$,
   $body$ if v_discoveries<>'[]'::jsonb then
  begin
   v_lines:=v_lines||public._copilot_sync_crm_discoveries(p_org,v_discoveries);
  exception when others then
   v_lines:=array_append(v_lines,'El Discovery quedó en el expediente. Falta actualizar Control de Zooms.');
  end;
 end if;
 v_lines:=v_lines||v_zoom_links;
 if coalesce(jsonb_array_length(v_carry),0)>0 then
  v_lines:=array_append(v_lines,'Quedan '||jsonb_array_length(v_carry)||' acciones previas por aclarar.');
  v_pending:=v_pending||v_carry;
 end if;$body$,
   '''ok'',v_pending=''[]''::jsonb and cardinality(v_lines)>0 and nullif(btrim(p_plan->>''clarification''),'''') is null,',
   $body$ insert into public.tg_bot_activity(organization_id,telegram_chat_id,role,content)
 select p_org,p.telegram_chat_id,'user',p_text where not exists(
  select 1 from public.tg_bot_activity where organization_id=p_org and telegram_chat_id=p.telegram_chat_id and role='user'
   and content=p_text and created_at>=v_receipt_at-interval '5 seconds');$body$
  ];
  for i in 1..array_length(anchors,1) loop
   a:=anchors[i]; b:=replacements[i];
   if strpos(source,a)=0 or strpos(substr(source,strpos(source,a)+length(a)),a)>0 then
    raise exception 'Unexpected compound CRM dispatcher shape at step %',i;
   end if;
   source:=replace(source,a,b);
  end loop;
  execute source;
 end if;

 source:=pg_get_functiondef('public.copilot_handle_pending(text)'::regprocedure);
 a:='  v_check := public.fn_proactive_check_report';
 b:=$body$  if v_org='00000000-0000-0000-0000-000000000001' and public._copilot_crm_followup(p_text) and coalesce((
   select jsonb_array_length(response->'crm_pending') from public.copilot_deliveries
   where profile_id=auth.uid() and organization_id=v_org and status='completed' and finished_at>now()-interval '20 minutes'
   order by created_at desc,id desc limit 1),0)>0 then return null; end if;
$body$||a;
 if strpos(source,'and public._copilot_crm_followup(p_text)')=0 then
  if strpos(source,a)=0 then raise exception 'Unexpected pending shortcut shape'; end if;
  execute replace(source,a,b);
 end if;
end $migration$;
