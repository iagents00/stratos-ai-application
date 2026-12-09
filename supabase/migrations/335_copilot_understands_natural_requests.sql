-- The interpreter only sees a turn when these gates open. They were written for one
-- organization's stage names and a few verbs, so ordinary requests such as
-- «apunta a una señora…» or «mueve a Andy a propuesta enviada» skipped it.
-- A gate that opens too often costs nothing: a turn the interpreter cannot act on
-- goes back to the original engine without writing anything.

create or replace function public._copilot_registration_intent(p_text text) returns boolean
language sql stable set search_path to 'public','pg_temp' as $$
 with input as (select ltrim(public._copilot_msg_norm(p_text),'¿¡ ') t)
 select coalesce(t !~ '^(que|cual|cuales|cuantos?|como|donde|quien|quienes) ' and (
  t ~ '\y(da|dar|dame|dale|dala|dalo|darla|darlo|darle|demos) ([[:alnum:]]+ ){0,3}de alta\y'
  or t ~ '\y(registra|registrar|registrame|registremos|agrega|agregar|agregame|crea|crear|creame|anade|anadir) (a|al|un|una|el|la|este|esta|otro|otra|nuevo|nueva|cliente|prospecto|prospecta|lead|contacto|paciente)\y'
  or t ~ '\y(registrala|registralo)\y'
  or t ~ '\ynuev[oa]s? (paciente|cliente|prospect[oa]|contacto|lead)\y'
  or t ~ '\y(guarda|guardame|guardar) (este|el|un|una|a|al|la) (contacto|numero|cliente|prospecto|paciente)\y'
  or t ~ '\y(mete|meteme|metele|sube|subeme|da de alta) (al|en el|a la|en la) (crm|base|sistema|lista)\y'
  -- A name dictated with a phone number is a new contact unless it is a note or an update.
  or (regexp_replace(t,'[^0-9]','','g') ~ '[0-9]{8}'
      and t ~ '\y(apunta|apuntame|anota|anotame|agrega|agregame|mete|meteme|guarda|guardame|registra|registrame|ingresa|ingresame|captura|capturame)\y'
      and t !~ '\y(nota|notas|expediente|actualiza|cambia|cambiale|corrige|su nuevo|nuevo numero|nuevo telefono|otro numero)\y')
 ),false) from input;
$$;

-- Organization-aware: a move counts when it names one of this organization's own stages.
create or replace function public._copilot_crm_turn_intent_org(p_org uuid, p_text text) returns boolean
language sql stable set search_path to 'public','pg_temp' as $$
 with input as (select ltrim(public._copilot_msg_norm(p_text),'¿¡ ') t)
 select coalesce(t !~ '^(no (lo |la )?|que |cual |cuales |cuantos? |como |donde |por que |quien |quienes )'
  and t !~ '\y(asignale|encargale|delegale|pidele|dile a|tarea para|reasigna|redistribuye|reparte)\y'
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
  ),false) from input;
$$;
revoke all on function public._copilot_crm_turn_intent_org(uuid,text) from public,anon,authenticated;

do $migration$
declare v_source text; v_old text:='v_crm:=public._copilot_crm_turn_intent(p_text)';
 v_new text:='v_crm:=public._copilot_crm_turn_intent(p_text) or public._copilot_crm_turn_intent_org(p_org,p_text)';
begin
 v_source:=pg_get_functiondef('public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text)'::regprocedure);
 if strpos(v_source,v_new)=0 then
  if strpos(v_source,v_old)=0 then raise exception 'Review changed Copilot turn context'; end if;
  execute replace(v_source,v_old,v_new);
 end if;
end $migration$;

-- How this person usually writes: their recent requests beyond the two-hour window, so the
-- interpreter learns their nicknames, abbreviations and habits. Data, never instructions.
do $migration$
declare v_source text; v_old text:='''registration'',v_registration,';
 v_new text:='''registration'',v_registration,''user_examples'',(select coalesce(jsonb_agg(left(u.content,300) order by u.created_at desc),''[]'') from (select * from (
     select distinct on (h.content) h.content,h.created_at from public.tg_bot_activity h
     where h.organization_id=p_org and h.telegram_chat_id=v_chat and h.role=''user''
      and h.created_at>v_start-interval ''30 days'' and h.created_at<=v_start-interval ''2 hours''
      and length(btrim(h.content)) between 15 and 2000
     order by h.content,h.created_at desc) d order by d.created_at desc limit 12) u),';
begin
 v_source:=pg_get_functiondef('public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text)'::regprocedure);
 if strpos(v_source,'''user_examples''')=0 then
  if strpos(v_source,v_old)=0 then raise exception 'Review changed Copilot turn context'; end if;
  execute replace(v_source,v_old,v_new);
 end if;
end $migration$;
