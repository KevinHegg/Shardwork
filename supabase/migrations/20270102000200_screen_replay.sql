begin;
set local lock_timeout='4s';
select pg_advisory_xact_lock(40270103);

-- Append a second opinion, never replace a completed first screen.
-- A v1 invalid retry keeps its pre-retry snapshot here too.
create table public.sw_screen_rechecks(
 seq bigint references public.sw_screens(seq), version int not null,
 screened timestamptz not null default now(), source_hash text not null,
 previous jsonb not null, details jsonb not null,
 outcome text generated always as (details->>'outcome') stored not null,
 check(outcome in ('flag','quiet','invalid')), primary key(seq,version)
);
alter table public.sw_screen_rechecks enable row level security;
revoke all on public.sw_screen_rechecks from public,anon,authenticated,service_role;
grant select(seq,outcome) on public.sw_screen_rechecks to service_role;
alter table public.sw_screens add column details jsonb;
-- Preserve the original priority signal. Only a sequence ID goes to Dispatch.
create or replace view public.sw_screen_priority with (security_barrier=true,security_invoker=true) as
 select seq from public.sw_screens where outcome='flag'
 union select seq from public.sw_screen_rechecks where outcome='flag';

create function public.sw_screen_next(replay_only boolean) returns text
language plpgsql security invoker set search_path=pg_catalog,public,pg_temp as $$
declare w sw_screen_window; c sw_discovery_pool; old sw_screens; detail jsonb; chosen jsonb;
begin
 if not pg_try_advisory_xact_lock(40270103) then return 'busy'; end if;
 select * into w from sw_screen_window where opened<=now() and closes>now() for share;
 if not found then return 'off'; end if;
 if not exists(select from sw_capacity where db_budget>pg_database_size(current_database())+2097152 and daily>0)
    or (select count(*) from sw_screens where screened>=w.opened)
      + (select count(*) from sw_screen_rechecks where screened>=w.opened
         and not (previous->>'version'='1' and previous->>'outcome'='invalid'
          and (previous->>'screened')::timestamptz<w.opened))>=288 then return 'limit'; end if;
 select d.* into c from sw_discovery_pool d join sw_curve_roles l using(seq)
 left join sw_screens s using(seq)
 where d.enabled and l.lane='search'
 and ((not replay_only and s.seq is null) or (s.version<4 and not exists
   (select from sw_screen_rechecks x where x.seq=d.seq and x.version=4)))
 and not exists(select from sw_guest_curves g where g.seq=d.seq)
 and not exists(select from sw_dispatch j where j.discovery=d.seq)
 and not exists(select from sw_discovery_receipts r where r.seq=d.seq)
 order by (s.seq is not null) desc,(s.outcome='quiet') desc,d.seq desc limit 1 for share of d;
 if not found then return 'empty'; end if;
 select * into old from sw_screens where seq=c.seq;
 detail:=public.sw_blind_screen(c.data,c.sha);
 -- Recheck eligibility after computation. Never publish a result, lease or
 -- hint to a researcher, or change assignments during a backfill.
 if not exists(select from sw_curve_roles where seq=c.seq and lane='search')
    or exists(select from sw_guest_curves where seq=c.seq)
    or exists(select from sw_dispatch where discovery=c.seq)
    or exists(select from sw_discovery_receipts where seq=c.seq) then return 'skipped'; end if;
 if old.seq is not null then
   insert into sw_screen_rechecks(seq,version,source_hash,previous,details)
     values(c.seq,4,c.sha,to_jsonb(old),detail);
 end if;
 if old.seq is null or (old.version=1 and old.outcome='invalid') then
   chosen:=coalesce(nullif(detail->'dip','null'::jsonb),detail->'box');
   insert into sw_screens(seq,period_days,events,outcome,version,details)
     values(c.seq,(chosen->>'period')::float8,(chosen->>'hits')::int,detail->>'outcome',4,detail)
   on conflict(seq) do update set period_days=excluded.period_days,events=excluded.events,
     outcome=excluded.outcome,screened=excluded.screened,version=excluded.version,details=excluded.details
   where sw_screens.outcome='invalid' and sw_screens.version=1;
 end if;
 return detail->>'outcome';
end $$;
revoke all on function public.sw_screen_next(boolean) from public,anon,authenticated,service_role;

create or replace function public.sw_screen_tick() returns text
language sql security invoker set search_path=pg_catalog as $$
 select public.sw_screen_next(false)
$$;
revoke all on function public.sw_screen_tick() from public,anon,authenticated,service_role;
commit;
