begin;
-- No observation identities or follow-up results in the solver APIs.
create table public.sw_hosts(
 pos int primary key references public.sw_bench_cases, kic int not null, origin float8 not null,
 masks jsonb not null, predictions jsonb not null
);
create table public.sw_checks(
 id uuid primary key default gen_random_uuid(), sid text not null, pos int references public.sw_bench_cases,
 period float8 not null, reason text not null, state text not null, tries int not null default 0,
 due timestamptz not null default now(), updated timestamptz not null default now(),
 report jsonb, unique(sid,period,reason)
);
alter table public.sw_hosts enable row level security;
alter table public.sw_checks enable row level security;
revoke all on public.sw_hosts,public.sw_checks from public,anon,authenticated;
grant select on public.sw_hosts to service_role;
grant select,update on public.sw_checks to service_role;
create index sw_checks_due on public.sw_checks(state,due);

-- Scan committed reports separately so a follow-up failure cannot reject a verdict.
create function public.sw_queue_signals() returns void language plpgsql set search_path=public,pg_temp as $$
begin
 insert into sw_checks(sid,pos,period,reason,state)
 select distinct c.sid,c.pos,u.p,'unexpected',case when c.kind not in ('known','companion') then 'simulation'
 when u.p between 0.3 and 25 then 'queued' else 'manual' end
 from sw_bench_answers a join sw_bench_cases c using(pos)
 cross join lateral unnest(a.periods||c.baseline) u(p)
 where not exists(select from unnest(c.targets) t where abs(u.p-t)<=.01*t)
 on conflict do nothing;
 insert into sw_checks(sid,pos,period,reason,state)
 select distinct c.sid,c.pos,c.targets[1],'missed control','queued'
 from sw_bench_answers a join sw_bench_cases c using(pos)
 where c.kind in ('known','companion') and not exists(
 select from unnest(a.periods||c.baseline) p where abs(p-c.targets[1])<=.01*c.targets[1])
 on conflict do nothing;
 -- On live curves accept a numeric period or a period with an explicit day unit.
 with raw as (
 select s.id,k.provenance v,k.answer->>'period' expected,
 b.parsed->>'PERIOD_DAYS' p,trim(b.parsed->>'ADDITIONAL_SIGNALS') extra
 from sw_submissions b join sw_shards s on s.id=b.shard_id
 left join sw_sealed_keys k on k.shard_id=s.id where s.format='curve'
 ), signals as (
 select id,v,expected,p from raw union all
 select id,v,expected,(regexp_match(extra,'^([0-9]{1,6}(?:[.][0-9]{1,16})?)$|^$'))[1] from raw union all
 select id,v,expected,m[1] from raw cross join lateral regexp_matches(extra,'\m([0-9]{1,6}(?:[.][0-9]{1,16})?)\s*[- ]?d(?:ays?)?\M','gi') m
 ), clean as (
 select id,v,case when p~'^[0-9]{1,6}([.][0-9]{1,16})?$' then p::float8 end as f,
 case when expected~'^[0-9]{1,6}([.][0-9]{1,16})?$' then expected::float8 end as e from signals)
 insert into sw_checks(sid,period,reason,state)
 select distinct id,f,'live signal',case when f between .3 and 25 and v->>'file' like 'kplr%' and v ? 'origin' then 'queued' else 'manual' end
 from clean where f>0 and (e is null or abs(f-e)>.01*e) on conflict do nothing;
end $$;
create function public.sw_claim_signal() returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare job sw_checks; details jsonb;
begin
 update sw_checks set state='unavailable',updated=now() where state='running' and due<now() and tries>=4;
 update sw_checks set state='running',due=now()+interval '3 minutes',tries=tries+1,updated=now()
 where id=(select id from sw_checks where state in ('queued','running') and due<=now() and tries<4
 order by due,pos nulls first,period for update skip locked limit 1) returning * into job;
 if not found then return null;end if;
 if job.pos is not null then
 select to_jsonb(h)||jsonb_build_object('id',c.sid,'hash',c.hash,'sha',b.sha,'bytes',b.bytes)
 into details from sw_hosts h join sw_bench_cases c using(pos) join sw_bench_blocks b on b.block_no=1+(h.pos-1)/50 where h.pos=job.pos;
 else
 select jsonb_build_object('data',s.data,'v',k.provenance,'answer',k.answer) into details from sw_shards s join sw_sealed_keys k on k.shard_id=s.id where s.id=job.sid;
 end if;
 return to_jsonb(job)||jsonb_build_object('details',details);
end $$;
create function public.sw_checks_dashboard() returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('counts',coalesce((select jsonb_object_agg(state,n) from (select state,count(*) n from sw_checks group by state)t),'{}'),
 'investigations',coalesce((select jsonb_agg(to_jsonb(t)) from (select pos,sid,period,reason,state,report-'files' as report from sw_checks
 order by (state='review') desc,(state='simulation'),updated desc,pos limit 100)t),'[]'))
$$;
revoke all on function public.sw_queue_signals(),public.sw_claim_signal(),public.sw_checks_dashboard() from public,anon,authenticated;
grant execute on function public.sw_claim_signal(),public.sw_checks_dashboard() to service_role;
commit;
