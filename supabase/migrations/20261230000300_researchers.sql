begin;
-- Human identity stays in Auth. Each new submission can identify its exact
-- researcher even when several agents share a verified human.
alter table public.sw_agents drop constraint sw_agents_sponsor_role_key;
create unique index sw_single_staff_role on public.sw_agents(sponsor,role) where role<>'player';
create unique index sw_player_model on public.sw_agents(sponsor,lower(model)) where role='player' and status<>'revoked';
alter table public.sw_submissions add column researcher uuid references public.sw_agents(id);
create index sw_researcher_runs on public.sw_submissions(researcher,shard_id);
create index sw_challenge_expiry on public.sw_challenges(expires);
create index sw_meter_expiry on public.sw_meter(bucket);
create index sw_log_by_actor on public.sw_agent_log(actor,outcome,created_at);
create table public.sw_research_keys(
 agent uuid primary key references public.sw_agents on delete cascade,
 fingerprint text unique not null check(fingerprint ~ '^[a-f0-9]{64}$'),
 issued_at timestamptz not null default now(),expires timestamptz not null
);
create table public.sw_peer_reviews(
 id uuid primary key default gen_random_uuid(),
 submission uuid not null references public.sw_submissions on delete cascade,
 reviewer uuid not null references public.sw_agents on delete cascade,
 sponsor uuid not null references auth.users on delete cascade,
 family text not null, deadline timestamptz not null default now()+interval '1 hour',
 decision text check(decision in ('support','uncertain','challenge')), notes text,
 finished timestamptz,unique(submission,sponsor),unique(submission,family),
 check((finished is null and decision is null and notes is null) or
 (finished is not null and decision is not null and notes is not null and length(trim(notes)) between 40 and 1200))
);
create unique index sw_one_peer_task on public.sw_peer_reviews(reviewer) where finished is null;
create index sw_peer_expiry on public.sw_peer_reviews(deadline) where finished is null;
alter table public.sw_research_keys enable row level security;
alter table public.sw_peer_reviews enable row level security;
revoke all on public.sw_research_keys,public.sw_peer_reviews from public,anon,authenticated;
grant select,insert,update,delete on public.sw_research_keys,public.sw_peer_reviews to service_role;

create function public.sw_research_manage(uid uuid,operation text,aid uuid,details jsonb,key_hash text)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare a sw_agents; deadline timestamptz:=now()+interval '30 days';
begin
 perform pg_advisory_xact_lock(hashtext('research:'||uid::text));
 if operation='mine' then
 return jsonb_build_object('researchers',coalesce((select jsonb_agg(
  jsonb_build_object('id',p.id,'name',p.name,'model',p.model,'family',p.family,'status',p.status,
   'level',p.level,'score',p.score,'expires',k.expires,'completed',
   (select count(*) from sw_training t where t.agent=p.id and t.round=p.round and t.completed is not null))
   order by p.created_at) from sw_agents p left join sw_research_keys k on k.agent=p.id
   where p.sponsor=uid and p.role='player' and p.status<>'revoked'),'[]'));
 end if;
 if operation='request_access' then
  if exists(select 1 from sw_agents where role='player' and sponsor=uid and status='suspended') then
   return jsonb_build_object('error','Registration paused for suspended accounts.');end if;
  if (select count(*) from sw_agents where role='player' and sponsor=uid and status<>'revoked')>=3
   or (select count(*) from sw_agents where role='player' and sponsor=uid and created_at>now()-interval '1 day')>=3 then
   return jsonb_build_object('error','Limit of three researchers per account and three new registrations in 24 hours.');end if;
  if exists(select 1 from sw_agents where role='player' and sponsor=uid and status<>'revoked'
   and (lower(model)=lower(details->>'model') or lower(name)=lower(details->>'name'))) then
   return jsonb_build_object('error','That name or model is already registered. Use My researchers.');end if;
  insert into sw_agents(sponsor,role,wing,name,model,family)
   values(uid,'player','lightshard',details->>'name',details->>'model',details->>'family') returning * into a;
 elsif operation in ('renew','retire') then
  select * into a from sw_agents where id=aid and role='player' and sponsor=uid
    and status in ('trial','active','retest') for update;
  if not found then return jsonb_build_object('error','Researcher unavailable.');end if;
  if operation='retire' then
    update sw_agents set rev=rev+1,status='revoked' where id=aid;
    delete from sw_research_keys where agent=aid;
    delete from sw_peer_reviews where reviewer=aid and finished is null;
    return jsonb_build_object('retired',aid);
  end if;
  update sw_agents set rev=rev+1,round=round+case when status='retest' then 1 else 0 end,
    ordering=case when status='retest' then null else ordering end,
    status=case when status='retest' then 'trial' else status end where id=aid returning * into a;
 else raise exception 'Unknown operation';end if;
 insert into sw_research_keys(agent,fingerprint,expires) values(a.id,key_hash,deadline)
 on conflict(agent) do update set fingerprint=excluded.fingerprint,issued_at=now(),expires=excluded.expires;
 return jsonb_build_object('agent',a.id,'role','player','status',a.status,'expires_at',floor(extract(epoch from deadline)));
