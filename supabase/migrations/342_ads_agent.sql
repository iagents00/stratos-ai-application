-- 342 · The Copilot can turn an existing Meta campaign on or off, only after an explicit yes.
-- It ships off: a company has no row in ads_agent_config, so nobody's Copilot changes until an operator adds one.
--   enabled      the agent answers in that company
--   live=false   rehearsal: Meta validates the change and nothing is switched on or spent
--   approver_ids the only people who can see campaigns or confirm
--   max_daily_minor  the most one campaign may spend per day, in the currency's smallest unit

create table if not exists public.ads_agent_config(
 organization_id uuid primary key references public.organizations(id) on delete cascade,
 enabled boolean not null default false,
 live boolean not null default false,
 ad_account_id text not null check(ad_account_id ~ '^[0-9]{5,25}$'),
 currency text not null check(currency ~ '^[A-Z]{3}$'),
 max_daily_minor bigint not null check(max_daily_minor>0),
 approver_ids uuid[] not null default '{}',
 updated_at timestamptz not null default now()
);

-- One row per card shown. It is also the record of who confirmed what, and of what Meta answered.
create table if not exists public.ads_agent_proposals(
 id uuid primary key default gen_random_uuid(),
 organization_id uuid not null references public.organizations(id) on delete cascade,
 actor_id uuid not null,
 ad_account_id text not null,
 campaign_id text not null check(campaign_id ~ '^[0-9]{5,30}$'),
 campaign_name text not null,
 action text not null check(action in ('activar','pausar')),
 daily_minor bigint,
 fingerprint text not null check(length(fingerprint)=64),
 card text not null,
 live boolean not null,
 status text not null default 'pendiente' check(status in ('pendiente','ejecutando','hecha','ensayada','rechazada','sin_confirmar','cancelada','reemplazada')),
 detail text,
 created_at timestamptz not null default now(),
 expires_at timestamptz not null default now()+interval '15 minutes',
 confirmed_at timestamptz,
 finished_at timestamptz
);
create index if not exists ads_agent_proposals_open on public.ads_agent_proposals(organization_id,actor_id,created_at desc) where status='pendiente';

alter table public.ads_agent_config enable row level security;
alter table public.ads_agent_proposals enable row level security;
-- No policies on purpose: only the Edge Function, through the functions below, reaches these tables.
revoke all on public.ads_agent_config,public.ads_agent_proposals from public,anon,authenticated;

-- The company's settings, only for an active approver who is speaking to the Copilot right now.
create or replace function public._ads_agent_access(p_org uuid,p_actor uuid,p_receipt uuid) returns public.ads_agent_config
language sql stable security definer set search_path=public,pg_temp as $fn$
 select c.* from public.ads_agent_config c
  join public.organizations o on o.id=c.organization_id and coalesce(o.active,true)
  join public.profiles p on p.id=p_actor and p.organization_id=c.organization_id and p.active is true
   and p.role in ('super_admin','admin','ceo','director')
  join public.copilot_deliveries d on d.id=p_receipt and d.organization_id=c.organization_id and d.profile_id=p.id
   and d.status='processing' and d.created_at>now()-interval '3 minutes'
 where c.organization_id=p_org and c.enabled and p_actor=any(c.approver_ids);
$fn$;

-- «sí» only counts while the campaign card is the last thing the Copilot said.
create or replace function public.fn_ads_agent_context(p_org uuid,p_actor uuid,p_receipt uuid) returns jsonb
language plpgsql stable security definer set search_path=public,pg_temp as $fn$
declare c public.ads_agent_config%rowtype; v_chat bigint; v_last text; v_open jsonb;
begin
 select * into c from public._ads_agent_access(p_org,p_actor,p_receipt);
 if c.organization_id is null then return null; end if;
 select telegram_chat_id into v_chat from public.profiles where id=p_actor;
 select h.content into v_last from public.tg_bot_activity h
  where h.organization_id=p_org and h.telegram_chat_id=v_chat and h.role<>'user' and h.created_at>now()-interval '15 minutes'
  order by h.created_at desc,h.id desc limit 1;
 select jsonb_build_object('id',a.id) into v_open from public.ads_agent_proposals a
  where a.organization_id=p_org and a.actor_id=p_actor and a.status='pendiente' and a.expires_at>now() and a.card=v_last
  order by a.created_at desc limit 1;
 return jsonb_build_object('account',c.ad_account_id,'currency',c.currency,'max_daily_minor',c.max_daily_minor,'live',c.live,'open',v_open);
