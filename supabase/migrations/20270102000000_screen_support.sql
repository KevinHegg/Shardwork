begin;
set local lock_timeout='4s';
-- Forward-only detector update; no existing screen is requeued.
create or replace function public.sw_screen_tick() returns text
language plpgsql security invoker set search_path=pg_catalog,public,pg_temp as $$
declare w sw_screen_window; c sw_discovery_pool; p float8; hits int; n int; span float8; result text;
begin
 if not pg_try_advisory_xact_lock(40270103) then return 'busy'; end if;
 select * into w from sw_screen_window where opened<=now() and closes>now() for share;
 if not found then return 'off'; end if;
 if not exists(select from sw_capacity where db_budget>pg_database_size(current_database())+2097152 and daily>0)
    or (select count(*) from sw_screens where screened>=w.opened)>=288 then return 'limit'; end if;
 select d.* into c from sw_discovery_pool d join sw_curve_roles l using(seq)
 where d.enabled and l.lane='search'
 and not exists(select from sw_guest_curves g where g.seq=d.seq)
 and not exists(select from sw_screens s where s.seq=d.seq
   and (s.outcome<>'invalid' or s.version>=2))
 and not exists(select from sw_dispatch j where j.discovery=d.seq)
 and not exists(select from sw_discovery_receipts r where r.seq=d.seq)
 order by d.seq desc limit 1;
 if not found then return 'empty'; end if;
 result:='invalid';
 if right(c.data,1)=chr(10) and encode(sha256(convert_to(c.data,'UTF8')),'hex')=c.sha
 and c.data !~ '[^0-9.,\n-]' and not exists(
   select from unnest(string_to_array(left(c.data,-1),chr(10))) line
   where line !~ '^[0-9]{1,5}([.][0-9]{1,10})?,-?[0-9]{1,10}([.][0-9]{1,6})?$') then
   -- Compare three adjacent points with two local flanks, excluding the
   -- center. Skip gaps. Robust scatter is measured on the smoothed residual.
   with pts as materialized (
    select split_part(line,',',1)::float8 t,split_part(line,',',2)::float8 y,i
    from unnest(string_to_array(left(c.data,-1),chr(10))) with ordinality v(line,i)
   ), ordered as (
    select *,t-lag(t) over(order by i) gap from pts
   ), info as (
    select count(*) n,max(t)-min(t) span,min(gap) shortest,
    percentile_cont(0.5) within group(order by gap) step from ordered
   ), residual as (
    select t,avg(y) over mid-(avg(y) over lhs+avg(y) over rhs)/2 z,
     max(t) over rhs-min(t) over lhs width,
     max(t) over mid-min(t) over mid core_span from pts
    window mid as (order by i rows between 1 preceding and 1 following),
     lhs as (order by i rows between 25 preceding and 6 preceding),
     rhs as (order by i rows between 6 following and 25 following)
   ), clean as materialized (
    select t,z,min(z) over(order by t rows between 6 preceding and 6 following) low
    from residual,info
    -- A dip must have three consecutive samples. Small gaps are acceptable
    -- in the flanking baseline only. Never bridge a gap to create an event.
    where core_span between 1.9*step and 2.1*step and width between 49.9*step and 60.1*step
   ), dips as materialized (
    select t,z from clean where z=low and z< -greatest(1.0,
     (select 4.5*percentile_cont(0.5) within group(order by abs(z)) from clean))
   ), seeds as materialized (
    -- Bound hypothesis generation, not the evidence counted for support.
    select t,z from dips order by z,t limit 24
   ), trials as (
    select distinct a.t epoch,(b.t-a.t)/k period from seeds a,seeds b,generate_series(1,8) k
    where (b.t-a.t)/k between 0.6 and 25
   ), ranked as (
    select epoch,period,count(distinct round((t-epoch)/period)) support
    from trials,dips where abs(t-epoch-round((t-epoch)/period)*period)<0.06
    group by epoch,period
   )
   select i.n,i.span,b.period,b.support into n,span,p,hits from info i
   left join lateral (select * from ranked where support>=3 and support>=0.6*floor(i.span/period)
     order by support desc,period desc,epoch limit 1) b on true
   where i.n between 200 and 5000 and i.shortest>0 and i.span>=1.8 and (select count(*) from clean)>=i.n/2;
   if n is not null then result:=case when p is null then 'quiet' else 'flag' end; end if;
 end if;
 insert into sw_screens(seq,period_days,events,outcome,version) values(c.seq,p,hits,result,3)
 on conflict(seq) do update set period_days=excluded.period_days,events=excluded.events,
  outcome=excluded.outcome,screened=excluded.screened,version=excluded.version
 where sw_screens.outcome='invalid' and sw_screens.version=1;
 return result;
end $$;
revoke all on function public.sw_screen_tick() from public,anon,authenticated,service_role;

commit;
