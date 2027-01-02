begin;
set local lock_timeout='4s';
-- Owner-populated lists. Keep blind assignments and evidence out of public snapshots.
create table public.sw_second_reads(seq bigint primary key references public.sw_discovery_pool, requested_at timestamptz default now());
create table public.sw_followup_outcomes(seq bigint primary key references public.sw_discovery_pool, outcome text not null check(outcome in ('known','failed','unresolved')), evidence text not null, reviewed_at timestamptz default now());
alter table public.sw_second_reads enable row level security;
alter table public.sw_followup_outcomes enable row level security;
revoke all on public.sw_second_reads,public.sw_followup_outcomes from public,anon,authenticated,service_role;
-- Keep existing archive, allocation and different-family restrictions.
do $$ declare f text:=pg_get_functiondef('public.sw_replay_due()'::regprocedure); g text:=pg_get_functiondef('public.sw_network_next(uuid)'::regprocedure); begin
if strpos(f,')<24')=0 or strpos(g,'order by coalesce(lanes')=0 then raise exception 'Unexpected policy'; end if;
execute replace(f,')<24',')<96');
execute replace(g,'order by coalesce(lanes','order by coalesce(r.n=1 and r.unclear and exists(select from sw_second_reads z where z.seq=p.seq),false) desc, coalesce(lanes');
end $$;
create or replace function public.sw_followup_counts() returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
with results as (
select seq,coalesce(o.outcome,f.result) result from public.sw_followup_outcomes o full join (
select seq,case when bool_and(state='not reproduced') then 'failed' else 'unresolved' end result from public.sw_frozen_search group by seq
) f using(seq))
select jsonb_build_object('known',count(*) filter(where result='known'),'failed',count(*) filter(where result='failed'),'unresolved',count(*) filter(where result='unresolved')) from results
$$;
revoke all on function public.sw_followup_counts() from public;
grant execute on function public.sw_followup_counts() to anon,authenticated;
commit;
