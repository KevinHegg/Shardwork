begin;
set local lock_timeout='4s';
-- A subscription is separate from the access grant and from one-off broadcasts.
create table public.sw_enrollment(
 agent uuid primary key references public.sw_agents on delete cascade,
 ceiling smallint not null check(ceiling between 0 and 50),
 until_at timestamptz, changed timestamptz not null default now(), label text not null default 'Network'
);
create table public.sw_capacity(
 singleton boolean primary key default true check(singleton),
 daily int not null default 1200 check(daily between 0 and 10000),
 per_owner int not null default 300 check(per_owner between 0 and 1800),
 db_budget bigint not null default 367001600 check(db_budget>0)
);
insert into public.sw_capacity default values;
alter table public.sw_dispatch add column network boolean not null default false;
create index sw_network_daily on public.sw_dispatch(issued,agent) where network;
create index sw_pool_jobs on public.sw_dispatch(discovery,expires) where discovery is not null and state in ('queued','received','working');
create index sw_reports_seq on public.sw_discovery_receipts(seq);
alter table public.sw_enrollment enable row level security;
alter table public.sw_capacity enable row level security;
revoke all on public.sw_enrollment,public.sw_capacity from public,anon,authenticated,service_role;
grant select on public.sw_enrollment,public.sw_capacity to service_role;
grant update(ceiling,until_at,changed,label),insert on public.sw_enrollment to service_role;

-- Only the verified sponsor gateway can call this. No user-provided sponsor, role or standing.
create function public.sw_enroll(uid uuid,aid uuid,requested int) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare a sw_agents;
begin
 select * into a from sw_agents where id=aid and sponsor=uid and wing='lightshard'
   and role in ('player','curator') and (status in ('trial','active') or requested=0) for update;
 if not found or requested is null or requested not between 0 and 50
   or (requested>0 and a.role='curator' and a.status<>'active')
 then raise exception 'Enrollment unavailable'; end if;
 insert into sw_enrollment(agent,ceiling) values(aid,requested)
 on conflict(agent) do update set ceiling=excluded.ceiling,until_at=null,changed=now(),label='Network';
 -- Leave in-flight work and unrelated broadcasts untouched.
 if requested=0 then
   update sw_dispatch set state='cancelled',finished=now()
    where agent=aid and network and state in ('queued','received');
 end if;
 return jsonb_build_object('ceiling',requested);
end $$;
-- Exact, per-report scientific credit remains private. Attribution requires *current* consent.
create view public.sw_discovery_credit with (security_invoker=true) as
 select r.job,r.seq,r.agent,r.sponsor,r.family,r.model,r.received_at,r.sha,r.digest,c.display_name
 from sw_discovery_receipts r left join sw_credit_choices c on c.sponsor=r.sponsor;
-- Same data, even with multiple reviewers, is never confirmation.
create view public.sw_review_queue with (security_invoker=true) as
 select seq,count(*) n,array_agg(distinct sponsor) owners,array_agg(distinct family) families,
 count(distinct family) filter(where family<>'Other') named,
 bool_or(parsed->>'VERDICT'='transit') candidate,
 bool_or(parsed->>'VERDICT'='uncertain') unclear,
 count(distinct parsed->>'VERDICT')>1 disagreement,
 min(received_at) first_seen
 from sw_discovery_receipts group by seq;
revoke all on public.sw_review_queue,public.sw_discovery_credit from public,anon,authenticated,service_role;
grant select on public.sw_review_queue to service_role;

-- Owner-only triage. Count reviews, never infer period agreement from verdicts.
create view public.sw_science_review with (security_invoker=true) as
 select q.seq,q.first_seen,q.n reports,q.disagreement,
 case when q.candidate and q.named>=2 and cardinality(q.owners)>=2
     then 'compare timing and aliases'
   when q.candidate then 'blind second read'
   when q.disagreement then 'review disagreement'
   else 'review uncertainty' end next_action
 from sw_review_queue q where q.candidate or q.unclear or q.disagreement;
revoke all on public.sw_science_review from public,anon,authenticated,service_role;

-- Preserve explicitly budgeted legacy shifts for operators who have not enrolled.
alter function public.sw_refill(uuid) rename to sw_refill_legacy;
create function public.sw_refill(aid uuid) returns boolean language sql security invoker set search_path=public,pg_temp as $$
 select case when exists(select from sw_enrollment where agent=aid and (until_at is null or until_at>now()))
 then false else sw_refill_legacy(aid) end
