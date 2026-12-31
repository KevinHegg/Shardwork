begin;
-- Owner broadcasts are independent of scientific records and access grants.
create table public.sw_dispatch (
 id uuid primary key default gen_random_uuid(),
 batch uuid not null, agent uuid not null references public.sw_agents on delete cascade,
 kind text not null check(kind in ('check','practice','live','qualification','curate','followup')),
 note text not null default '' check(length(note)<=350),
 issued timestamptz not null default now(), expires timestamptz not null,
 state text not null default 'queued' check(state in ('queued','received','working','blocked','done','cancelled')),
 received timestamptz, started timestamptz, finished timestamptz,
 blocker text check(blocker in ('permission','limit','data','unavailable','technical','interrupted')),
 parent text unique references public.sw_tasks(parent) on delete cascade,
 unique(batch,agent), check((kind='followup')=(parent is not null))
);
create index sw_dispatch_queue on public.sw_dispatch(agent,issued) where state in ('queued','received','working','blocked');
create table public.sw_checkins(agent uuid primary key references public.sw_agents on delete cascade, seen timestamptz not null);
create table public.sw_dispatch_rule(singleton boolean primary key default true check(singleton), curator uuid references public.sw_agents on delete set null, until_at timestamptz);
insert into sw_dispatch_rule default values;
alter table public.sw_dispatch enable row level security;
alter table public.sw_checkins enable row level security;
alter table public.sw_dispatch_rule enable row level security;
revoke all on public.sw_dispatch,public.sw_checkins,public.sw_dispatch_rule from public,anon,authenticated;
grant select,insert,update on public.sw_dispatch,public.sw_checkins,public.sw_dispatch_rule to service_role;

create view public.sw_dispatch_roster with (security_invoker=true) as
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
 from sw_dispatch where agent=n.id and expires>now() and state in ('queued','received','working','blocked')
 order by case state when 'working' then 0 when 'received' then 1 when 'queued' then 2 else 3 end,issued,id limit 1
) d on true;
revoke all on public.sw_dispatch_roster from public,anon,authenticated;
grant select on public.sw_dispatch_roster to service_role;

create function public.sw_dispatch_admin(op text,p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare picked uuid[]; k text:=p->>'kind'; bid uuid; who uuid; sent int:=0;
begin
 if op='send' then
   bid:=(p->>'batch')::uuid;
   perform pg_advisory_xact_lock(hashtextextended(bid::text,17));
   select array_agg(distinct x::uuid) into picked from jsonb_array_elements_text(p->'recipients') x;
   if k is null or k not in ('check','practice','live','qualification','curate') or
     coalesce(cardinality(picked),0) not between 1 and 100 or
     (select count(*) from sw_dispatch_roster where id=any(picked) and status<>'retest' and (role='player' or status='active') and
       (k in ('check','practice') or (k='live' and role='player' and status='active')
       or (k='qualification' and role='player' and status='trial')
       or (k='curate' and role='curator' and status='active')))<>cardinality(picked)
     then return jsonb_build_object('error','Refresh the roster and check eligibility.'); end if;
   if exists(select from sw_dispatch where batch=bid) then
     if exists(select from sw_dispatch where batch=bid and (kind<>k or not(agent=any(picked)) or note<>coalesce(p->>'note','')))
       or (select count(*) from sw_dispatch where batch=bid)<>cardinality(picked)
       then return jsonb_build_object('error','Batch already used.'); end if;
   else
     insert into sw_dispatch(batch,agent,kind,note,expires)
       select bid,x,k,coalesce(p->>'note',''),now()+interval '48 hours' from unnest(picked) x;
     get diagnostics sent=row_count;
   end if;
 elsif op='cancel' then
   update sw_dispatch set state='cancelled',finished=now() where id=(p->>'id')::uuid
     and state in ('queued','received','working','blocked');
 elsif op='rule' then
   who:=(p->>'curator')::uuid;
   if who is not null and not exists(select from sw_dispatch_roster where id=who and role='curator' and status='active')
     then return jsonb_build_object('error','Choose an active curator.'); end if;
   update sw_dispatch_rule set curator=who,until_at=case when who is not null then now()+interval '24 hours' end;
 elsif op<>'board' then raise exception 'Invalid owner operation';
 end if;
 return jsonb_build_object('sent',sent,'roster',coalesce((select jsonb_agg(to_jsonb(r) order by alias) from sw_dispatch_roster r),'[]'::jsonb),
 'rule',(select to_jsonb(t)-'singleton' from sw_dispatch_rule t where until_at>now() and curator is not null),
 'jobs',coalesce((select jsonb_agg(to_jsonb(j) order by issued desc) from (
   select d.*,case when d.state in ('done','cancelled') then d.state when d.expires<=now() then 'expired'
    when d.state='working' and d.started<=now()-interval '45 minutes' then 'interrupted' else d.state end as display_state
    from sw_dispatch d where (d.expires>now() and state not in ('done','cancelled')) or
    d.id in (select id from sw_dispatch order by issued desc limit 60)
   ) j),'[]'::jsonb));
end $$;

-- Serialize check-ins per identity. A lost start receipt cannot start the same job twice.
create function public.sw_dispatch_step(aid uuid,revision int,p jsonb) returns jsonb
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
   select * into d from sw_dispatch where agent=aid and state in ('working','received','queued')
    and expires>now() order by case state when 'working' then 0 when 'received' then 1 else 2 end,issued,id limit 1 for update;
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
    'id',d.id,'kind',d.kind,'note',d.note,'expires',d.expires,'parent_shard_id',d.parent,'max_items',1));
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
    (d.kind='live' and exists(select from sw_submissions where researcher=aid and created_at>=d.started)) or
    (d.kind='qualification' and exists(select from sw_training where agent=aid and completed>=d.started)) or
    (d.kind in ('curate','followup') and exists(select from sw_curations where builder=aid and created_at>=d.started
      and parent is not distinct from d.parent and shard_id is not null))
 )
 then return info||jsonb_build_object('status','missing_receipt'); end if;
 update sw_dispatch set state=next_state,started=case when next_state='working' then now() else started end,
  finished=case when next_state in ('done','blocked') then now() end,
  blocker=case when next_state='blocked' then coalesce(p->>'blocker','technical') end where id=d.id returning * into d;
 return info||jsonb_build_object('id',d.id,'status',d.state,'stop_at',least(d.expires,d.started+interval '45 minutes'));
