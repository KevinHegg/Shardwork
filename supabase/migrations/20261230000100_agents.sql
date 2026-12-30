begin;
alter table public.sw_agent_log add column role text, add column version text, add column summary jsonb, add column request_id uuid;
create table public.sw_root(
 id int primary key check(id=1), owner_id uuid references auth.users,
 owner_email_hash text, passkey jsonb, recovery text[] default '{}',
 signing text not null default (gen_random_uuid()::text || gen_random_uuid()::text),
 scheduler text not null default (gen_random_uuid()::text || gen_random_uuid()::text)
);
insert into public.sw_root(id) values(1);
create table public.sw_challenges(
 nonce text primary key, sponsor uuid not null references auth.users on delete cascade,
 action_hash text not null, expires timestamptz not null default now()+interval '3 minutes'
);
create table public.sw_invites(
 hash text primary key, role text not null check(role in ('curator','registry','scorer')),
 name text not null,model text not null,family text not null,sponsor uuid not null references auth.users on delete cascade,
 wing text not null,expires timestamptz not null, redeemed timestamptz
);
create table public.sw_agents(
 id uuid primary key default gen_random_uuid(), sponsor uuid not null references auth.users on delete cascade,
 role text not null check(role in ('player','curator','registry','scorer')),
 name text not null,model text not null,family text not null,wing text not null check(wing in ('lightshard','inkshard')),
 status text not null default 'trial' check(status in ('trial','active','retest','suspended','revoked')),
 level smallint not null default 0, score real not null default 0, rev int not null default 1,
 strikes int not null default 0, round int not null default 1,
 invite text references public.sw_invites, created_at timestamptz default now(),last_at timestamptz,
 unique(sponsor,role)
);
create table public.sw_training(
 agent uuid references public.sw_agents on delete cascade, round int, pos int,
 id text unique not null, task jsonb not null, key jsonb not null, outcome jsonb, raw text, evidence text,
 grabbed timestamptz default now(), completed timestamptz,primary key(agent,round,pos)
);
create index sw_training_evidence on public.sw_training(evidence);
create table public.sw_grabs(
 agent uuid references public.sw_agents on delete cascade, shard_id text references public.sw_shards,
 grabbed timestamptz default clock_timestamp(), primary key(agent,shard_id)
);
create table public.sw_builds(
 shard_id text primary key references public.sw_shards, builder uuid references public.sw_agents,
 report jsonb not null, files jsonb not null default '[]', checklist jsonb, source text not null,
 difficulty text not null, resolution jsonb, created_at timestamptz default now()
);
create table public.sw_tasks(
 id uuid primary key default gen_random_uuid(),parent text references public.sw_shards, reasons jsonb not null,
 predictions jsonb not null default '[]',status text default 'queued', child text references public.sw_shards,unique(parent)
);
create table public.sw_meter(actor text,bucket timestamptz,n int not null,primary key(actor,bucket));
create table public.sw_grades(
 submission uuid primary key references public.sw_submissions on delete cascade,
 points real not null,flags jsonb not null, explanation jsonb not null
);
create table public.sw_science(
 shard_id text primary key references public.sw_shards, reviewed boolean default false,packet jsonb not null
);
alter table public.sw_registry add column packet jsonb,add column revision int not null default 1;
alter table public.sw_calibration add column quality real;
alter table public.sw_agents add column ordering text[], add column fingerprint jsonb;
alter table public.sw_builds add column additional_provenance jsonb;
alter table public.sw_training add column signature jsonb;
create sequence public.sw_no start 9;
grant usage on sequence public.sw_no to service_role;
do $$declare t text;
begin
 foreach t in array array['root','challenges','invites','agents','training','grabs','builds','tasks','meter','grades','science'] loop
 execute format('alter table public.sw_%s enable row level security',t);
 execute format('revoke all on public.sw_%s from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.sw_%s to service_role',t);
 end loop;
end $$;
create function public.sw_limit(who text,cap int) returns boolean language plpgsql set search_path=public,pg_temp as $$
declare v int;
begin
 delete from sw_meter where bucket<now()-interval '10 minutes';
 delete from sw_challenges where expires<now();
 insert into sw_meter values(who,date_trunc('minute',now()),1)
 on conflict(actor,bucket) do update set n=sw_meter.n+1 returning n into v;
 return v<=cap;
end $$;
create function public.sw_redeem(code text,uid uuid,declared text,model_name text,fam text) returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare invitation sw_invites; a sw_agents;
begin
 update sw_invites set redeemed=now() where hash=code and sponsor=uid and name=declared and model=model_name and family=fam and expires>now() and redeemed is null returning * into invitation;
 if not found then raise exception 'Invite invalid';end if;
 insert into sw_agents(sponsor,name,role,model,family,wing,invite,status) values(uid,declared,invitation.role,model_name,fam,invitation.wing,code,'active') returning * into a;
 return to_jsonb(a);
