begin;
set local lock_timeout='4s';
-- Sprint totals include older jobs picked up or saved during the window.
create or replace function public.sw_search_admin(op text,p jsonb) returns jsonb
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
 if op='board' then result:=result||jsonb_build_object('activity',sw_owner_activity()); end if;
 return result||jsonb_build_object('launched',added,'search_players',coalesce((
   select jsonb_agg(jsonb_build_object('id',a.id,'ceiling',e.ceiling,'until_at',e.until_at))
   from sw_agents a join sw_enrollment e on e.agent=a.id
   where a.role='player' and a.wing='lightshard' and a.status='active' and e.ceiling>0
   and (e.until_at is null or e.until_at>now()+interval '2 minutes')),'[]'::jsonb),
   'search_runs',coalesce((select jsonb_agg(to_jsonb(z)) from (
    select b.batch,b.launched,b.deadline,b.stopped,b.requested,u.agent,count(d.id) as issued,count(r.job) as saved,
       case when b.requested=240 then (select count(*) from sw_discovery_receipts x where x.agent=u.agent
          and x.received_at>=b.launched and x.received_at<least(b.stopped,b.deadline)) end sprint_saved,
       case when b.requested=240 then (select count(*) from sw_dispatch x where x.agent=u.agent and x.discovery is not null
          and x.received>=b.launched and x.received<least(b.stopped,b.deadline)) end sprint_received,
       count(d.id) filter(where d.state='blocked' or (d.expires<=now() and d.state in ('queued','received','working'))) as stalled
    from sw_search_runs b cross join lateral unnest(b.recipients) u(agent)
    left join sw_dispatch d on d.search_run=b.batch and d.agent=u.agent left join sw_discovery_receipts r on r.job=d.id
    where b.deadline>now()-interval '48 hours' group by b.batch,u.agent order by b.launched desc,u.agent
   ) z),'[]'::jsonb));
end $$;
commit;
