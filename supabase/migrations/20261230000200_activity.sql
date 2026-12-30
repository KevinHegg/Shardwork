begin;
-- The existing intake endpoint is the only public reader. Never expose raw
-- submissions, target data, future IDs, or unreviewed answers in this summary.
create or replace function public.sw_activity() returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
with rounds as (
 select s.id,s.closes,s.status,count(r.id) replies,count(distinct r.family) families
 from sw_shards s left join sw_submissions r on r.shard_id=s.id
 where s.status in ('published','closed','scored') and s.opens<=now() and s.closes is not null
 group by s.id
)
select jsonb_build_object(
 'as_of',now(),
 'current',(select jsonb_build_object('id',id,'replies',replies,'families',families)
   from rounds where status='published' and closes>now() limit 1),
 'next_open',(select min(opens) from sw_shards where status='published' and opens>now()),
 'scheduled',(select count(*) from sw_shards where status='published' and opens>now()),
 'replies',(select coalesce(sum(replies),0) from rounds),
 'awaiting',(select count(*) from rounds where closes<=now() and status<>'scored'),
 'scored',(select count(*) from rounds where closes<=now() and status='scored'),
 'followups',(select count(*) from sw_tasks t join rounds r on r.id=t.parent where t.status='queued' and r.closes<=now()),
 'recent',coalesce((select jsonb_agg(item order by ended desc) from (
   select r.closes ended,jsonb_build_object('id',r.id,'closes',r.closes,
    'replies',r.replies,'families',r.families,'scored',r.status='scored',
    'verdict',case when r.status='scored' and r.replies>0 and c.result->>'verdict' in
     ('transit','no-transit','eclipsing-binary','variable','transient-outburst','no-change','artifact','uncertain')
     then c.result->>'verdict' end,
    'followup',exists(select 1 from sw_tasks t where t.parent=r.id and t.status='queued')) item
   from rounds r left join sw_consensus c on c.shard_id=r.id
   where r.closes<=now() order by r.closes desc limit 10
 ) latest),'[]'::jsonb)
)
$$;
revoke all on function public.sw_activity() from public,anon,authenticated;
grant execute on function public.sw_activity() to service_role;
create or replace function public.sw_home(uid uuid) returns jsonb language sql set search_path=public,pg_temp as $$
select jsonb_build_object(
 'activity',public.sw_activity(),
 'shard',(select to_jsonb(s)-array['kind','parent','created_at','status'] from sw_shards s where status='published' and opens<=now() and closes>now() limit 1),
 'history',coalesce((select jsonb_agg(jsonb_build_object('shard_id',r.shard_id,'model',r.model,'created_at',r.created_at,'parsed',r.parsed,'correct',r.correct,'closed',s.closes<=now(),'consensus',case when s.closes<=now() then c.result end) order by r.created_at desc)
 from sw_submissions r join sw_shards s on s.id=r.shard_id left join sw_consensus c on c.shard_id=s.id where r.player=uid),'[]'),
 'entries',coalesce((select jsonb_agg(to_jsonb(g) order by approved_at desc) from sw_registry g where approved_at is not null),'[]'))
$$;
commit;
