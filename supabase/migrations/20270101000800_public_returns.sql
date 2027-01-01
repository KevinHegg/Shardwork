begin;
set local lock_timeout='4s';
-- Soft allocation. Protect in-flight prompts for 20 minutes, honour returns
-- for the entire 24 hours. Only saved reports meet the review target.
alter table public.sw_guest_curves add column goal smallint not null default 3 check(goal between 1 and 50);
alter table public.sw_guest_curves add column public_number bigint generated always as identity;
create unique index sw_guest_number on public.sw_guest_curves(public_number);
create or replace function public.sw_guest_visit(who text,op text,previous_id uuid,answer jsonb)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare t sw_guest_tickets; g sw_guest_curves; picked bigint; stamp timestamptz;
begin
 if who is null or who !~ '^[0-9a-f]{64}$' or op is null or op not in ('start','submit','resume') then raise exception 'Invalid visit'; end if;
 perform pg_advisory_xact_lock(hashtextextended('visit:'||who,0));
 if op='submit' or (op='resume' and previous_id is not null) then
   select * into t from sw_guest_tickets where holder=who and id=previous_id for update;
   if not found then return '{"error":"mismatch"}'; end if;
 else
   select * into t from sw_guest_tickets where holder=who order by issued desc limit 1;
   if op='start' and (t.id is null or previous_id=t.id) then
     perform pg_advisory_xact_lock(40270103);
     if (select count(*) from sw_guest_tickets where issued>now()-interval '24 hours')>=2000 or
       (select count(*) from sw_guest_tickets where holder=who and issued>now()-interval '24 hours')>=25
       or pg_database_size(current_database())>=(select db_budget from sw_capacity)
       then return '{"error":"limit"}'; end if;
     select c.seq into picked from sw_guest_curves c
     cross join lateral (
       select count(saved_at) as completed,
         count(*) filter(where saved_at is null and expires>now() and issued>now()-interval '20 minutes') as recent,
         max(issued) as latest
       from sw_guest_tickets v where v.seq=c.seq
     ) a
     where c.available and a.completed<c.goal and not exists(
       select from sw_guest_tickets v where v.seq=c.seq and v.holder=who and
         (v.saved_at is not null or v.expires>now()))
     order by a.completed+a.recent, a.completed, a.latest nulls first, random() limit 1;
     if picked is null then return '{"error":"empty"}'; end if;
     insert into sw_guest_tickets(holder,seq) values(who,picked) returning * into t;
   end if;
 end if;
 if t.id is null then return '{"status":"new"}'; end if;
 select * into strict g from sw_guest_curves where seq=t.seq;
 if op='submit' and (answer is null or answer->>'SHARD_ID' is distinct from t.id::text or
    answer->>'SHARD_HASH' is distinct from g.sha or (t.report is not null and t.report<>answer))
 then return '{"error":"mismatch"}'; end if;
 stamp:=clock_timestamp();
 if t.saved_at is null and (t.expires<=stamp or not g.available)
 then return jsonb_build_object('status','expired','id',t.id); end if;
 if op='submit' and t.saved_at is null then
   if answer->>'VERDICT'='transit' and (
     (answer->>'EPOCH_DAY')::numeric>g.span or (answer->>'EVENTS')::int>g.samples or
     (answer->>'EPOCH_DAY')::numeric+((answer->>'EVENTS')::int-1)*(answer->>'PERIOD_DAYS')::numeric
        >g.span+(answer->>'DURATION_HOURS')::numeric/48)
     then return '{"error":"span"}'; end if;
   -- Count distinct observed windows near the reported times. Never
   -- substitute gaps or unobserved cycles for measured events.
   if answer->>'VERDICT'='transit' then
     if (answer->>'DURATION_HOURS')::numeric >= 12*(answer->>'PERIOD_DAYS')::numeric or
        (answer->>'EVENTS')::int > (
        with params as (select (answer->>'EPOCH_DAY')::numeric as epoch,
          (answer->>'PERIOD_DAYS')::numeric as period_days,
          (answer->>'DURATION_HOURS')::numeric/48+g.span/1440 as tol),
        times as (select split_part(line,',',1)::numeric-epoch as dt,period_days,tol from params
          cross join lateral string_to_table(g.data,chr(10)) line where line<>''),
        cycles as (select round(dt/period_days) as cycle,dt,period_days,tol from times)
        select case when min(cycle)=0 then count(distinct cycle) else 0 end
        from cycles where cycle>=0 and abs(dt-cycle*period_days)<=tol
       ) then return '{"error":"span"}'; end if;
   end if;
   update sw_guest_tickets set saved_at=stamp,report=answer,receipt=gen_random_uuid() where id=t.id returning * into t;
 end if;
 if t.receipt is not null then return jsonb_build_object('status','saved','id',t.id,'number',g.public_number,
   'goal',g.goal,'received',(select count(*) from sw_guest_tickets v where v.seq=t.seq and v.saved_at is not null),'receipt',t.receipt,'verdict',t.report->>'VERDICT'); end if;
 return jsonb_build_object('status','open','id',t.id,'number',g.public_number,'hash',g.sha,'data',g.data,'expires',t.expires,'samples',g.samples,'span',g.span);
end $$;
revoke all on function public.sw_guest_visit(text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.sw_guest_visit(text,text,uuid,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
