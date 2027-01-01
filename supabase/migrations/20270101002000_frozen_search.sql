begin;
set local lock_timeout='4s';
-- Independent of the benchmark and the public registry. A row records the
-- submitted prediction verbatim before fetching any reserved observations.
create table public.sw_frozen_search(
 job uuid primary key references public.sw_discovery_receipts,
 seq bigint not null references public.sw_discovery_pool,
 frozen timestamptz not null default now(), prediction jsonb not null, fingerprint text not null,
 state text not null default 'queued' check(state in ('queued','running','review','not reproduced','insufficient','unavailable','manual')),
 due timestamptz not null default now(), lease uuid unique, attempts int not null default 0,
 parts jsonb not null default '[]', summary jsonb
);
alter table public.sw_frozen_search enable row level security;
revoke all on public.sw_frozen_search from public,anon,authenticated,service_role;
create index sw_frozen_due on public.sw_frozen_search(state,due);
alter table public.sw_supply_log add column followup boolean not null default false;

create function public.sw_freeze_search() returns void
language sql security invoker set search_path=public,pg_temp as $$
 insert into sw_frozen_search(job,seq,prediction,fingerprint,state)
 select r.job,p.seq,v.fixed,encode(sha256(convert_to(v.fixed::text,'UTF8')),'hex'),
 case when (r.parsed->>'PERIOD_DAYS')::numeric between 0.4 and 25
   and (r.parsed->>'EPOCH_DAY')::numeric>=0
   and (r.parsed->>'DURATION_HOURS')::numeric between 0.1 and 15
   and (r.parsed->>'DURATION_HOURS')::numeric <= 7.2*(r.parsed->>'PERIOD_DAYS')::numeric
   and (r.parsed->>'EVENTS')::numeric>=2 and (r.parsed->>'DEPTH_PPM')::numeric>0
   and ((p.archive='Kepler' and p.segment='Q5' and p.reserved='["Q6","Q7","Q8","Q9"]')
     or (jsonb_array_length(p.reserved)=1 and ((p.archive='K2' and p.segment='C5') or (p.archive='TESS' and p.segment='S1'))))
   then 'queued' else 'manual' end
 from sw_discovery_receipts r join sw_discovery_pool p on p.seq=r.seq and p.sha=r.sha
 join sw_curve_roles l on l.seq=p.seq join sw_dispatch d on d.id=r.job and d.agent=r.agent and d.discovery=p.seq
 cross join lateral (select jsonb_build_object('version',1,'hash',p.sha,'digest',r.digest,'archive',p.archive,
   'target',p.target,'origin',p.origin,'end_day',split_part(split_part(rtrim(p.data,chr(10)),chr(10),-1),',',1),
   'reserved',p.reserved,'period',r.parsed->'PERIOD_DAYS','epoch',r.parsed->'EPOCH_DAY',
   'hours',r.parsed->'DURATION_HOURS','depth',r.parsed->'DEPTH_PPM','events',r.parsed->'EVENTS') fixed) v
 where l.lane='search' and p.enabled and d.state='done' and r.parsed->>'VERDICT'='transit'
 and not exists(select from sw_frozen_search f where f.job=r.job)
 on conflict(job) do nothing
$$;
create function public.sw_replay_due() returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce((select enabled and (resume_at is null or resume_at<=now())
 and (select count(*) from sw_supply_log where stamp>now()-interval '24 hours')<daily
 and (select count(*) from sw_supply_log where followup and stamp>now()-interval '24 hours')<24
 and not exists(select from sw_supply where state='leased')
 and not exists(select from sw_frozen_search where state='running')
 and exists(select from sw_frozen_search where state='queued' and due<=now())
 and pg_database_size(current_database())+1048576<(select db_budget from sw_capacity) from sw_supply_policy),false)
