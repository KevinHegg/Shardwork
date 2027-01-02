begin;
set local lock_timeout='4s';

-- Blind, equal-weight phase-binned two-level box least squares. Inputs are
-- disjoint time bins of detrended clean samples, never the selected minima.
-- Score is a ranking statistic, not a calibrated false-alarm probability.
create function public.sw_box_screen(t float8[],y float8[],span float8)
returns jsonb language plpgsql immutable strict security invoker set search_path=pg_catalog as $$
declare
 n int:=cardinality(t); mu float8; noise float8; sums float8[]; counts int[];
 f float8; f0 float8; f1 float8; steps int; trial float8; step float8;
 s float8; k int; v float8; idx int; m int; u float8; power float8; peak float8:=0;
 freq float8; center float8; width int; depth float8; bright float8:=0;
 base float8; cyc int; last_c int; per_cycle float8[]:='{}'; sizes int[]:='{}';
 covered int; hits int; biggest float8; total float8; early float8; late float8;
begin
 if n<100 or n>5000 or cardinality(y)<>n or span<1.8 or span>200 then return null; end if;
 select avg(x),greatest(1,1.4826*percentile_cont(0.5) within group(order by abs(x))) into mu,noise from unnest(y) x;
 for j in 1..n loop y[j]:=greatest(-8*noise,least(8*noise,y[j]-mu)); end loop;
 select avg(x) into mu from unnest(y) x;
 for j in 1..n loop y[j]:=y[j]-mu; end loop;
 f0:=greatest(1.0/25,2.0/span); f1:=1.0/0.6;
 -- Log grid limits cumulative timing drift. Refine the best peak locally.
 steps:=ceil(ln(f1/f0)*span/0.12); step:=ln(f1/f0)/steps;
 for j in 0..steps+17 loop
   if j<=steps then f:=least(f1,f0*exp(j*step));
   else
     if j=steps+1 then
       if freq is null then return null; end if;
       trial:=freq;
     end if;
     f:=trial*exp((j-steps-9)*step/8);
     if f<f0 or f>f1 then continue; end if;
   end if;
   sums:=array_fill(0::float8,array[48]);counts:=array_fill(0,array[48]);
   for i in 1..n loop
     u:=t[i]*f; idx:=1+floor(48*(u-floor(u)));
     sums[idx]:=sums[idx]+y[i]; counts[idx]:=counts[idx]+1;
   end loop;
   -- Include wrap-around boxes. For centered data the decrease in squared
   -- residuals is sum_in^2 / (n_in * (1 - n_in / n)).
   for b in 1..48 loop
     s:=0; k:=0;
     for w in 1..4 loop
       exit when w>0.55*48*f;
       m:=1+(b+w-2)%48; s:=s+sums[m]; k:=k+counts[m];
       if k<6 or k*3>=n or w<0.04*48*f then continue; end if;
       v:=k*(1.0::float8-k::float8/n);
       power:=s*s/v;
       if s>0 then bright:=greatest(bright,power);
       elsif power>peak then
         peak:=power; freq:=f; center:=(b-1+w/2.0)/48; width:=w; depth:=-s/v;
       end if;
     end loop;
   end loop;
 end loop;
 if freq is null or sqrt(peak)<9*noise or peak<1.44*bright then return null; end if;
 -- Count distinct observed cycles. An empty gap supplies neither support
 -- nor a negative observation. Reject one-off dips and one-sided events.
 for i in 1..n loop
   u:=t[i]*freq-center; cyc:=round(u);
   if u-cyc>=-width/96.0 and u-cyc<width/96.0 then
     if last_c is distinct from cyc then
       per_cycle:=array_append(per_cycle,0::float8); sizes:=array_append(sizes,0); last_c:=cyc;
     end if;
     idx:=cardinality(sizes);
     per_cycle[idx]:=per_cycle[idx]-y[i]; sizes[idx]:=sizes[idx]+1;
   end if;
 end loop;
 covered:=cardinality(sizes);
 select count(*) filter(where x>0),max(x),sum(greatest(0,x)),
   sum(x) filter(where i<=covered/2),sum(x) filter(where i>covered/2)
 into hits,biggest,total,early,late from unnest(per_cycle) with ordinality a(x,i);
 if hits<3 or hits*5<covered*3 or biggest>0.45*total or early<=0 or late<=0 then return null; end if;
 return jsonb_build_object('period',1/freq,'epoch',(center-floor(center))/freq,
   'duration',width/(48*freq),'depth',depth,'score',sqrt(peak)/noise,'hits',hits,'covered',covered);
