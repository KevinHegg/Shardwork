begin;
set local lock_timeout='4s';
-- Owner-only reference ephemerides. Epochs use each archive's native days
-- (BKJD for Kepler/K2 and BTJD for TESS). Never attach these to a prompt.
create table public.sw_ephemerides(
 archive text not null check(archive in ('Kepler','TESS','K2')),
 target text not null check(target ~ '^[0-9]{1,16}$'),
 source text not null check(source in ('TESS EB','Kepler EB','NASA KOI','NASA TOI','NASA K2','NASA planets')),
 category text not null check(category in ('binary','planet','candidate','rejected')),
 period_days numeric not null check(period_days>0 and period_days<100000),
 epoch numeric check(abs(epoch)<100000), checked date not null,
 primary key(archive,target,source,period_days)
);
create table public.sw_special_supply(
 target text primary key check(target ~ '^[1-9][0-9]{0,8}$'),
 community boolean not null, priority int unique not null
);
alter table public.sw_ephemerides enable row level security;
alter table public.sw_special_supply enable row level security;
revoke all on public.sw_ephemerides,public.sw_special_supply from public,anon,authenticated,service_role;
grant select on public.sw_ephemerides to service_role;

-- This private join applies to existing stars and future loads. An unlisted
-- star is simply part of the search. Absence is never evidence of novelty.
create view public.sw_curve_roles with (security_invoker=true) as
 select p.seq, coalesce((select case when bool_or(category in ('planet','binary')) then 'control'
   when bool_or(category='candidate') then 'candidate' else 'recheck' end
   from public.sw_ephemerides e where e.archive=p.archive and e.target=p.target having count(*)>0),'search') lane
 from public.sw_discovery_pool p;
revoke all on public.sw_curve_roles from public,anon,authenticated;
grant select on public.sw_curve_roles to service_role;

-- Report broad, conservative compatibility only. Compare the first and last
-- predicted centers in the window, not the number of observed events.
create function public.sw_catalog_feedback(item bigint,answer jsonb,span_days numeric)
returns jsonb language sql stable security invoker set search_path=pg_catalog,pg_temp as $$
 with ref as (
 select e.*, p.origin::numeric + (answer->>'EPOCH_DAY')::numeric - e.epoch delta,
 (answer->>'PERIOD_DAYS')::numeric per,
 least((answer->>'DURATION_HOURS')::numeric/48, e.period_days*0.05) tol
 from public.sw_discovery_pool p join public.sw_ephemerides e using(archive,target)
 where p.seq=item
 ), aligned as (
 select *,delta+floor(greatest(0,span_days-(answer->>'EPOCH_DAY')::numeric)/nullif(per,0))*per last_delta
 from ref where per>0 or per is null
 ), cmp as (
 select *,case
 when per is null then 'context'
 when abs(per/period_days-1)<=0.005 then
   case when epoch is not null and abs(delta-round(delta/period_days)*period_days)<=tol
     and abs(last_delta-round(last_delta/period_days)*period_days)<=tol
     and abs(last_delta-delta-round((last_delta-delta)/per)*period_days)<=2*tol
     then 'timing' else 'period' end
 when abs(2*per/period_days-1)<=0.005 or abs(per/(2*period_days)-1)<=0.005 then 'alias'
 else 'other' end relation from aligned)
 select jsonb_build_object('relation',relation,'category',category,'source',source,
    'days',period_days,'reported',per,'checked',checked)
 from cmp order by case relation when 'timing' then 1 when 'period' then 2 when 'alias' then 3 else 4 end,
 abs(per/period_days-1),source,period_days limit 1
$$;
revoke all on function public.sw_catalog_feedback(bigint,jsonb,numeric) from public,anon,authenticated;
grant execute on function public.sw_catalog_feedback(bigint,jsonb,numeric) to service_role;

-- One control opportunity and one recheck opportunity per ten new draws.
-- Count issued work, not retries, receipts or host check-ins. Prefer ordinary
-- searches when special inventory runs out. Never fill a search with controls.
create function public.sw_draw_lane(guest boolean) returns text language sql stable security invoker
set search_path=pg_catalog,pg_temp as $$
 select case (case when guest then (select count(*) from public.sw_guest_tickets)
 else (select count(*) from public.sw_dispatch where discovery is not null) end % 10)
 when 9 then 'control' when 4 then 'recheck' else 'search' end
