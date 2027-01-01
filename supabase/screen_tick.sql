begin;
-- Hosted operator only, after explicit authorization. No archive or model calls.
-- Stop early by setting sw_screen_window.closes=now(). The job then removes itself.
set local lock_timeout='4s';
insert into public.sw_screen_window(opened,closes) values(now(),now()+interval '24 hours')
on conflict(singleton) do update set opened=excluded.opened,closes=excluded.closes
where sw_screen_window.closes<=now();
select cron.schedule('shardwork-blind-screen','*/5 * * * *',$job$
  set statement_timeout='15s';
  select case when exists(select from public.sw_screen_window where closes>now())
    then public.sw_screen_tick()
    else cron.unschedule('shardwork-blind-screen')::text end;
$job$);
commit;
