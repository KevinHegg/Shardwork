begin;
-- Refresh off the submission path. Only this fixed, read-only projection is public.
create table public.sw_mission_public(
 singleton boolean primary key default true check(singleton),
 payload jsonb not null
);
alter table public.sw_mission_public enable row level security;
revoke all on public.sw_mission_public from public,anon,authenticated;
grant select on public.sw_mission_public to anon,authenticated;
create policy mission_read on public.sw_mission_public for select to anon,authenticated using(singleton);

-- Sequential, gap-free cursors let us count every distinct source star without
-- retaining any new star IDs, assignments, or relationships between cases.
create table public.sw_mission_coverage(
 singleton boolean primary key default true check(singleton),
 counts smallint[] not null check(cardinality(counts)=1000)
);
alter table public.sw_mission_coverage enable row level security;
revoke all on public.sw_mission_coverage from public,anon,authenticated;

create or replace function public.sw_refresh_mission() returns void
language sql security invoker set search_path=public,pg_temp as $$
with roster as (
 select r.*,a.id,
 (select count(*) from sw_training t where t.agent=a.id and t.round=a.round and t.completed is not null) trained,
 a.status='active' qualified
 from (values ('Dot','OpenAI','player'),('Duet','Anthropic','player'),('Finch','Meta','curator')) r(alias,family,job)
 cross join lateral (select id,round,status from sw_agents where name=r.alias and family=r.family
 and role=r.job and wing='lightshard' order by created_at,id limit 1) a
 where a.status in ('trial','active','retest')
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
 'agents',count(distinct a.agent)) from sw_bench_answers a),
 'crew',coalesce((select jsonb_agg(jsonb_build_object('name',alias,'role',job,'practice',practice,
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
do $$ begin
 if to_regnamespace('cron') is not null then
  perform cron.schedule('shardwork-mission','* * * * *','select public.sw_refresh_mission()');
 end if;
end $$;
notify pgrst,'reload schema';
commit;
