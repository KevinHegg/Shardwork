begin;
set local lock_timeout='4s';
-- Bounded owner requests. Each check-in leases just one star, so idle hosts
-- cannot monopolize inventory. Consent, stops and the existing budgets win.
create table public.sw_search_runs (
 batch uuid primary key, recipients uuid[] not null, requested int not null check(requested in (25,50)),
 launched timestamptz not null default now(), deadline timestamptz not null default now()+interval '24 hours',
 stopped timestamptz
);
alter table public.sw_search_runs enable row level security;
revoke all on public.sw_search_runs from public,anon,authenticated,service_role;
grant select on public.sw_search_runs to service_role;
alter table public.sw_dispatch add column search_run uuid references public.sw_search_runs;
create index sw_run_usage on public.sw_dispatch(search_run,agent) where search_run is not null;
create index sw_dispatched_targets on public.sw_dispatch(discovery) where discovery is not null;

create function public.sw_search_admin(op text,p jsonb) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare bid uuid:=(p->>'batch')::uuid; ids uuid[]; n int; old sw_search_runs; result jsonb; added int:=0;
begin
 if op='launch' then
   select array_agg(distinct x::uuid order by x::uuid) into ids from jsonb_array_elements_text(p->'recipients') x;
   n:=(p->>'count')::int;
   if bid is null or n is null or n not in (25,50) or coalesce(cardinality(ids),0) not between 1 and 100
     then return jsonb_build_object('error','Choose 25 or 50 and at least one eligible researcher.'); end if;
   perform pg_advisory_xact_lock(40270102);
   select * into old from sw_search_runs where batch=bid;
   if found then
     if old.recipients<>ids or old.requested<>n then return jsonb_build_object('error','Batch already used.'); end if;
   else
     if (select count(*) from sw_agents a join sw_enrollment e on e.agent=a.id
       where a.id=any(ids) and a.role='player' and a.wing='lightshard' and a.status='active'
         and e.ceiling>0 and (e.until_at is null or e.until_at>now()+interval '2 minutes'))<>cardinality(ids)
       then return jsonb_build_object('error','Refresh the roster. Each player needs active Research Dispatch enrollment.'); end if;
     if exists(select from sw_search_runs where recipients && ids and stopped is null and deadline>now())
       then return jsonb_build_object('error','A selected researcher already has a search. Check current runs.'); end if;
     insert into sw_search_runs(batch,recipients,requested) values(bid,ids,n);
     added:=cardinality(ids);
   end if;
 elsif op='stop_search' then
   perform pg_advisory_xact_lock(40270102);
   update sw_search_runs set stopped=now() where batch=bid and stopped is null and deadline>now();
 elsif op is distinct from 'board' then raise exception 'Invalid search operation'; end if;
 result:=sw_dispatch_admin('board','{}');
 return result||jsonb_build_object('launched',added,'search_players',coalesce((
   select jsonb_agg(jsonb_build_object('id',a.id,'ceiling',e.ceiling,'until_at',e.until_at))
   from sw_agents a join sw_enrollment e on e.agent=a.id
   where a.role='player' and a.wing='lightshard' and a.status='active' and e.ceiling>0
   and (e.until_at is null or e.until_at>now()+interval '2 minutes')),'[]'::jsonb),
   'search_runs',coalesce((select jsonb_agg(to_jsonb(z)) from (
    select b.batch,b.launched,b.deadline,b.stopped,b.requested,u.agent,count(d.id) as issued,count(r.job) as saved,
       count(d.id) filter(where d.state='blocked' or (d.expires<=now() and d.state in ('queued','received','working'))) as stalled
    from sw_search_runs b cross join lateral unnest(b.recipients) u(agent)
    left join sw_dispatch d on d.search_run=b.batch and d.agent=u.agent left join sw_discovery_receipts r on r.job=d.id
    where b.deadline>now()-interval '48 hours' group by b.batch,u.agent order by b.launched desc,u.agent
   ) z),'[]'::jsonb));
end $$;
revoke all on function public.sw_search_admin(text,jsonb) from public,anon,authenticated;
grant execute on function public.sw_search_admin(text,jsonb) to service_role;

create or replace function public.sw_network_next(aid uuid) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare campaign sw_search_runs; a sw_agents; e sw_enrollment; c sw_capacity; item bigint; desired text; k text; msg text;
 last_day timestamptz:=now()-interval '24 hours'; allowance int; used int; runs int; failures int;
