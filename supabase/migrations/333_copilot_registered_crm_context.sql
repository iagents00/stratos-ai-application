-- Enable the structured CRM conversation only for the built-in tenant and
-- organizations that explicitly enabled the authenticated Copilot bridge.
create or replace function public.copilot_ingress_actor(p_chat_id bigint) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $fn$
declare p public.profiles%rowtype; v_org public.organizations%rowtype;
begin
 select * into p from public.profiles where id=auth.uid() and active is true;
 if not found or p.organization_id is null or p.telegram_chat_id is distinct from p_chat_id then
  raise exception 'La sesión no corresponde a este Copilot.' using errcode='42501';
 end if;
 select * into v_org from public.organizations where id=p.organization_id and coalesce(active,true);
 if not found then raise exception 'La organización no está activa.' using errcode='42501'; end if;
 return jsonb_build_object('authorized',true,'profile_id',p.id,'organization_id',p.organization_id,'chat_id',p.telegram_chat_id,
   'crm_context_enabled',p.organization_id='00000000-0000-0000-0000-000000000001'::uuid
     or coalesce(v_org.meta_config#>>'{crm,authenticatedCopilotBridge}','false')='true');
end $fn$;
revoke all on function public.copilot_ingress_actor(bigint) from public,anon;
grant execute on function public.copilot_ingress_actor(bigint) to authenticated;

-- Prefer an explicit business label/id over generic aliases such as "paciente".
create or replace function public.fn_org_business_match(p_org uuid,p_input text)
returns jsonb language plpgsql stable set search_path=public,pg_temp as $fn$
declare v_lines jsonb; v_line jsonb; v_matches jsonb:='[]'; v_exact jsonb:='[]';
 v_text text:= ' '||regexp_replace(public.unaccent(lower(coalesce(p_input,''))),'[^a-z0-9]+',' ','g')||' ';
begin
 select meta_config#>'{crm,businessLines}' into v_lines from public.organizations where id=p_org;
 if jsonb_typeof(v_lines) is distinct from 'array' then return null; end if;
 for v_line in select value from jsonb_array_elements(v_lines) loop
  if public.fn_org_stage(p_org,v_line->>'entryStage') is null then continue; end if;
  if exists(select 1 from jsonb_array_elements_text(jsonb_build_array(v_line->>'label',v_line->>'id')) a
     where length(btrim(a))>1 and strpos(v_text,' '||regexp_replace(public.unaccent(lower(btrim(a))),'[^a-z0-9]+',' ','g')||' ')>0) then
   v_exact:=v_exact||jsonb_build_array(v_line);
  elsif exists(select 1 from jsonb_array_elements_text(coalesce(v_line->'aliases','[]'::jsonb)) a
     where length(btrim(a))>1 and strpos(v_text,' '||regexp_replace(public.unaccent(lower(btrim(a))),'[^a-z0-9]+',' ','g')||' ')>0) then
   v_matches:=v_matches||jsonb_build_array(v_line);
  end if;
 end loop;
 if jsonb_array_length(v_exact)>0 then v_matches:=v_exact; end if;
 if jsonb_array_length(v_matches)>1 then return jsonb_build_object('ambiguous',true,'choices',v_matches); end if;
 return v_matches->0;
end $fn$;
revoke all on function public.fn_org_business_match(uuid,text) from public,anon,authenticated;
grant execute on function public.fn_org_business_match(uuid,text) to service_role;

create or replace function public.fn_copilot_crm_turn_context(p_org uuid,p_actor uuid,p_id uuid,p_text text) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $fn$
declare v_chat bigint; v_start timestamptz; v_history jsonb; v_pending jsonb; v_registration jsonb;
begin
 select p.telegram_chat_id,d.created_at into v_chat,v_start
 from public.copilot_deliveries d join public.profiles p on p.id=d.profile_id and p.organization_id=d.organization_id
 join public.organizations o on o.id=d.organization_id
 where d.id=p_id and d.profile_id=p_actor and d.organization_id=p_org and p.active and coalesce(o.active,true)
   and (p_org='00000000-0000-0000-0000-000000000001'::uuid or coalesce(o.meta_config#>>'{crm,authenticatedCopilotBridge}','false')='true')
   and d.status='processing' and d.created_at>now()-interval '3 minutes'
   and d.input_hash=md5(p_text||E'\n\ncrm');
 if v_chat is null then return null; end if;
 select d.response->'crm_pending' into v_pending from public.copilot_deliveries d
 where d.profile_id=p_actor and d.organization_id=p_org and d.created_at<v_start and d.finished_at>now()-interval '20 minutes'
 and d.status='completed' order by d.created_at desc,d.id desc limit 1;
 select jsonb_build_object('name',a.payload->>'name','payload',a.payload,'summary',a.summary)
 into v_registration from public.bot_pending_actions a
 where a.organization_id=p_org and a.telegram_chat_id=v_chat and a.asesor_id=p_actor
  and a.action_type='create_lead' and a.consumed_at is null and (a.expires_at is null or a.expires_at>now())
 order by a.created_at desc,a.id desc limit 1;
 if not public._copilot_crm_turn_intent(p_text)
   and not (public._copilot_crm_followup(p_text) and (coalesce(jsonb_array_length(v_pending),0)>0 or v_registration is not null)) then return null; end if;
 select coalesce(jsonb_agg(jsonb_build_object('role',a.role,'text',left(a.content,8000)) order by a.created_at,a.id),'[]')
 into v_history from (
  select h.id,h.role,h.content,h.created_at from public.tg_bot_activity h
  where h.organization_id=p_org and h.telegram_chat_id=v_chat and h.created_at<=v_start
   and h.created_at>v_start-interval '2 hours' and coalesce(h.meta->>'kind','') in ('','copilot_delivery')
   and h.content<>p_text and nullif(btrim(h.content),'') is not null
  order by h.created_at desc,h.id desc limit 14
 ) a;
 return jsonb_build_object('timezone',coalesce(public.fn_user_tz(p_org,v_chat),'America/Cancun'),
   'pipeline',to_jsonb(public.fn_org_stages_list(p_org)),'history',v_history,'pending',coalesce(v_pending,'[]'),
   'registration',v_registration);
end $fn$;
revoke all on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text) to service_role;

create or replace function public._copilot_crm_followup(p_text text) returns boolean
language sql stable set search_path=public,pg_temp as $fn$
 select (length(p_text)<=300 and public._copilot_msg_norm(p_text) ~
  '^(el|la|de|es|para|a|hoy|manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|mejor|perdon|terminacion|telefono)\y|^[0-9]{1,2}(:[0-5][0-9]|[ ]*(am|pm|a\.m\.|p\.m\.))|^[0-9]{4,7}[.! ]*$')
  or public._copilot_msg_norm(p_text) ~ '^(proxima accion|registrala|registralo|anotala|anotalo|agendala|agendalo)\y';
$fn$;
revoke all on function public._copilot_crm_followup(text) from public,anon,authenticated;
