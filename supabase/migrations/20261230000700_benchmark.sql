begin;
-- Discovery 01 is immutable. Its IDs and replies never enter the live round tables.
create table public.sw_bench_blocks (
 block_no integer primary key check(block_no between 1 and 20),
 sha text unique not null check(sha ~ '^[0-9a-f]{64}$'),
 bytes integer not null check(bytes between 1 and 1000000)
);
create table public.sw_bench_cases (
 pos integer primary key check(pos between 1 and 1000),
 sid text unique not null check(sid ~ '^ls-[0-9a-f]{18}$'),
 hash text unique not null check(hash ~ '^[0-9a-f]{64}$'),
 kind text not null check(kind in ('known','injected','companion','binary','variable','noise')),
 targets float8[] not null, baseline float8[] not null,
 check(cardinality(targets)=case when kind='companion' then 2 when kind in ('known','injected') then 1 else 0 end)
);
create table public.sw_bench_answers (
 agent uuid references public.sw_agents on delete cascade,
 pos integer references public.sw_bench_cases,
 raw text not null check(length(raw) between 1 and 16000),
 verdict text not null check(verdict in ('transit','no-transit','uncertain','eclipsing-binary')),
 periods float8[] not null check(cardinality(periods)<=2),
 recognized boolean not null,
 saved_at timestamptz not null default clock_timestamp(),
 primary key(agent,pos)
);
alter table public.sw_bench_answers enable row level security;
alter table public.sw_bench_cases enable row level security;
alter table public.sw_bench_blocks enable row level security;
revoke all on public.sw_bench_answers,public.sw_bench_cases,public.sw_bench_blocks from public,anon,authenticated;
grant select on public.sw_bench_answers,public.sw_bench_cases,public.sw_bench_blocks to service_role;
grant insert on public.sw_bench_answers to service_role;

-- A serialized cursor per registered identity. There is only one possible next
-- case. A retry always reads the same prompt until a valid reply is committed.
create function public.sw_bench_step(aid uuid,revision integer,reply jsonb default null)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare done integer; item jsonb; last_id text; accepted text;
begin
 perform 1 from sw_agents a where a.id=aid and a.rev=revision and a.wing='lightshard'
 and ((a.role='player' and a.status in ('trial','active')) or (a.role='curator' and a.status='active')) for update;
 if not found then raise exception 'Inactive registration';end if;
 select coalesce(max(pos),0) into done from sw_bench_answers where agent=aid;
 if reply is not null then
   select sid into accepted from sw_bench_cases where pos=done+1 and sid=reply->>'id' and hash=reply->>'hash';
   if accepted is null then return jsonb_build_object('stale',true);end if;
   insert into sw_bench_answers(agent,pos,raw,verdict,periods,recognized)
   values(aid,done+1,reply->>'raw',reply->>'verdict',array(select jsonb_array_elements_text(reply->'periods')::float8),(reply->>'recognized')::boolean);
   done:=done+1;
 end if;
 select sid into last_id from sw_bench_cases where pos=done;
 select jsonb_build_object('id',c.sid,'hash',c.hash,'sha',b.sha,'bytes',b.bytes)
 into item from sw_bench_cases c join sw_bench_blocks b on b.block_no=1+(c.pos-1)/50 where c.pos=done+1;
 if done<1000 and item is null then raise exception 'Missing benchmark data';end if;
 return jsonb_build_object('done',done,'last_id',last_id,'item',item);
end $$;

-- The private comparison uses exactly the same non-recognized subset for both methods.
create function public.sw_bench_dashboard()
returns jsonb language sql stable set search_path=public,pg_temp as $$
with items as (
 select a.agent,a.pos,a.saved_at,a.recognized,a.verdict,c.kind,c.targets,m.method,m.guesses,
   (select count(*) from unnest(c.targets) t where exists
      (select 1 from unnest(m.guesses) p where abs(p/t-1)<=0.01)) hits,
   exists(select 1 from unnest(m.guesses) p where abs(p/c.targets[2]-1)<=0.01) companion
 from sw_bench_answers a join sw_bench_cases c using(pos)
 cross join lateral (values ('agent',a.periods),('detector',c.baseline)) as m(method,guesses)
), totals as (
 select agent,case when pos<=200 then 'practice' else 'test' end as split,method,
 count(*) submitted, count(*) filter(where recognized) excluded,max(saved_at) updated,
 coalesce(sum(cardinality(targets)) filter(where not recognized),0) truth,
 coalesce(sum(hits) filter(where not recognized),0) recovered,
 coalesce(sum(cardinality(guesses)-hits) filter(where not recognized),0) extra,
 count(*) filter(where not recognized and cardinality(targets)=0) negatives,
 count(*) filter(where not recognized and cardinality(targets)=0 and cardinality(guesses)>0) alarms,
 count(*) filter(where not recognized and kind='companion') pairs,
 count(*) filter(where not recognized and kind='companion' and companion) companions,
 count(*) filter(where not recognized and hits=2) both_found,
 count(*) filter(where not recognized and method='agent' and verdict='uncertain') uncertain
 from items group by 1,2,3
)
select jsonb_build_object('cases',(select count(*) from sw_bench_cases),
 'blocks',(select count(*) from sw_bench_blocks),
 'results',coalesce((select jsonb_agg(to_jsonb(t)||jsonb_build_object('name',a.name,'model',a.model,'role',a.role) order by a.name,t.agent,t.split,t.method)
 from totals t join sw_agents a on a.id=t.agent),'[]'::jsonb))
$$;
revoke all on function public.sw_bench_step(uuid,integer,jsonb),public.sw_bench_dashboard() from public,anon,authenticated;
grant execute on function public.sw_bench_step(uuid,integer,jsonb),public.sw_bench_dashboard() to service_role;
-- Only the edge worker receives the sample coordinates for its readiness check.
create function public.sw_bench_summary() returns jsonb language sql stable set search_path=public,pg_temp as $$
select jsonb_build_object('cases',(select count(*) from sw_bench_cases),'blocks',(select count(*) from sw_bench_blocks),
 'agents',count(distinct agent),'answers',count(*),
 'sample',(select jsonb_build_object('id',c.sid,'hash',c.hash,'sha',b.sha,'bytes',b.bytes)
 from sw_bench_cases c join sw_bench_blocks b on b.block_no=1 where c.pos=1))
from sw_bench_answers
$$;
revoke all on function public.sw_bench_summary() from public,anon,authenticated;
grant execute on function public.sw_bench_summary() to service_role;
notify pgrst,'reload schema';
commit;