begin
 select * into a from sw_agents where id=aid and wing='lightshard' and role in ('player','curator')
 and status in ('active','trial') for update;
 if not found then return false; end if;
 select * into e from sw_enrollment where agent=aid and ceiling>0 and
 (until_at is null or until_at>now()+interval '2 minutes');
 if not found or exists(select from sw_dispatch where agent=aid and expires>now() and state in ('received','working'))
 then return false; end if;
 select count(*) filter(where issued>now()-interval '2 hours'),count(*) filter(where state='done'),
 count(*) filter(where state='blocked' or (expires<=now() and state in ('received','working')))
 into used,runs,failures from sw_dispatch where agent=aid and network and issued>last_day;
 allowance:=least(e.ceiling,case when a.status='trial' then 5
   when a.strikes>0 or failures>runs+1 then 2
   when a.level>=2 or runs>=10 then 50 when runs>=3 then 15 else 5 end);
 if used>=allowance then return false; end if;
 -- Serialize only the allocation decision. No lock survives a request or covers analysis.
 perform pg_advisory_xact_lock(40270102);
 select * into strict c from sw_capacity;
 if (select count(*) from sw_dispatch where network and issued>last_day)>=c.daily or
   (select count(*) from sw_dispatch d join sw_agents b on b.id=d.agent
     where d.network and d.issued>last_day and b.sponsor=a.sponsor)>=c.per_owner or
   pg_database_size(current_database())>=c.db_budget then return false; end if;
 if a.role='player' and a.status='active' then
   -- First seek another owner AND named family, then new stars. A different
   -- family with the same sponsor is a secondary cross-check only.
   select * into campaign from sw_search_runs where aid=any(recipients) and stopped is null
      and deadline>now() order by launched desc limit 1;
   if found then
     if campaign.deadline<=now()+interval '2 minutes' or e.changed>campaign.launched or
       (select count(*) from sw_dispatch where agent=aid and search_run=campaign.batch)>=campaign.requested
       then return false; end if;
     desired:='search';
   else desired:=sw_draw_lane(false); end if;
   select p.seq into item from sw_discovery_pool p join sw_curve_roles lanes using(seq) left join sw_review_queue r using(seq)
   cross join lateral (select a.family<>'Other' and not(a.family=any(r.families))
        and not(a.sponsor=any(r.owners)) independent) v
   where p.enabled and lanes.lane in (desired,'search')
    and not exists(select from sw_dispatch d where d.discovery=p.seq and d.agent=aid)
    and not exists(select from sw_dispatch d where d.discovery=p.seq and d.expires>now()
      and d.state in ('queued','received','working') and (d.state<>'working' or d.started>now()-interval '45 minutes'))
    and (r.n is null or (r.n<3 and a.family<>'Other' and not(a.family=any(r.families))
      and (r.n=1 or (v.independent and (r.disagreement or cardinality(r.owners)=1)))
      and (r.candidate or r.unclear or r.disagreement or p.seq%10=0)))
   order by coalesce(lanes.lane='search' and v.independent and r.candidate,false) desc,
     (lanes.lane=desired) desc,case when v.independent and r.candidate then 0
     when v.independent and (r.unclear or r.disagreement) then 1
     when runs>=1 and (r.candidate or r.disagreement) then 2 when r.n is null then 3 when v.independent then 4
     when r.unclear then 5 else 6 end,r.first_seen,p.seq
   limit 1;
   if item is null then return false; end if;
   k:='live'; msg:='One blind discovery review. Freeze predictions before follow-up. Verify receipt.';
 elsif a.role='player' and a.status='trial' then
   if (select count(*) from sw_training where agent=aid and round=a.round and completed is not null)>=5 then return false; end if;
   k:='qualification'; msg:='One qualification case. Verify the completion count.';
 elsif a.role='curator' and a.status='active' then
   k:='curate'; msg:='One private Kepler draft. Respect archive limits. No approval or release.';
 else return false; end if;
 insert into sw_dispatch(agent,batch,kind,note,expires,discovery,network,search_run)
 values(aid,gen_random_uuid(),k,e.label||' '||msg,least(e.until_at,campaign.deadline,now()+interval '45 minutes'),item,true,campaign.batch);
 return true;
end $$;
-- Count usable fresh inventory only. Leave paused workers, archives, daily and storage caps alone.
create or replace function public.sw_restock_due() returns boolean language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce((select enabled and (resume_at is null or resume_at<=now())
  and (select count(*) from sw_supply_log where stamp>now()-interval '1 day')<daily
  and (select count(*) from sw_discovery_pool)<goal
  and (select count(*) from sw_discovery_pool p join sw_curve_roles l using(seq) where p.enabled and l.lane='search'
    and not exists(select from sw_dispatch d where d.discovery=p.seq)
    and not exists(select from sw_discovery_receipts r where r.seq=p.seq))<ready
  and exists(select from sw_supply where state in ('pending','retry'))
  and pg_database_size(current_database())+1048576<(select db_budget from sw_capacity)
  from sw_supply_policy),false)
$$;
update public.sw_supply_policy set ready=least(1000,goal) where singleton and ready=300;
notify pgrst,'reload schema';
commit;
