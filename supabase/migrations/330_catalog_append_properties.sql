-- Add a company-scoped import that retains existing inventory and property IDs.
create or replace function public.fn_append_catalog_properties(
  p_org uuid, p_rows jsonb, p_import jsonb
) returns jsonb
language plpgsql security definer set search_path=public,pg_temp
as $fn$
declare
  v_origin text := 'admin-append:' || gen_random_uuid()::text;
  v_added integer;
  v_updated integer;
  v_total integer;
  v_with_drive integer;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Solo el servidor puede importar propiedades.' using errcode='42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_typeof(p_import) is distinct from 'object' then
    raise exception 'El catálogo debe contener una lista de propiedades.' using errcode='22023';
  end if;
  if jsonb_array_length(p_rows) not between 1 and 2500 then
    raise exception 'El lote debe contener entre 1 y 2500 propiedades.' using errcode='22023';
  end if;
  perform 1 from public.organizations where id=p_org and active for update;
  if not found then raise exception 'Empresa no disponible.' using errcode='22023'; end if;

  -- Match names, locations and types so similarly named units stay separate.
  -- Multiple matching properties are skipped instead of updating ambiguously.
  with incoming as materialized (
    select distinct on (identity) item, identity
    from (
      select entry.item, entry.ord, array[
        lower(regexp_replace(btrim(entry.item->>'desarrollo'),'[[:space:]]+',' ','g')),
        lower(regexp_replace(btrim(coalesce(entry.item->>'ubicacion','')),'[[:space:]]+',' ','g')),
        lower(regexp_replace(btrim(coalesce(entry.item->>'tipologia','')),'[[:space:]]+',' ','g'))
      ] as identity
      from jsonb_array_elements(p_rows) with ordinality entry(item,ord)
      where nullif(btrim(entry.item->>'desarrollo'),'') is not null
    ) normalized
    order by identity, ord
  ), existing as materialized (
    select
      array[
        lower(regexp_replace(btrim(c.desarrollo),'[[:space:]]+',' ','g')),
        lower(regexp_replace(btrim(coalesce(c.ubicacion,'')),'[[:space:]]+',' ','g')),
        lower(regexp_replace(btrim(coalesce(c.tipologia,'')),'[[:space:]]+',' ','g'))
      ] as identity, c.id, c.origen
    from public.catalogo_proyectos c where c.organization_id=p_org and c.visible
  ), matched as materialized (
    select i.item, coalesce(matches.total,0) total, matches.id, matches.origin
    from incoming i
    left join lateral (
      select count(*) total, (array_agg(e.id))[1] id, min(e.origen) origin
      from existing e where e.identity=i.identity
    ) matches on true
  ), updated as (
    update public.catalogo_proyectos c set
      zona=coalesce(nullif(m.item->>'zona',''),c.zona),
      masterbroker=coalesce(nullif(m.item->>'masterbroker',''),c.masterbroker),
      ticket=coalesce(nullif(m.item->>'ticket',''),c.ticket),
      clasificacion=coalesce(nullif(m.item->>'clasificacion',''),c.clasificacion),
      entrega=coalesce(nullif(m.item->>'entrega',''),c.entrega),
      financiamiento=coalesce(nullif(m.item->>'financiamiento',''),c.financiamiento),
      entrega_como=coalesce(nullif(m.item->>'entrega_como',''),c.entrega_como),
      highlights=coalesce(nullif(m.item->>'highlights',''),c.highlights),
      mantenimiento=coalesce(nullif(m.item->>'mantenimiento',''),c.mantenimiento),
      contacto=coalesce(nullif(m.item->>'contacto',''),c.contacto),
      asesor=coalesce(nullif(m.item->>'asesor',''),c.asesor),
      drive=coalesce(nullif(m.item->>'drive',''),c.drive),
      maps=coalesce(nullif(m.item->>'maps',''),c.maps)
    from matched m
    where c.organization_id=p_org and c.id=m.id and m.total=1 and m.origin is distinct from 'app'
    returning c.id
  ), inserted as (
    insert into public.catalogo_proyectos(
      organization_id,seccion,seccion_nombre,desarrollo,ubicacion,zona,masterbroker,ticket,
      clasificacion,tipologia,entrega,financiamiento,entrega_como,highlights,mantenimiento,
      contacto,asesor,drive,maps,visible,origen
    )
    select p_org,m.item->>'seccion',m.item->>'seccion_nombre',btrim(m.item->>'desarrollo'),
      m.item->>'ubicacion',m.item->>'zona',m.item->>'masterbroker',m.item->>'ticket',
      m.item->>'clasificacion',m.item->>'tipologia',m.item->>'entrega',m.item->>'financiamiento',
      m.item->>'entrega_como',m.item->>'highlights',m.item->>'mantenimiento',
      m.item->>'contacto',m.item->>'asesor',m.item->>'drive',m.item->>'maps',true,v_origin
    from matched m where m.total=0
    returning id
  )
  select (select count(*) from inserted), (select count(*) from updated) into v_added,v_updated;

  select count(*),count(*) filter(where nullif(c.drive,'') is not null)
    into v_total,v_with_drive
    from public.catalogo_proyectos c where c.organization_id=p_org and c.visible;
  update public.organizations
  set meta_config=jsonb_set(coalesce(meta_config,'{}'::jsonb),'{catalog}',p_import ||
    jsonb_build_object('origin',v_origin,'total',v_total,'withDrive',v_with_drive,'mode','append'))
  where id=p_org;
  return jsonb_build_object('total',v_total,'with_drive',v_with_drive,
    'added',v_added,'updated',v_updated,'skipped',jsonb_array_length(p_rows)-v_added-v_updated);
end
$fn$;

revoke all on function public.fn_append_catalog_properties(uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.fn_append_catalog_properties(uuid,jsonb,jsonb) to service_role;