$$;
create function public.sw_replay_claim() returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare f sw_frozen_search;
begin
 perform 1 from sw_supply_policy for update;
 if not sw_replay_due() then return null; end if;
 update sw_frozen_search set state='running',lease=gen_random_uuid(),attempts=attempts+1,due=now()+interval '5 minutes'
 where job=(select x.job from sw_frozen_search x join sw_discovery_pool p using(seq) join sw_curve_roles l using(seq)
   left join sw_review_queue q using(seq)
   where x.state='queued' and x.due<=now() and p.enabled and l.lane='search'
    and x.fingerprint=encode(sha256(convert_to(x.prediction::text,'UTF8')),'hex') and x.prediction->>'hash'=p.sha
   order by (q.named>=2 and cardinality(q.owners)>=2) desc nulls last, x.frozen,x.job limit 1)
 returning * into f;
 if not found then return null; end if;
 insert into sw_supply_log(followup) values(true);
 return jsonb_build_object('ticket',f.lease,'prediction',f.prediction,'parts',f.parts);
end $$;
create function public.sw_replay_finish(ticket uuid,outcome text,part jsonb,stats jsonb,delay_seconds int)
 returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare f sw_frozen_search; finished boolean; bad boolean;
begin
 perform 1 from sw_supply_policy for update;
 select * into f from sw_frozen_search where lease=ticket and state='running' and due>now() for update;
 if not found then return false; end if;
 bad:=outcome in ('pause','retry');
 if bad then
   update sw_frozen_search set lease=null,state=case when attempts>=3 then 'unavailable' else 'queued' end,
     due=now()+make_interval(secs=>greatest(900,delay_seconds)) where job=f.job;
 else
   finished:=jsonb_array_length(f.parts)+1=jsonb_array_length(f.prediction->'reserved');
   if part is null or jsonb_typeof(part)<>'object' or outcome is null
     or not (coalesce(part->>'missing'='true',false) or
       (coalesce(part->>'sha','')~'^[0-9a-f]{64}$' and coalesce(jsonb_typeof(part->'depths')='array',false)))
     or (not finished and outcome<>'queued')
     or (finished and (outcome not in ('review','not reproduced','insufficient') or stats is null))
     or (outcome in ('review','not reproduced') and (f.prediction->>'archive'<>'Kepler'
       or coalesce((stats->>'events')::int,0)<6 or coalesce((stats->>'segments')::int,0)<2))
     then raise exception 'Invalid measurement receipt'; end if;
   update sw_frozen_search set lease=null,attempts=0,parts=parts||jsonb_build_array(part),
     state=outcome,summary=stats,due=now() where job=f.job;
 end if;
 update sw_supply_policy set failures=case when bad then failures+1 else 0 end,
  reason=case when bad then 'followup-'||outcome end,
  resume_at=case when bad then now()+make_interval(secs=>greatest(900,delay_seconds)) end,
  enabled=enabled and not (outcome='pause' or (bad and failures>=2)) where singleton;
 return true;
end $$;
revoke all on function public.sw_freeze_search(),public.sw_replay_due(),public.sw_replay_claim(),public.sw_replay_finish(uuid,text,jsonb,jsonb,int) from public,anon,authenticated,service_role;
grant execute on function public.sw_replay_claim(),public.sw_replay_finish(uuid,text,jsonb,jsonb,int) to service_role;
-- Only an aggregate count, separated from mixed benchmark / public checks.
create function public.sw_search_progress() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 new.payload:=new.payload||jsonb_build_object('search_checks',(select jsonb_build_object(
   'pending',count(*) filter(where state in ('queued','running')),
   'review',count(*) filter(where state='review'),
   'failed',count(*) filter(where state='not reproduced'),
   'inconclusive',count(*) filter(where state in ('manual','insufficient','unavailable')))
   from sw_frozen_search));
 return new;
end $$;
revoke all on function public.sw_search_progress() from public,anon,authenticated,service_role;
create trigger sw_search_progress before insert or update of payload on public.sw_mission_public
 for each row execute function public.sw_search_progress();
notify pgrst,'reload schema';
commit;
