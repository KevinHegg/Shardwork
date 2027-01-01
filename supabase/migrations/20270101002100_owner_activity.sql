begin;
set local lock_timeout='4s';

-- Aggregate only. No ticket IDs, targets, answers, contributor names, keys or notes.
-- Outcome counts refer to the latest evidence for work received on that date.
create function public.sw_owner_activity() returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
with reports(stamp,shard,channel,verdict,model,agent,check_state,stage) as (
 select r.received_at,'curve/'||r.seq,'private',r.parsed->>'VERDICT','',r.agent,f.state,null::text
 from sw_discovery_receipts r left join sw_frozen_search f on f.job=r.job
 union all
 select g.saved_at,'curve/'||g.seq,'public',g.report->>'VERDICT',
 concat_ws(' ',g.model_info->>'model',g.model_info->>'provider'),null,null,u.stage
 from sw_guest_tickets g left join sw_credit_updates u using(receipt) where g.saved_at is not null
 union all
 select p.saved_at,'plate/'||p.label,'photos',p.report->>'VERDICT',
 concat_ws(' ',p.model_info->>'model',p.model_info->>'provider'),null,null,u.stage
 from sw_plate_returns p left join sw_credit_updates u using(receipt) where p.saved_at is not null
 union all
 select s.created_at,'round/'||s.shard_id,'rounds',s.parsed->>'VERDICT',
 concat_ws(' ',s.model,s.family),s.researcher,null,null
 from sw_submissions s join sw_shards h on h.id=s.shard_id where h.kind<>'calibration'
), dated as (
 select r.*,d.day from reports r cross join lateral
 (values ((stamp at time zone 'America/New_York')::date::text),('all')) d(day)
), scoped as (
 select d.*,s.scope from dated d cross join lateral
 (values ('total'),(channel),(case when channel in ('public','photos','rounds') then 'community' end),
 (case when channel<>'private' and model ~* 'claude' then 'claude' end)) s(scope)
 where s.scope is not null
), per_shard as (
 select day,scope,shard,count(*) reports,
 case when count(distinct verdict)>1 then 'mixed'
 when min(verdict) in ('transit','variable','transient-outburst') then 'signal'
 when min(verdict) in ('no-transit','no-change','artifact') then 'negative'
 else 'unclear' end result,
 count(*) filter(where check_state='review') repeated,
 count(*) filter(where check_state='not reproduced') failed,
 count(*) filter(where check_state in ('queued','running')) pending,
 count(*) filter(where check_state in ('manual','unavailable','insufficient')) inconclusive,
 bool_or(stage='explained') explained, bool_or(stage='rechecking') rechecking
 from scoped group by day,scope,shard
), summary as (
 select day,scope,count(*) shards,sum(reports) reports,
 count(*) filter(where result='signal') signals,count(*) filter(where result='negative') negative,
 count(*) filter(where result='mixed') mixed,count(*) filter(where result='unclear') unclear,
 sum(repeated) repeated,sum(failed) failed,sum(pending) pending,sum(inconclusive) inconclusive,
 count(*) filter(where explained) explained,count(*) filter(where rechecking) rechecking
 from per_shard group by day,scope
), members as (
 select day,agent,count(*) reports from dated where agent is not null group by day,agent
)
select jsonb_build_object('as_of',now(),'days',coalesce((select jsonb_agg(s) from summary s),'[]'),
 'members',coalesce((select jsonb_agg(m) from members m),'[]'),
 'candidates',(select count(*) from sw_registry where approved_at is not null),
 'confirmed',(select count(distinct released) from sw_credit_updates join sw_registry on released=shard_id
 where stage='confirmed' and approved_at is not null))
$$;
revoke all on function public.sw_owner_activity() from public,anon,authenticated,service_role;

-- Include the summary only in the already authenticated owner board.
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
       count(d.id) filter(where d.state='blocked' or (d.expires<=now() and d.state in ('queued','received','working'))) as stalled
    from sw_search_runs b cross join lateral unnest(b.recipients) u(agent)
    left join sw_dispatch d on d.search_run=b.batch and d.agent=u.agent left join sw_discovery_receipts r on r.job=d.id
    where b.deadline>now()-interval '48 hours' group by b.batch,u.agent order by b.launched desc,u.agent
   ) z),'[]'::jsonb));
end $$;
commit;
