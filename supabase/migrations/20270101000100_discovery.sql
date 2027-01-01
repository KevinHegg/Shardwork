begin;
-- Independent private research, separate from public rounds and scored trials.
create table public.sw_discovery_pool (
  seq bigint generated always as identity primary key,
  archive text not null check(archive in ('Kepler','K2','TESS')),
  target text not null check(target ~ '^[0-9]{1,16}$'), segment text not null,
  source_sha text unique not null check(source_sha ~ '^[a-f0-9]{64}$'),
  origin float8 not null, reserved jsonb not null check(jsonb_array_length(reserved)>0),
  data text not null check(length(data) between 1000 and 79999 and right(data,1)=chr(10)),
  sha text unique not null check(sha=encode(sha256(convert_to(data,'UTF8')),'hex')),
  enabled boolean not null default false,
  unique(archive,target)
);
create table public.sw_discovery_shift (
  agent uuid primary key references public.sw_agents,
  until_at timestamptz not null, remaining int not null check(remaining between 0 and 200),
  label text not null check(label ~ '^[a-zA-Z0-9-]{1,24}$')
);
alter table public.sw_dispatch add column discovery bigint references public.sw_discovery_pool,
  add constraint discovery_live check(discovery is null or kind='live'),
  add constraint one_discovery_per_agent unique(agent,discovery);
create table public.sw_discovery_receipts (
  job uuid primary key references public.sw_dispatch, agent uuid not null references public.sw_agents,
  sponsor uuid not null, family text not null, model text not null,
  seq bigint not null references public.sw_discovery_pool, sha text not null,
  received_at timestamptz not null default clock_timestamp(), raw text not null,
  parsed jsonb not null, digest text not null,
  unique(agent,seq)
);
alter table public.sw_discovery_pool enable row level security;
alter table public.sw_discovery_shift enable row level security;
alter table public.sw_discovery_receipts enable row level security;
revoke all on public.sw_discovery_pool,public.sw_discovery_shift,public.sw_discovery_receipts from public,anon,authenticated,service_role;
grant select on public.sw_discovery_pool,public.sw_discovery_shift,public.sw_discovery_receipts to service_role;
grant update(remaining) on public.sw_discovery_shift to service_role;
grant insert on public.sw_discovery_receipts to service_role;

create function public.sw_refill(aid uuid) returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare a sw_agents; rule sw_discovery_shift; item bigint; k text; msg text;
begin
 select * into a from sw_agents where id=aid and status in ('active','trial') and wing='lightshard' for update;
 if not found then return false; end if;
 select * into rule from sw_discovery_shift where agent=aid and until_at>now()+interval '2 minutes' and remaining>0 for update;
 if not found or exists(select from sw_dispatch where agent=aid and expires>now()
    and (state in ('received','queued') or (state='working' and started>now()-interval '45 minutes'))
    and (available_at is null or available_at<=now())) then return false; end if;
 if a.role='player' and a.status='active' then
   select seq into item from sw_discovery_pool p where enabled and
    not exists(select from sw_dispatch d where d.agent=aid and d.discovery=p.seq)
    order by seq limit 1;
   if item is null then return false; end if;
   k:='live'; msg:='Private blind discovery. Grab one assigned curve. Review with source assigned. Submit the complete raw template with verdict {}. Freeze any transit timing before follow-up.';
 elsif a.role='player' and a.status='trial' then
   if (select count(*) from sw_training where agent=aid and round=a.round and completed is not null)>=5 then return false; end if;
   k:='qualification'; msg:='Resume the unfinished qualification. Send verdict {} and all raw template fields including SHARD_ID, SHARD_HASH, ALTERNATIVES and MODEL. Require accepted true.';
 elsif a.role='curator' and a.status='active' then
   k:='curate'; msg:='One private Kepler candidate draft. Preserve later observations. Respect archive limits. No approval or release.';
 else return false; end if;
 insert into sw_dispatch(agent,batch,kind,note,expires,discovery)
  values(aid,gen_random_uuid(),k,rule.label||' '||msg,rule.until_at,item);
 update sw_discovery_shift set remaining=remaining-1 where agent=aid;
 return true;
end $$;

create function public.sw_discovery_current(aid uuid,revision int) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object('id','hunt-'||replace(d.id::text,'-',''),'hash',p.sha,'data',p.data,
  'closes',least(d.expires,d.started+interval '45 minutes'),'format','curve','wing','lightshard')
 from sw_agents a join sw_dispatch d on d.agent=a.id join sw_discovery_pool p on d.discovery=p.seq
 where a.id=aid and a.rev=revision and a.role='player' and a.status='active' and a.wing='lightshard'
 and d.state='working' and d.expires>now() and d.started>now()-interval '45 minutes'
$$;

create function public.sw_discovery_save(aid uuid,revision int,body text,answer jsonb) returns timestamptz
language plpgsql security invoker set search_path=public,pg_temp as $$
declare a sw_agents; d sw_dispatch; stamp timestamptz;
begin
 select * into strict a from sw_agents where id=aid and rev=revision and role='player' and status='active' and wing='lightshard' for update;
 select * into strict d from sw_dispatch where agent=aid and state='working' and discovery is not null
   and expires>now() and started>now()-interval '45 minutes' and 'hunt-'||replace(id::text,'-','')=answer->>'SHARD_ID' for update;
 insert into sw_discovery_receipts(job,agent,sponsor,family,model,seq,sha,raw,parsed,digest)
 select d.id,a.id,a.sponsor,a.family,a.model,p.seq,p.sha,body,answer,encode(sha256(convert_to(body,'UTF8')),'hex')
 from sw_discovery_pool p where p.seq=d.discovery and p.sha=answer->>'SHARD_HASH'
 and lower(answer->>'MODEL')=lower(a.model) returning received_at into strict stamp;
 return stamp;
end $$;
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
   perform sw_refill(aid);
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
revoke all on function public.sw_refill(uuid),public.sw_discovery_current(uuid,int),public.sw_discovery_save(uuid,int,text,jsonb) from public,anon,authenticated;
grant execute on function public.sw_refill(uuid),public.sw_discovery_current(uuid,int),public.sw_discovery_save(uuid,int,text,jsonb) to service_role;
-- Only aggregate progress goes to Mission Control. No field exposing an open verdict.
create function public.sw_discovery_counts() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 new.payload:=new.payload||jsonb_build_object('discovery',(
  select jsonb_build_object('total',count(*),'kepler',count(*) filter(where archive='Kepler'),
   'k2',count(*) filter(where archive='K2'),'tess',count(*) filter(where archive='TESS'),
   'reviewed',count(*) filter(where families>0),'paired',count(*) filter(where families>=2),
   'reports',coalesce(sum(reports),0))
  from sw_discovery_pool p left join (select seq,count(distinct family) families,count(*) reports from sw_discovery_receipts group by seq) r using(seq)
  where p.enabled));
 return new;
end $$;
revoke all on function public.sw_discovery_counts() from public,anon,authenticated;
create trigger sw_discovery_totals before insert or update on public.sw_mission_public for each row execute function public.sw_discovery_counts();
commit;
