-- Until now a turn reached an interpreter only when its wording matched a list of verbs.
-- Everything else went to the original engine, so a greeting got the task list, a
-- question about a contact got a template, and «agéndame una llamada con Maricruz»
-- became a personal reminder titled with the whole dictation.
-- With this migration every turn of a CRM-enabled organization carries its context, and
-- the delivery function lets a model decide: write through the existing interpreters,
-- answer from the CRM with read-only lookups, reply to conversation, or hand the turn to
-- the original engine. An organization can opt out with meta_config.crm.copilotAssistant=false.

create or replace function public._copilot_assistant_enabled(p_org uuid) returns boolean
language sql stable security definer set search_path to 'public','pg_temp' as $$
 select public._copilot_crm_enabled(p_org)
  and coalesce((select o.meta_config#>>'{crm,copilotAssistant}' from public.organizations o where o.id=p_org),'true')<>'false';
$$;
revoke all on function public._copilot_assistant_enabled(uuid) from public,anon,authenticated;

-- Lower-case words without accents or punctuation, for comparing names the way people say them.
create or replace function public._copilot_words(p_text text) returns text
language sql stable set search_path to 'public','pg_temp' as $$
 select btrim(regexp_replace(public.unaccent(lower(coalesce(p_text,''))),'[^[:alnum:]]+',' ','g'));
$$;
revoke all on function public._copilot_words(text) from public,anon,authenticated;

-- A personal task with a day or an hour goes straight to the interpreter, which separates
-- the title from the time and tells a reminder apart from a contact's next action.
create or replace function public._copilot_crm_turn_intent_org(p_org uuid, p_text text) returns boolean
language sql stable set search_path to 'public','pg_temp' as $$
 with input as (select ltrim(public._copilot_msg_norm(p_text),'¿¡ ') t)
 select coalesce(t !~ '^(no (lo |la )?|que |cual |cuales |cuantos? |como |donde |por que |quien |quienes )'
  and t !~ '\y(asignale|encargale|delegale|pidele|dile a|reasigna|redistribuye|reparte)\y'
  -- «tarea para Luis» is for someone else; «tarea para mañana» is for the person writing.
  and t !~ '\ytarea para (?!(hoy|manana|pasado|el|la|las|los|este|esta|mi|dentro|en|antes|despues)\y)'
  and t !~ '\y(toda (la|mi) cartera|todos (mis|los) (clientes|prospectos|pacientes)|[0-9]+ (clientes|prospectos|pacientes))\y'
  and (
   (t ~ '\y(mueve\w*|muevel\w*|pasa\w*|cambia\w*|coloca\w*|deja\w*|pon\w*|marca\w*|manda\w*|avanza\w*|regresa\w*)\y'
    and exists(select 1 from unnest(public.fn_org_stages_list(p_org)) s(name)
     where length(public._copilot_msg_norm(regexp_replace(s.name,'^(RS|M|[A-Z]{1,3}) ','')))>=6
      and strpos(t,public._copilot_msg_norm(regexp_replace(s.name,'^(RS|M|[A-Z]{1,3}) ','')))>0))
   or (t ~ '\y(mueve\w*|pasa\w*|cambia\w*|pon\w*|marca\w*|deja\w*)\y' and t ~ '\y(reunion|ganad[oa]|perdid[oa]|propuesta|cotizacion)\y')
   or (t ~ '\y(agrega\w*|anota\w*|apunta\w*|pon\w*|guarda\w*|escribe\w*)\y' and t ~ '\y(una nota|nota a|nota de|nota para|notas de|en (sus|las) notas|al expediente|en su expediente)\y')
   or (t ~ '\y(recuerdame|recordatorio|avisame|recuerdes)\y'
       and t ~ '\y(manana|hoy|pasado manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|[0-9]{1,2}( ?(am|pm|de la manana|de la tarde|de la noche))?|en [a-z0-9]+ (minutos|horas))\y')
   or (t ~ '\y(agenda\w*|programa\w*)\y' and t ~ '\y(zoom|reunion|cita|llamada|videollamada|visita)\y' and t ~ '\y(con|a) [a-z]')
   or (t ~ '\y(agendame|agenda me|anotame|apuntame|ponme|programame|creame|agregame)\y'
       and t ~ '\y(manana|hoy|pasado manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|a las [0-9]{1,2}|[0-9]{1,2} ?(am|pm)|en [a-z0-9]+ (minutos|horas|dias))\y')
  ),false) from input;
$$;
revoke all on function public._copilot_crm_turn_intent_org(uuid,text) from public,anon,authenticated;

-- The context of a turn. The wording gates stay as a fast path (registration_intent, crm_intent);
-- they no longer decide whether the turn has a context at all.
create or replace function public.fn_copilot_crm_turn_context(p_org uuid,p_actor uuid,p_id uuid,p_text text) returns jsonb
language plpgsql stable security definer set search_path to 'public','pg_temp' as $fn$
declare v_chat bigint; v_start timestamptz; v_history jsonb; v_pending jsonb; v_registration jsonb; v_crm boolean; v_new boolean;
 v_name text; v_role text; v_assistant boolean; v_last jsonb; v_waiting boolean:=false;
begin
 select p.telegram_chat_id,d.created_at,p.name,p.role into v_chat,v_start,v_name,v_role
 from public.copilot_deliveries d join public.profiles p on p.id=d.profile_id and p.organization_id=d.organization_id
 join public.organizations o on o.id=d.organization_id
 where d.id=p_id and d.profile_id=p_actor and d.organization_id=p_org and p.active and coalesce(o.active,true)
   and public._copilot_crm_enabled(p_org)
   and d.status='processing' and d.created_at>now()-interval '3 minutes'
   and d.input_hash=md5(p_text||E'\n\ncrm');
 if v_chat is null then return null; end if;
 select d.response->'crm_pending' into v_pending from public.copilot_deliveries d
 where d.profile_id=p_actor and d.organization_id=p_org and d.created_at<v_start and d.finished_at>now()-interval '20 minutes'
 and d.status='completed' order by d.created_at desc,d.id desc limit 1;
 -- The draft stays in the conversation for two hours after its last change, or whenever the person is named.
 select jsonb_build_object('name',a.payload->>'name','payload',a.payload,'summary',a.summary)
 into v_registration from public.bot_pending_actions a
 where a.organization_id=p_org and a.telegram_chat_id=v_chat and a.asesor_id=p_actor
  and a.action_type='create_lead' and a.consumed_at is null and (a.expires_at is null or a.expires_at>now())
  and (a.created_at>now()-interval '2 hours' or a.expires_at>now()+interval '22 hours'
   or (length(split_part(public.fn_norm_nombre(a.payload->>'name'),' ',1))>2
    and strpos(' '||regexp_replace(public._copilot_msg_norm(p_text),'[^[:alnum:]]+',' ','g')||' ',' '||split_part(public.fn_norm_nombre(a.payload->>'name'),' ',1)||' ')>0))
 order by a.created_at desc,a.id desc limit 1;
 v_new:=public._copilot_registration_intent(p_text);
 v_crm:=public._copilot_crm_turn_intent(p_text) or public._copilot_crm_turn_intent_org(p_org,p_text)
  or (public._copilot_crm_followup(p_text) and coalesce(jsonb_array_length(v_pending),0)>0);
 v_assistant:=public._copilot_assistant_enabled(p_org);
 if not v_crm and not v_new and v_registration is null and not v_assistant then return null; end if;
 select coalesce(jsonb_agg(jsonb_build_object('role',a.role,'text',left(a.content,8000)) order by a.created_at,a.id),'[]')
 into v_history from (
  select h.id,h.role,h.content,h.created_at from public.tg_bot_activity h
  where h.organization_id=p_org and h.telegram_chat_id=v_chat and h.created_at<=v_start
   and h.created_at>v_start-interval '2 hours' and coalesce(h.meta->>'kind','') in ('','copilot_delivery')
   and h.content<>p_text and nullif(btrim(h.content),'') is not null
   and h.content<>'Estoy atendiendo tu solicitud. Te confirmaré aquí el resultado.'
  order by h.created_at desc,h.id desc limit 20
 ) a;
 if v_assistant then
  -- Who answered last, and whether another flow is waiting for this exact message.
  select d.response into v_last from public.copilot_deliveries d
  where d.profile_id=p_actor and d.organization_id=p_org and d.created_at<v_start and d.status='completed'
   and d.finished_at>now()-interval '30 minutes' order by d.created_at desc,d.id desc limit 1;
  begin
   v_waiting:=exists(select 1 from public.bot_pending_actions a where a.organization_id=p_org and a.telegram_chat_id=v_chat
      and a.action_type<>'create_lead' and a.consumed_at is null and a.expires_at>now() and a.created_at>now()-interval '10 minutes')
    or exists(select 1 from public.bot_pending_confirm c where c.organization_id=p_org and c.telegram_chat_id=v_chat
      and c.created_at>now()-interval '10 minutes')
    or exists(select 1 from public.proactive_pending_reports r where r.organization_id=p_org and r.advisor_telegram_id=v_chat
      and r.status='open' and r.kind like 'awaiting%' and (r.expires_at is null or r.expires_at>now()));
  exception when undefined_table or undefined_column then v_waiting:=false;
  end;
 end if;
 return jsonb_build_object('timezone',coalesce(public.fn_user_tz(p_org,v_chat),'America/Cancun'),
   'pipeline',to_jsonb(public.fn_org_stages_list(p_org)),'history',v_history,'pending',coalesce(v_pending,'[]'),
   'registration',v_registration,'user_examples',(select coalesce(jsonb_agg(left(u.content,300) order by u.created_at desc),'[]') from (select * from (
     select distinct on (h.content) h.content,h.created_at from public.tg_bot_activity h
     where h.organization_id=p_org and h.telegram_chat_id=v_chat and h.role='user'
      and h.created_at>v_start-interval '30 days' and h.created_at<=v_start-interval '2 hours'
      and length(btrim(h.content)) between 15 and 2000
     order by h.content,h.created_at desc) d order by d.created_at desc limit 12) u),'registration_intent',v_new,'crm_intent',v_crm,
   'appointment_stages',(select coalesce(jsonb_agg(nombre order by orden),'[]') from public.fn_effective_org_stages(p_org) where public.fn_is_org_appointment_stage(p_org,nombre)),
   'business_lines',(select coalesce(jsonb_agg(jsonb_build_object('label',x->>'label','stages',x->'stages')),'[]')
     from public.organizations o,jsonb_array_elements(case when jsonb_typeof(o.meta_config#>'{crm,businessLines}')='array' then o.meta_config#>'{crm,businessLines}' else '[]'::jsonb end) x where o.id=p_org))
  ||case when v_assistant then jsonb_build_object('assistant',jsonb_build_object('name',v_name,'role',v_role,
     'company',(select o.name from public.organizations o where o.id=p_org),
     -- Teammates are not contacts: «clientes de Cecilia» is about a colleague's portfolio.
     'team',(select coalesce(jsonb_agg(t.name order by t.name),'[]'::jsonb) from (
        select pr.name from public.profiles pr where pr.organization_id=p_org and pr.active and pr.id<>p_actor
        order by pr.name limit 40) t),
     'last_reply_by',case when v_last is null then null when v_last->>'source'='assistant' then 'assistant'
       when v_last ? 'crm_pending' then 'crm' else 'motor' end,
     'engine_waiting',v_waiting)) else '{}'::jsonb end;
end $fn$;
revoke all on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) to service_role;

-- Read-only answers about the CRM, limited to what this person may see. No writes, no staging.
create or replace function public._copilot_assistant_lookup(p_org uuid,p_actor uuid,p_lookups jsonb) returns jsonb
language plpgsql stable security definer set search_path to 'public','pg_temp' as $fn$
declare p public.profiles%rowtype; v_all boolean; v_own boolean; v_zone text; v_today date; t jsonb; v_name text; v_q text;
 v_words text; v_digits text; v_item jsonb; v_out jsonb:='[]'::jsonb; v_total int; v_similar jsonb;
begin
 select * into p from public.profiles where id=p_actor and organization_id=p_org and active is true;
 if not found then raise exception 'Actor outside this organization' using errcode='42501'; end if;
 v_all:=p.role in ('admin','super_admin','ceo','director');
 -- A manager with a portfolio asks about their own day; one without it, about the company's.
 v_own:=not v_all or exists(select 1 from public.leads c where c.organization_id=p_org and c.asesor_id=p.id and c.deleted_at is null);
 v_zone:=coalesce(public.fn_user_tz(p_org,p.telegram_chat_id),'America/Cancun');
 v_today:=(now() at time zone v_zone)::date;
 for t in select e.value from jsonb_array_elements(case when jsonb_typeof(p_lookups)='array' then p_lookups else '[]'::jsonb end)
   with ordinality e(value,ord) where e.ord<=3 order by e.ord
 loop
  v_name:=t->>'name'; v_q:=btrim(left(coalesce(t->>'query',''),120)); v_item:=null; v_total:=null; v_similar:=null;
  if v_name='contacto' then
   -- Courtesy titles and filler words are not part of the name as it was saved.
   v_words:=btrim(regexp_replace(' '||public._copilot_words(v_q)||' ',
     ' (el|la|los|las|del|sr|sra|srita|senor|senora|senorita|don|dona|doctor|doctora|dr|dra|lic|licenciado|licenciada|ing|arq|cliente|clienta|paciente|prospecto|prospecta|contacto|ficha)(?= )','','g'));
   if v_words='' then v_words:=public._copilot_words(v_q); end if;
   v_digits:=regexp_replace(v_q,'\D','','g');
   if length(v_digits)>10 then v_digits:=right(v_digits,10); end if;
   with hit as (
    select c.*,public._copilot_words(c.name)=v_words as exacto from public.leads c
    where c.organization_id=p_org and c.deleted_at is null and (v_all or c.asesor_id=p.id)
     and ((v_q ~ '^[+0-9 ().-]+$' and length(v_digits)>=4
           and right(regexp_replace(coalesce(c.phone,''),'\D','','g'),length(v_digits))=v_digits)
       -- Every word said must begin a word of the saved name: «Mari» finds «Maricruz». A word may
       -- instead tell two namesakes apart by the end of the phone or by the stage («Carlos 0002»,
       -- «Carlos seguimiento»), as long as some word names the person.
       or (v_q !~ '^[+0-9 ().-]+$' and length(v_words)>=2
        and not exists(select 1 from regexp_split_to_table(v_words,' ') w
           where w<>'' and strpos(' '||public._copilot_words(c.name),' '||w)=0
            and not (w ~ '^[0-9]{3,}$' and right(regexp_replace(coalesce(c.phone,''),'\D','','g'),length(w))=w)
            and strpos(' '||public._copilot_words(c.stage),' '||w)=0)
        and exists(select 1 from regexp_split_to_table(v_words,' ') w
           where w<>'' and strpos(' '||public._copilot_words(c.name),' '||w)>0)))
   ), ranked as (
    select h.*,count(*) over() total,row_number() over(order by h.exacto desc,h.updated_at desc nulls last,h.id) rn from hit h
   )
   select max(r.total),jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
     'nombre',r.name,'telefono',nullif(r.phone,''),'correo',nullif(r.email,''),'etapa',r.stage,
     'negocio',public.fn_crm_business_for_stage(p_org,r.stage)->>'label',
     'presupuesto',coalesce(nullif(btrim(r.budget),''),case when coalesce(r.presupuesto,0)>0 then r.presupuesto::text||coalesce(' '||nullif(r.budget_currency,''),'') end),
     'proyecto',nullif(btrim(r.project),''),'campana',nullif(btrim(r.campaign),''),'asesor',nullif(r.asesor_name,''),
     'proxima_accion',nullif(btrim(r.next_action),''),
     'proxima_accion_cuando',case when r.next_action_at is not null then public.fn_fmt_cuando_legible(r.next_action_at,v_zone) end,
     'proxima_accion_vencida',case when r.next_action_at<now() then true end,
     'cita_cuando',case when coalesce(r.selected_time,r.visita_at) is not null then public.fn_fmt_cuando_legible(coalesce(r.selected_time,r.visita_at),v_zone) end,
     'notas',nullif(left(btrim(coalesce(r.notas,'')),700),''),
     'expediente',(select jsonb_agg(jsonb_build_object('titulo',e.titulo,'texto',left(e.descripcion,400),
         'cuando',public.fn_fmt_cuando_legible(e.created_at,v_zone)) order by e.created_at desc)
       from (select x.titulo,x.descripcion,x.created_at from public.expediente_items x
         where x.organization_id=p_org and x.lead_id=r.id and x.deleted_at is null and r.total<=2
         order by x.created_at desc limit 3) e),
     'registrado',public.fn_fmt_cuando_legible(r.created_at,v_zone),
     'ultimo_cambio',public.fn_fmt_cuando_legible(r.updated_at,v_zone))) order by r.rn)
   into v_total,v_item from ranked r where r.rn<=5;
   if coalesce(v_total,0)=0 and v_q !~ '^[+0-9 ().-]+$' and length(v_words)>=4 then
    -- Dictation mangles names («Flower» for «Flor»): offer the closest ones instead of a flat no.
    begin
     select jsonb_agg(jsonb_build_object('nombre',s.name,'etapa',s.stage) order by s.ws desc) into v_similar from (
      select c.name,c.stage,word_similarity(v_words,public._copilot_words(c.name)) ws from public.leads c
      where c.organization_id=p_org and c.deleted_at is null and (v_all or c.asesor_id=p.id)
       and word_similarity(v_words,public._copilot_words(c.name))>=0.35
      order by ws desc limit 4) s;
    exception when undefined_function then v_similar:=null;
    end;
   end if;
   v_item:=jsonb_strip_nulls(jsonb_build_object('total',coalesce(v_total,0),'coincidencias',coalesce(v_item,'[]'::jsonb),'parecidos',v_similar));
  elsif v_name='agenda' then
   with scope as (
    select c.name,c.stage,c.next_action,c.next_action_at,(c.next_action_at at time zone v_zone)::date dia from public.leads c
    where c.organization_id=p_org and c.deleted_at is null and c.next_action_at is not null and (not v_own or c.asesor_id=p.id)
   ), item as (
    select s.*,jsonb_strip_nulls(jsonb_build_object('contacto',s.name,'accion',nullif(btrim(s.next_action),''),
      'cuando',public.fn_fmt_cuando_legible(s.next_action_at,v_zone),'etapa',s.stage)) j from scope s
   )
   select jsonb_build_object(
    'alcance',case when v_own then 'tus contactos' else 'toda la empresa' end,'periodo_pedido',nullif(v_q,''),
    'vencidas_total',(select count(*) from item i where i.next_action_at<now()),
    'vencidas',(select coalesce(jsonb_agg(x.j order by x.next_action_at desc),'[]'::jsonb) from (select * from item i where i.next_action_at<now() order by i.next_action_at desc limit 8) x),
    'hoy',(select coalesce(jsonb_agg(x.j order by x.next_action_at),'[]'::jsonb) from (select * from item i where i.next_action_at>=now() and i.dia=v_today order by i.next_action_at limit 12) x),
    'manana',(select coalesce(jsonb_agg(x.j order by x.next_action_at),'[]'::jsonb) from (select * from item i where i.dia=v_today+1 order by i.next_action_at limit 12) x),
    'proximos_dias_total',(select count(*) from item i where i.dia between v_today+2 and v_today+7),
    'proximos_dias',(select coalesce(jsonb_agg(x.j order by x.next_action_at),'[]'::jsonb) from (select * from item i where i.dia between v_today+2 and v_today+7 order by i.next_action_at limit 10) x),
    'tareas',(select coalesce(jsonb_agg(x.j order by x.due_at),'[]'::jsonb) from (
      select a.due_at,jsonb_strip_nulls(jsonb_build_object('tarea',a.text,'cuando',public.fn_fmt_cuando_legible(a.due_at,v_zone),
        'vencida',case when a.due_at<now() then true end)) j from public.team_actions a
      where a.organization_id=p_org and a.asesor_id=p.id and coalesce(a.done,false)=false and a.due_at is not null
       and a.due_at<now()+interval '8 days' and a.due_at>now()-interval '30 days' order by a.due_at limit 12) x)
   ) into v_item;
  elsif v_name='pipeline' then
   with scope as (
    select c.stage from public.leads c where c.organization_id=p_org and c.deleted_at is null and (v_all or c.asesor_id=p.id)
   ), stages as (select s.nombre,s.orden from public.fn_effective_org_stages(p_org) s)
   select jsonb_build_object('alcance',case when v_all then 'toda la empresa' else 'tus contactos' end,
    'total',(select count(*) from scope),
    'etapas',(select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('etapa',s.nombre,
        'negocio',public.fn_crm_business_for_stage(p_org,s.nombre)->>'label',
        'contactos',(select count(*) from scope c where c.stage=s.nombre))) order by s.orden),'[]'::jsonb) from stages s),
    'en_otras_etapas',(select count(*) from scope c where not exists(select 1 from stages s where s.nombre=c.stage))
   ) into v_item;
  elsif v_name='etapa' then
   v_words:=public._copilot_words(v_q);
   with stages as (
    select s.nombre,s.orden,public._copilot_words(s.nombre) w from public.fn_effective_org_stages(p_org) s
   ), chosen as (
    select * from stages s where v_words<>'' and (s.w=v_words
      or (not exists(select 1 from stages e where e.w=v_words) and strpos(' '||s.w||' ',' '||v_words||' ')>0))
   )
   select jsonb_agg(jsonb_build_object('etapa',ch.nombre,
     'total',(select count(*) from public.leads c where c.organization_id=p_org and c.deleted_at is null and (v_all or c.asesor_id=p.id) and c.stage=ch.nombre),
     'contactos',(select coalesce(jsonb_agg(x.j order by x.next_action_at nulls last,x.updated_at desc),'[]'::jsonb) from (
        select c.next_action_at,c.updated_at,jsonb_strip_nulls(jsonb_build_object('contacto',c.name,'telefono',nullif(c.phone,''),
          'proxima_accion',nullif(btrim(c.next_action),''),
          'cuando',case when c.next_action_at is not null then public.fn_fmt_cuando_legible(c.next_action_at,v_zone) end)) j
        from public.leads c where c.organization_id=p_org and c.deleted_at is null and (v_all or c.asesor_id=p.id) and c.stage=ch.nombre
        order by c.next_action_at nulls last,c.updated_at desc limit 12) x)) order by ch.orden)
   into v_item from chosen ch;
   if v_item is null then
    v_item:=jsonb_build_object('error','No hay una etapa con ese nombre','etapas_disponibles',to_jsonb(public.fn_org_stages_list(p_org)));
   end if;
  elsif v_name='recientes' then
   select jsonb_build_object('contactos',coalesce(jsonb_agg(x.j order by x.created_at desc),'[]'::jsonb)) into v_item from (
    select c.created_at,jsonb_strip_nulls(jsonb_build_object('contacto',c.name,'etapa',c.stage,'telefono',nullif(c.phone,''),
      'proxima_accion',nullif(btrim(c.next_action),''),'registrado',public.fn_fmt_cuando_legible(c.created_at,v_zone))) j
    from public.leads c where c.organization_id=p_org and c.deleted_at is null and (v_all or c.asesor_id=p.id)
    order by c.created_at desc limit 8) x;
  else
   v_item:=jsonb_build_object('error','Consulta desconocida');
  end if;
  v_out:=v_out||jsonb_build_array(jsonb_build_object('consulta',v_name,'buscado',v_q,'resultado',v_item));
 end loop;
 return v_out;
