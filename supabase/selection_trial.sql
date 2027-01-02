-- Owner only. No change to archive quotas or existing worker schedules.
begin;
insert into public.sw_selection_run(after_seq)
select coalesce(max(seq),0) from public.sw_discovery_pool;
select cron.schedule('shardwork-selection-500','2-59/5 * * * *',$job$
 set statement_timeout='25s';
 select case when public.sw_selection_tick() in ('complete','off')
 then cron.unschedule('shardwork-selection-500') else false end;
$job$);
commit;
