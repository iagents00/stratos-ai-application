-- Interpret combined CRM requests after authentication and keep their writes under the receipt.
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
    and t ~ '\y(discovery|expediente|nota|recuerd\w*|recordatorio|avisame)\y')
   or (t ~ '\y(recuerd\w*|recordatorio|avisame)\y' and t ~ '\y(dias?|horas?|minutos?) antes\y')
   or t ~ '\y(terminacion [0-9]{4,7}|el mas (nuevo|reciente) que se registro)\y'
  ),false) from input;
$fn$;
revoke all on function public._copilot_crm_turn_intent(text) from public,anon,authenticated;

create or replace function public.fn_copilot_crm_turn_context(p_org uuid,p_actor uuid,p_id uuid,p_text text) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $fn$
declare v_chat bigint; v_start timestamptz; v_history jsonb; v_pending jsonb;
begin
 select p.telegram_chat_id,d.created_at into v_chat,v_start
 from public.copilot_deliveries d join public.profiles p on p.id=d.profile_id and p.organization_id=d.organization_id
 join public.organizations o on o.id=d.organization_id
 where d.id=p_id and d.profile_id=p_actor and d.organization_id=p_org and p.active and coalesce(o.active,true)
   and p_org='00000000-0000-0000-0000-000000000001' and d.status='processing'
   and d.input_hash=md5(p_text||E'\n\ncrm');
 if v_chat is null then return null; end if;
 -- Only the immediately preceding completed exchange can have actions awaiting a detail.
 select d.response->'crm_pending' into v_pending from public.copilot_deliveries d
 where d.profile_id=p_actor and d.organization_id=p_org and d.created_at<v_start and d.finished_at>now()-interval '20 minutes'
 and d.status='completed' order by d.created_at desc,d.id desc limit 1;
 if not public._copilot_crm_turn_intent(p_text) and not (
  public._copilot_msg_norm(p_text) ~ '^(el|la|de|es|para|a |hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|mejor|perdon|terminacion|tel[eé]fono)\y'
  and coalesce(jsonb_array_length(v_pending),0)>0
 ) then return null; end if;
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

create or replace function public._copilot_crm_action_time(p_action jsonb,p_timezone text) returns timestamptz
language plpgsql stable set search_path=public,pg_temp as $fn$
declare v_tz text:=coalesce(nullif(p_action->>'timezone',''),p_timezone); v_local timestamp; v_due timestamptz;
 v_minutes int:=coalesce((p_action->>'in_minutes')::int,0);
 v_before int:=coalesce((p_action->>'before_minutes')::int,0); v_days int:=coalesce((p_action->>'before_days')::int,0);
begin
 if v_minutes not between 0 and 525600 or v_before not between 0 and 525600 or v_days not between 0 and 365
  or not exists(select 1 from pg_timezone_names where name=v_tz) then return null; end if;
 if p_action->>'local_time' ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}$' then
  v_local:=(p_action->>'local_time')::timestamp-make_interval(days=>v_days);
  v_due:=v_local at time zone v_tz;
  if (v_due at time zone v_tz)<>v_local then return null; end if;
 elsif v_minutes>0 and v_days=0 then
  v_due:=now()+make_interval(mins=>v_minutes);
 end if;
 return v_due-make_interval(mins=>v_before);
exception when data_exception then return null;
end $fn$;
revoke all on function public._copilot_crm_action_time(jsonb,text) from public,anon,authenticated;