end $fn$;
revoke all on function public._copilot_assistant_lookup(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public._copilot_assistant_lookup(uuid,uuid,jsonb) to service_role;

-- The same lookups, only inside a turn this person is waiting on.
create or replace function public.fn_copilot_assistant_lookup(p_org uuid,p_actor uuid,p_id uuid,p_lookups jsonb) returns jsonb
language plpgsql stable security definer set search_path to 'public','pg_temp' as $fn$
begin
 if not public._copilot_assistant_enabled(p_org) or not exists(select 1 from public.copilot_deliveries d
   where d.id=p_id and d.profile_id=p_actor and d.organization_id=p_org and d.status='processing' and d.created_at>now()-interval '3 minutes') then
  raise exception 'Lookup outside this receipt' using errcode='42501';
 end if;
 return public._copilot_assistant_lookup(p_org,p_actor,p_lookups);
end $fn$;
revoke all on function public.fn_copilot_assistant_lookup(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.fn_copilot_assistant_lookup(uuid,uuid,uuid,jsonb) to service_role;

-- The app's shortcut created a personal reminder from any sentence with a verb and a day.
-- Where the assistant is on, the turn goes to it and nothing is created here.
create or replace function public.copilot_agenda_create_from_text(p_text text, p_category text default null) returns jsonb
language plpgsql security definer set search_path to 'public','pg_temp' as $fn$
declare
  v_profile public.profiles%rowtype;
  v_chat_id bigint;
  v_args jsonb;
begin
  if auth.uid() is null then
    return jsonb_build_object('ok', false, 'error', 'not_authenticated');
  end if;
  select * into v_profile from public.profiles where id = auth.uid() and coalesce(active, true) = true limit 1;
  if v_profile.id is null then
    return jsonb_build_object('ok', false, 'error', 'profile_not_found');
  end if;
  v_chat_id := v_profile.telegram_chat_id;
  if v_chat_id is null then
    return jsonb_build_object('ok', false, 'error', 'telegram_not_paired');
  end if;
  -- Older installed apps also defer narrative reminders to the shared classifier.
  if public.unaccent(lower(coalesce(p_text,''))) ~ '\y(recuerdame|recordame|avisame)\y' then return null; end if;
  if public._copilot_assistant_enabled(v_profile.organization_id) then return null; end if;
  if public._copilot_crm_enabled(v_profile.organization_id) and (public._copilot_crm_turn_intent(p_text) or public._copilot_registration_intent(p_text)) then return null; end if;
  v_args := jsonb_build_object('input_text', coalesce(p_text,''), 'category', coalesce(p_category, ''));
  return public.bot_agenda_personal_create(v_chat_id, v_args);
end;
$fn$;
revoke all on function public.copilot_agenda_create_from_text(text,text) from public,anon;
grant execute on function public.copilot_agenda_create_from_text(text,text) to authenticated;

-- Current apps deliver the turn themselves and receive the final reply with its buttons.
-- The bridge of copilot_handle_pending stays for the installed versions that cannot.
create or replace function public.copilot_pending_reply(p_text text) returns text
language plpgsql security definer set search_path to 'public','pg_temp' as $fn$
begin
 if exists(select 1 from public.profiles p join public.organizations o on o.id=p.organization_id
   where p.id=auth.uid() and p.active is true and o.meta_config#>>'{crm,authenticatedCopilotBridge}'='true') then
  return null;
 end if;
 return public.copilot_handle_pending(p_text);
end $fn$;
revoke all on function public.copilot_pending_reply(text) from public,anon;
grant execute on function public.copilot_pending_reply(text) to authenticated;
insert into public.front_rpc_registry(nombre,nota) values
 ('copilot_pending_reply','Respuestas pendientes de la conversación sin el puente de las apps instaladas; la identidad sale de auth.uid().')
on conflict(nombre) do update set nota=excluded.nota;

-- Installed apps wait for the bridge's answer. The delivery function now holds the request
-- about three seconds to return the real reply, so the bridge allows it 6.5 instead of 4.
do $migration$
declare v_source text;
begin
 if to_regprocedure('public.copilot_authenticated_bridge(text)') is null then return; end if;
 v_source:=pg_get_functiondef('public.copilot_authenticated_bridge(text)'::regprocedure);
 if strpos(v_source,'''http.timeout_msec'',''6500''')>0 then return; end if;
 if strpos(v_source,'''http.curlopt_timeout_msec'',''4000''')=0 or strpos(v_source,'''http.timeout_msec'',''4000''')=0 then
  raise exception 'Review changed Copilot bridge';
 end if;
 execute replace(replace(v_source,'''http.curlopt_timeout_msec'',''4000''','''http.curlopt_timeout_msec'',''6500'''),
  '''http.timeout_msec'',''4000''','''http.timeout_msec'',''6500''');
end $migration$;
