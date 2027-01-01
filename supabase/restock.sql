-- Hosted project only. Install after deploying the worker and loading the private source manifest.
begin;
create or replace function public.sw_restock_tick() returns bigint language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 perform 1 from sw_supply_policy for update;
 if exists(select from sw_supply where state='leased' and attempted<now()-interval '10 minutes') then
   update sw_supply_policy set enabled=false,reason='interrupted' where singleton=true;
   return null;
 end if;
 if sw_restock_due() and not exists(select from sw_supply where state='leased') then
  return (select net.http_post(
   url:='https://dwazhxgvrdxozhjoiaov.supabase.co/functions/v1/agents/nightly',
   headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||scheduler),
   body:='{"tool":"restock_due"}'::jsonb,timeout_milliseconds:=60000
  ) from sw_root where id=1);
 end if;
 return null;
end $$;
revoke all on function public.sw_restock_tick() from public,anon,authenticated,service_role;
select cron.schedule('shardwork-restock','*/5 * * * *','select public.sw_restock_tick()');
update sw_supply_policy set enabled=true where reason is null;
commit;
