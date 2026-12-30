begin;
-- All archive identifiers and rejection details stay on the service side.
create table public.sw_curations(
 id uuid primary key default gen_random_uuid(),
 builder uuid not null references public.sw_agents,
 created_at timestamptz not null default clock_timestamp(),
 batch text check(length(batch)<=48), source text not null, difficulty text not null, kind text not null,
 state text not null default 'running' check(state in ('running','failed','duplicate','ready','rework','rejected')),
 target text, parent text, shard_id text unique references public.sw_shards,
 detail text, duplicate_of text references public.sw_shards,
 check ((state in ('ready','rework','rejected'))=(shard_id is not null))
);
create unique index sw_unique_object on public.sw_curations(target) where parent is null and shard_id is not null;
create index sw_recent_curations on public.sw_curations(builder,created_at desc);
create index sw_target_history on public.sw_curations(target,created_at desc);
alter table public.sw_curations enable row level security;
revoke all on public.sw_curations from public,anon,authenticated;
grant select,insert,update on public.sw_curations to service_role;

create function public.sw_used_targets(objects text[]) returns jsonb language sql stable set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('key',target,'id',shard_id)),'[]')
 from sw_curations where target=any(objects) and parent is null and
 (shard_id is not null or (state in ('running','failed') and created_at>now()-interval '10 minutes'))
$$;

create function public.sw_finish_curation(attempt uuid,builder_id uuid,payload jsonb,secret_record jsonb,build jsonb)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare item sw_curations; sid text; passed boolean; prev sw_tasks;
begin
 select * into item from sw_curations where id=attempt and builder=builder_id and state='running' for update;
 if not found or item.target is null or item.parent is distinct from (payload->>'parent')
   or item.source is distinct from (build->>'source') or item.difficulty is distinct from (build->>'difficulty')
   or payload->>'hash' is distinct from build#>>'{report,hash}' then raise exception 'Invalid curation';end if;
 passed:=coalesce((build#>>'{report,passed}')::boolean,false);
 -- One atomic uniqueness check even when two curators select simultaneously.
 perform pg_advisory_xact_lock(hashtext('sw:save-draft'));
 select c.shard_id into sid from sw_curations c where item.parent is null and c.parent is null
   and c.target=item.target and c.shard_id is not null;
 if sid is null then select id into sid from sw_shards where hash=payload->>'hash';end if;
 if sid is not null then
   update sw_curations set state='duplicate',duplicate_of=sid,detail='Already saved. Select another target.' where id=attempt;
   return jsonb_build_object('duplicate_of',sid);
 end if;
 if item.parent is not null then
   select * into prev from sw_tasks where parent=item.parent for update;
 end if;
 sid:=sw_store_draft(builder_id,payload,secret_record,build);
 if not passed and prev.id is not null then
   update sw_tasks set child=prev.child,status=prev.status where id=prev.id;
 end if;
 update sw_curations set shard_id=sid,state=case when passed then 'ready' else 'rework' end,
   detail=left(build#>>'{report,action}',400) where id=attempt;
 return jsonb_build_object('id',sid);
end $$;

create function public.sw_reject_draft(sid text) returns boolean language plpgsql set search_path=public,pg_temp as $$
begin
 perform 1 from sw_shards where id=sid and status='draft' for update;
 if not found then return false;end if;
 update sw_curations set state='rejected' where shard_id=sid and state in ('ready','rework');
 return found;
end $$;
create function public.sw_curator_gate() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if new.status in ('approved','published') and exists(select from sw_curations where shard_id=new.id and state<>'ready') then
  raise exception 'Draft blocked by curation';end if;
 return new;
end $$;
create trigger sw_curator_gate before update of status on public.sw_shards for each row execute function public.sw_curator_gate();

create function public.sw_curation_stats(aid uuid default null,label text default null) returns jsonb language sql stable set search_path=public,pg_temp as $$
 with base as (
 select c.id as attempt_id,c.created_at,c.source,c.difficulty,c.batch,c.kind,c.shard_id as id,c.duplicate_of,c.detail,a.name as curator,
 case when s.status in ('closed','scored') or (s.status='published' and s.opens<=now()) then 'published'
 when s.status='published' then 'scheduled' when s.status='approved' then 'approved'
 when c.state='running' and c.created_at<now()-interval '5 minutes' then 'interrupted' else c.state end as status
 from sw_curations c join sw_agents a on c.builder=a.id left join sw_shards s on s.id=c.shard_id
 where (aid is null or c.builder=aid) and (label is null or c.batch=label)
 ), counts as (
 select source,difficulty,count(*) as attempted,count(id) as generated,
 count(*) filter(where status='ready') as ready,count(*) filter(where status='rework') as rework,
 count(*) filter(where status='rejected') as rejected,count(*) filter(where status='duplicate') as duplicates,
 count(*) filter(where status in ('failed','interrupted')) as failed,count(*) filter(where status='running') as running,
 count(*) filter(where status in ('approved','scheduled','published')) as approved,
 count(*) filter(where status='scheduled') as scheduled,count(*) filter(where status='published') as published
 from base group by grouping sets ((),(source,difficulty)))
 select jsonb_build_object('totals',(select to_jsonb(c) from counts c where source is null),
 'breakdown',coalesce((select jsonb_agg(c order by source,difficulty) from counts c where source is not null),'[]'),
 'recent',coalesce((select jsonb_agg(r order by created_at desc) from (select * from base order by created_at desc limit 100) r),'[]'),
 'batches',coalesce((select jsonb_agg(batch) from (select batch from sw_curations where batch is not null
 and (aid is null or builder=aid) group by batch order by max(created_at) desc limit 30) x),'[]'))
$$;
do $$declare fn regprocedure;begin
 for fn in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in
 ('sw_used_targets','sw_finish_curation','sw_curator_gate','sw_reject_draft','sw_curation_stats') loop
 execute format('revoke all on function %s from public,anon,authenticated',fn);
 execute format('grant execute on function %s to service_role',fn);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
