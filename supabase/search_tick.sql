-- Hosted only. Replace the existing five-minute worker, never add another downloader.
begin;
create or replace function public.sw_restock_tick() returns bigint language plpgsql security invoker set search_path=public,pg_temp as $$
declare work text;
begin
 perform sw_freeze_search();
 perform 1 from sw_supply_policy for update;
 if exists(select from sw_supply where state='leased' and attempted<now()-interval '10 minutes')
    or exists(select from sw_frozen_search where state='running' and due<=now()) then
   update sw_supply_policy set enabled=false,reason='interrupted' where singleton;
   return null;
 end if;
 if exists(select from sw_frozen_search where state='running') or exists(select from sw_supply where state='leased') then return null; end if;
 if sw_replay_due() then work:='replay_due';
 elsif sw_restock_due() then work:='restock_due';
 else return null; end if;
 return (select net.http_post(
   url:='https://dwazhxgvrdxozhjoiaov.supabase.co/functions/v1/agents/nightly',
   headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||scheduler),
   body:=jsonb_build_object('tool',work),timeout_milliseconds:=60000
  ) from sw_root where id=1);
end $$;
revoke all on function public.sw_restock_tick() from public,anon,authenticated,service_role;
select public.sw_freeze_search();
commit;