end $fn$;

create or replace function public.fn_ads_agent_propose(p_org uuid,p_actor uuid,p_receipt uuid,p_proposal jsonb) returns uuid
language plpgsql security definer set search_path=public,pg_temp as $fn$
declare c public.ads_agent_config%rowtype; v_id uuid; v_daily bigint:=(p_proposal->>'daily_minor')::bigint;
begin
 select * into c from public._ads_agent_access(p_org,p_actor,p_receipt);
 if c.organization_id is null then raise exception 'Not an approver' using errcode='42501'; end if;
 if p_proposal->>'action'='activar' and (v_daily is null or v_daily<=0 or v_daily>c.max_daily_minor) then
  raise exception 'Over the daily limit' using errcode='22023';
 end if;
 -- One open card per person: an older button can never act after a newer one was shown.
 update public.ads_agent_proposals set status='reemplazada',finished_at=now()
  where organization_id=p_org and actor_id=p_actor and status='pendiente';
 insert into public.ads_agent_proposals(organization_id,actor_id,ad_account_id,campaign_id,campaign_name,action,daily_minor,fingerprint,card,live)
 values(p_org,p_actor,c.ad_account_id,p_proposal->>'campaign_id',left(p_proposal->>'campaign_name',300),p_proposal->>'action',v_daily,p_proposal->>'fingerprint',p_proposal->>'card',c.live)
 returning id into v_id;
 return v_id;
end $fn$;

-- Takes the proposal exactly once. A second tap, another person or an expired card gets null.
create or replace function public.fn_ads_agent_claim(p_org uuid,p_actor uuid,p_receipt uuid,p_id uuid,p_accept boolean) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $fn$
declare c public.ads_agent_config%rowtype; a public.ads_agent_proposals%rowtype;
begin
 select * into c from public._ads_agent_access(p_org,p_actor,p_receipt);
 if c.organization_id is null then return null; end if;
 update public.ads_agent_proposals set
   status=case when p_accept then 'ejecutando' else 'cancelada' end,
   confirmed_at=case when p_accept then now() end,
   finished_at=case when p_accept then null else now() end
  where id=p_id and organization_id=p_org and actor_id=p_actor and status='pendiente' and expires_at>now()
   -- Settings changed after the card was shown: the person confirmed something else.
   and ad_account_id=c.ad_account_id and live=c.live
   and (not p_accept or action='pausar' or daily_minor<=c.max_daily_minor)
  returning * into a;
 if a.id is null then return null; end if;
 return jsonb_build_object('id',a.id,'campaign_id',a.campaign_id,'campaign_name',a.campaign_name,'action',a.action,'fingerprint',a.fingerprint,'live',a.live);
end $fn$;

create or replace function public.fn_ads_agent_finish(p_org uuid,p_actor uuid,p_id uuid,p_status text,p_detail text) returns boolean
language plpgsql security definer set search_path=public,pg_temp as $fn$
begin
 if p_status not in ('hecha','ensayada','rechazada','sin_confirmar') then raise exception 'Invalid status'; end if;
 update public.ads_agent_proposals set status=p_status,detail=left(p_detail,1000),finished_at=now()
  where id=p_id and organization_id=p_org and actor_id=p_actor and status='ejecutando';
 return found;
end $fn$;

revoke all on function public._ads_agent_access(uuid,uuid,uuid),public.fn_ads_agent_context(uuid,uuid,uuid),
 public.fn_ads_agent_propose(uuid,uuid,uuid,jsonb),public.fn_ads_agent_claim(uuid,uuid,uuid,uuid,boolean),
 public.fn_ads_agent_finish(uuid,uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.fn_ads_agent_context(uuid,uuid,uuid),public.fn_ads_agent_propose(uuid,uuid,uuid,jsonb),
 public.fn_ads_agent_claim(uuid,uuid,uuid,uuid,boolean),public.fn_ads_agent_finish(uuid,uuid,uuid,text,text) to service_role;