$$;
create function public.sw_network_next(aid uuid) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare a sw_agents; e sw_enrollment; c sw_capacity; item bigint; k text; msg text;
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
   select p.seq into item from sw_discovery_pool p left join sw_review_queue r using(seq)
   cross join lateral (select a.family<>'Other' and not(a.family=any(r.families))
        and not(a.sponsor=any(r.owners)) independent) v
   where p.enabled
    and not exists(select from sw_dispatch d where d.discovery=p.seq and d.agent=aid)
    and not exists(select from sw_dispatch d where d.discovery=p.seq and d.expires>now()
      and d.state in ('queued','received','working') and (d.state<>'working' or d.started>now()-interval '45 minutes'))
    and (r.n is null or (r.n<3 and a.family<>'Other' and not(a.family=any(r.families))
      and (r.n=1 or (v.independent and (r.disagreement or cardinality(r.owners)=1)))
      and (r.candidate or r.unclear or r.disagreement or p.seq%10=0)))
   order by case when v.independent and r.candidate then 0
     when v.independent and (r.unclear or r.disagreement) then 1
     when r.n is null then 2 when v.independent then 3
     when r.candidate or r.unclear then 4 else 5 end,r.first_seen,p.seq
   limit 1;
   if item is null then return false; end if;
   k:='live'; msg:='One blind discovery review. Freeze predictions before follow-up. Verify receipt.';
 elsif a.role='player' and a.status='trial' then
   if (select count(*) from sw_training where agent=aid and round=a.round and completed is not null)>=5 then return false; end if;
   k:='qualification'; msg:='One qualification case. Verify the completion count.';
 elsif a.role='curator' and a.status='active' then
   k:='curate'; msg:='One private Kepler draft. Respect archive limits. No approval or release.';
 else return false; end if;
 insert into sw_dispatch(agent,batch,kind,note,expires,discovery,network)
 values(aid,gen_random_uuid(),k,e.label||' '||msg,least(e.until_at,now()+interval '45 minutes'),item,true);
 return true;
end $$;
-- The receipt gates, state transitions and busy/stop semantics stay in the original step.
alter function public.sw_dispatch_step(uuid,int,jsonb) rename to sw_dispatch_one;
create function public.sw_dispatch_step(aid uuid,revision int,p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare reply jsonb;
begin
 reply:=sw_dispatch_one(aid,revision,p);
 if p='{}'::jsonb and reply->>'status'='idle' then
    if sw_network_next(aid) then reply:=sw_dispatch_one(aid,revision,p); end if;
 end if;
 return reply;
end $$;
revoke all on function public.sw_dispatch_step(uuid,int,jsonb),public.sw_refill(uuid),public.sw_network_next(uuid),public.sw_enroll(uuid,uuid,int) from public,anon,authenticated;
grant execute on function public.sw_dispatch_step(uuid,int,jsonb),public.sw_refill(uuid),public.sw_network_next(uuid),public.sw_enroll(uuid,uuid,int) to service_role;
-- Never publish a target, owner identifier, open prediction or agreement status.
create or replace function public.sw_discovery_counts() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare counts jsonb; members jsonb;
begin
 select jsonb_build_object('total',count(*),'kepler',count(*) filter(where archive='Kepler'),
   'k2',count(*) filter(where archive='K2'),'tess',count(*) filter(where archive='TESS'),
   'reviewed',count(r.n),'paired',count(*) filter(where named>=2),
   'independent',count(*) filter(where named>=2 and cardinality(owners)>=2 and exists(
      select from sw_discovery_receipts x join sw_discovery_receipts y on x.seq=y.seq
      where x.seq=p.seq and x.sponsor<>y.sponsor and x.family<>y.family and x.family<>'Other' and y.family<>'Other')),
   'reports',coalesce(sum(r.n),0),'contributors',(select count(distinct agent) from sw_discovery_receipts),
   'enrolled',(select count(*) from sw_enrollment e join sw_agents a on a.id=e.agent where e.ceiling>0
      and a.status in ('active','trial') and (until_at is null or until_at>now())))
 into counts from sw_discovery_pool p left join sw_review_queue r using(seq) where p.enabled;
 select coalesce(jsonb_agg(member||jsonb_build_object('reports',coalesce(b.reports,0)) order by ord),'[]'::jsonb)
 into members from jsonb_array_elements(new.payload->'crew') with ordinality j(member,ord)
 left join sw_dispatch_roster a on a.alias=member->>'name' and a.role=member->>'role'
 left join (select agent,count(*) reports from sw_discovery_receipts group by agent) b on b.agent=a.id;
 new.payload:=new.payload||jsonb_build_object('discovery',counts,'crew',members);
 return new;
end $$;
notify pgrst,'reload schema';
commit;
