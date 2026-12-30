-- For the Shardwork hosted project only. Run as the project owner after deployment.
begin;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create or replace function public.sw_nightly() returns bigint language sql set search_path=public,pg_temp as $$
 select net.http_post(
 url:='https://dwazhxgvrdxozhjoiaov.supabase.co/functions/v1/agents/nightly',
 headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||scheduler),
 body:='{"tool":"score_due"}'::jsonb,timeout_milliseconds:=60000
 ) from public.sw_root where id=1
$$;
revoke all on function public.sw_nightly() from public,anon,authenticated,service_role;
select cron.schedule('shardwork-score','15 3 * * *','select public.sw_nightly()');
commit;
