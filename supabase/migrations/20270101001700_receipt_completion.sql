begin;
-- The existing save RPC validates and locks the agent and the working job,
-- verifies the model and data hash, and inserts exactly one private receipt.
-- Complete in that transaction. No change to public rounds or training.
create or replace function public.sw_finish_discovery() returns trigger
language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 update sw_dispatch d set state='done',finished=new.received_at,blocker=null
 from sw_discovery_pool p
 where d.id=new.job and d.agent=new.agent and d.kind='live' and d.discovery=new.seq
   and p.seq=d.discovery and p.sha=new.sha and d.state='working'
   and d.started<=new.received_at and d.expires>now() and d.started>now()-interval '45 minutes';
 if not found then raise exception 'No matching active discovery assignment'; end if;
 -- Keep normal legacy queue behavior. A failed refill is retried by the next
 -- check-in and must never undo a valid scientific receipt.
 begin
   perform sw_refill(new.agent);
 exception when others then
   raise warning 'Discovery refill deferred to check-in (%)',SQLSTATE;
 end;
 return new;
end $$;
revoke all on function public.sw_finish_discovery() from public,anon,authenticated,service_role;
drop trigger if exists sw_finish_discovery on public.sw_discovery_receipts;
create trigger sw_finish_discovery after insert on public.sw_discovery_receipts
 for each row execute function public.sw_finish_discovery();

-- Previously issued prompts may still explicitly acknowledge a receipt.
-- Return the normal response only to its active owner. No second refill,
-- transition, credit, or interaction with a newer job.
create or replace function public.sw_dispatch_step(aid uuid,revision int,p jsonb) returns jsonb
language plpgsql security invoker set search_path=public,pg_temp as $$
declare reply jsonb;
begin
 if p->>'state'='done' then
   select jsonb_build_object('researcher',jsonb_build_object('name',a.name,'family',a.family,
     'role',a.role,'status',a.status,'wing',a.wing),'id',d.id,'status','done',
     'stop_at',least(d.expires,d.started+interval '45 minutes'))
    into reply from sw_agents a join sw_dispatch d on d.agent=a.id
    join sw_discovery_receipts r on r.job=d.id and r.agent=d.agent and r.seq=d.discovery
    join sw_discovery_pool c on c.seq=r.seq and c.sha=r.sha
    where a.id=aid and a.rev=revision and a.status='active' and a.wing='lightshard' and a.role='player'
      and d.id=(p->>'id')::uuid and d.kind='live' and d.state='done';
   if found then return reply; end if;
 end if;
 reply:=sw_dispatch_one(aid,revision,p);
 if p='{}'::jsonb and reply->>'status'='idle' then
    if sw_network_next(aid) then reply:=sw_dispatch_one(aid,revision,p); end if;
 end if;
 return reply;
end $$;

-- Reconcile legacy saves only within their original authorized work windows.
-- Leave cancelled work, missing receipts and prior completions untouched.
update public.sw_dispatch d set state='done',finished=r.received_at,blocker=null
from public.sw_discovery_receipts r join public.sw_discovery_pool p on p.seq=r.seq and p.sha=r.sha
where d.id=r.job and d.agent=r.agent and d.discovery=r.seq and d.kind='live'
 and d.state in ('working','blocked') and d.started<=r.received_at
 and r.received_at<least(d.expires,d.started+interval '45 minutes')
 and (d.finished is null or r.received_at<=d.finished);
commit;