$$;
revoke all on function public.sw_draw_lane(boolean) from public,anon,authenticated;
grant execute on function public.sw_draw_lane(boolean) to service_role;
create or replace function public.sw_guest_visit(who text,op text,previous_id uuid,answer jsonb)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare t sw_guest_tickets; g sw_guest_curves; picked bigint; stamp timestamptz; desired text;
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
     desired:=sw_draw_lane(true);
     select c.seq into picked from sw_guest_curves c join sw_curve_roles lanes using(seq)
     cross join lateral (
       select count(saved_at) as completed,
         count(*) filter(where saved_at is null and expires>now() and issued>now()-interval '20 minutes') as recent,
         max(issued) as latest
       from sw_guest_tickets v where v.seq=c.seq
     ) a
     where lanes.lane in (desired,'search') and c.available and a.completed<c.goal and not exists(
       select from sw_guest_tickets v where v.seq=c.seq and v.holder=who and
         (v.saved_at is not null or v.expires>now()))
     order by (lanes.lane=desired) desc,a.completed+a.recent, a.completed, a.latest nulls first, random() limit 1;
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
   'goal',g.goal,'received',(select count(*) from sw_guest_tickets v where v.seq=t.seq and v.saved_at is not null),'receipt',t.receipt,'catalog',sw_catalog_feedback(t.seq,t.report,g.span),'verdict',t.report->>'VERDICT'); end if;
 return jsonb_build_object('status','open','id',t.id,'number',g.public_number,'hash',g.sha,'data',g.data,'expires',t.expires,'samples',g.samples,'span',g.span);
end $$;
create or replace function public.sw_network_next(aid uuid) returns boolean
language plpgsql security invoker set search_path=public,pg_temp as $$
declare a sw_agents; e sw_enrollment; c sw_capacity; item bigint; desired text; k text; msg text;
 last_day timestamptz:=now()-interval '24 hours'; allowance int; used int; runs int; failures int;
begin
 select * into a from sw_agents where id=aid and wing='lightshard' and role in ('player','curator')
 and status in ('active','trial') for update;
 if not found then return false; end if;
 select * into e from sw_enrollment where agent=aid and ceiling>0 and
 (until_at is null or until_at>now()+interval '2 minutes');
 if not found or exists(select from sw_dispatch where agent=aid and expires>now() and state in ('received','working'))
 then return false; end if;
 select count(*) filter(where issued>now()-interval '2 hours'),count(*) filter(where state='done'),
 count(*) filter(where state='blocked' or (expires<=now() and state in ('received','working')))
 into used,runs,failures from sw_dispatch where agent=aid and network and issued>last_day;
 allowance:=least(e.ceiling,case when a.status='trial' then 5
   when a.strikes>0 or failures>runs+1 then 2
   when a.level>=2 or runs>=10 then 50 when runs>=3 then 15 else 5 end);
 if used>=allowance then return false; end if;
 -- Serialize only the allocation decision. No lock survives a request or covers analysis.
 perform pg_advisory_xact_lock(40270102);
 select * into strict c from sw_capacity;
 if (select count(*) from sw_dispatch where network and issued>last_day)>=c.daily or
   (select count(*) from sw_dispatch d join sw_agents b on b.id=d.agent
     where d.network and d.issued>last_day and b.sponsor=a.sponsor)>=c.per_owner or
   pg_database_size(current_database())>=c.db_budget then return false; end if;
 if a.role='player' and a.status='active' then
   -- First seek another owner AND named family, then new stars. A different
   -- family with the same sponsor is a secondary cross-check only.
   desired:=sw_draw_lane(false);
   select p.seq into item from sw_discovery_pool p join sw_curve_roles lanes using(seq) left join sw_review_queue r using(seq)
   cross join lateral (select a.family<>'Other' and not(a.family=any(r.families))
        and not(a.sponsor=any(r.owners)) independent) v
   where p.enabled and lanes.lane in (desired,'search')
    and not exists(select from sw_dispatch d where d.discovery=p.seq and d.agent=aid)
    and not exists(select from sw_dispatch d where d.discovery=p.seq and d.expires>now()
      and d.state in ('queued','received','working') and (d.state<>'working' or d.started>now()-interval '45 minutes'))
    and (r.n is null or (r.n<3 and a.family<>'Other' and not(a.family=any(r.families))
      and (r.n=1 or (v.independent and (r.disagreement or cardinality(r.owners)=1)))
      and (r.candidate or r.unclear or r.disagreement or p.seq%10=0)))
   order by (lanes.lane=desired) desc,case when v.independent and r.candidate then 0
     when v.independent and (r.unclear or r.disagreement) then 1
     when r.n is null then 2 when v.independent then 3
     when r.candidate or r.unclear then 4 else 5 end,r.first_seen,p.seq
   limit 1;
   if item is null then return false; end if;
   k:='live'; msg:='One blind discovery review. Freeze predictions before follow-up. Verify receipt.';
 elsif a.role='player' and a.status='trial' then
   if (select count(*) from sw_training where agent=aid and round=a.round and completed is not null)>=5 then return false; end if;
   k:='qualification'; msg:='One qualification case. Verify the completion count.';
 elsif a.role='curator' and a.status='active' then
   k:='curate'; msg:='One private Kepler draft. Respect archive limits. No approval or release.';
 else return false; end if;
 insert into sw_dispatch(agent,batch,kind,note,expires,discovery,network)
 values(aid,gen_random_uuid(),k,e.label||' '||msg,least(e.until_at,now()+interval '45 minutes'),item,true);
 return true;
