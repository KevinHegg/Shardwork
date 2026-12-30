begin;
-- Archives are reversible. Keep the original hash, evidence and target lock.
alter table public.sw_curations add column archived_at timestamptz;
alter table public.sw_curations drop constraint sw_curations_state_check;
alter table public.sw_curations add constraint sw_curations_state_check check
 (state in ('running','failed','duplicate','ready','rework','rejected','screened'));
create or replace function public.sw_used_targets(objects text[]) returns jsonb language sql stable set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('key',target,'id',shard_id)),'[]')
 from sw_curations where target=any(objects) and parent is null and
 (shard_id is not null or (state in ('running','failed','screened') and created_at>now()-interval '10 minutes'))
$$;

create or replace function public.sw_curator_gate() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if new.status in ('approved','published') and exists(select from sw_curations where shard_id=new.id and (state<>'ready' or archived_at is not null)) then
  raise exception 'Draft blocked by curation';end if;
 if new.status in ('approved','published') and exists(
    select from sw_builds b where b.shard_id=new.id and b.report->>'track'='research'
     and (b.training_class is not null or b.checklist->>'research' is distinct from 'true'
       or new.kind not in ('candidate','mystery'))) then
    raise exception 'Independent research review required';
 end if;
 return new;
end $$;
create or replace function public.sw_curation_stats(aid uuid default null,label text default null) returns jsonb language sql stable set search_path=public,pg_temp as $$
 with base as (
 select c.id as attempt_id,c.created_at,c.source,c.difficulty,c.batch,c.kind,c.shard_id as id,c.duplicate_of,c.detail,a.name as curator,
 case when s.status in ('closed','scored') or (s.status='published' and s.opens<=now()) then 'published'
 when s.status='published' then 'scheduled' when s.status='approved' then 'approved'
 when c.state='ready' and b.report->>'track'='research' then 'research' when c.state='running' and c.created_at<now()-interval '5 minutes' then 'interrupted' else c.state end as status
 from sw_curations c join sw_agents a on c.builder=a.id left join sw_shards s on s.id=c.shard_id left join sw_builds b on b.shard_id=c.shard_id
 where c.archived_at is null and (aid is null or c.builder=aid) and (label is null or c.batch=label)
 ), counts as (
 select source,difficulty,count(*) as attempted,count(id) as generated,
 count(*) filter(where status='ready') as ready,count(*) filter(where status='research') as research,count(*) filter(where status='screened') as screened,count(*) filter(where status='rework') as rework,
 count(*) filter(where status='rejected') as rejected,count(*) filter(where status='duplicate') as duplicates,
 count(*) filter(where status in ('failed','interrupted')) as failed,count(*) filter(where status='running') as running,
 count(*) filter(where status in ('approved','scheduled','published')) as approved,
 count(*) filter(where status='scheduled') as scheduled,count(*) filter(where status='published') as published
 from base group by grouping sets ((),(source,difficulty)))
 select jsonb_build_object('totals',(select to_jsonb(c) from counts c where source is null),
 'breakdown',coalesce((select jsonb_agg(c order by source,difficulty) from counts c where source is not null),'[]'),
 'recent',coalesce((select jsonb_agg(r order by created_at desc) from (select * from base order by created_at desc limit 100) r),'[]'),
 'batches',coalesce((select jsonb_agg(batch) from (select batch from sw_curations where archived_at is null and batch is not null
 and (aid is null or builder=aid) group by batch order by max(created_at) desc limit 30) x),'[]'))
$$;

notify pgrst,'reload schema';
commit;
