-- Keep an open registration from capturing another contact's request, and keep
-- "one day / one hour before" notices attached to the appointment they announce.

create or replace function public._copilot_crm_context_enabled(p_org uuid) returns boolean
language sql stable set search_path=public,pg_temp as $fn$
 select exists(select 1 from public.organizations o where o.id=p_org and coalesce(o.active,true)
  and (o.id='00000000-0000-0000-0000-000000000001'::uuid or coalesce(o.meta_config#>>'{crm,authenticatedCopilotBridge}','false')='true'));
$fn$;
revoke all on function public._copilot_crm_context_enabled(uuid) from public,anon,authenticated;

-- Same intent as 332, read with this organization's own stage names, plus rescheduling.
create or replace function public._copilot_crm_turn_intent(p_org uuid,p_text text) returns boolean
language plpgsql stable set search_path=public,pg_temp as $fn$
declare t text:=ltrim(public._copilot_msg_norm(p_text),'¿¡ '); s text;
begin
 if public._copilot_crm_turn_intent(p_text) then return true; end if;
 foreach s in array coalesce(public.fn_org_stages_list(p_org),array[]::text[]) loop
  s:=public._copilot_msg_norm(s);
  if length(s)>=4 and t ~ ('\y'||regexp_replace(s,'([^a-z0-9 ])','\\\1','g')||'\y') then t:=replace(t,s,'etapa'); end if;
 end loop;
 -- The shared rule still rejects questions, registrations, delegated work and bulk moves.
 return public._copilot_crm_turn_intent(
  case when t ~ '\y(reagenda\w*|reprograma\w*)\y' and t ~ '\y(zoom|videollamada|visita|recorrido|cita|reunion)\y'
   then t||' pon etapa' else t end);
end $fn$;
revoke all on function public._copilot_crm_turn_intent(uuid,text) from public,anon,authenticated;

create or replace function public.fn_copilot_crm_turn_context(p_org uuid,p_actor uuid,p_id uuid,p_text text) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $fn$
declare v_chat bigint; v_start timestamptz; v_history jsonb; v_pending jsonb; v_registration jsonb;
 v_intent boolean; v_followup boolean; v_waiting boolean; v_named boolean; v_other boolean; v_role text;
 v_words text; v_draft text; v_tz text; v_when timestamptz;
begin
 select p.telegram_chat_id,d.created_at,p.role into v_chat,v_start,v_role
 from public.copilot_deliveries d join public.profiles p on p.id=d.profile_id and p.organization_id=d.organization_id
 where d.id=p_id and d.profile_id=p_actor and d.organization_id=p_org and p.active
   and public._copilot_crm_context_enabled(p_org)
   and d.status='processing' and d.created_at>now()-interval '3 minutes'
   and d.input_hash=md5(p_text||E'\n\ncrm');
 if v_chat is null then return null; end if;
 v_tz:=coalesce(public.fn_user_tz(p_org,v_chat),'America/Cancun');
 v_intent:=public._copilot_crm_turn_intent(p_org,p_text);
 v_followup:=public._copilot_crm_followup(p_text);
 -- Only the immediately preceding completed exchange can have actions awaiting a detail.
 select d.response->'crm_pending' into v_pending from public.copilot_deliveries d
 where d.profile_id=p_actor and d.organization_id=p_org and d.created_at<v_start and d.finished_at>now()-interval '20 minutes'
 and d.status='completed' order by d.created_at desc,d.id desc limit 1;
 v_waiting:=coalesce(jsonb_array_length(v_pending),0)>0;
 select jsonb_build_object('name',a.payload->>'name','payload',a.payload,'summary',a.summary)
 into v_registration from public.bot_pending_actions a
 where a.organization_id=p_org and a.telegram_chat_id=v_chat and a.asesor_id=p_actor
  and a.action_type='create_lead' and a.consumed_at is null and (a.expires_at is null or a.expires_at>now())
 order by a.created_at desc,a.id desc limit 1;
 if v_registration is not null then
  v_words:=' '||btrim(regexp_replace(public._copilot_msg_norm(p_text),'[^[:alnum:]]+',' ','g'))||' ';
  v_draft:=btrim(regexp_replace(public._copilot_msg_norm(v_registration->>'name'),'[^[:alnum:]]+',' ','g'));
  v_named:=length(split_part(v_draft,' ',1))>=3 and strpos(v_words,' '||split_part(v_draft,' ',1)||' ')>0;
  -- "a Raúl", "de Diana": the advisor is talking about somebody already in the CRM.
  select exists(select 1 from (
    select split_part(btrim(regexp_replace(public._copilot_msg_norm(c.name),'[^[:alnum:]]+',' ','g')),' ',1) n
    from public.leads c where c.organization_id=p_org and c.deleted_at is null
     and (v_role in ('admin','super_admin','ceo','director') or c.asesor_id=p_actor)) q
   where length(n)>=3 and n<>split_part(v_draft,' ',1)
    and n not in ('las','los','una','uno','cliente','clienta','lead','prospecto','paciente','contacto','hoy','manana','lunes','martes','miercoles','jueves','viernes','sabado','domingo')
    and v_words ~ ('\y(a|de|con|para|y) (la |el )?((cliente|clienta|senor|senora) )?'||n||'\y')) into v_other;
  -- The draft receives only its own details. Anything else keeps the normal CRM route.
  if v_other or not (v_named or (v_followup and not v_intent and not v_waiting)) then
   v_registration:=null;
   if v_other and not v_intent and not v_waiting then return null; end if;
  end if;
 end if;
 if not v_intent and not (v_followup and (v_waiting or v_registration is not null)) then return null; end if;
 -- A short answer such as "mañana 3pm" is the date the card asked for. Dates inside a long story are not.
 if v_registration is not null and length(p_text)<=300 and public._copilot_msg_norm(p_text) ~
   '\y(hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|mediodia)\y|\y[0-9]{1,2}(:[0-5][0-9])? ?(am|pm|a\.? ?m|p\.? ?m|hrs)\y|\ya las? ([0-9]|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce)|\yen ([0-9]+|un|una|dos|tres|media) (hora|minuto|dia|semana)' then
  v_when:=public.fn_due_ventas(p_actor,p_text,v_tz);
  if v_when>now() then
   v_registration:=v_registration||jsonb_build_object('next_action_at',to_char(v_when at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'));
  end if;
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('role',a.role,'text',left(a.content,8000)) order by a.created_at,a.id),'[]')
 into v_history from (
  select h.id,h.role,h.content,h.created_at from public.tg_bot_activity h
  where h.organization_id=p_org and h.telegram_chat_id=v_chat and h.created_at<=v_start
   and h.created_at>v_start-interval '2 hours' and coalesce(h.meta->>'kind','') in ('','copilot_delivery')
   and h.content<>p_text and nullif(btrim(h.content),'') is not null
  order by h.created_at desc,h.id desc limit 14
 ) a;
 return jsonb_build_object('timezone',v_tz,
   'pipeline',to_jsonb(public.fn_org_stages_list(p_org)),'history',v_history,'pending',coalesce(v_pending,'[]'),
   'registration',v_registration);
end $fn$;
revoke all on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) to service_role;

-- A notice knows which appointment it announces, so it follows the appointment.
create table if not exists public.copilot_appointment_notices(
 action_id uuid primary key,
 organization_id uuid not null,
 lead_id uuid not null,
 profile_id uuid not null,
 stage text not null,
 anchor_at timestamptz not null,
 before_days int not null default 0,
 before_minutes int not null default 0,
 timezone text not null,
 closed_at timestamptz,
 moved_at timestamptz,
 created_at timestamptz not null default now()
);
create index if not exists copilot_appointment_notices_open on public.copilot_appointment_notices(lead_id) where closed_at is null;
alter table public.copilot_appointment_notices enable row level security;
revoke all on public.copilot_appointment_notices from public,anon,authenticated;
grant all on public.copilot_appointment_notices to service_role;

create or replace function public._copilot_notice_close(p_action uuid,p_org uuid) returns void
language plpgsql set search_path=public,pg_temp as $fn$
begin
 update public.proactive_reminders set status='cancelled'
  where organization_id=p_org and status='pending' and payload->>'action_id'=p_action::text;
 update public.team_actions set done=true,status='cancelled',completed_at=now()
  where organization_id=p_org and id=p_action and not coalesce(done,false);
 update public.copilot_appointment_notices set closed_at=now() where action_id=p_action and organization_id=p_org;
end $fn$;
revoke all on function public._copilot_notice_close(uuid,uuid) from public,anon,authenticated;

create or replace function public.fn_copilot_appointment_moved() returns trigger
language plpgsql security definer set search_path=public,pg_temp as $fn$
declare n public.copilot_appointment_notices%rowtype; v_anchor timestamptz; v_due timestamptz;
begin
 for n in select * from public.copilot_appointment_notices
  where lead_id=new.id and organization_id=new.organization_id and closed_at is null and anchor_at>now() for update
 loop
  if new.deleted_at is not null then perform public._copilot_notice_close(n.action_id,n.organization_id); continue; end if;
  if new.stage is distinct from n.stage then
   -- A renamed stage keeps the appointment; leaving the stage cancels it.
   if public.fn_is_org_appointment_stage(n.organization_id,new.stage)
    and coalesce(n.anchor_at in (new.next_action_at,new.selected_time,new.visita_at),false) then
    update public.copilot_appointment_notices set stage=new.stage where action_id=n.action_id;
   else perform public._copilot_notice_close(n.action_id,n.organization_id); end if;
   continue;
  end if;
  v_anchor:=case
   when new.selected_time is distinct from old.selected_time and new.selected_time is not null then new.selected_time
   when new.visita_at is distinct from old.visita_at and new.visita_at is not null then new.visita_at
   when new.next_action_at is distinct from old.next_action_at then new.next_action_at
   else n.anchor_at end;
  if v_anchor is not distinct from n.anchor_at then continue; end if;
  -- A user who already completed or cancelled the notice does not get it back.
  if v_anchor is null or v_anchor<=now() or not exists(select 1 from public.team_actions t
    where t.id=n.action_id and t.organization_id=n.organization_id and not coalesce(t.done,false)) then
   perform public._copilot_notice_close(n.action_id,n.organization_id); continue;
  end if;
  v_due:=case when n.before_days>0
    then public._copilot_unique_local_time((v_anchor at time zone n.timezone)-make_interval(days=>n.before_days),n.timezone)
    else v_anchor end-make_interval(mins=>n.before_minutes);
  if v_due is null or v_due<=now() then perform public._copilot_notice_close(n.action_id,n.organization_id); continue; end if;
  update public.team_actions set due_at=v_due,last_response_at=null where id=n.action_id and organization_id=n.organization_id;
  update public.proactive_reminders set status='cancelled'
   where organization_id=n.organization_id and status='pending' and payload->>'action_id'=n.action_id::text;
  insert into public.proactive_reminders(organization_id,lead_id,asesor_id,asesor_name,tipo,scheduled_at,dedupe_key,payload,ignore_quiet)
  select n.organization_id,null,p.id,p.name,'personal',v_due,
   'personal_action:'||n.action_id||':'||to_char(v_due at time zone 'UTC','YYYYMMDDHH24MISS'),
   jsonb_build_object('text',t.text,'action_id',n.action_id,'due_at',v_due),true
  from public.team_actions t join public.profiles p on p.id=n.profile_id and p.organization_id=n.organization_id
  where t.id=n.action_id and t.organization_id=n.organization_id
  -- Moving back to an earlier time revives that exact notice.
  on conflict(dedupe_key) do update set status='pending',sent_at=null,scheduled_at=excluded.scheduled_at,payload=excluded.payload
   where proactive_reminders.status='cancelled';
  update public.copilot_appointment_notices set anchor_at=v_anchor,moved_at=now() where action_id=n.action_id;
 end loop;
 return null;
exception when others then
 -- A notice problem must never stop an advisor from saving the contact.
 raise warning 'Copilot appointment notices for lead % were not updated: %',new.id,sqlerrm;
 return null;
end $fn$;
revoke all on function public.fn_copilot_appointment_moved() from public,anon,authenticated;
drop trigger if exists copilot_appointment_moved on public.leads;
create trigger copilot_appointment_moved after update on public.leads for each row
 when (old.stage is distinct from new.stage or old.deleted_at is distinct from new.deleted_at
  or old.next_action_at is distinct from new.next_action_at or old.selected_time is distinct from new.selected_time
  or old.visita_at is distinct from new.visita_at)
 execute function public.fn_copilot_appointment_moved();

-- After the turn is written, attach its notices to the appointment that really exists.
create or replace function public._copilot_link_notices(p_org uuid,p_actor uuid,p_links jsonb) returns void
language plpgsql set search_path=public,pg_temp as $fn$
declare k jsonb; l public.leads%rowtype; v_anchor timestamptz; v_due timestamptz; d uuid;
begin
 for k in select value from jsonb_array_elements(p_links) loop
  v_anchor:=(k->>'anchor_at')::timestamptz;
  select * into l from public.leads where id=(k->>'lead_id')::uuid and organization_id=p_org and deleted_at is null;
  if not found or not public.fn_is_org_appointment_stage(p_org,l.stage)
   or not coalesce(v_anchor in (l.next_action_at,l.selected_time,l.visita_at),false) then continue; end if;
  select due_at into v_due from public.team_actions where id=(k->>'action_id')::uuid and organization_id=p_org;
  -- Rescheduling and asking again for "one hour before" must leave one notice, not two.
  for d in select n.action_id from public.copilot_appointment_notices n join public.team_actions t on t.id=n.action_id and t.organization_id=p_org
   where n.organization_id=p_org and n.lead_id=l.id and n.profile_id=p_actor and n.closed_at is null
    and n.action_id<>(k->>'action_id')::uuid and t.due_at=v_due loop
   perform public._copilot_notice_close(d,p_org);
  end loop;
  insert into public.copilot_appointment_notices(action_id,organization_id,lead_id,profile_id,stage,anchor_at,before_days,before_minutes,timezone)
  values((k->>'action_id')::uuid,p_org,l.id,p_actor,l.stage,v_anchor,(k->>'before_days')::int,(k->>'before_minutes')::int,k->>'timezone')
  on conflict(action_id) do update set lead_id=excluded.lead_id,stage=excluded.stage,anchor_at=excluded.anchor_at,
   before_days=excluded.before_days,before_minutes=excluded.before_minutes,timezone=excluded.timezone,closed_at=null;
 end loop;
end $fn$;
revoke all on function public._copilot_link_notices(uuid,uuid,jsonb) from public,anon,authenticated;

-- List the advisor's own matching contacts; answering with the last digits completes the pending action.
create or replace function public._copilot_crm_candidates(p_org uuid,p_actor uuid,p_ref text,p_stage text) returns text
language sql stable set search_path=public,pg_temp as $fn$
 select coalesce(string_agg(chr(10)||'• '||name||coalesce(' · '||nullif(right(regexp_replace(coalesce(phone,''),'\D','','g'),4),''),' · sin teléfono')
   ||coalesce(' · '||stage,''),'' order by created_at desc,id),'')
 from (select c.id,c.name,c.phone,c.stage,c.created_at from public.leads c join public.profiles p on p.id=p_actor and p.organization_id=p_org
  where c.organization_id=p_org and c.deleted_at is null and (p.role in ('admin','super_admin','ceo','director') or c.asesor_id=p.id)
   and strpos(' '||public.fn_norm_nombre(c.name)||' ',' '||public.fn_norm_nombre(p_ref)||' ')>0
   and (p_stage is null or c.stage=public.fn_org_stage(p_org,p_stage))
  order by c.created_at desc,c.id limit 5) q;
$fn$;
revoke all on function public._copilot_crm_candidates(uuid,uuid,text,text) from public,anon,authenticated;

do $migration$
declare source text; a text; b text; i int; anchors text[]; replacements text[];
begin
 source:=replace(pg_get_functiondef('public.fn_copilot_apply_crm_turn(uuid,uuid,uuid,text,jsonb)'::regprocedure),chr(13)||chr(10),chr(10));
 if strpos(source,'-- COPILOT_CRM_LINKS_334')=0 then
  anchors:=array[
   ' v_discoveries jsonb:=''[]'';',
   'when ''reminder'' then 3 else 4 end,ord',
   'Dime su nombre completo, etapa actual o terminación del teléfono.''',
   '     else ''No encontré en tu cartera una ficha de',
   '      if v_text is null or v_when is null then v_reason:=''Dime qué y a qué hora te recuerdo''',
   ' raise exception ''Reminder writer declined''; end if;',
   '      if v_text is null or v_when is null or v_when<=now() then v_reason:=''¿Qué próxima acción y para qué día y hora programo para ''||l.name||''?'';',
   ' raise exception ''Next action was not written to this contact''; end if;',
   ' v_lines:=v_lines||v_zoom_links;'
  ];
  replacements:=array[
   ' v_links jsonb:=''[]''; v_next_leads uuid[]:=array[]::uuid[]; v_count int; v_discoveries jsonb:=''[]'';',
   'when ''reminder'' then 3 else 4 end,case when value->>''kind''=''next_action'' then nullif(value->>''local_time'','''') end nulls last,ord',
   'Dime su nombre completo, etapa actual o terminación del teléfono.''||public._copilot_crm_candidates(p_org,p_actor,v_ref,v_from)',
   $body$     when exists(select 1 from public.bot_pending_actions d where d.organization_id=p_org and d.telegram_chat_id=p.telegram_chat_id
       and d.asesor_id=p_actor and d.action_type='create_lead' and d.consumed_at is null and d.expires_at>now()
       and strpos(' '||public.fn_norm_nombre(d.payload->>'name')||' ',' '||public.fn_norm_nombre(v_ref)||' ')>0)
      then 'El alta de «'||v_ref||'» sigue sin confirmar. Confírmala y repíteme lo que quieres guardar en su ficha.'
     else 'No encontré en tu cartera una ficha de$body$,
   $body$      -- COPILOT_CRM_LINKS_334: "una hora antes de su Zoom" uses the appointment already saved.
      if v_ref is not null and v_when is null and nullif(a->>'local_time','') is null and coalesce((a->>'in_minutes')::int,0)=0
       and coalesce((a->>'before_days')::int,0)+coalesce((a->>'before_minutes')::int,0)>0
       and public.fn_is_org_appointment_stage(p_org,l.stage)
       and greatest(l.next_action_at,l.selected_time,l.visita_at)>now() then
       a:=a||jsonb_build_object('timezone',v_zone,'local_time',to_char((case when l.next_action_at>now() then l.next_action_at
         when l.selected_time>now() then l.selected_time else l.visita_at end) at time zone v_zone,'YYYY-MM-DD"T"HH24:MI'));
       v_when:=public._copilot_crm_action_time(a,v_zone);
      end if;
      if v_text is null or v_when is null then v_reason:='Dime qué y a qué hora te recuerdo'$body$,
   $body$ raise exception 'Reminder writer declined'; end if;
       if v_ref is not null and nullif(a->>'local_time','') is not null
        and coalesce((a->>'before_days')::int,0)+coalesce((a->>'before_minutes')::int,0)>0 then
        v_links:=v_links||jsonb_build_array(jsonb_build_object('action_id',v_result->>'action_id','lead_id',l.id,
         'anchor_at',public._copilot_crm_action_time(a||'{"before_days":0,"before_minutes":0}'::jsonb,v_zone),
         'before_days',coalesce((a->>'before_days')::int,0),'before_minutes',coalesce((a->>'before_minutes')::int,0),
         'timezone',coalesce(nullif(a->>'timezone',''),v_zone)));
       end if;$body$,
   $body$      if v_text is null or v_when is null or v_when<=now() then v_reason:='¿Qué próxima acción y para qué día y hora programo para '||l.name||'?';
      elsif l.id=any(v_next_leads)
       or (public.fn_is_org_appointment_stage(p_org,l.stage) and greatest(l.next_action_at,l.selected_time,l.visita_at)>now())
       or exists(select 1 from jsonb_array_elements(p_plan->'actions') m where m->>'kind'='move' and nullif(m->>'local_time','') is not null
        and public.fn_norm_nombre(m->>'reference')=public.fn_norm_nombre(v_ref)
        and public.fn_is_org_appointment_stage(p_org,public.fn_crm_stage_for_contact(p_org,l.stage,m->>'stage'))) then
       -- The contact has one next-action field. Keep the first activity or appointment there and the rest in the agenda.
       v_result:=public.bot_create_personal_reminder(p.telegram_chat_id,jsonb_build_object(
        'text',left(v_text,400)||case when strpos(public.fn_norm_nombre(v_text),public.fn_norm_nombre(v_ref))=0 then ' — '||l.name else '' end,
        'when',to_char(v_when at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"')));
       if coalesce(v_result->>'ok','false')<>'true' or v_result->>'action_id' is null then raise exception 'Agenda writer declined'; end if;
       v_reply:=(v_result#>>'{reply,text}')||chr(10)||'Quedó en tu agenda; la ficha de '||l.name||' conserva su actividad principal.';$body$,
   $body$ raise exception 'Next action was not written to this contact'; end if;
       v_next_leads:=array_append(v_next_leads,l.id);$body$,
   $body$ select count(*) into v_count from public.copilot_appointment_notices where organization_id=p_org and profile_id=p_actor
  and closed_at is null and moved_at=now();
 if v_count>0 then v_lines:=array_append(v_lines,case when v_count=1 then 'También moví el aviso de esa cita a su nuevo horario.'
   else 'También moví los '||v_count||' avisos de la cita a su nuevo horario.' end); end if;
 begin
  perform public._copilot_link_notices(p_org,p_actor,v_links);
 exception when others then
  v_lines:=array_append(v_lines,'Los avisos quedaron guardados, pero no se moverán solos si cambia la cita.');
 end;
 v_lines:=v_lines||v_zoom_links;$body$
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

 -- 331/332 limited these shortcuts to one organization and to its stage names.
 source:=pg_get_functiondef('public.copilot_agenda_create_from_text(text,text)'::regprocedure);
 a:='v_profile.organization_id=''00000000-0000-0000-0000-000000000001'' and public._copilot_crm_turn_intent(p_text)';
 b:='public._copilot_crm_context_enabled(v_profile.organization_id) and public._copilot_crm_turn_intent(v_profile.organization_id,p_text)';
 if strpos(source,b)=0 then
  if strpos(source,a)=0 then raise exception 'Review changed Copilot agenda shortcut'; end if;
  execute replace(source,a,b);
 end if;
 source:=pg_get_functiondef('public.copilot_handle_pending(text)'::regprocedure);
 a:='v_org=''00000000-0000-0000-0000-000000000001'' and public._copilot_crm_turn_intent(p_text)';
 b:='public._copilot_crm_context_enabled(v_org) and public._copilot_crm_turn_intent(v_org,p_text)';
 if strpos(source,b)=0 then
  if strpos(source,a)=0 then raise exception 'Review changed Copilot pending shortcut'; end if;
  execute replace(source,a,b);
 end if;
end $migration$;