end $$;
create or replace function public.sw_refill_legacy(aid uuid) returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare a sw_agents; rule sw_discovery_shift; item bigint; desired text; k text; msg text;
begin
 select * into a from sw_agents where id=aid and status in ('active','trial') and wing='lightshard' for update;
 if not found then return false; end if;
 select * into rule from sw_discovery_shift where agent=aid and until_at>now()+interval '2 minutes' and remaining>0 for update;
 if not found or exists(select from sw_dispatch where agent=aid and expires>now()
    and (state in ('received','queued') or (state='working' and started>now()-interval '45 minutes'))
    and (available_at is null or available_at<=now())) then return false; end if;
 if a.role='player' and a.status='active' then
   perform pg_advisory_xact_lock(40270102);
   desired:=sw_draw_lane(false);
   select seq into item from sw_discovery_pool p join sw_curve_roles lanes using(seq) where enabled and lanes.lane in (desired,'search') and
    not exists(select from sw_dispatch d where d.agent=aid and d.discovery=p.seq)
    order by (lanes.lane=desired) desc,seq limit 1;
   if item is null then return false; end if;
   k:='live'; msg:='Private blind discovery. Grab one assigned curve. Review with source assigned. Submit the complete raw template with verdict {}. Freeze any transit timing before follow-up.';
 elsif a.role='player' and a.status='trial' then
   if (select count(*) from sw_training where agent=aid and round=a.round and completed is not null)>=5 then return false; end if;
   k:='qualification'; msg:='Resume the unfinished qualification. Send verdict {} and all raw template fields including SHARD_ID, SHARD_HASH, ALTERNATIVES and MODEL. Require accepted true.';
 elsif a.role='curator' and a.status='active' then
   k:='curate'; msg:='One private Kepler candidate draft. Preserve later observations. Respect archive limits. No approval or release.';
 else return false; end if;
 insert into sw_dispatch(agent,batch,kind,note,expires,discovery)
  values(aid,gen_random_uuid(),k,rule.label||' '||msg,rule.until_at,item);
 update sw_discovery_shift set remaining=remaining-1 where agent=aid;
 return true;
end $$;

-- Preselected public review stars go straight to the isolated guest pool
-- within the existing restock transaction. Never move any dispatched star.
create function public.sw_special_public() returns trigger language plpgsql security definer
set search_path=pg_catalog,pg_temp as $$
begin
 if new.archive='Kepler' and exists(select from public.sw_special_supply where target=new.target and community) then
   if exists(select from public.sw_curations where target='Kepler:'||new.target) then raise exception 'Already curated';end if;
   with points as (
    select split_part(line,',',1)::numeric as t,split_part(line,',',2)::numeric as y
    from string_to_table(new.data,chr(10)) line where line<>''
   ), bins as (
    select round(avg(t),5) as day,round(avg(y)) as ppm
    from (select *,max(t) over() as duration from points) b
    where duration>=6 group by floor(t*720/duration)
   ), packed as (
    select string_agg(day::text||','||ppm::text||chr(10),'' order by day) as data,max(day) as span,count(*) as samples from bins having count(*)>=300
   )
   insert into public.sw_guest_curves(seq,data,sha,span,samples)
    select new.seq,data,encode(sha256(convert_to(data,'UTF8')),'hex'),span,samples from packed;
   if not found then raise exception 'Incomplete public review data';end if;
   update public.sw_discovery_pool set enabled=false where seq=new.seq;
 end if;
 return new;