end $$;
create function public.sw_next(wing_name text, parent_id text) returns text language plpgsql set search_path=public,pg_temp as $$
declare num text; suffix int;
begin
 if parent_id is null then
 num=nextval('sw_no')::text;return wing_name||'-'||lpad(num,greatest(3,length(num)),'0');
 end if;
 perform 1 from sw_shards where id=parent_id and wing=wing_name and status in ('closed','scored');
 if not found then raise exception 'No closed parent';end if;
 select count(*) into suffix from sw_shards where parent=parent_id;
 if suffix>=25 then raise exception 'Suffix exhausted';end if;
 return parent_id||chr(98+suffix);
end $$;
create function public.sw_store_draft(builder_id uuid,payload jsonb,secret_record jsonb,build jsonb) returns text language plpgsql set search_path=public,pg_temp as $$
declare sid text=payload->>'id';
begin
 perform 1 from sw_agents where id=builder_id and role='curator' and status='active' and wing=payload->>'wing' for share;
 if not found then raise exception 'Builder unavailable';end if;
 insert into sw_shards(id,wing,format,kind,parent,question,data,prompt,hash) values(sid,payload->>'wing',payload->>'format',payload->>'kind',payload->>'parent',payload->>'question',payload->>'data',payload->>'prompt',payload->>'hash');
 insert into sw_sealed_keys values(sid,secret_record->'answer',secret_record->'provenance');
 insert into sw_builds(shard_id,builder,report,files,source,difficulty) values(sid,builder_id,build->'report',build->'files',build->>'source',build->>'difficulty');
 update sw_tasks set child=sid,status='drafted' where parent=payload->>'parent';
 return sid;
end $$;
create function public.sw_publish_gate() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if new.status in ('approved','published') and old.status is distinct from new.status then
 if not exists(select 1 from sw_builds b join sw_sealed_keys k on b.shard_id=k.shard_id where b.shard_id=new.id
 and b.report->>'hash'=new.hash and b.report->>'passed'='true' and k.answer is not null and k.provenance is not null
 and b.checklist @> '{"selection":true,"blind":true,"identity":true,"images":true,"rubric":true,"portfolio":true}'::jsonb)
 or (new.status='published' and (exists(select 1 from sw_builds where shard_id=new.id and training_class is not null) or old.status<>'approved' or new.opens is null or new.closes is null)) or (new.status='approved' and old.status<>'draft') then raise exception 'Review required';end if;
 end if;return new;
end $$;
create trigger sw_review before update of status on public.sw_shards for each row execute function public.sw_publish_gate();
create function public.sw_independent() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if exists(select 1 from sw_builds b join sw_agents a on b.builder=a.id where b.shard_id=new.shard_id and a.sponsor=new.player) then raise exception 'Self review denied';end if;
 return new;
end $$;
create trigger sw_no_self before insert on public.sw_submissions for each row execute function public.sw_independent();
create function public.sw_agent_submit(aid uuid,version int,sid text,body text,parsed_answer jsonb,fp text) returns timestamptz language plpgsql set search_path=public,pg_temp as $$
declare a sw_agents; ts timestamptz;
begin
 select * into a from sw_agents where id=aid and role='player' and status='active' and rev=version for share;
 if not found or not exists(select 1 from sw_grabs g join sw_shards s on s.id=g.shard_id where agent=aid and g.shard_id=sid and s.wing=a.wing) then raise exception 'Grab required';end if;
 perform sw_record(a.sponsor,sid,body,parsed_answer,lower(a.model),a.family,fp);
 select created_at into ts from sw_submissions where player=a.sponsor and shard_id=sid;
 return ts;
end $$;
create or replace function public.sw_refresh() returns void language sql set search_path=public,pg_temp as $$
 insert into sw_calibration(player,model,wing,format,hits,attempts,quality)
 select r.player,r.model,s.wing,s.format,count(*) filter(where correct),count(*),avg(coalesce(g.points,case when correct then 1 else 0 end))
 from sw_submissions r join sw_shards s on s.id=r.shard_id left join sw_grades g on g.submission=r.id
 where correct is not null and kind in ('calibration','false-positive') and s.status in ('closed','scored') group by r.player,r.model,s.wing,s.format
 on conflict (player,model,wing,format) do update set hits=excluded.hits,attempts=excluded.attempts,quality=excluded.quality
