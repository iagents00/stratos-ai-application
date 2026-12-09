-- 337: the Copilot shows the exact day and time of a next action.
-- «Mañana a las 3» stops being true the next day and was read as a different date.
-- Cards, client files and lists that use _bot_fmt_when now say «jueves 10 de diciembre a las 3 p.m.».
-- Reminders sent at the moment (fn_fmt_cuando_legible) keep their natural «en 1 hora».
create or replace function public._bot_fmt_when(p_ts timestamp with time zone)
 returns text
 language sql
 stable
 set search_path = public
as $function$
  select case when p_ts is null then '' else public.fn_fecha_humana(p_ts, 'America/Cancun', true) end;
$function$;
