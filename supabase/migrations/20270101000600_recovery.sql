begin;
-- Preserve every blocker in the owner log, while displaying a later
-- successful completion of the same kind as a recovery.
create index sw_dispatch_recovered on public.sw_dispatch(agent,kind,finished) where state='done';
create or replace view public.sw_dispatch_roster with (security_invoker=true) as
with names as (
 select a.id,a.created_at,a.role,a.family,a.status,
 case when a.name ~ '^[A-Za-z][A-Za-z0-9_-]{0,21}$'
     and a.name !~* '^(sw[a-z]*_|kic|tic|koi|kepler|ls-|gaia|toi|epic|sk-|ghp_|sb_)'
     and a.name !~ '[0-9]{5}' then a.name end as nickname
 from sw_agents a where a.role in ('player','curator') and a.wing='lightshard'
 and a.status in ('trial','active','retest')
), numbered as (
 select n.*,row_number() over(partition by lower(nickname) order by created_at,id) as seq from names n
)
select n.id,n.role,n.family,n.status,case when nickname is null then 'Researcher #'||seq
 when seq>1 then nickname||' #'||seq else nickname end as alias,c.seen,
 coalesce(d.state,case when c.seen>now()-interval '26 hours' then 'available' else 'waiting' end) as dispatch_state
from numbered n left join sw_checkins c on n.id=c.agent
left join lateral (
 select case when state='working' and started<=now()-interval '45 minutes' then 'blocked' else state end as state
 from sw_dispatch d where agent=n.id and expires>now() and (available_at is null or available_at<=now()) and state in ('queued','received','working','blocked')
 and (d.state<>'blocked' or not exists(
   select from sw_dispatch later where later.agent=d.agent and later.kind=d.kind
      and later.state='done' and later.finished>coalesce(d.finished,d.issued)))
 order by case state when 'working' then 0 when 'received' then 1 when 'queued' then 2 else 3 end,issued,id limit 1
) d on true;
select public.sw_refresh_mission();
commit;