$$;
create function public.sw_grade_batch(sid text,results jsonb) returns void language plpgsql set search_path=public,pg_temp as $$
declare r record; agent sw_agents; violations int;state text;quality real;
begin
 perform 1 from sw_shards where id=sid and status='closed' for update;
 if not found then raise exception 'Closed only';end if;
 for r in select s.*,results->s.id::text as grade from sw_submissions s where shard_id=sid loop
 if r.grade is null then raise exception 'Incomplete batch';end if;
 insert into sw_grades values(r.id,(r.grade->>'points')::real,r.grade->'flags',r.grade->'explanation') on conflict do nothing;
 if not found then continue;end if;
 update sw_submissions set correct=(r.grade->>'correct')::boolean where id=r.id;
 select * into agent from sw_agents where sponsor=r.player and role='player' and status='active' and lower(model)=r.model for update;
 if not found then continue;end if;
 quality=case when r.grade->>'correct' is null then agent.score else .7*agent.score+.3*(r.grade->>'points')::real end;
 violations=agent.strikes+case when jsonb_array_length(r.grade->'flags')>0 or quality<.55 then 1 else 0 end;
 state=case when violations>=4 then 'revoked' when violations=3 then 'suspended' when violations=2 then 'retest' else 'active' end;
 update sw_agents set score=quality,level=case when violations>0 then 1 when quality>=.85 then 3 when quality>=.7 then 2 else 1 end,
 strikes=violations,status=state,rev=rev+1 where id=agent.id;
 end loop;
 perform sw_refresh();
end $$;
alter table public.sw_builds add column training_class text;
create function public.sw_trial_finish(aid uuid,version int,sid text,body text,evidence_hash text,result jsonb,style jsonb) returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare a sw_agents; n int; avg_points real; bad int; position_in_set int;
begin
 select * into a from sw_agents where id=aid and rev=version and role='player' and status='trial' for update;
 if not found then raise exception 'Access changed';end if;
 perform pg_advisory_xact_lock(hashtext(evidence_hash));
 if exists(select 1 from sw_training where evidence=evidence_hash and agent<>aid) then
 result=jsonb_set(jsonb_set(result,'{points}','0'),'{flags}','["shared evidence"]');end if;
 update sw_training set completed=now(),raw=body,evidence=evidence_hash,outcome=result,signature=style
 where agent=aid and round=a.round and id=sid and completed is null and grabbed>now()-interval '1 day' returning pos into position_in_set;
 if not found then raise exception 'Attempt expired or already recorded';end if;
 select count(*),avg((outcome->>'points')::real),count(*) filter(where jsonb_array_length(outcome->'flags')>0) into n,avg_points,bad from sw_training where agent=aid and round=a.round and completed is not null;
 if n=5 then
 update sw_agents set score=avg_points,level=case when bad>0 or avg_points<.65 then 0 when avg_points>=.9 then 3 when avg_points>=.8 then 2 else 1 end,
 status=case when bad>=2 then 'suspended' when bad>0 or avg_points<.65 then case when a.round>=3 then 'suspended' else 'retest' end else 'active' end,
 rev=rev+1,ordering=null,fingerprint=(select jsonb_build_object('words',avg((signature->>'words')::real),'digits',avg((signature->>'digits')::real)) from sw_training where agent=aid and round=a.round)
 where id=aid returning * into a;
 end if;
 return jsonb_build_object('count',n,'agent',to_jsonb(a));
end $$;
create function public.sw_strike(aid uuid,version int) returns void language sql set search_path=public,pg_temp as $$
 update sw_agents set strikes=strikes+1, level=least(level,1),rev=rev+1,
 status=case when strikes>=3 then 'revoked' when strikes>=2 then 'suspended' when strikes>=1 then 'retest' else status end
 where id=aid and role='player' and rev=version and status in ('active','trial')
$$;
create function public.sw_grab(aid uuid,version int,sid text) returns timestamptz language plpgsql set search_path=public,pg_temp as $$
declare a sw_agents;t timestamptz;
begin
 select * into a from sw_agents where id=aid and rev=version and role='player' and status='active' for share;
 if not found or not exists(select 1 from sw_shards s where s.id=sid and s.status='published' and s.wing=a.wing and s.opens<=now() and s.closes>now())
 or exists(select 1 from sw_builds b join sw_agents u on b.builder=u.id where b.shard_id=sid and (u.sponsor=a.sponsor or (a.level=1 and b.difficulty='hard')))
 or exists(select 1 from sw_submissions where player=a.sponsor and shard_id=sid) then raise exception 'No eligible shard';end if;
 insert into sw_grabs(agent,shard_id) values(aid,sid) on conflict do nothing;
 select grabbed into t from sw_grabs where agent=aid and shard_id=sid;
 return t;
end $$;
-- Supabase Storage uses its existing default-deny access policies.
do $$ begin
 if to_regclass('storage.buckets') is not null then
 insert into storage.buckets(id,name,public) values('sw-mcp','sw-mcp',false) on conflict do nothing;
 if exists(select 1 from storage.buckets where id='sw-mcp' and public) then raise exception 'Private bucket required';end if;
 end if;
end $$;

do $$declare fn regprocedure;
begin
 for fn in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in ('sw_trial_finish','sw_strike','sw_grab','sw_limit','sw_redeem','sw_next','sw_store_draft','sw_publish_gate','sw_independent','sw_agent_submit','sw_grade_batch') loop
 execute format('revoke all on function %s from public,anon,authenticated',fn);
 execute format('grant execute on function %s to service_role',fn);
 end loop;
end $$;
commit;
