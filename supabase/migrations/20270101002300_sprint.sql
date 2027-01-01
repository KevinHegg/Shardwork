begin;
set local lock_timeout='4s';
-- A first pass over the initial blind segment only. No external calls, leases,
-- votes, catalog matches, follow-up access, or changes to a human's ranking.
create table public.sw_screen_window(
 singleton boolean primary key default true check(singleton),
 opened timestamptz not null, closes timestamptz not null,
 check(closes<=opened+interval '24 hours')
);
create table public.sw_screens(
 seq bigint primary key references public.sw_discovery_pool(seq),
 screened timestamptz not null default now(), period_days float8, events int,
 outcome text not null check(outcome in ('flag','quiet','invalid'))
);
alter table public.sw_screen_window enable row level security;
alter table public.sw_screens enable row level security;
revoke all on public.sw_screen_window,public.sw_screens from public,anon,authenticated,service_role;
-- Only the internal allocator needs the priority list. No period or scores.
create view public.sw_screen_priority with (security_barrier=true,security_invoker=true) as
 select seq from public.sw_screens where outcome='flag';
revoke all on public.sw_screen_priority from public,anon,authenticated,service_role;
grant select(seq,outcome) on public.sw_screens to service_role;
grant select on public.sw_screen_priority to service_role;

create function public.sw_screen_tick() returns text
language plpgsql security invoker set search_path=pg_catalog,public,pg_temp as $$
declare w sw_screen_window; c sw_discovery_pool; p float8; hits int; n int; span float8; result text;
begin
 if not pg_try_advisory_xact_lock(40270103) then return 'busy'; end if;
 select * into w from sw_screen_window where opened<=now() and closes>now() for share;
 if not found then return 'off'; end if;
 if not exists(select from sw_capacity where db_budget>pg_database_size(current_database())+2097152 and daily>0)
    or (select count(*) from sw_screens where screened>=w.opened)>=288 then return 'limit'; end if;
 select d.* into c from sw_discovery_pool d join sw_curve_roles l using(seq)
 where d.enabled and l.lane='search'
 and not exists(select from sw_guest_curves g where g.seq=d.seq)
 and not exists(select from sw_screens s where s.seq=d.seq)
 and not exists(select from sw_dispatch j where j.discovery=d.seq)
 and not exists(select from sw_discovery_receipts r where r.seq=d.seq)
 order by d.seq desc limit 1;
 if not found then return 'empty'; end if;
 result:='invalid';
 if right(c.data,1)=chr(10) and encode(sha256(convert_to(c.data,'UTF8')),'hex')=c.sha
 and c.data !~ '[^0-9.,\n-]' and not exists(
   select from unnest(string_to_array(left(c.data,-1),chr(10))) line
   where line !~ '^[0-9]{1,5}([.][0-9]{1,10})?,-?[0-9]{1,10}([.][0-9]{1,6})?$') then
   -- Compare three adjacent points with two local flanks, excluding the
   -- center. Skip gaps. Robust scatter is measured on the smoothed residual.
   with pts as materialized (
    select split_part(line,',',1)::float8 t,split_part(line,',',2)::float8 y,i
    from unnest(string_to_array(left(c.data,-1),chr(10))) with ordinality v(line,i)
   ), ordered as (
    select *,t-lag(t) over(order by i) gap from pts
   ), info as (
    select count(*) n,max(t)-min(t) span,min(gap) shortest,
    percentile_cont(0.5) within group(order by gap) step from ordered
   ), residual as (
    select t,avg(y) over mid-(avg(y) over lhs+avg(y) over rhs)/2 z,
     max(t) over rhs-min(t) over lhs width from pts
    window mid as (order by i rows between 1 preceding and 1 following),
     lhs as (order by i rows between 25 preceding and 6 preceding),
     rhs as (order by i rows between 6 following and 25 following)
   ), clean as materialized (
    select t,z,min(z) over(order by t rows between 6 preceding and 6 following) low
    from residual,info where width between 48*step and 53*step
   ), dips as materialized (
    select t,z from clean where z=low and z< -greatest(1.0,
     (select 4.5*percentile_cont(0.5) within group(order by abs(z)) from clean))
    order by z,t limit 24
   ), trials as (
    select a.t epoch,(b.t-a.t)/k period from dips a,dips b,generate_series(1,8) k
    where (b.t-a.t)/k between 0.6 and 25
   ), ranked as (
    select epoch,period,count(distinct round((t-epoch)/period)) support
    from trials,dips where abs(t-epoch-round((t-epoch)/period)*period)<0.06
    group by epoch,period
   )
   select i.n,i.span,b.period,b.support into n,span,p,hits from info i
   left join lateral (select * from ranked where support>=3 and support>=0.6*floor(i.span/period)
     order by support desc,period desc,epoch limit 1) b on true
   where i.n between 200 and 5000 and i.shortest>0 and i.span>=1.8 and (select count(*) from clean)>=i.n/2;
   if n is not null then result:=case when p is null then 'quiet' else 'flag' end; end if;
 end if;
 insert into sw_screens(seq,period_days,events,outcome) values(c.seq,p,hits,result);
 return result;
