begin;
create table public.sw_players(
 id uuid primary key references auth.users on delete cascade,
 handle uuid unique default gen_random_uuid(), created_at timestamptz default now()
);
create table public.sw_shards(
 id text primary key, wing text not null, format text not null, kind text not null
 check(kind in ('calibration','candidate','false-positive','mystery','visual')),
 parent text references public.sw_shards, question text not null, data text not null,
 prompt text not null, hash text unique not null check(hash=encode(sha256(convert_to(data,'UTF8')),'hex')),
 status text not null default 'draft' check(status in ('draft','approved','published','closed','scored')),
 opens timestamptz, closes timestamptz, created_at timestamptz default now(),
 check(closes>opens),check(parent<>id),
 exclude using gist (tstzrange(opens,closes,'[)') with &&) where(status='published')
);
create table public.sw_sealed_keys(
 shard_id text primary key references public.sw_shards, answer jsonb, provenance jsonb
);
create table public.sw_submissions(
 id uuid primary key default gen_random_uuid(),player uuid not null references public.sw_players on delete cascade,
 shard_id text references public.sw_shards not null, raw text not null, parsed jsonb not null,
 model text not null, family text not null, fingerprint text unique not null,
 created_at timestamptz not null default clock_timestamp(),correct boolean,unique(player,shard_id)
);
create table public.sw_calibration(
 player uuid references public.sw_players on delete cascade, model text, wing text, format text,
 hits integer not null, attempts integer not null,primary key(player,model,wing,format)
);
create table public.sw_consensus(
 shard_id text primary key references public.sw_shards, result jsonb not null, followup boolean not null,
 created_at timestamptz default now()
);
create table public.sw_registry(
 shard_id text primary key references public.sw_shards, title text not null, summary text not null, links text[] not null,
 predictions text[] not null default '{}',credit text not null,approved_at timestamptz
);
create table public.sw_agent_log(
 id bigint generated always as identity primary key, created_at timestamptz default now(),actor text not null,
 tool text not null, rationale text not null, target text, outcome text not null
);
create table public.sw_attempts(player uuid references public.sw_players on delete cascade, bucket timestamptz, n int,primary key(player,bucket));
create table public.sw_pilot_runs(id int primary key,shard_id text references public.sw_shards,observed_on date,source_summary text);
create table public.sw_pilot_registry(shard_id text primary key references public.sw_shards,packet text);
do $$declare t text;
begin
 foreach t in array array['players','shards','sealed_keys','submissions','calibration','consensus','registry','agent_log','attempts','pilot_runs','pilot_registry'] loop
 execute format('alter table public.sw_%s enable row level security',t);
 execute format('revoke all on public.sw_%s from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.sw_%s to service_role',t);
 end loop;
end $$;
grant usage,select on sequence public.sw_agent_log_id_seq to service_role;
grant select on public.sw_players,public.sw_submissions,public.sw_calibration to authenticated;
create policy own_player on public.sw_players for select to authenticated using((select auth.uid())=id);
create policy own_runs on public.sw_submissions for select to authenticated using((select auth.uid())=player);
create policy own_scores on public.sw_calibration for select to authenticated using((select auth.uid())=player);
grant select on public.sw_registry to anon,authenticated;
create policy released on public.sw_registry for select using(approved_at is not null);

create function public.sw_home(uid uuid) returns jsonb language sql set search_path=public,pg_temp as $$
select jsonb_build_object(
 'shard',(select to_jsonb(s)-array['kind','parent','created_at','status'] from sw_shards s where status='published' and opens<=now() and closes>now() limit 1),
 'history',coalesce((select jsonb_agg(jsonb_build_object('shard_id',r.shard_id,'model',r.model,'created_at',r.created_at,'parsed',r.parsed,'correct',r.correct,'closed',s.closes<=now(),'consensus',case when s.closes<=now() then c.result end) order by r.created_at desc)
 from sw_submissions r join sw_shards s on s.id=r.shard_id left join sw_consensus c on c.shard_id=s.id where r.player=uid),'[]'),
 'entries',coalesce((select jsonb_agg(to_jsonb(g) order by approved_at desc) from sw_registry g where approved_at is not null),'[]'))
$$;
create function public.sw_attempt(uid uuid) returns boolean language plpgsql set search_path=public,pg_temp as $$
declare total int;
begin
 insert into sw_players(id) values(uid) on conflict do nothing;
 delete from sw_attempts where player=uid and bucket<now()-interval '1 day';
 insert into sw_attempts values(uid,date_trunc('minute',now()),1)
 on conflict(player,bucket) do update set n=sw_attempts.n+1 returning n into total;
 return total<=8;
end $$;
create function public.sw_record(uid uuid,sid text,body text,a jsonb,m text,f text,fp text) returns void language plpgsql set search_path=public,pg_temp as $$
begin
 perform 1 from sw_shards where id=sid and hash=a->>'SHARD_HASH' and status='published' and opens<=clock_timestamp() and closes>clock_timestamp() for share;
 if not found then raise exception 'Shard unavailable';end if;
 insert into sw_submissions(player,shard_id,raw,parsed,model,family,fingerprint) values(uid,sid,body,a,m,f,fp);
end $$;
create function public.sw_close() returns void language sql set search_path=public,pg_temp as $$
 update sw_shards set status='closed' where status='published' and closes<=now()
$$;
create function public.sw_scores(sid text,marks jsonb) returns void language plpgsql set search_path=public,pg_temp as $$
begin
 perform 1 from sw_shards where id=sid and status='closed' for update;
 if not found then raise exception 'Expected closed shard';end if;
 update sw_submissions set correct=(marks->>id::text)::boolean where shard_id=sid;
end $$;
create function public.sw_refresh() returns void language sql set search_path=public,pg_temp as $$
 insert into sw_calibration(player,model,wing,format,hits,attempts)
 select player,model,wing,format,count(*) filter(where correct),count(*) from sw_submissions r join sw_shards s on s.id=r.shard_id
 where correct is not null and kind in ('calibration','false-positive') and s.status in ('closed','scored') group by player,model,wing,format
 on conflict (player,model,wing,format) do update set hits=excluded.hits,attempts=excluded.attempts
$$;
create function public.sw_finish(sid text,report jsonb) returns void language plpgsql set search_path=public,pg_temp as $$
begin
 update sw_shards set status='scored' where id=sid and status='closed';
 if not found then raise exception 'Expected closed shard';end if;
 insert into sw_consensus(shard_id,result,followup) values(sid,report,(report->>'followup')::boolean);
end $$;
do $$declare fn regprocedure;
begin
 for fn in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in ('sw_home','sw_record','sw_attempt','sw_close','sw_scores','sw_refresh','sw_finish') loop
 execute format('revoke all on function %s from public,anon,authenticated',fn);
 execute format('grant execute on function %s to service_role',fn);
 end loop;
end $$;
commit;