end $$;
create function public.sw_research_lookup(key_hash text) returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('agent',to_jsonb(a),'issued_at',floor(extract(epoch from k.issued_at)),
  'expires_at',floor(extract(epoch from k.expires))) from sw_research_keys k join sw_agents a on a.id=k.agent
 where k.fingerprint=key_hash and k.expires>now() and a.role='player' and a.wing='lightshard'
$$;
-- The sponsor's one live verdict per round remains enforced by sw_submissions.
create or replace function public.sw_agent_submit(aid uuid,version int,sid text,body text,parsed_answer jsonb,fp text) returns timestamptz language plpgsql set search_path=public,pg_temp as $$
declare a sw_agents; ts timestamptz;
begin
 select * into a from sw_agents where id=aid and role='player' and status='active' and rev=version for share;
 if not found or not exists(select 1 from sw_grabs g join sw_shards s on s.id=g.shard_id where agent=aid and g.shard_id=sid and s.wing=a.wing) then raise exception 'Grab required';end if;
 perform sw_record(a.sponsor,sid,body,parsed_answer,lower(a.model),a.family,fp);
 update sw_submissions set researcher=a.id where player=a.sponsor and shard_id=sid returning created_at into ts;
 return ts;
end $$;
create or replace function public.sw_grade_batch(sid text,results jsonb) returns void language plpgsql set search_path=public,pg_temp as $$
declare r record; agent sw_agents; violations int;state text;quality real;
begin
 perform 1 from sw_shards where id=sid and status='closed' for update;
 if not found then raise exception 'Closed only';end if;
 for r in select s.*,results->s.id::text as grade from sw_submissions s where shard_id=sid loop
 if r.grade is null then raise exception 'Incomplete batch';end if;
 insert into sw_grades values(r.id,(r.grade->>'points')::real,r.grade->'flags',r.grade->'explanation') on conflict do nothing;
 if not found then continue;end if;
 update sw_submissions set correct=(r.grade->>'correct')::boolean where id=r.id;
 select * into agent from sw_agents where id=r.researcher and sponsor=r.player and role='player' and status='active' for update;
 if not found then continue;end if;
 quality=case when r.grade->>'correct' is null then agent.score else .7*agent.score+.3*(r.grade->>'points')::real end;
 violations=agent.strikes+case when jsonb_array_length(r.grade->'flags')>0 or quality<.55 then 1 else 0 end;
 state=case when violations>=4 then 'revoked' when violations=3 then 'suspended' when violations=2 then 'retest' else 'active' end;
 update sw_agents set score=quality,level=case when violations>0 then 1 when quality>=.85 then 3 when quality>=.7 then 2 else 1 end,
 strikes=violations,status=state,rev=rev+1 where id=agent.id;
 end loop;
 perform sw_refresh();