end $$;
revoke all on function public.sw_screen_tick() from public,anon,authenticated,service_role;

-- The operator can authorize a fixed 24-hour sprint. The ordinary owner
-- launch API still allows only 25 or 50. Existing quotas always apply.
alter table public.sw_search_runs drop constraint sw_search_runs_requested_check,
 add constraint sw_search_runs_requested_check check(requested in (25,50) or
 (requested=240 and deadline=launched+interval '24 hours'));
create or replace function public.sw_dispatch_one(aid uuid,revision int,p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare a sw_agents; d sw_dispatch; next_state text:=p->>'state'; info jsonb; ref text;
begin
 select * into a from sw_agents where id=aid and rev=revision and wing='lightshard'
    and role in ('player','curator') and status in ('trial','active','retest') for update;
 if not found then raise exception 'Agent unavailable'; end if;
 info:=jsonb_build_object('researcher',jsonb_build_object('name',a.name,'family',a.family,'role',a.role,'status',a.status,'wing',a.wing));
 insert into sw_checkins values(aid,now()) on conflict(agent) do update set seen=greatest(sw_checkins.seen,excluded.seen);
 update sw_dispatch set state='blocked',blocker='interrupted',finished=now()
 where agent=aid and state='working' and started<=now()-interval '45 minutes' and expires>now();
 if p='{}'::jsonb then
   -- Count deliveries, including older queued stars. Never interrupt a lease.
   if exists(select from sw_search_runs b where aid=any(b.recipients) and b.requested=240
       and b.stopped is null and now()>=b.launched and now()<b.deadline
       and (select count(*) from sw_dispatch x where x.agent=aid and x.discovery is not null
         and x.received>=date_bin(interval '1 hour',now(),b.launched))>=10)
       and not exists(select from sw_dispatch x where x.agent=aid and x.state in ('working','received')
         and x.expires>now()) then return info||jsonb_build_object('assignment',null,'status','busy'); end if;
   perform sw_refill(aid);
   select * into d from sw_dispatch where agent=aid and state in ('working','received','queued')
    and expires>now() and (available_at is null or available_at<=now())
    and (state<>'queued' or discovery is not null or
      (not exists(select from sw_private_dispatch where agent=aid)
       and case kind when 'qualification' then a.status='trial'
           when 'live' then sw_public_ready(aid)
           else true end))
    order by case state when 'working' then 0 when 'received' then 1 else 2 end,
     case when available_at is not null and kind in ('live','qualification') then 0 else 1 end,issued,id limit 1 for update;
   if not found and a.role='curator' and a.status='active' and
      exists(select from sw_dispatch_rule where curator=aid and until_at>now() for share) then
     -- Only the existing scoring queue can nominate a closed round. One automatic attempt per parent.
     select t.parent into ref from sw_tasks t join sw_shards s on t.parent=s.id
       where t.status='queued' and t.child is null and s.status='scored' and s.closes<=now() and s.wing=a.wing
       and s.id ~ '^lightshard-[0-9]+[a-z]*$' and not exists(select from sw_dispatch where parent=t.parent)
       order by s.closes,t.parent limit 1 for update of t skip locked;
     if found then
       insert into sw_dispatch(batch,agent,kind,expires,parent)
        values(gen_random_uuid(),aid,'followup',now()+interval '12 hours',ref) returning * into d;
     end if;
   end if;
   if d.id is null then return info||jsonb_build_object('assignment',null,'status','idle'); end if;
   if d.state='working' then return info||jsonb_build_object('assignment',null,'status','busy'); end if;
   update sw_dispatch set state='received',received=coalesce(received,now()) where id=d.id returning * into d;
   return info||jsonb_build_object('status','received','assignment',jsonb_build_object(
    'id',d.id,'kind',d.kind,'note',d.note,'expires',d.expires,'parent_shard_id',d.parent,'max_items',1,'private_discovery',d.discovery is not null));
 end if;
 select * into d from sw_dispatch where agent=aid and id=(p->>'id')::uuid and expires>now() for update;
 if not found or next_state is null or not (
   (d.state='received' and next_state='working') or
   (d.state in ('received','working') and next_state='blocked') or
   (d.state='working' and next_state='done') or
   (d.state='received' and d.kind='check' and next_state='done')
 ) then return info||jsonb_build_object('status','stop'); end if;
 if next_state='working' and not (
   d.kind in ('practice','check') or (d.kind='live' and a.role='player' and a.status='active') or
   (d.kind='qualification' and a.role='player' and a.status='trial') or
   (d.kind='curate' and a.role='curator' and a.status='active') or
   (d.kind='followup' and a.role='curator' and a.status='active' and
    exists(select from sw_tasks where parent=d.parent and status='queued' and child is null))
 ) then return info||jsonb_build_object('status','stop'); end if;
 if next_state='done' and not (
    d.kind='check' or
    (d.kind='practice' and exists(select from sw_bench_answers where agent=aid and pos<=200 and saved_at>=d.started)) or
    (d.kind='live' and d.discovery is not null and exists(select from sw_discovery_receipts where job=d.id and agent=aid and seq=d.discovery)) or
    (d.kind='live' and d.discovery is null and exists(select from sw_submissions where researcher=aid and created_at>=d.started)) or
    (d.kind='qualification' and exists(select from sw_training where agent=aid and completed>=d.started)) or
    (d.kind in ('curate','followup') and exists(select from sw_curations where builder=aid and created_at>=d.started
      and parent is not distinct from d.parent and shard_id is not null))
 )
 then return info||jsonb_build_object('status','missing_receipt'); end if;
 update sw_dispatch set state=next_state,started=case when next_state='working' then now() else started end,
  finished=case when next_state in ('done','blocked') then now() end,
  blocker=case when next_state='blocked' then coalesce(p->>'blocker','technical') end where id=d.id returning * into d;
 if next_state in ('done','blocked') then perform sw_refill(aid); end if;
 return info||jsonb_build_object('id',d.id,'status',d.state,'stop_at',least(d.expires,d.started+interval '45 minutes'));
end $$;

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
     when r.unclear then 5 else 6 end,r.first_seen,
     -- Break ties between fresh stars only. Never include a hint in a prompt.
     (r.n is null and exists(select from sw_screen_priority z where z.seq=p.seq)) desc,p.seq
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
-- Aggregate only. No ticket IDs, targets, answers, contributor names, keys or notes.
-- Outcome counts refer to the latest evidence for work received on that date.
create or replace function public.sw_owner_activity() returns jsonb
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
select jsonb_build_object('as_of',now(),
 'worker',(select jsonb_build_object('opened',w.opened,'ends',w.closes,
   'screened',count(*) filter(where s.outcome in ('flag','quiet')),
   'flagged',count(*) filter(where s.outcome='flag'),'invalid',count(*) filter(where s.outcome='invalid'),
   'last',max(s.screened)) from sw_screen_window w left join sw_screens s
   on s.screened>=w.opened and s.screened<w.closes group by w.opened,w.closes),
 'days',coalesce((select jsonb_agg(s) from summary s),'[]'),
 'members',coalesce((select jsonb_agg(m) from members m),'[]'),
 'candidates',(select count(*) from sw_registry where approved_at is not null),
 'confirmed',(select count(distinct released) from sw_credit_updates join sw_registry on released=shard_id
 where stage='confirmed' and approved_at is not null))
$$;
revoke all on function public.sw_owner_activity() from public,anon,authenticated,service_role;

commit;
