begin;
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create or replace function public.sw_investigate() returns bigint language plpgsql set search_path=public,pg_temp as $$
begin
 perform sw_queue_signals();
 if exists(select from sw_checks where state in ('queued','running') and due<=now()) then
 return (select net.http_post(
 url:='https://dwazhxgvrdxozhjoiaov.supabase.co/functions/v1/agents/nightly',
 headers:=jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||scheduler),
 body:='{"tool":"investigate_due"}'::jsonb,timeout_milliseconds:=60000
 ) from public.sw_root where id=1);
 end if;
 return null;
end $$;
revoke all on function public.sw_investigate() from public,anon,authenticated,service_role;
select cron.schedule('shardwork-investigate','* * * * *','select public.sw_investigate()');
commit;
