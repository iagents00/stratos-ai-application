-- A registration card must never offer a confirmation that the database will reject.
-- 1) A phone that already has a card updates THAT card, and the advisor sees it before accepting.
-- 2) An appointment stage asks for its date before the card, not after "sí".
-- 3) Every rejection is explained. "Algo salió mal" hid messages that were already written.
-- 4) An open draft or a CRM order reaches the conversational planner in every enabled company.

create or replace function public._bot_fmt_phone(p_phone text) returns text
language sql immutable set search_path=public,pg_temp as $fn$
 select case
  when length(d)<7 then coalesce(p_phone,'')
  when length(d) between 11 and 13 then '+'||left(d,length(d)-10)||' '||substr(d,length(d)-9,3)||' '||substr(d,length(d)-6,3)||' '||right(d,4)
  else regexp_replace(d,'^([0-9]{3})([0-9]{3})([0-9]{4,})$','\1 \2 \3') end
 from (select regexp_replace(coalesce(p_phone,''),'[^0-9]','','g') d) x;
$fn$;

-- Null when the stage can be saved. Mirrors fn_managed_appointment_date_guard.
create or replace function public._copilot_appointment_question(p_org uuid,p_stage text,p_name text,p_at timestamptz) returns text
language plpgsql stable security definer set search_path=public,pg_temp as $fn$
declare v_options text[]; v_line jsonb; v_pos int;
begin
 if p_at>now() or not public.fn_is_org_appointment_stage(p_org,p_stage)
  or not exists(select 1 from public.organizations where id=p_org and meta_config#>>'{crm,copilotReminders}'='true') then return null; end if;
 v_line:=public.fn_crm_business_for_stage(p_org,p_stage);
 select orden into v_pos from public.fn_effective_org_stages(p_org) where nombre=p_stage limit 1;
 select array_agg('«'||nombre||'»' order by orden) into v_options from public.fn_effective_org_stages(p_org)
  where orden in (v_pos-1,v_pos+1) and not public.fn_is_org_appointment_stage(p_org,nombre)
   and (v_line is null or v_line->'stages' ? nombre);
 return 'Para dejar a '||coalesce(nullif(p_name,''),'este contacto')||' en «'||p_stage||'» necesito el día y la hora de la próxima cita. ¿Cuándo es?'
  ||case when cardinality(v_options)>0 then E'\n\nSi ya se reunieron y no hay otra cita, dime en qué etapa va: '||array_to_string(v_options,' o ')||'.' else '' end;
end $fn$;
revoke all on function public._copilot_appointment_question(uuid,text,text,timestamptz) from public,anon,authenticated;

create or replace function public._copilot_crm_enabled(p_org uuid) returns boolean
language sql stable security definer set search_path=public,pg_temp as $fn$
 select p_org='00000000-0000-0000-0000-000000000001'::uuid or exists(select 1 from public.organizations
  where id=p_org and meta_config#>>'{crm,authenticatedCopilotBridge}'='true');
$fn$;
revoke all on function public._copilot_crm_enabled(uuid) from public,anon,authenticated;

-- A broad door: the planner decides, and nothing is saved without a confirmed card.
create or replace function public._copilot_registration_intent(p_text text) returns boolean
language sql stable set search_path=public,pg_temp as $fn$
 with input as (select ltrim(public._copilot_msg_norm(p_text),'¿¡ ') t)
 select coalesce(t !~ '^(que|cual|cuales|cuantos?|como|donde|quien|quienes) ' and (
  t ~ '\y(da|dar|dame|dale|dala|dalo|darla|darlo|darle|demos) ([[:alnum:]]+ ){0,3}de alta\y'
  or t ~ '\y(registra|registrar|registrame|registremos|agrega|agregar|agregame|crea|crear|creame|anade|anadir) (a|al|un|una|el|la|este|esta|otro|otra|nuevo|nueva|cliente|prospecto|prospecta|lead|contacto|paciente)\y'
  or t ~ '\y(registrala|registralo)\y'),false) from input;
$fn$;
revoke all on function public._copilot_registration_intent(text) from public,anon,authenticated;

create or replace function public.fn_copilot_crm_turn_context(p_org uuid,p_actor uuid,p_id uuid,p_text text) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $fn$
declare v_chat bigint; v_start timestamptz; v_history jsonb; v_pending jsonb; v_registration jsonb; v_crm boolean; v_new boolean;
begin
 select p.telegram_chat_id,d.created_at into v_chat,v_start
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
 v_crm:=public._copilot_crm_turn_intent(p_text)
  or (public._copilot_crm_followup(p_text) and coalesce(jsonb_array_length(v_pending),0)>0);
 if not v_crm and not v_new and v_registration is null then return null; end if;
 select coalesce(jsonb_agg(jsonb_build_object('role',a.role,'text',left(a.content,8000)) order by a.created_at,a.id),'[]')
 into v_history from (
  select h.id,h.role,h.content,h.created_at from public.tg_bot_activity h
  where h.organization_id=p_org and h.telegram_chat_id=v_chat and h.created_at<=v_start
   and h.created_at>v_start-interval '2 hours' and coalesce(h.meta->>'kind','') in ('','copilot_delivery')
   and h.content<>p_text and nullif(btrim(h.content),'') is not null
   and h.content<>'Estoy atendiendo tu solicitud. Te confirmaré aquí el resultado.'
  order by h.created_at desc,h.id desc limit 20
 ) a;
 return jsonb_build_object('timezone',coalesce(public.fn_user_tz(p_org,v_chat),'America/Cancun'),
   'pipeline',to_jsonb(public.fn_org_stages_list(p_org)),'history',v_history,'pending',coalesce(v_pending,'[]'),
   'registration',v_registration,'registration_intent',v_new,'crm_intent',v_crm,
   'appointment_stages',(select coalesce(jsonb_agg(nombre order by orden),'[]') from public.fn_effective_org_stages(p_org) where public.fn_is_org_appointment_stage(p_org,nombre)),
   'business_lines',(select coalesce(jsonb_agg(jsonb_build_object('label',x->>'label','stages',x->'stages')),'[]')
     from public.organizations o,jsonb_array_elements(case when jsonb_typeof(o.meta_config#>'{crm,businessLines}')='array' then o.meta_config#>'{crm,businessLines}' else '[]'::jsonb end) x where o.id=p_org));
end $fn$;
revoke all on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) to service_role;

-- Patch the installed versions in place. A changed anchor stops the whole migration.
create function pg_temp.patch(p_fn regprocedure,p_marker text,p_edits text[]) returns void language plpgsql as $fn$
declare s text:=replace(pg_get_functiondef(p_fn),chr(13),''); i int;
begin
 if position(p_marker in s)>0 then return; end if;
 for i in 1..array_length(p_edits,1) loop
  if (length(s)-length(replace(s,p_edits[i][1],'')))<>length(p_edits[i][1]) then
   raise exception 'Review % before applying 334: anchor % is not unique',p_fn,left(p_edits[i][1],90); end if;
  s:=replace(s,p_edits[i][1],p_edits[i][2]);
 end loop;
 if position(p_marker in s)=0 then raise exception 'Marker missing in %',p_fn; end if;
 execute s;
end $fn$;

do $migration$ begin
perform pg_temp.patch('public._copilot_crm_turn_intent(text)','proxima accion',array[
 [$a$or t ~ '\y(terminacion [0-9]{4,7}$a$,
  $b$or (t ~ '\yproxima accion\y' and t ~ '\y(agrega\w*|pon\w*|registra\w*|programa\w*|agenda\w*|cambia\w*|anota\w*|actualiza\w*|es|sera|seria)\y')
   or t ~ '\y(terminacion [0-9]{4,7}$b$]]);

perform pg_temp.patch('public._bot_err_envelope(jsonb)','COPILOT_334',array[
 [$a$      v_text := 'Algo salió mal. Intenta en un minuto.';$a$,
  $b$      -- COPILOT_334: the writer already knows why it declined.
      v_text := coalesce(nullif(btrim(p_inner->>'message'),''), case v_code
        when 'invalid_stage' then 'Esa etapa no existe en tu embudo. Dime cuál de estas usar: '||coalesce((select string_agg(x,' · ') from jsonb_array_elements_text(case when jsonb_typeof(p_inner->'stages')='array' then p_inner->'stages' else '[]'::jsonb end) x),'')||'.'
        when 'appointment_time_required' then 'Esa etapa necesita el día y la hora de la cita. ¿Cuándo es?'
        when 'business_required' then 'Dime a qué negocio pertenece este contacto.'
        when 'name_required' then '¿Cómo se llama el cliente?'
        when 'new_asesor_not_found' then 'No encontré a ese asesor en tu equipo. Dime su nombre como aparece en Stratos.'
        when 'reassign_forbidden' then 'Tu cuenta no puede asignar clientes a otra persona. Puedo registrarlo a tu nombre.'
        when 'source_contact_not_found' then 'No encontré la ficha original en tu cartera. No cambié ningún cliente.'
        else 'No se guardó el cambio. Tus datos siguen aquí; dime qué quieres corregir o responde «sí» para intentarlo de nuevo.' end);$b$]]);

perform pg_temp.patch('public.bot_stage_create_lead_pre_tarjeta(bigint,jsonb)','COPILOT_334',array[
 [$a$  v_falta text[] := ARRAY[]::text[];$a$,
  $b$  -- COPILOT_334: structured turns come from the planner; free text is not guessed again.
  v_structured boolean := coalesce(v_args->>'_structured','false')='true';
  v_existing public.leads%rowtype; v_found int:=0; v_question text; v_explicit boolean;
  v_falta text[] := ARRAY[]::text[];$b$],
 [$a$  if v_phone is null and v_text <> '' then$a$,$b$  if v_phone is null and v_text <> '' and not v_structured then$b$],
 [$a$  if v_can_reassign and v_asesor_req is null
$a$,$b$  if v_can_reassign and v_asesor_req is null and not v_structured
$b$],
 [$a$  if v_next is null and v_text<>'' then$a$,$b$  if v_next is null and v_text<>'' and not v_structured then$b$],
 [$a$  if v_next is null and v_text <> '' then$a$,$b$  if v_next is null and v_text <> '' and not v_structured then$b$],
 [$a$    if (v_phone is not null and nullif(v_epayload->>'phone','') is not null and v_phone <> (v_epayload->>'phone'))$a$,
  $b$    if coalesce(v_args->>'_new_draft','false')='true'
       or (v_phone is not null and nullif(v_epayload->>'phone','') is not null and v_phone <> (v_epayload->>'phone') and coalesce(v_args->>'_merge_pending','false')<>'true')$b$],
 [$a$  v_at := public.parse_relative_or_abs_es(v_when, v_tz);$a$,
  $b$  v_at := case when v_structured then public._copilot_crm_action_time(v_args,v_tz) else public.parse_relative_or_abs_es(v_when, v_tz) end;
  if v_structured and v_at<=now() then v_at:=null; end if;
  if v_args->>'_no_budget'='true' then v_p:=(v_p-'budget_text'-'budget_numeric'-'budget_currency')||'{"_no_budget":true}'::jsonb;
  elsif v_budget_num is not null or v_budget_text is not null then v_p:=v_p-'_no_budget'; end if;
  v_explicit := v_stage is not null or coalesce(v_epayload->>'_stage_explicit','false')='true';
  v_p := (v_p-'_question'-'_update_lead_id'-'_update_lead_name')||jsonb_build_object('_stage_explicit',v_explicit);$b$],
 [$a$  v_business_text:=coalesce(nullif(v_args->>'business',''),nullif(v_args->>'negocio',''),v_text);$a$,
  $b$  v_business_text:=coalesce(nullif(v_args->>'business',''),nullif(v_args->>'negocio',''),case when v_structured then '' else v_text end);
  -- A stage that belongs to one business already says which business it is.
  if v_structured and v_business_text='' and v_stage is not null then
   v_business_text:=coalesce(public.fn_crm_business_for_stage(v_org,public.fn_org_stage(v_org,v_stage))->>'label','');
  end if;$b$],
 [$a$  if v_business_pending then v_state:='ask_business';$a$,
  $b$  -- The same phone means the same card. Show its current name before changing it.
  if not v_business_pending and v_fname is not null and nullif(v_p->>'source_lead_id','') is null and length(public._bot_phone10(v_p->>'phone'))=10 then
   select count(*) into v_found from public.leads c where c.organization_id=v_org and c.deleted_at is null
     and public._bot_phone10(c.phone)=public._bot_phone10(v_p->>'phone');
   if v_found=1 then
    select * into v_existing from public.leads c where c.organization_id=v_org and c.deleted_at is null
      and public._bot_phone10(c.phone)=public._bot_phone10(v_p->>'phone') and (v_can_reassign or c.asesor_id=v_profile);
    if found and (public.fn_crm_business_for_stage(v_org,v_existing.stage) is null
      or public.fn_crm_business_for_stage(v_org,v_existing.stage)->>'id' is not distinct from public.fn_crm_business_for_stage(v_org,v_fstage)->>'id') then
     -- A default entry stage never moves an existing contact backwards.
     if not v_explicit or v_fstage=coalesce(v_business->>'entryStage',public.fn_org_stage(v_org,'primera etapa')) then v_fstage:=v_existing.stage; end if;
     v_p:=v_p||jsonb_build_object('stage',v_fstage,'_update_lead_id',v_existing.id,'_update_lead_name',v_existing.name);
    end if;
   end if;
  end if;
  if v_fname is not null and not v_business_pending and (v_p->>'_update_lead_id' is null or v_existing.stage is distinct from v_fstage) then
   v_question:=public._copilot_appointment_question(v_org,v_fstage,v_fname,nullif(v_p->>'next_action_at','')::timestamptz);
  end if;
  if v_question is not null then v_p:=v_p||jsonb_build_object('_question',v_question); end if;
  if v_business_pending then v_state:='ask_business';$b$],
 [$a$  else v_state := 'ready'; end if;$a$,$b$  elsif v_question is not null then v_state := 'ask_appointment';
  else v_state := 'ready'; end if;$b$],
 [$a$  elsif v_state='ask_phone' then$a$,
  $b$  elsif v_state='ask_appointment' then
    return jsonb_build_object('ok',true,'needs_input','date','reply',jsonb_build_object('text',v_question,'parse_mode',null,'inline_keyboard','[]'::jsonb));
  elsif v_state='ask_name' and v_fphone is null then
    return jsonb_build_object('ok',true,'needs_input','name','reply',jsonb_build_object('text','¿Cómo se llama el cliente y cuál es su teléfono?','parse_mode',null,'inline_keyboard','[]'::jsonb));
  elsif v_state='ask_phone' then$b$],
 [$a$  if nullif(v_p->>'source_lead_id','') is not null then
    v_lines:=array_append$a$,
  $b$  if nullif(v_p->>'_update_lead_id','') is not null then
    v_lines:=array_append(v_lines,'Ficha existente: ese teléfono ya está en tu CRM como '||v_existing.name||'. Actualizaré esa ficha, sin duplicarla.');
  end if;
  if nullif(v_p->>'source_lead_id','') is not null then
    v_lines:=array_append$b$],
 [$a$  if v_money = '—' then$a$,$b$  if v_money = '—' and coalesce(v_p->>'_no_budget','false')<>'true' then$b$]]);

perform pg_temp.patch('public.bot_crm_register_contact(bigint,jsonb)','COPILOT_334',array[
 [$a$ else
  result:=public.bot_upsert_lead($a$,
  $b$ elsif nullif(p_args->>'_update_lead_id','') is not null then
  -- COPILOT_334: the accepted card named this exact contact.
  select * into target from public.leads where organization_id=p.organization_id and id=public.fn_uuid_o_nulo(p_args->>'_update_lead_id') and deleted_at is null
   and (p.role in ('admin','super_admin','ceo','director') or asesor_id=p.id) for update;
  if not found or target.name is distinct from p_args->>'_update_lead_name' or public._bot_phone10(target.phone)<>public._bot_phone10(p_args->>'phone') then
   return jsonb_build_object('error','existing_contact_changed','message','La ficha de ese teléfono cambió mientras la revisábamos. No guardé nada. Pídeme el registro otra vez y te muestro los datos actuales.');
  end if;
  update public.leads set name=p_args->>'name',stage=p_args->>'stage',email=coalesce(nullif(p_args->>'email',''),email),
   budget=coalesce(nullif(p_args->>'budget_text',''),budget),presupuesto=coalesce(nullif(p_args->>'budget_numeric','')::bigint,presupuesto),
   project=coalesce(nullif(p_args->>'project',''),project),campaign=coalesce(public.fn_resolve_campaign(p.organization_id,nullif(p_args->>'campaign','')),campaign),
   next_action=coalesce(nullif(p_args->>'next_action',''),next_action),
   -- A new action without a date must not inherit the previous action's date, except for the appointment itself.
   next_action_at=case when nullif(p_args->>'next_action_at','') is not null then (p_args->>'next_action_at')::timestamptz
    when nullif(p_args->>'next_action','') is not null and not public.fn_is_org_appointment_stage(p.organization_id,p_args->>'stage') then null else next_action_at end,
   last_activity='Copilot · ficha actualizada',updated_at=now()
  where organization_id=p.organization_id and id=target.id;
  result:=jsonb_build_object('success',true,'created',false,'updated',true,'lead_id',target.id);
 else
  result:=public.bot_upsert_lead($b$]]);

perform pg_temp.patch('public._bot_execute_pending(bigint,text)','COPILOT_334',array[
 [$a$  if v_row.action_type='create_lead' and coalesce((v_row.payload->>'_ready')::boolean,false) is not true then$a$,
  $b$  -- COPILOT_334: answer with the missing datum. Drafts opened before this rule are checked here too.
  if v_row.action_type='create_lead' and nullif(v_row.payload->>'source_lead_id','') is null then
    v_notas:=case when v_row.payload ? '_update_lead_id' and exists(select 1 from public.leads where organization_id=v_row.organization_id
       and id=public.fn_uuid_o_nulo(v_row.payload->>'_update_lead_id') and stage=v_row.payload->>'stage') then null
     else public._copilot_appointment_question(v_row.organization_id,v_row.payload->>'stage',v_row.payload->>'name',nullif(v_row.payload->>'next_action_at','')::timestamptz) end;
    if v_notas is not null then
      return jsonb_build_object('ok',false,'needs_input','date','reply',jsonb_build_object('text','Todavía no lo registré. '||v_notas,'inline_keyboard','[]'::jsonb));
    end if;
  end if;
  if v_row.action_type='create_lead' and coalesce((v_row.payload->>'_ready')::boolean,false) is not true then$b$],
 [$a$      v_inner := public.bot_crm_register_contact(p_telegram_chat_id,v_row.payload||jsonb_build_object('phone',v_phone));$a$,
  $b$      begin
        v_inner := public.bot_crm_register_contact(p_telegram_chat_id,v_row.payload||jsonb_build_object('phone',v_phone));
      exception when invalid_parameter_value then
        -- Business rules raise 22023 with a sentence for the person. The draft stays open.
        return jsonb_build_object('ok',false,'needs_input','correction','reply',jsonb_build_object('text','Todavía no lo registré. '||sqlerrm,'inline_keyboard','[]'::jsonb));
      end;$b$],
 [$a$v_inner->>'created'='false' then 'La ficha ya existe$a$,$b$v_inner->>'created'='false' and coalesce(v_inner->>'updated','false')<>'true' then 'La ficha ya existe$b$]]);

-- An order about a client is never a loose reminder, in any enabled company.
perform pg_temp.patch('public.copilot_agenda_create_from_text(text,text)','_copilot_crm_enabled',array[
 [$a$  if v_profile.organization_id='00000000-0000-0000-0000-000000000001' and public._copilot_crm_turn_intent(p_text) then return null; end if;$a$,
  $b$  if public._copilot_crm_enabled(v_profile.organization_id) and (public._copilot_crm_turn_intent(p_text) or public._copilot_registration_intent(p_text)) then return null; end if;$b$]]);
end $migration$;
