begin;
-- Timed deliveries are optional. Existing deliveries keep their original order.
alter table public.sw_dispatch add column available_at timestamptz;
create or replace view public.sw_dispatch_roster with (security_invoker=true) as
with names as (
 select a.id,a.created_at,a.role,a.family,a.status,
 case when a.name ~ '^[A-Za-z][A-Za-z0-9_-]{0,21}$'
     and a.name !~* '^(sw[a-z]*_|kic|tic|koi|kepler|ls-|gaia|toi|epic|sk-|ghp_|sb_)'
     and a.name !~ '[0-9]{5}' then a.name end as nickname
 from sw_agents a where a.role in ('player','curator') and a.wing='lightshard'
 and a.status in ('trial','active','retest')
), numbered as (
 select n.*,row_number() over(partition by lower(nickname) order by created_at,id) as seq from names n
)
select n.id,n.role,n.family,n.status,case when nickname is null then 'Researcher #'||seq
 when seq>1 then nickname||' #'||seq else nickname end as alias,c.seen,
 coalesce(d.state,case when c.seen>now()-interval '26 hours' then 'available' else 'waiting' end) as dispatch_state
from numbered n left join sw_checkins c on n.id=c.agent
left join lateral (
 select case when state='working' and started<=now()-interval '45 minutes' then 'blocked' else state end as state
 from sw_dispatch where agent=n.id and expires>now() and (available_at is null or available_at<=now()) and state in ('queued','received','working','blocked')
 order by case state when 'working' then 0 when 'received' then 1 when 'queued' then 2 else 3 end,issued,id limit 1
) d on true;
create or replace function public.sw_dispatch_step(aid uuid,revision int,p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare a sw_agents; d sw_dispatch; next_state text:=p->>'state'; info jsonb; ref text;
begin
 select * into a from sw_agents where id=aid and rev=revision and wing='lightshard'
    and role in ('player','curator') and status in ('trial','active','retest') for update;
 if not found then raise exception 'Agent unavailable'; end if;
 info:=jsonb_build_object('researcher',jsonb_build_object('name',a.name,'family',a.family,'role',a.role,'status',a.status,'wing',a.wing));
 insert into sw_checkins values(aid,now()) on conflict(agent) do update set seen=greatest(sw_checkins.seen,excluded.seen);
 update sw_dispatch set state='blocked',blocker='interrupted',finished=now()
 where agent=aid and state='working' and started<=now()-interval '45 minutes' and expires>now();
 if p='{}'::jsonb then
   select * into d from sw_dispatch where agent=aid and state in ('working','received','queued')
    and expires>now() and (available_at is null or available_at<=now())
    and (state<>'queued' or available_at is null or
      case kind when 'qualification' then a.status='trial'
       when 'live' then a.status='active' and exists(
        select from sw_shards s where s.status='published' and s.wing=a.wing and s.opens<=now() and s.closes>now()
        and not exists(select from sw_submissions v where v.player=a.sponsor and v.shard_id=s.id)
        and not exists(select from sw_builds b join sw_agents u on b.builder=u.id
          where b.shard_id=s.id and (u.sponsor=a.sponsor or (a.level=1 and b.difficulty='hard'))))
       else true end)
    order by case state when 'working' then 0 when 'received' then 1 else 2 end,
     case when available_at is not null and kind in ('live','qualification') then 0 else 1 end,issued,id limit 1 for update;
   if not found and a.role='curator' and a.status='active' and
      exists(select from sw_dispatch_rule where curator=aid and until_at>now() for share) then
     -- Only the existing scoring queue can nominate a closed round. One automatic attempt per parent.
     select t.parent into ref from sw_tasks t join sw_shards s on t.parent=s.id
       where t.status='queued' and t.child is null and s.status='scored' and s.closes<=now() and s.wing=a.wing
       and s.id ~ '^lightshard-[0-9]+[a-z]*$' and not exists(select from sw_dispatch where parent=t.parent)
       order by s.closes,t.parent limit 1 for update of t skip locked;
     if found then
       insert into sw_dispatch(batch,agent,kind,expires,parent)
        values(gen_random_uuid(),aid,'followup',now()+interval '12 hours',ref) returning * into d;
     end if;
   end if;
   if d.id is null then return info||jsonb_build_object('assignment',null,'status','idle'); end if;
   if d.state='working' then return info||jsonb_build_object('assignment',null,'status','busy'); end if;
   update sw_dispatch set state='received',received=coalesce(received,now()) where id=d.id returning * into d;
   return info||jsonb_build_object('status','received','assignment',jsonb_build_object(
    'id',d.id,'kind',d.kind,'note',d.note,'expires',d.expires,'parent_shard_id',d.parent,'max_items',1));
 end if;
 select * into d from sw_dispatch where agent=aid and id=(p->>'id')::uuid and expires>now() for update;
 if not found or next_state is null or not (
   (d.state='received' and next_state='working') or
   (d.state in ('received','working') and next_state='blocked') or
   (d.state='working' and next_state='done') or
   (d.state='received' and d.kind='check' and next_state='done')
 ) then return info||jsonb_build_object('status','stop'); end if;
 if next_state='working' and not (
   d.kind in ('practice','check') or (d.kind='live' and a.role='player' and a.status='active') or
   (d.kind='qualification' and a.role='player' and a.status='trial') or
   (d.kind='curate' and a.role='curator' and a.status='active') or
   (d.kind='followup' and a.role='curator' and a.status='active' and
    exists(select from sw_tasks where parent=d.parent and status='queued' and child is null))
 ) then return info||jsonb_build_object('status','stop'); end if;
 if next_state='done' and not (
    d.kind='check' or
    (d.kind='practice' and exists(select from sw_bench_answers where agent=aid and pos<=200 and saved_at>=d.started)) or
    (d.kind='live' and exists(select from sw_submissions where researcher=aid and created_at>=d.started)) or
    (d.kind='qualification' and exists(select from sw_training where agent=aid and completed>=d.started)) or
    (d.kind in ('curate','followup') and exists(select from sw_curations where builder=aid and created_at>=d.started
      and parent is not distinct from d.parent and shard_id is not null))
 )
 then return info||jsonb_build_object('status','missing_receipt'); end if;
 update sw_dispatch set state=next_state,started=case when next_state='working' then now() else started end,
  finished=case when next_state in ('done','blocked') then now() end,
  blocker=case when next_state='blocked' then coalesce(p->>'blocker','technical') end where id=d.id returning * into d;
 return info||jsonb_build_object('id',d.id,'status',d.state,'stop_at',least(d.expires,d.started+interval '45 minutes'));
end $$;
commit;
