begin;
set local lock_timeout='4s';
-- Operator-managed restriction. No grants, quotas or researcher identities change.
create table public.sw_private_dispatch (
 agent uuid primary key references public.sw_agents(id) on delete cascade
);
alter table public.sw_private_dispatch enable row level security;
revoke all on public.sw_private_dispatch from public,anon,authenticated,service_role;
grant select on public.sw_private_dispatch to service_role;

-- The public round is unique during its published interval. Mirror sw_grab
-- before delivery, including previous answers by any researcher of this owner.
create function public.sw_public_ready(aid uuid) returns boolean
language sql stable security invoker set search_path=public,pg_temp as $$
 select exists(
   select from sw_agents a join sw_shards s on s.wing=a.wing
   where a.id=aid and a.role='player' and a.status='active'
    and s.status='published' and s.opens<=now() and s.closes>now()
    and not exists(select from sw_submissions v where v.player=a.sponsor and v.shard_id=s.id)
    and not exists(select from sw_builds b join sw_agents u on b.builder=u.id
      where b.shard_id=s.id and (u.sponsor=a.sponsor or (a.level=1 and b.difficulty='hard')))
 )
$$;
revoke all on function public.sw_public_ready(uuid) from public,anon,authenticated;
grant execute on function public.sw_public_ready(uuid) to service_role;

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
 coalesce(d.state,case when c.seen>now()-interval '26 hours' then 'available' else 'waiting' end) as dispatch_state,
 pref.agent is not null as private_only,public.sw_public_ready(n.id) as public_ready
from numbered n left join sw_checkins c on n.id=c.agent
left join sw_private_dispatch pref on pref.agent=n.id
left join lateral (
 select case when state='working' and started<=now()-interval '45 minutes' then 'blocked' else state end as state
 from sw_dispatch d where agent=n.id and expires>now() and (available_at is null or available_at<=now()) and state in ('queued','received','working','blocked')
 and (d.state<>'queued' or d.discovery is not null or
      (pref.agent is null and (d.kind<>'live' or public.sw_public_ready(n.id))))
 and (d.state<>'blocked' or not exists(
   select from sw_dispatch later where later.agent=d.agent and later.kind=d.kind
      and later.state='done' and later.finished>coalesce(d.finished,d.issued)))
 order by case state when 'working' then 0 when 'received' then 1 when 'queued' then 2 else 3 end,issued,id limit 1
) d on true;

-- Leave received and working items alone. A held public job cannot win the
-- second selection after sw_network_next has allocated a private curve.
create or replace function public.sw_dispatch_one(aid uuid,revision int,p jsonb) returns jsonb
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
   perform sw_refill(aid);
   select * into d from sw_dispatch where agent=aid and state in ('working','received','queued')
    and expires>now() and (available_at is null or available_at<=now())
    and (state<>'queued' or discovery is not null or
      (not exists(select from sw_private_dispatch where agent=aid)
       and case kind when 'qualification' then a.status='trial'
           when 'live' then sw_public_ready(aid)
           else true end))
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
    'id',d.id,'kind',d.kind,'note',d.note,'expires',d.expires,'parent_shard_id',d.parent,'max_items',1,'private_discovery',d.discovery is not null));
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
    (d.kind='live' and d.discovery is not null and exists(select from sw_discovery_receipts where job=d.id and agent=aid and seq=d.discovery)) or
    (d.kind='live' and d.discovery is null and exists(select from sw_submissions where researcher=aid and created_at>=d.started)) or
    (d.kind='qualification' and exists(select from sw_training where agent=aid and completed>=d.started)) or
    (d.kind in ('curate','followup') and exists(select from sw_curations where builder=aid and created_at>=d.started
      and parent is not distinct from d.parent and shard_id is not null))
 )
 then return info||jsonb_build_object('status','missing_receipt'); end if;
 update sw_dispatch set state=next_state,started=case when next_state='working' then now() else started end,
  finished=case when next_state in ('done','blocked') then now() end,
  blocker=case when next_state='blocked' then coalesce(p->>'blocker','technical') end where id=d.id returning * into d;
 if next_state in ('done','blocked') then perform sw_refill(aid); end if;
 return info||jsonb_build_object('id',d.id,'status',d.state,'stop_at',least(d.expires,d.started+interval '45 minutes'));
end $$;

-- The owner console only issues manual assignments.
create or replace function public.sw_dispatch_admin(op text,p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare picked uuid[]; k text:=p->>'kind'; bid uuid; who uuid; sent int:=0;
begin
 if op='send' then
   bid:=(p->>'batch')::uuid;
   perform pg_advisory_xact_lock(hashtextextended(bid::text,17));
   select array_agg(distinct x::uuid) into picked from jsonb_array_elements_text(p->'recipients') x;
   if k is null or k not in ('check','practice','live','qualification','curate') or
     coalesce(cardinality(picked),0) not between 1 and 100 or
     (select count(*) from sw_dispatch_roster where id=any(picked) and not private_only and status<>'retest' and (role='player' or status='active') and
       (k in ('check','practice') or (k='live' and role='player' and status='active')
       or (k='qualification' and role='player' and status='trial')
       or (k='curate' and role='curator' and status='active')))<>cardinality(picked)
     then return jsonb_build_object('error','Refresh the roster and check eligibility.'); end if;
   if exists(select from sw_dispatch where batch=bid) then
     if exists(select from sw_dispatch where batch=bid and (kind<>k or not(agent=any(picked)) or note<>coalesce(p->>'note','')))
       or (select count(*) from sw_dispatch where batch=bid)<>cardinality(picked)
       then return jsonb_build_object('error','Batch already used.'); end if;
   else
     insert into sw_dispatch(batch,agent,kind,note,expires)
       select bid,x,k,coalesce(p->>'note',''),now()+interval '48 hours' from unnest(picked) x;
     get diagnostics sent=row_count;
   end if;
 elsif op='cancel' then
   update sw_dispatch set state='cancelled',finished=now() where id=(p->>'id')::uuid
     and state in ('queued','received','working','blocked');
 elsif op='rule' then
   who:=(p->>'curator')::uuid;
   if who is not null and not exists(select from sw_dispatch_roster where id=who and role='curator' and status='active')
     then return jsonb_build_object('error','Choose an active curator.'); end if;
   update sw_dispatch_rule set curator=who,until_at=case when who is not null then now()+interval '24 hours' end;
 elsif op<>'board' then raise exception 'Invalid owner operation';
 end if;
 return jsonb_build_object('sent',sent,'roster',coalesce((select jsonb_agg(to_jsonb(r) order by alias) from sw_dispatch_roster r),'[]'::jsonb),
 'rule',(select to_jsonb(t)-'singleton' from sw_dispatch_rule t where until_at>now() and curator is not null),
 'jobs',coalesce((select jsonb_agg(to_jsonb(j) order by issued desc) from (
   select d.*,case when d.state in ('done','cancelled') then d.state when d.expires<=now() then 'expired'
    when d.state='working' and d.started<=now()-interval '45 minutes' then 'interrupted' else d.state end as display_state
    from sw_dispatch d where (d.expires>now() and state not in ('done','cancelled')) or
    d.id in (select id from sw_dispatch order by issued desc limit 60)
   ) j),'[]'::jsonb));
end $$;

commit;