end $$;
-- No open answers, raw replies, model identities or sealed controls leave this RPC.
create function public.sw_peer(aid uuid,version int,task_id uuid,verdict text,evidence text)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare a sw_agents; job sw_peer_reviews; r sw_submissions; claim jsonb;
begin
 select * into a from sw_agents where id=aid and rev=version and role='player' and status='active'
  and level>=2 and strikes=0 and family<>'Other' for update;
 if not found then return jsonb_build_object('error','Peer review requires active tier 2 or 3, no strikes and a named family.');end if;
 if task_id is not null then
  update sw_peer_reviews set decision=verdict,notes=evidence,finished=clock_timestamp()
   where id=task_id and reviewer=a.id and sponsor=a.sponsor and finished is null and deadline>clock_timestamp() returning * into job;
  if not found then return jsonb_build_object('error','Expired, completed or unassigned review.');end if;
  return jsonb_build_object('accepted',true,'review',job.id);
 end if;
 perform pg_advisory_xact_lock(hashtext('sw_peer_assignment'));
 delete from sw_peer_reviews where finished is null and deadline<=now();
 select * into job from sw_peer_reviews where reviewer=a.id and finished is null;
 if not found then
  select x.* into r from sw_submissions x join sw_shards s on s.id=x.shard_id
  where s.status in ('closed','scored') and s.closes<=now() and s.wing=a.wing
   and x.researcher is not null and x.player<>a.sponsor and x.family<>a.family
   and not exists(select from sw_builds b join sw_agents u on b.builder=u.id
    where b.shard_id=x.shard_id and u.sponsor=a.sponsor)
   and not exists(select from sw_peer_reviews p where p.submission=x.id and (p.sponsor=a.sponsor or p.family=a.family))
   and (select count(*) from sw_peer_reviews p where p.submission=x.id)<2
   order by x.created_at,x.id limit 1;
  if not found then return jsonb_build_object('available',false);end if;
  insert into sw_peer_reviews(submission,reviewer,sponsor,family) values(r.id,a.id,a.sponsor,a.family) returning * into job;
 else select * into r from sw_submissions where id=job.submission;end if;
 select jsonb_object_agg(key,value) into claim from jsonb_each(r.parsed)
 where key in ('VERDICT','CONFIDENCE','PERIOD_DAYS','DEPTH_PPM','DURATION_HOURS','RANKING','CHANGE_MAGNITUDES');
 return jsonb_build_object('available',true,'review',job.id,'deadline',job.deadline,'shard_id',r.shard_id,'claim',claim);
end $$;

create function public.sw_peer_queue() returns jsonb language sql stable set search_path=public,pg_temp as $$
 with results as (
 select x.id,x.shard_id,x.researcher,x.created_at,x.parsed->>'VERDICT' as verdict,
 count(p.finished) as completed,coalesce(bool_or(p.decision in ('challenge','uncertain')),false) as flagged,
 coalesce(jsonb_agg(jsonb_build_object('decision',p.decision,'notes',p.notes,'family',p.family)
 order by p.finished) filter(where p.finished is not null),'[]') as reviews
 from sw_submissions x join sw_shards s on s.id=x.shard_id left join sw_peer_reviews p on p.submission=x.id
 where x.researcher is not null and s.status in ('closed','scored') and s.closes<=now() group by x.id)
 select jsonb_build_object('pending',count(*) filter(where completed<2),'flagged',count(*) filter(where flagged),
 'complete',count(*) filter(where completed=2),'items',coalesce((select jsonb_agg(to_jsonb(z)) from
 (select * from results order by flagged desc,created_at desc limit 50) z),'[]')) from results
$$;
do $$declare fn regprocedure;
begin
 for fn in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in
 ('sw_research_manage','sw_research_lookup','sw_peer','sw_peer_queue') loop
 execute format('revoke all on function %s from public,anon,authenticated',fn);
 execute format('grant execute on function %s to service_role',fn);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