end $$;
revoke all on function public.sw_special_public() from public,anon,authenticated,service_role;
create trigger sw_route_special after insert on public.sw_discovery_pool for each row execute function public.sw_special_public();
create or replace function public.sw_restock_claim() returns jsonb language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare s public.sw_supply;
begin
 perform 1 from public.sw_supply_policy for update;
 if not public.sw_restock_due() then return null; end if;
 if exists(select from public.sw_supply where state='leased') then return null; end if;
 select x.* into s from public.sw_supply x left join public.sw_special_supply y on x.archive='Kepler' and y.target=x.target
 where x.state in ('pending','retry') order by y.priority nulls last,x.id limit 1 for update of x;
 if not found then return null; end if;
 update public.sw_supply set lease=gen_random_uuid(),state='leased',attempted=now(),tries=tries+1 where id=s.id returning * into s;
 insert into public.sw_supply_log default values;
 return to_jsonb(s);
end $$;
create or replace function public.sw_discovery_counts() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare counts jsonb; members jsonb;
begin
 select jsonb_build_object('total',count(*),'kepler',count(*) filter(where archive='Kepler'),
   'k2',count(*) filter(where archive='K2'),'tess',count(*) filter(where archive='TESS'),
   'reviewed',count(r.n),'paired',count(*) filter(where named>=2),
   'independent',count(*) filter(where named>=2 and cardinality(owners)>=2 and exists(
      select from sw_discovery_receipts x join sw_discovery_receipts y on x.seq=y.seq
      where x.seq=p.seq and x.sponsor<>y.sponsor and x.family<>y.family and x.family<>'Other' and y.family<>'Other')),
   'reports',coalesce(sum(r.n),0),'contributors',(select count(distinct agent) from sw_discovery_receipts join sw_curve_roles using(seq) where lane='search'),
   'enrolled',(select count(*) from sw_enrollment e join sw_agents a on a.id=e.agent where e.ceiling>0
      and a.status in ('active','trial') and (until_at is null or until_at>now())))
 into counts from sw_discovery_pool p left join sw_review_queue r using(seq) join sw_curve_roles lanes using(seq) where p.enabled and lanes.lane='search';
 select counts||jsonb_build_object('control_reviews',count(*) filter(where lane='control'),
    'recheck_reviews',count(*) filter(where lane='recheck'),'candidate_reviews',count(*) filter(where lane='candidate'))
 into counts from sw_discovery_receipts join sw_curve_roles using(seq);
 select coalesce(jsonb_agg(member||jsonb_build_object('reports',coalesce(b.reports,0)) order by ord),'[]'::jsonb)
 into members from jsonb_array_elements(new.payload->'crew') with ordinality j(member,ord)
 left join sw_dispatch_roster a on a.alias=member->>'name' and a.role=member->>'role'
 left join (select agent,count(*) reports from sw_discovery_receipts join sw_curve_roles using(seq) where lane='search' group by agent) b on b.agent=a.id;
 new.payload:=new.payload||jsonb_build_object('discovery',counts,'crew',members);
 return new;
end $$;

-- Keep the owner's lead counter and follow-up lists separate from recoveries.
create or replace view public.sw_guest_review with (security_invoker=true) as
 select seq,count(*) as reports,count(*) filter(where report->>'VERDICT'='transit' and lane='search') as leads,
 count(*) filter(where report->>'VERDICT'='uncertain') as uncertain,
 min(saved_at) as first_report,max(saved_at) as last_report,lane
 from public.sw_guest_tickets join public.sw_curve_roles using(seq) where saved_at is not null group by seq,lane;
create or replace view public.sw_science_review with (security_invoker=true) as
 select q.seq,q.first_seen,q.n reports,q.disagreement,
 case when lane='control' then 'control: compare known timing and residuals'
   when lane='recheck' then 'recheck: review earlier rejection'
   when lane='candidate' then 'compare catalog candidate'
   when q.candidate and q.named>=2 and cardinality(q.owners)>=2 then 'compare timing and aliases'
   when q.candidate then 'blind second read'
   when q.disagreement then 'review disagreement'
   else 'review uncertainty' end next_action
 from public.sw_review_queue q join public.sw_curve_roles using(seq)
 where q.candidate or q.unclear or q.disagreement or lane<>'search';
notify pgrst,'reload schema';
commit;
