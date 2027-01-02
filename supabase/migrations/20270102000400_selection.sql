begin;
set local lock_timeout='4s';
-- Rerank only. Missing data are never votes against a signal.
create function public.sw_event_check(raw text, box jsonb) returns jsonb
language sql immutable strict security invoker set search_path=pg_catalog as $$
with params as (
 select (box->>'period')::float8 p,(box->>'epoch')::float8 e,(box->>'duration')::float8 w
), points as materialized (
 select split_part(x,',',1)::float8 t,split_part(x,',',2)::float8 y
 from unnest(string_to_array(left(raw,-1),chr(10))) x
), bounds as (
 select (min(t)+max(t))/2 mid, percentile_cont(.5) within group(order by gap) step
 from (select t,t-lag(t) over(order by t) gap from points) g
), phases as (
 select *, round((t-e)/p-shift) cycle from points cross join params cross join bounds
 cross join (values(0::float8),(.5::float8)) a(shift)
), events as (
 select shift,cycle,avg(t)<mid early,
 (percentile_cont(.5) within group(order by y) filter(where dt<-.75*w)
 +percentile_cont(.5) within group(order by y) filter(where dt>.75*w))/2
 - avg(y) filter(where abs(dt)<=.5*w) d
 from (select *,t-e-(cycle+shift)*p dt from phases) a
 where abs(dt)<=1.75*w group by shift,cycle,w,step,mid
 having least(count(*) filter(where dt<-.75*w),count(*) filter(where dt>.75*w),
 count(*) filter(where abs(dt)<=.5*w))>=greatest(2,.55*w/step)
), stats as (
 select count(*) n,count(*) filter(where d>0) hits,avg(d) depth,
 avg(d) filter(where early) first_depth,avg(d) filter(where not early) last_depth,
 avg(d) filter(where mod(cycle::int,2)=0) even_depth,
 avg(d) filter(where mod(cycle::int,2)<>0) odd_depth,
 (sum(d)-max(d))/nullif(count(*)-1,0) trimmed,
 stddev_samp(d)/sqrt(nullif(count(*),0)) se,
 (select avg(d) from events where shift=.5) secondary
 from events where shift=0
)
select to_jsonb(stats)||jsonb_build_object('priority',coalesce(
 n>=3 and hits>=.7*n and depth>0 and trimmed>=.5*depth
 and first_depth>=.25*depth and last_depth>=.25*depth
 and odd_depth>0 and even_depth>0 and abs(odd_depth-even_depth)<=greatest(.25*depth,2.5*se)
 and (secondary is null or secondary<.20*depth) and depth>=3*se,false))
from stats
$$;
revoke all on function public.sw_event_check(text,jsonb) from public,anon,authenticated,service_role;

-- Opt-in prospective cohort. Keep original v4 evidence and decisions separate.
create table public.sw_selection_run(
 singleton boolean primary key default true check(singleton),
 after_seq bigint not null, started timestamptz not null default now(),
 stopped timestamptz, goal integer not null default 500 check(goal between 1 and 500)
);
create table public.sw_selection_results(
 seq bigint primary key references public.sw_discovery_pool,
 screened timestamptz not null default now(), source_hash text not null,
 detector jsonb not null, checks jsonb not null,
 priority boolean generated always as (coalesce((checks->>'priority')::boolean,false)) stored
);
alter table public.sw_selection_run enable row level security;
alter table public.sw_selection_results enable row level security;
revoke all on public.sw_selection_run,public.sw_selection_results from public,anon,authenticated,service_role;
grant select(seq,priority) on public.sw_selection_results to service_role;

create or replace view public.sw_screen_priority with (security_barrier=true,security_invoker=true) as
 select seq from public.sw_selection_results where priority
 union select seq from (
  select seq from public.sw_screens where outcome='flag'
  union select seq from public.sw_screen_rechecks where outcome='flag'
 ) old where not exists(select from public.sw_selection_results a where a.seq=old.seq);

create function public.sw_selection_tick() returns text
language plpgsql security invoker set search_path=pg_catalog,public,pg_temp as $$
declare run sw_selection_run; c sw_discovery_pool; d jsonb; checks jsonb; n int;
begin
 if not pg_try_advisory_xact_lock(40270103) then return 'busy'; end if;
 select * into run from sw_selection_run where stopped is null for update;
 if not found then return 'off'; end if;
 select count(*) into n from sw_selection_results where detector->>'outcome'<>'invalid';
 if n>=run.goal then
  update sw_selection_run set stopped=now() where singleton;
  return 'complete';
 end if;
 if not exists(select from sw_capacity where db_budget>pg_database_size(current_database())+2097152 and daily>0)
 or (select count(*) from sw_selection_results where screened>now()-interval '24 hours')
 + (select count(*) from sw_screens where screened>now()-interval '24 hours')
 + (select count(*) from sw_screen_rechecks where screened>now()-interval '24 hours')>=288 then return 'limit'; end if;
 select p.* into c from sw_discovery_pool p join sw_curve_roles l using(seq)
 where p.seq>run.after_seq and p.enabled and l.lane='search'
 and not exists(select from sw_guest_curves g where g.seq=p.seq)
 and not exists(select from sw_selection_results a where a.seq=p.seq)
 and not exists(select from sw_dispatch j where j.discovery=p.seq)
 and not exists(select from sw_discovery_receipts r where r.seq=p.seq)
 order by p.seq limit 1 for share of p;
 if not found then return 'empty'; end if;
 select details into d from sw_screens where seq=c.seq and version=4;
 if d is null then d:=sw_blind_screen(c.data,c.sha); end if;
 checks:=coalesce(sw_event_check(c.data,nullif(d->'box','null'::jsonb)),'{"priority":false}'::jsonb);
 if exists(select from sw_dispatch where discovery=c.seq) or exists(select from sw_guest_curves where seq=c.seq)
 or not exists(select from sw_curve_roles where seq=c.seq and lane='search') then return 'skipped'; end if;
 insert into sw_selection_results(seq,source_hash,detector,checks) values(c.seq,c.sha,d,checks);
 if d->>'outcome'<>'invalid' and n+1>=run.goal then
  update sw_selection_run set stopped=now() where singleton;
  return 'complete';
 end if;
 return case when (checks->>'priority')::boolean then 'priority' else d->>'outcome' end;
end $$;
revoke all on function public.sw_selection_tick() from public,anon,authenticated,service_role;
commit;
