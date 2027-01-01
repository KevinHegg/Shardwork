begin;
-- Private inventory from the screened catalog snapshot. Never expose a product
-- identifier, rank or future observation to a solver.
create table public.sw_supply(
 id bigint generated always as identity primary key,
 archive text not null check(archive in ('Kepler','K2','TESS')),
 target text not null check(target ~ '^[0-9]{1,16}$'),
 product text not null, later text not null, expected text,
 state text not null default 'pending' check(state in ('pending','leased','loaded','skip','retry','failed')),
 lease uuid, attempted timestamptz, tries int not null default 0,
 unique(archive,target)
);
create index sw_supply_wait on public.sw_supply(id) where state in ('pending','leased','retry');
create table public.sw_supply_policy(
 singleton boolean primary key default true check(singleton),
 enabled boolean not null default false, goal int not null default 10000,
 ready int not null default 300, daily int not null default 120,
 resume_at timestamptz, failures int not null default 0, reason text,
 check(goal between 1 and 100000 and ready between 1 and goal and daily between 0 and 288)
);
insert into public.sw_supply_policy default values;
create table public.sw_supply_log(stamp timestamptz primary key default clock_timestamp());
alter table public.sw_supply enable row level security;
alter table public.sw_supply_policy enable row level security;
alter table public.sw_supply_log enable row level security;
revoke all on public.sw_supply,public.sw_supply_policy,public.sw_supply_log from public,anon,authenticated,service_role;
create function public.sw_restock_due() returns boolean language sql stable security invoker set search_path=public,pg_temp as $$
 select coalesce((select enabled and (resume_at is null or resume_at<=now())
  and (select count(*) from sw_supply_log where stamp>now()-interval '1 day')<daily
  and (select count(*) from sw_discovery_pool)<goal
  and (select count(*) from sw_discovery_pool p where p.enabled and not exists
    (select from sw_discovery_receipts r where r.seq=p.seq))<ready
  and exists(select from sw_supply where state in ('pending','retry'))
  and pg_database_size(current_database())+1048576<(select db_budget from sw_capacity)
  from sw_supply_policy),false)
$$;
create function public.sw_restock_claim() returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare s public.sw_supply;
begin
 perform 1 from public.sw_supply_policy for update;
 if not public.sw_restock_due() then return null; end if;
 if exists(select from public.sw_supply where state='leased') then return null; end if;
 select * into s from public.sw_supply where state in ('pending','retry') order by id limit 1 for update;
 if not found then return null; end if;
 update public.sw_supply set lease=gen_random_uuid(),state='leased',attempted=now(),tries=tries+1 where id=s.id returning * into s;
 insert into public.sw_supply_log default values;
 return to_jsonb(s);
end $$;
create function public.sw_restock_finish(ticket uuid,result text,delay_seconds int,packet jsonb)
 returns boolean language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare s public.sw_supply; h text;
begin
 perform 1 from public.sw_supply_policy for update;
 select * into strict s from public.sw_supply where state='leased' and lease=ticket for update;
 if result='loaded' then
  h:=encode(sha256(convert_to(packet->>'data','UTF8')),'hex');
  if h is distinct from packet->>'sha' or right(packet->>'data',1)<>chr(10)
    or packet->>'target' is distinct from s.target or packet->>'archive' is distinct from s.archive
    or (s.expected is not null and s.expected is distinct from packet->>'source_sha')
   then raise exception 'Invalid supply'; end if;
  insert into public.sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
    values(s.archive,s.target,case s.archive when 'Kepler' then 'Q5' when 'TESS' then 'S1' else 'C5' end,
    packet->>'source_sha',(packet->>'origin')::float8,
    case when s.archive='Kepler' then '["Q6","Q7","Q8","Q9"]'::jsonb else jsonb_build_array(s.later) end,
    packet->>'data',h,true) on conflict do nothing;
  if not found then result:='skip'; end if;
 elsif result not in ('skip','retry','pause') or result is null then raise exception 'Bad outcome'; end if;
 update public.sw_supply_policy set
   reason=case when result in ('retry','pause') then result end,
   failures=case when result in ('retry','pause') then failures+1 else 0 end,
   resume_at=case when result in ('retry','pause') then now()+make_interval(secs=>greatest(900,delay_seconds)) end,
   enabled=enabled and not(result='pause' or (result='retry' and failures>=2));
 update public.sw_supply set state=case when result in ('retry','pause') then
    case when tries>=3 then 'failed' else 'retry' end else result end,lease=null where id=s.id;
 return result='loaded';
end $$;
revoke all on function public.sw_restock_due(),public.sw_restock_claim(),public.sw_restock_finish(uuid,text,int,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.sw_restock_claim(),public.sw_restock_finish(uuid,text,int,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
