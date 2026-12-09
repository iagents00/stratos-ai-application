-- Every date the Copilot writes is exact: «jueves 10 de diciembre a las 3 p.m.».
-- «Hoy» or «mañana» saved in a message or a reminder stops being true the next day.
-- Callers keep their own fallback text for a missing date ('sin fecha'), so null stays ''.
create or replace function public.fn_fmt_cuando_legible(p_ts timestamp with time zone, p_tz text)
returns text language sql stable set search_path = public
as $function$
  select case when p_ts is null then '' else public.fn_fecha_humana(p_ts, coalesce(p_tz, 'America/Cancun'), true) end;
$function$;