create or replace function public.fn_copilot_apply_crm_turn(p_org uuid,p_actor uuid,p_id uuid,p_text text,p_plan jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $fn$
declare p public.profiles%rowtype; a jsonb; l public.leads%rowtype; v_matches uuid[]; v_ref text; v_suffix text;
 v_ids uuid[]; v_kind text; v_from text; v_stage text; v_text text; v_zone text; v_when timestamptz;
 v_args jsonb; v_reply text; v_lines text[]:=array[]::text[]; v_pending jsonb:='[]'; v_reason text; v_result jsonb;
 v_context jsonb; v_user_words text; v_name_words text; v_evidence text; v_zoom_links text[]:=array[]::text[];
begin
 v_context:=public.fn_copilot_crm_turn_context(p_org,p_actor,p_id,p_text);
 if v_context is null then
  raise exception 'CRM turn outside this receipt' using errcode='42501';
 end if;
 select * into strict p from public.profiles where id=p_actor and organization_id=p_org and active for share;
 perform 1 from public.copilot_deliveries where id=p_id and profile_id=p_actor and organization_id=p_org and status='processing' for update;
 if not found then raise exception 'CRM turn already processed' using errcode='40001'; end if;
 if jsonb_typeof(p_plan->'actions') is distinct from 'array' or jsonb_array_length(p_plan->'actions')>10 then
  raise exception 'Invalid CRM plan' using errcode='22023';
 end if;
 v_zone:=v_context->>'timezone';
 select ' '||btrim(regexp_replace(public.unaccent(lower(concat_ws(' ',p_text,string_agg(h->>'text',' ')))),'[^[:alnum:]]+',' ','g'))||' ' into v_user_words
 from jsonb_array_elements(v_context->'history') h where h->>'role'='user';
 -- Save notes and reminders while the contact is still in the original stage.
 for a in select value from jsonb_array_elements(p_plan->'actions') with ordinality as e(value,ord)
   order by case value->>'kind' when 'note' then 1 when 'next_action' then 2 when 'reminder' then 3 else 4 end,ord
 loop
  v_kind:=a->>'kind'; v_ref:=nullif(btrim(left(a->>'reference',150)),''); v_suffix:=nullif(a->>'phone_suffix','');
  v_name_words:=btrim(regexp_replace(public.unaccent(lower(v_ref)),'[^[:alnum:]]+',' ','g'));
  v_text:=nullif(btrim(left(a->>'text',8000)),''); v_from:=nullif(a->>'current_stage',''); v_reason:=null;
  v_evidence:=public._copilot_msg_norm(a->>'evidence');
  v_when:=public._copilot_crm_action_time(a,v_zone); v_reply:=null; v_stage:=null;
  if v_kind is null or v_kind not in ('note','next_action','reminder','move') then continue; end if;
  if coalesce(length(v_evidence),0)<4 or strpos(public._copilot_msg_norm(p_text),v_evidence)=0 then
   v_reason:='Confírmame qué debo guardar'||coalesce(' para «'||v_ref||'»','')||'.';
  elsif v_kind<>'reminder' or v_ref is not null then
   -- Apply the disambiguators together, then pick the newest within the named people only.
   select array_agg(id order by created_at desc,id),array_agg(id order by created_at desc,id) filter (where recency=1)
    into v_matches,v_ids from (
    select c.id,c.created_at,dense_rank() over(order by c.created_at desc) recency
    from public.leads c where c.organization_id=p_org and c.deleted_at is null
     and length(v_name_words)>=2
     and strpos(v_user_words,' '||v_name_words||' ')>0
     and (p.role in ('admin','super_admin','ceo','director') or c.asesor_id=p.id)
     and strpos(' '||public.fn_norm_nombre(c.name)||' ',' '||public.fn_norm_nombre(v_ref)||' ')>0
     and (v_from is null or c.stage=public.fn_org_stage(p_org,v_from))
     and (v_suffix is null or (v_suffix ~ '^[0-9]{4,15}$' and strpos(v_user_words,' '||v_suffix||' ')>0
       and right(regexp_replace(coalesce(c.phone,''),'\D','','g'),length(v_suffix))=v_suffix))
    order by c.created_at desc,c.id limit 2
   ) matches;
   if a->>'newest'='true' and v_user_words ~ '\y(mas (nuevo|nueva|reciente)|acaba de entrar)\y' then v_matches:=v_ids; end if;
   if coalesce(cardinality(v_matches),0)<>1 then
    v_reason:=case when v_ref is null then 'Dime a qué contacto corresponde esta acción.'
     when cardinality(v_matches)>1 then 'Hay más de una ficha de «'||v_ref||'». Dime su nombre completo, etapa actual o terminación del teléfono.'
     else 'No encontré en tu cartera una ficha de «'||v_ref||'» que coincida con esos datos.' end;
   else
    select * into l from public.leads c where c.id=v_matches[1] and c.organization_id=p_org and c.deleted_at is null
     and (p.role in ('admin','super_admin','ceo','director') or c.asesor_id=p.id)
     and (v_from is null or c.stage=public.fn_org_stage(p_org,v_from)) for update;
    if not found then v_reason:='La ficha de «'||v_ref||'» cambió. Dime cuál quieres actualizar.'; end if;
   end if;
  end if;
  if v_reason is null then
   begin
    case v_kind
     when 'note' then
      if v_text is null then v_reason:='¿Qué detalles guardo en las notas de '||l.name||'?';
      else
       if not exists(select 1 from public.expediente_items e where e.organization_id=p_org and e.lead_id=l.id
        and e.asesor_id=p_actor and e.descripcion=v_text and e.created_at>now()-interval '5 minutes' and e.deleted_at is null) then
        v_result:=public.bot_add_expediente_note(p.telegram_chat_id,l.id::text,'Nota del asesor',v_text,'copilot');
        if coalesce(v_result->>'success',v_result->>'ok','false')<>'true' then raise exception 'Note writer declined'; end if;
       end if;
       v_reply:='Guardé la nota en el expediente de '||l.name||'.'||chr(10)||left(v_text,700)
        ||case when length(v_text)>700 then '…' else '' end;
      end if;
     when 'reminder' then
      if v_text is null or v_when is null then v_reason:='Dime qué y a qué hora te recuerdo'||coalesce(' lo de '||v_ref,'')||'. Para un aviso previo necesito la hora de la cita o llamada.';
      elsif v_when<=now() then v_reason:='La hora para el aviso «'||left(v_text,120)||'» ya pasó. Dime una hora futura.';
      else
       v_result:=public.bot_create_personal_reminder(p.telegram_chat_id,jsonb_build_object('text',left(v_text,500),
        'when',to_char(v_when at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));
       if coalesce(v_result->>'ok','false')<>'true' or v_result->>'action_id' is null then raise exception 'Reminder writer declined'; end if;
       v_reply:=v_result#>>'{reply,text}';
      end if;
     when 'next_action' then
      if v_text is null or v_when is null or v_when<=now() then v_reason:='¿Qué próxima acción y para qué día y hora programo para '||l.name||'?';
      else
       v_result:=public.bot_crm_update_client(p.telegram_chat_id,jsonb_build_object('lead_id',l.id,'next_action',left(v_text,500),
        'next_action_at',to_char(v_when at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));
       if coalesce(v_result->>'ok','false')<>'true' or v_result->>'lead_id' is distinct from l.id::text then raise exception 'Next action was not written to this contact'; end if;
       v_reply:=v_result#>>'{reply,text}';
      end if;
     when 'move' then
      if a->>'stage'='@next' then
       v_stage:=(select next_stage from (select nombre,lead(nombre) over(order by orden) next_stage
        from public.fn_effective_org_stages(p_org) where activo and deleted_at is null) s where nombre=l.stage);
      elsif nullif(btrim(a->>'stage'),'') is not null then
       v_stage:=public.fn_crm_stage_for_contact(p_org,l.stage,a->>'stage');
      end if;
      if v_stage is null then v_reason:='¿A qué etapa quieres mover a '||l.name||'?';
      elsif public.fn_is_org_appointment_stage(p_org,v_stage) and (v_when is null or v_when<=now())
       and (v_stage<>l.stage or v_when is not null or coalesce(l.selected_time,l.visita_at,l.next_action_at) is null) then
       v_reason:='¿Qué día y a qué hora es la cita de '||l.name||'?';
      else
       v_args:=jsonb_build_object('lead_id',l.id,'stage',v_stage);
       if public.fn_is_org_appointment_stage(p_org,v_stage) and v_when>now() then
        v_args:=v_args||jsonb_build_object('next_action',v_stage,'next_action_at',to_char(v_when at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'));
       end if;
       v_result:=public.bot_crm_update_client(p.telegram_chat_id,v_args);
       if coalesce(v_result->>'ok','false')<>'true' or v_result->>'lead_id' is distinct from l.id::text then raise exception 'Stage was not written to this contact'; end if;
       if v_args ? 'next_action_at' and v_stage='Zoom Agendado' then
        update public.leads set selected_time=v_when where id=l.id and organization_id=p_org and stage=v_stage and selected_time is distinct from v_when;
       elsif v_args ? 'next_action_at' and v_stage='Visita Agendada' then
        update public.leads set visita_at=v_when where id=l.id and organization_id=p_org and stage=v_stage and visita_at is distinct from v_when;
       end if;
       if not exists(select 1 from public.leads where id=l.id and organization_id=p_org and stage=v_stage) then raise exception 'Stage readback differed'; end if;
       v_reply:=v_result#>>'{reply,text}';
       if p_plan->>'zoom_link_requested'='true' and v_stage='Zoom Agendado' then
        v_zoom_links:=array_append(v_zoom_links,case when (v_when is null or v_when=l.selected_time)
          and l.zoom_join_url ~ '^https://([a-zA-Z0-9-]+\.)?zoom\.us/[^[:space:]]+$' then 'Liga de Zoom de '||l.name||': '||l.zoom_join_url
         else 'La liga de Zoom de '||l.name||' queda pendiente.' end);
       end if;
      end if;
    end case;
   exception when others then
    v_reason:='No se guardó '||case v_kind when 'note' then 'la nota' when 'move' then 'el movimiento' when 'next_action' then 'la próxima acción' else 'el recordatorio' end
      ||coalesce(' de «'||v_ref||'»','')||'.';
   end;
  end if;
  if v_reason is not null then
   v_pending:=v_pending||jsonb_build_array(a);
   if not v_reason=any(v_lines) then v_lines:=array_append(v_lines,v_reason); end if;
  elsif nullif(v_reply,'') is not null then
   v_lines:=array_append(v_lines,v_reply);
  end if;
 end loop;
 v_lines:=v_lines||v_zoom_links;
 if nullif(btrim(p_plan->>'clarification'),'') is not null then v_lines:=array_append(v_lines,left(p_plan->>'clarification',650)); end if;
 v_result:=jsonb_build_object('ok',v_pending='[]'::jsonb and cardinality(v_lines)>0,
  'crm_pending',v_pending,'reply',jsonb_build_object('text',coalesce(nullif(array_to_string(v_lines,E'\n\n'),''),
   'Dime qué contacto, nota, etapa o recordatorio quieres actualizar.'),'inline_keyboard','[]'::jsonb));
 -- Write the reply in the same transaction as the CRM effects. A failed receipt save rolls them back.
 insert into public.tg_bot_activity(organization_id,telegram_chat_id,role,content)
 values(p_org,p.telegram_chat_id,'user',p_text);
 if not public.fn_copilot_delivery_finish(p_org,p_actor,p_id,'completed',v_result) then
  raise exception 'CRM receipt did not close' using errcode='40001';
 end if;
 return v_result;
end $fn$;
revoke all on function public.fn_copilot_apply_crm_turn(uuid,uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.fn_copilot_apply_crm_turn(uuid,uuid,uuid,text,jsonb) to service_role;

-- Older web and installed clients call these short paths before authenticated delivery.
do $migration$
declare v_source text; v_anchor text; v_guard text;
begin
 v_source:=pg_get_functiondef('public.copilot_agenda_create_from_text(text,text)'::regprocedure);
 v_anchor:='  v_args := jsonb_build_object(';
 v_guard:='  if v_profile.organization_id=''00000000-0000-0000-0000-000000000001'' and public._copilot_crm_turn_intent(p_text) then return null; end if;';
 if strpos(v_source,v_guard)=0 then
  if strpos(v_source,v_anchor)=0 then raise exception 'Review changed Copilot agenda shortcut'; end if;
  execute replace(v_source,v_anchor,v_guard||chr(10)||v_anchor);
 end if;
 v_source:=pg_get_functiondef('public.copilot_handle_pending(text)'::regprocedure);
 v_anchor:='  v_check := public.fn_proactive_check_report';
 v_guard:='  if v_org=''00000000-0000-0000-0000-000000000001'' and public._copilot_crm_turn_intent(p_text) then return null; end if;';
 if strpos(v_source,v_guard)=0 then
  if strpos(v_source,v_anchor)=0 then raise exception 'Review changed Copilot pending shortcut'; end if;
  execute replace(v_source,v_anchor,v_guard||chr(10)||v_anchor);
 end if;
end $migration$;