end $$;
revoke all on function public.sw_box_screen(float8[],float8[],float8) from public,anon,authenticated,service_role;

-- Minima and box fits use the same timestamp and integrity checks.
create function public.sw_blind_screen(raw text, fingerprint text) returns jsonb
language plpgsql immutable strict security invoker set search_path=pg_catalog,public as $$
declare p float8; hits int; nominal int; visible int; origin float8; duration float8;
 bt float8[]; byval float8[]; box jsonb; dip jsonb;
begin
 if octet_length(raw)>140000 or right(raw,1)<>chr(10) or encode(sha256(convert_to(raw,'UTF8')),'hex')<>fingerprint
 or raw ~ '[^0-9.,\n-]' or exists(
   select from unnest(string_to_array(left(raw,-1),chr(10))) line
   where line !~ '^[0-9]{1,5}([.][0-9]{1,10})?,-?[0-9]{1,10}([.][0-9]{1,6})?$') then
   return '{"outcome":"invalid"}';
 end if;
   with pts as materialized (
    select split_part(line,',',1)::float8 t,split_part(line,',',2)::float8 y,i
    from unnest(string_to_array(left(raw,-1),chr(10))) with ordinality v(line,i)
   ), ordered as (
    select *,t-lag(t) over(order by i) gap from pts
   ), info as (
    select min(t) t0,max(t) t1,count(*) n,max(t)-min(t) span,min(gap) shortest,
    percentile_cont(0.5) within group(order by gap) step from ordered
   ), residual as (
    select t,y-(avg(y) over lhs+avg(y) over rhs)/2 flux,avg(y) over mid-(avg(y) over lhs+avg(y) over rhs)/2 z,
     max(t) over rhs-min(t) over lhs width,
     max(t) over mid-min(t) over mid core_span from pts
    window mid as (order by i rows between 1 preceding and 1 following),
     lhs as (order by i rows between 25 preceding and 6 preceding),
     rhs as (order by i rows between 6 following and 25 following)
   ), clean as materialized (
    select t,z,flux,min(z) over(order by t rows between 6 preceding and 6 following) low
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
   , edges as (
     select t,case when t-lag(t) over(order by t)>=0.12 then 1 else 0 end gap from clean
   ), islands as materialized (
     select min(t)-0.06 lo,max(t)+0.06 hi from
       (select t,sum(gap) over(order by t) grp from edges) e group by grp
   ), eligible as (
     -- Union the open timing intervals around usable centers. Count integer
     -- cycles inside each island without expanding a dense phase/time join.
     select r.*,a.n visible from ranked r cross join lateral (
       select sum(greatest(0,ceil((hi-r.epoch)/r.period)-floor((lo-r.epoch)/r.period)-1))::int n
       from islands
     ) a where support>=3 and support*5>=3*a.n and a.n>=support
   ), bins as (
     select avg(t-t0) t,avg(flux) y from clean,info
     group by floor((t-t0)/greatest(0.06,info.span/1650))
   )
   select i.span,b.period,b.support,b.visible,b.epoch,
    (select array_agg(t order by t) from bins),(select array_agg(y order by t) from bins)
   into duration,p,hits,visible,origin,bt,byval from info i
   left join lateral (select * from eligible order by support desc,period desc,epoch limit 1) b on true
   where i.n between 200 and 5000 and i.shortest>0 and i.span>=1.8 and (select count(*) from clean)>=i.n/2;
 if duration is null then return '{"outcome":"invalid"}'; end if;
 if p is not null then
   dip:=jsonb_build_object('period',p,'epoch',origin,'hits',hits,'covered',visible);
 end if;
 box:=public.sw_box_screen(bt,byval,duration);
 return jsonb_build_object('outcome',case when dip is null and box is null then 'quiet' else 'flag' end,
   'dip',dip,'box',box);
end $$;
revoke all on function public.sw_blind_screen(text,text) from public,anon,authenticated,service_role;
commit;
