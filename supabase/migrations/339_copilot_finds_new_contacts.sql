-- 339 · El Copilot encuentra a quien acaba de registrar y reconoce a un cliente nuevo.
--
-- Caso real (9-dic-2026): «Acabo de hablar con este cliente, se llama …, tengo un
-- Zoom mañana a las 3… su número es …» (cliente de prueba, datos omitidos).
--   1. El turno fue al intérprete de CRM (buscó una ficha que no existía) en vez del alta:
--      ninguna compuerta reconocía «se llama» ni un teléfono que nadie tiene en el CRM.
--   2. La tarjeta mostraba «Conservaré todos los detalles…» en vez de las notas.
--   3. «No lo veo en Zoom Agendado» consultó la etapa, que listaba los 12 MÁS VIEJOS de 49;
--      el recién registrado no salía y el asistente contestó «No aparece».
-- Todo es idempotente: se puede correr otra vez en el editor SQL sin efecto.

-- 1 ── Un cliente nuevo se reconoce por cómo se presenta o por un teléfono que nadie tiene.
-- Solo abre la puerta del intérprete de altas; él decide si de verdad es un alta y,
-- si no lo es, el turno sigue al intérprete de CRM como antes.
create or replace function public._copilot_new_contact_signal(p_org uuid, p_text text) returns boolean
language sql stable set search_path to 'public','pg_temp' as $fn$
 with input as (select public._copilot_msg_norm(p_text) t),
 phones as (
  select right(regexp_replace(m[1],'\D','','g'),10) d
  from regexp_matches(coalesce(p_text,''),'(\+?\d[\d .()-]{8,}\d)','g') m
 )
 select coalesce((select t !~ '^[¿¡ ]*(que|cual|cuales|cuantos?|como|donde|quien|quienes|cuando) ' from input) and (
   (select t ~ '\y(se llama|su nombre es|clientes? nuev[oa]s?|nuev[oa]s? clientes?|prospect[oa] nuev[oa])\y' from input)
   or exists(select 1 from phones f where length(f.d)=10
     and not exists(select 1 from public.leads l where l.organization_id=p_org and l.deleted_at is null
       and right(regexp_replace(coalesce(nullif(l.phone_normalized,''),l.phone,''),'\D','','g'),10)=f.d))
 ),false);
$fn$;
revoke all on function public._copilot_new_contact_signal(uuid,text) from public,anon,authenticated;
grant execute on function public._copilot_new_contact_signal(uuid,text) to service_role;

do $migration$
declare v_source text;
 v_old text:='v_new:=public._copilot_registration_intent(p_text);';
 v_new text:='v_new:=public._copilot_registration_intent(p_text) or public._copilot_new_contact_signal(p_org,p_text);';
begin
 v_source:=pg_get_functiondef('public.fn_copilot_crm_turn_context(uuid,uuid,uuid,text)'::regprocedure);
 if strpos(v_source,v_new)>0 then return; end if;
 if strpos(v_source,v_old)=0 then raise exception 'Review changed fn_copilot_crm_turn_context'; end if;
 execute replace(v_source,v_old,v_new);
end $migration$;

-- 2 ── La tarjeta enseña lo que va a guardar: las notas, resumidas a una línea.
create or replace function public._copilot_card_note(p_text text) returns text
language sql immutable set search_path to 'public','pg_temp' as $fn$
 with clean as (select btrim(regexp_replace(translate(coalesce(p_text,''),'«»',''),'\s+',' ','g')) t)
 select case when t='' then '—' when length(t)<=220 then t
  else regexp_replace(left(t,220),'\s+\S*$','')||'…' end from clean;
$fn$;
revoke all on function public._copilot_card_note(text) from public,anon,authenticated;
grant execute on function public._copilot_card_note(text) to service_role;

do $migration$
declare v_source text;
 v_old text:=$o$'Notas: '||case when nullif(v_p->>'notas','') is not null then 'Conservaré todos los detalles en el expediente al confirmar.' else '—' end$o$;
 v_new text:=$o$'Notas: '||case when nullif(btrim(v_p->>'notas'),'') is not null then public._copilot_card_note(v_p->>'notas') else '—' end$o$;
begin
 v_source:=pg_get_functiondef('public.bot_stage_create_lead_pre_tarjeta(bigint,jsonb)'::regprocedure);
 if strpos(v_source,v_new)>0 then return; end if;
 if strpos(v_source,v_old)=0 then raise exception 'Review changed bot_stage_create_lead_pre_tarjeta'; end if;
 execute replace(v_source,v_old,v_new);
end $migration$;

-- 3 ── Quién está en una etapa: primero las próximas citas y lo más reciente.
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
     -- The list is a sample of the stage: upcoming dates first (soonest on top), then the
     -- latest movement. Oldest-first hid a client registered a minute ago behind stale ones,
     -- and the assistant answered «no aparece» (9-dic-2026). «mostrando» says how many came.
     'mostrando',(select count(*) from (select 1 from public.leads c where c.organization_id=p_org and c.deleted_at is null
        and (v_all or c.asesor_id=p.id) and c.stage=ch.nombre limit 12) n),
     'contactos',(select coalesce(jsonb_agg(x.j order by x.rk),'[]'::jsonb) from (
        select row_number() over(order by (c.next_action_at>=now()) desc nulls last,
            case when c.next_action_at>=now() then c.next_action_at end asc nulls last,
            greatest(c.updated_at,c.created_at) desc nulls last,c.id) rk,
          jsonb_strip_nulls(jsonb_build_object('contacto',c.name,'telefono',nullif(c.phone,''),
          'asesor',case when v_all then nullif(c.asesor_name,'') end,
          'proxima_accion',nullif(btrim(c.next_action),''),
          'cuando',case when c.next_action_at is not null then public.fn_fmt_cuando_legible(c.next_action_at,v_zone) end,
          'proxima_accion_vencida',case when c.next_action_at<now() then true end,
          'registrado',public.fn_fmt_cuando_legible(c.created_at,v_zone))) j
        from public.leads c where c.organization_id=p_org and c.deleted_at is null and (v_all or c.asesor_id=p.id) and c.stage=ch.nombre
        order by 1 limit 12) x)) order by ch.orden)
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