end $$;
revoke all on function public.sw_dispatch_step(uuid,int,jsonb), public.sw_dispatch_admin(text,jsonb) from public,anon,authenticated;
grant execute on function public.sw_dispatch_step(uuid,int,jsonb), public.sw_dispatch_admin(text,jsonb) to service_role;
create or replace function public.sw_refresh_mission() returns void
language sql security invoker set search_path=public,pg_temp as $$
with roster as (
 select a.alias,a.role as job,a.id,a.dispatch_state,
 (select count(*) from sw_training t where t.agent=a.id and t.round=b.round and t.completed is not null) trained,
 a.status='active' qualified
 from sw_dispatch_roster a join sw_agents b using(id)
), progress as (
 select r.*,p.*, (p.practice/50)*50 panel from roster r cross join lateral (
 select count(*) filter(where pos<=200) practice,count(*) filter(where pos>200) test,
 date_trunc('hour',max(saved_at)) last_hour from sw_bench_answers where agent=r.id
 ) p
), matched as (
 select a.agent,c.targets,m.method,m.guesses,
 (select count(*) from unnest(c.targets) t where exists(
 select from unnest(m.guesses) p where abs(p/t-1)<=0.01)) hits
 from progress r join sw_bench_answers a on a.agent=r.id and a.pos<=r.panel
 join sw_bench_cases c using(pos)
 cross join lateral (values ('agent',a.periods),('detector',c.baseline)) m(method,guesses)
 where not a.recognized
), scores as (
 select agent,method,count(*) included,sum(cardinality(targets)) truth,sum(hits) recovered,
 count(*) filter(where cardinality(targets)=0) negatives,
 count(*) filter(where cardinality(targets)=0 and cardinality(guesses)>0) alarms
 from matched group by agent,method having count(*)>=10
), checks as (
 -- No feedback on active live rounds, partial panels or the 800 held-out cases.
 select reason,state,updated from sw_checks c where
 (c.pos between 1 and (select coalesce(max(panel),0) from progress))
 or (c.pos is null and exists(select from sw_shards s where s.id=c.sid and s.status='scored' and s.closes<=now()))
), events as (
 select date_trunc('hour',saved_at) at_hour,'answers' event,count(*) n from sw_bench_answers group by 1
 union all select date_trunc('hour',updated),case when reason='missed control' then 'control'
 when state='review' then 'repeat' else 'failed' end,count(*) from checks
 where state in ('review','not reproduced') and (reason<>'missed control' or state='review') group by 1,2
 union all select date_trunc('hour',approved_at),'registry',count(*) from sw_registry where approved_at is not null group by 1
 union all select date_trunc('hour',closes),'closed',count(*) from sw_shards
 where status in ('closed','scored','published') and closes<=now() group by 1
)
insert into sw_mission_public(payload)
select jsonb_build_object(
 'as_of',now(),
 'activity',sw_activity()-'recent',
 'drafts',(select count(*) from sw_curations c join sw_builds b using(shard_id)
 join sw_shards s on s.id=c.shard_id where s.status='draft' and c.state='ready'
 and c.archived_at is null and b.report->>'track'='research'),
 'registry',(select count(*) from sw_registry where approved_at is not null),
 'coverage',(select jsonb_build_object('answers',count(*),'cases',count(distinct a.pos),
 'stars',case when count(*)=0 then 0 when max(a.pos)=count(distinct a.pos) then (select counts[maxpos] from sw_mission_coverage cross join (select max(pos) maxpos from sw_bench_answers) top_pos) end,'total',(select count(*) from sw_bench_cases),
 'registered',(select count(*) from roster), 'agents',count(distinct a.agent)) from sw_bench_answers a),
 'crew',coalesce((select jsonb_agg(jsonb_build_object('name',alias,'role',job,'dispatch',dispatch_state,'practice',practice,
 'test',test,'last',last_hour,'trained',trained,'qualified',qualified,'panel',panel,
 'scores',(select jsonb_object_agg(method,to_jsonb(s)-'method'-'agent') from scores s where s.agent=r.id))
 order by practice+test desc,alias) from progress r),'[]'::jsonb),
 'checks',(select jsonb_build_object(
 'repeated',count(*) filter(where state='review' and reason<>'missed control'),
 'failed',count(*) filter(where state='not reproduced' and reason<>'missed control'),
 'pending',count(*) filter(where state in ('queued','running') and reason<>'missed control'),
 'open',count(*) filter(where state in ('manual','insufficient','unavailable') and reason<>'missed control'),
 'controls',count(*) filter(where state='review' and reason='missed control'),
 'simulated',count(*) filter(where state='simulation')) from checks),
 'events',coalesce((select jsonb_agg(to_jsonb(e) order by at_hour desc,event)
 from (select * from events order by at_hour desc,event limit 12) e),'[]'::jsonb)
)
on conflict(singleton) do update set payload=excluded.payload
$$;
revoke all on function public.sw_refresh_mission() from public,anon,authenticated;
select public.sw_refresh_mission();
commit;
