begin;
-- Keep the production SQL write guard enabled. The archive worker must
-- identify its singleton explicitly, even though only one row can exist.
create or replace function public.sw_restock_finish(ticket uuid,result text,delay_seconds int,packet jsonb)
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
   enabled=enabled and not(result='pause' or (result='retry' and failures>=2)) where singleton=true;
 update public.sw_supply set state=case when result in ('retry','pause') then
    case when tries>=3 then 'failed' else 'retry' end else result end,lease=null where id=s.id;
 return result='loaded';
end $$;
revoke all on function public.sw_restock_finish(uuid,text,int,jsonb) from public,anon,authenticated;
grant execute on function public.sw_restock_finish(uuid,text,int,jsonb) to service_role;
commit;
