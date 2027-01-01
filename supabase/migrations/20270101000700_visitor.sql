begin;
set local lock_timeout='4s';
-- Separate public first looks from blind scientific receipts. Never publish
-- an assigned light curve, a source identifier or a reserved observation.
create table public.sw_guest_curves (
 seq bigint primary key references public.sw_discovery_pool,
 data text not null, sha text not null check(sha=encode(sha256(convert_to(data,'UTF8')),'hex')),
 span numeric not null, samples int not null, available boolean not null default true
);
create table public.sw_guest_tickets (
 id uuid primary key default gen_random_uuid(), holder text not null check(holder ~ '^[0-9a-f]{64}$'),
 seq bigint not null references public.sw_guest_curves, issued timestamptz not null default clock_timestamp(),
 expires timestamptz not null default (clock_timestamp()+interval '24 hours'),
 saved_at timestamptz, receipt uuid unique, report jsonb,
 check((saved_at is null and receipt is null and report is null) or
 (saved_at is not null and receipt is not null and report is not null and saved_at<=expires))
);
create index sw_guest_history on public.sw_guest_tickets(holder,issued desc);
create index sw_guest_daily on public.sw_guest_tickets(issued);
create index sw_guest_counts on public.sw_guest_tickets(seq);
create unique index sw_guest_once on public.sw_guest_tickets(holder,seq) where saved_at is not null;
alter table public.sw_guest_tickets enable row level security;
alter table public.sw_guest_curves enable row level security;
revoke all on public.sw_guest_tickets,public.sw_guest_curves from public,anon,authenticated,service_role;
grant select,insert,update on public.sw_guest_tickets to service_role;
grant select on public.sw_guest_curves to service_role;

-- Prepare up to eight untouched stars per survey. Average by elapsed time,
-- omit empty bins. No target selection by observed signal or verdict.
select pg_advisory_xact_lock(40270102);
lock table public.sw_dispatch in share row exclusive mode;
with ranked as (
 select p.seq,row_number() over(partition by archive order by p.seq desc) as n
 from public.sw_discovery_pool p where p.enabled
 and not exists(select from public.sw_dispatch d where d.discovery=p.seq)
 and not exists(select from public.sw_discovery_receipts r where r.seq=p.seq)
 and not exists(select from public.sw_curations c where c.target=p.archive||':'||p.target)
), points as materialized (
 select p.seq,split_part(line,',',1)::numeric as t,split_part(line,',',2)::numeric as y
 from ranked r join public.sw_discovery_pool p using(seq)
 cross join lateral string_to_table(p.data,chr(10)) line
 where n<=8 and line ~ '^[0-9]+([.][0-9]+)?,-?[0-9]+$'
), bins as (
 select seq,round(avg(t),5) as day,round(avg(y)) as ppm
 from (select *,max(t) over(partition by seq) as duration from points) b
 where duration>=6 group by seq,floor(t*720/duration)
), packed as (
 select seq,string_agg(day::text||','||ppm::text||chr(10),'' order by day) as data,
 max(day) as span,count(*) as samples from bins group by seq having count(*)>=300
), reserved as (
 insert into public.sw_guest_curves(seq,data,sha,span,samples)
 select seq,data,encode(sha256(convert_to(data,'UTF8')),'hex'),span,samples from packed returning seq
)
update public.sw_discovery_pool set enabled=false where seq in(select seq from reserved);

-- A future warehouse refresh cannot silently move public curves back to blind work.
create function public.sw_guest_guard() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if new.enabled and exists(select from sw_guest_curves where seq=new.seq) then
   raise exception 'Public first look already allocated';
 end if;
 return new;
end $$;
revoke all on function public.sw_guest_guard() from public,anon,authenticated;
create trigger sw_guest_guard before update of enabled on public.sw_discovery_pool for each row execute function public.sw_guest_guard();
create or replace function public.sw_used_targets(objects text[]) returns jsonb language sql stable set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('key',target,'id',shard_id)),'[]') from (
 select target,shard_id from sw_curations where target=any(objects) and parent is null and
 (shard_id is not null or (state in ('running','failed','screened') and created_at>now()-interval '10 minutes'))
 union all select p.archive||':'||p.target,null from sw_guest_curves g join sw_discovery_pool p using(seq)
 where (p.archive||':'||p.target)=any(objects)) u
$$;

-- The REST worker parses the response into only eight whitelisted fields.
create function public.sw_guest_visit(who text,op text,previous_id uuid,answer jsonb)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare t sw_guest_tickets; g sw_guest_curves; picked bigint; stamp timestamptz;
begin
 if who is null or who !~ '^[0-9a-f]{64}$' or op is null or op not in ('start','submit','resume') then raise exception 'Invalid visit'; end if;
 perform pg_advisory_xact_lock(hashtextextended('visit:'||who,0));
 if op='submit' then
   select * into t from sw_guest_tickets where holder=who and id=previous_id for update;
   if not found then return '{"error":"mismatch"}'; end if;
 else
   select * into t from sw_guest_tickets where holder=who order by issued desc limit 1;
   if op='start' and (t.id is null or (previous_id=t.id and (t.saved_at is not null or t.expires<=clock_timestamp()))) then
     perform pg_advisory_xact_lock(40270103);
     if (select count(*) from sw_guest_tickets where issued>now()-interval '24 hours')>=2000 or
       (select count(*) from sw_guest_tickets where holder=who and issued>now()-interval '24 hours')>=25
       or pg_database_size(current_database())>=(select db_budget from sw_capacity)
       then return '{"error":"limit"}'; end if;
     select c.seq into picked from sw_guest_curves c where c.available and not exists(
       select from sw_guest_tickets v where v.seq=c.seq and v.holder=who and v.saved_at is not null)
       order by (select count(*) from sw_guest_tickets v where v.seq=c.seq and
         (v.saved_at is not null or v.expires>now())),random() limit 1;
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
   update sw_guest_tickets set saved_at=stamp,report=answer,receipt=gen_random_uuid() where id=t.id returning * into t;
 end if;
 if t.receipt is not null then return jsonb_build_object('status','saved','id',t.id,'receipt',t.receipt,'verdict',t.report->>'VERDICT'); end if;
 return jsonb_build_object('status','open','id',t.id,'hash',g.sha,'data',g.data,'expires',t.expires,'samples',g.samples,'span',g.span);
end $$;
revoke all on function public.sw_guest_visit(text,text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.sw_guest_visit(text,text,uuid,jsonb) to service_role;
-- Owner triage only. Agreement between anonymous browsers cannot establish independence.
create view public.sw_guest_review with (security_invoker=true) as
 select seq,count(*) as reports,count(*) filter(where report->>'VERDICT'='transit') as leads,
 count(*) filter(where report->>'VERDICT'='uncertain') as uncertain,
 min(saved_at) as first_report,max(saved_at) as last_report
 from public.sw_guest_tickets where saved_at is not null group by seq;
revoke all on public.sw_guest_review from public,anon,authenticated;
grant select on public.sw_guest_review to service_role;
notify pgrst,'reload schema';
commit;
