begin;
set local lock_timeout='4s';
-- Same scientific checks, now up to 50 per day per survey type.
-- Split IP budgets for preparation, matching and saving to avoid
-- rate limiting submissions after returning a full session.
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
       (select count(*) from sw_guest_tickets where holder=who and issued>now()-interval '24 hours')>=50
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
create or replace function public.sw_community(session text,op text,previous uuid default null,raw text default null,
 fingerprint text default null,kind text default 'curve',model_info jsonb default '{}') returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare who text; ip text; headers jsonb; a jsonb; result jsonb; total int;
 p public.sw_plate_returns; g public.sw_public_plates; c public.sw_guest_tickets; d public.sw_guest_curves;
begin
 if session is null or session !~ '^[a-f0-9]{64}$' or kind is null or kind not in ('curve','plates')
 or op is null or op not in ('start','resume','match','submit') or coalesce(octet_length(raw),0)>2048 or
 (op in ('match','submit') and (previous is null or fingerprint is null or fingerprint !~ '^[a-f0-9]{64}$'))
 then return '{"error":"invalid"}'; end if;
 if model_info is null or jsonb_typeof(model_info)<>'object' or octet_length(model_info::text)>480 then return '{"error":"model"}';end if;
 if model_info-array['provider','model','effort']<>'{}'::jsonb or exists(
   select from jsonb_each(model_info) m where jsonb_typeof(value)<>'string' or
    (value#>>'{}') !~ '^[[:alnum:]][[:alnum:] ._()+/-]{0,79}$'
 ) then return '{"error":"model"}';end if;
 who:=encode(sha256(convert_to('visitor:'||session,'UTF8')),'hex');
 headers:=nullif(current_setting('request.headers',true),'')::jsonb;
 ip:=coalesce(headers->>'cf-connecting-ip',split_part(headers->>'x-forwarded-for',',',1),'unknown');
 if not public.sw_limit('guest:'||op,120) or
    not public.sw_limit('visitor:'||op||':'||encode(sha256(convert_to(ip||':'||floor(extract(epoch from now())/86400)::text,'UTF8')),'hex'),case when op='resume' then 30 else 60 end)
 then return '{"error":"limit"}';end if;
 perform pg_advisory_xact_lock(hashtextextended('visit:'||who,0));
 if kind='curve' then
   if op in ('start','resume') then return public.sw_guest_visit(who,op,previous,null);end if;
   select * into c from public.sw_guest_tickets where id=previous for update;
   if not found then return '{"error":"mismatch"}';end if;
   select * into strict d from public.sw_guest_curves where seq=c.seq;
   if fingerprint<>d.sha then return '{"error":"mismatch"}';end if;
   if c.saved_at is not null and c.holder<>who then return '{"error":"used"}';end if;
   if c.saved_at is null and (not d.available or c.expires<=clock_timestamp()) then return '{"error":"expired"}';end if;
   if op='match' then
     if c.holder=who then return public.sw_guest_visit(who,'resume',previous,null);end if;
     return jsonb_build_object('status','open','id',c.id,'hash',d.sha,'number',d.public_number,'span',d.span,'samples',d.samples,'expires',c.expires);
   end if;
   a:=public.sw_public_fields(raw,null);
   if a is null or a->>'SHARD_ID'<>previous::text or a->>'SHARD_HASH'<>fingerprint then return '{"error":"invalid"}';end if;
   -- Roll back the holder change on any failed validation, even a normal error return.
   begin
     if c.holder<>who then update public.sw_guest_tickets set holder=who where id=previous;end if;
     result:=public.sw_guest_visit(who,'submit',previous,a);
     if result->>'status' is distinct from 'saved' then raise sqlstate 'P2101';end if;
     if c.saved_at is null then update public.sw_guest_tickets set model_info=sw_community.model_info where id=previous;end if;
     return result;
   exception when sqlstate 'P2101' then return coalesce(result,'{"error":"invalid"}'::jsonb);
     when unique_violation then return '{"error":"duplicate"}';
   end;
 end if;
 if op in ('start','resume') then
   select * into p from public.sw_plate_returns where holder=who order by issued desc limit 1;
   if op='start' and (p.id is null or p.id=previous) then
     perform pg_advisory_xact_lock(40270103);
     if (select count(*) from public.sw_plate_returns where issued>now()-interval '24 hours')>=2000
       or (select count(*) from public.sw_plate_returns where holder=who and issued>now()-interval '24 hours')>=50
       or pg_database_size(current_database())>=(select db_budget from public.sw_capacity)
       then return '{"error":"limit"}';end if;
     select x.* into g from public.sw_public_plates x cross join lateral (
       select count(saved_at) as done,count(*) filter(where saved_at is null and issued>now()-interval '20 minutes' and expires>now()) as recent,max(issued) as last_seen
       from public.sw_plate_returns z where z.label=x.label) counts
     where x.available and counts.done<x.goal and not exists(select from public.sw_plate_returns z where z.label=x.label and z.holder=who and (z.saved_at is not null or z.expires>now()))
     order by counts.done+counts.recent, counts.done,counts.last_seen nulls first,random() limit 1;
     if g.label is null then return '{"error":"empty"}';end if;
     insert into public.sw_plate_returns(holder,label) values(who,g.label) returning * into p;
   end if;
   if p.id is null then return '{"status":"new"}';end if;
 else
   select * into p from public.sw_plate_returns where id=previous for update;
   if not found then return '{"error":"mismatch"}';end if;
 end if;
 select * into strict g from public.sw_public_plates where label=p.label;
 if op in ('match','submit') and g.sha<>fingerprint then return '{"error":"mismatch"}';end if;
 if p.saved_at is not null and p.holder<>who then return '{"error":"used"}';end if;
 if p.saved_at is null and (not g.available or p.expires<=clock_timestamp()) then return jsonb_build_object('status','expired','id',p.id);end if;
 if op='submit' then
   a:=public.sw_public_fields(raw,g.epochs);
   if a is null or a->>'SHARD_ID'<>p.id::text or a->>'SHARD_HASH'<>g.sha then return '{"error":"invalid"}';end if;
   if p.saved_at is not null and a<>p.report then return '{"error":"used"}';end if;
   if p.saved_at is null then
     begin
       update public.sw_plate_returns set holder=who,model_info=sw_community.model_info,saved_at=clock_timestamp(),receipt=gen_random_uuid(),report=a where id=p.id returning * into p;
     exception when unique_violation then return '{"error":"duplicate"}';end;
   end if;
 end if;
 if p.receipt is not null then
   select count(*) into total from public.sw_plate_returns where label=p.label and saved_at is not null;
   return jsonb_build_object('status','saved','kind','plates','id',p.id,'number',p.label,'goal',g.goal,
      'received',total,'receipt',p.receipt,'verdict',p.report->>'VERDICT');
 end if;
 return jsonb_build_object('status','open','kind','plates','number',p.label,'hash',g.sha,'id',p.id,'samples',g.epochs,'expires',p.expires);
end $$;

-- A request key makes an interrupted copy retryable. Never store prompt text here.
create table public.sw_public_packs(
 holder text, token uuid, tickets jsonb not null, created timestamptz default now(),
 primary key(holder,token)
);
alter table public.sw_public_packs enable row level security;
revoke all on public.sw_public_packs from public,anon,authenticated,service_role;
create function public.sw_pack(session text,op text,items jsonb,token uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
 who text; seen jsonb; item jsonb; mode text; last_id uuid; r jsonb;
 result jsonb:='[]'; new_items jsonb:='[]'; stop text; alt boolean; i int;
begin
 if session is null or session !~ '^[0-9a-f]{64}$' or op is null or op not in ('start','match','submit')
 or jsonb_typeof(items) is distinct from 'array' or octet_length(items::text)>40000
 or jsonb_array_length(items) not between 1 and (case when op='start' then 5 else 10 end)
 or (op='start' and token is null) then return '{"error":"invalid"}'; end if;
 who:=encode(sha256(convert_to('visitor:'||session,'UTF8')),'hex');
 -- Different lock from the single-ticket visit lock.
 perform pg_advisory_xact_lock(hashtextextended('pack:'||who,0));
 if op='start' then
   delete from public.sw_public_packs where created<now()-interval '2 days';
   select tickets into seen from public.sw_public_packs p where holder=who and p.token=sw_pack.token;
   if seen is not null then items:=seen;op:='match';end if;
 end if;
 for item in select value from jsonb_array_elements(items) loop
   mode:=item->>'kind';
   if op='start' then
     if mode is null or mode not in ('curve','plates','mix') then raise exception 'Invalid kind'; end if;
     alt:=mode='mix';
     if alt then mode:=case when jsonb_array_length(result)%2=0 then 'plates' else 'curve' end; end if;
     for i in 1..2 loop
       if mode='plates' then
         select id into last_id from public.sw_plate_returns where holder=who order by issued desc limit 1;
       else
         select id into last_id from public.sw_guest_tickets where holder=who order by issued desc limit 1;
       end if;
       r:=public.sw_community(session,'start',last_id,null,null,mode);
       exit when not alt or r->>'error' is distinct from 'empty' or i=2;
       mode:=case mode when 'curve' then 'plates' else 'curve' end;
     end loop;
     if r->>'status' is distinct from 'open' or (last_id is not null and last_id::text=r->>'id') then
       stop:=coalesce(r->>'error','busy');exit;
     end if;
     new_items:=new_items||jsonb_build_object('id',r->>'id','hash',r->>'hash','kind',mode);
   else
     begin
       r:=public.sw_community(session,op,(item->>'id')::uuid,case when op='submit' then item->>'report' end,
           item->>'hash',mode,coalesce(item->'modelInfo','{}'));
     exception when data_exception then r:='{"error":"invalid"}'; end;
   end if;
   result:=result||jsonb_build_array(r);
 end loop;
 if op='start' and new_items<>'[]'::jsonb then insert into public.sw_public_packs(holder,token,tickets) values(who,token,new_items); end if;
 return jsonb_build_object('results',result,'stop',stop);
end $$;
revoke all on function public.sw_pack(text,text,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.sw_pack(text,text,jsonb,uuid) to anon;

-- Separate contributor data from observations. Only an approved public
-- report explicitly mapped by a human can ever display an opted-in name.
create table public.sw_photo_credit(
 ticket uuid primary key references public.sw_plate_returns(id),
 contributor uuid not null references auth.users(id) on delete cascade,
 verified_at timestamptz not null default clock_timestamp()
);
create index on public.sw_photo_credit(contributor);
create table public.sw_credit_options(
 contributor uuid primary key references auth.users(id) on delete cascade,
 byline text, alerts boolean not null default false, seen timestamptz default now()
);
create table public.sw_credit_updates(
 receipt uuid primary key, stage text not null check(stage in ('rechecking','explained','candidate','confirmed')),
 released text references public.sw_registry(shard_id), changed timestamptz not null default now(),
 check(stage not in ('candidate','confirmed') or released is not null)
);
alter table public.sw_photo_credit enable row level security;
alter table public.sw_credit_options enable row level security;
alter table public.sw_credit_updates enable row level security;
revoke all on public.sw_photo_credit,public.sw_credit_options,public.sw_credit_updates from public,anon,authenticated,service_role;

create view public.sw_credit_rows as
 select c.contributor,t.receipt,t.saved_at,g.public_number::text as number,'curve'::text as kind,t.report->>'VERDICT' as verdict,
  (select count(*) from public.sw_guest_tickets a where a.seq=t.seq and a.saved_at is not null) as replies,g.goal,
  public.sw_catalog_feedback(t.seq,t.report,g.span) as catalog
 from public.sw_guest_credit c join public.sw_guest_tickets t on c.ticket=t.id join public.sw_guest_curves g using(seq)
 union all
 select c.contributor,t.receipt,t.saved_at,g.label,'plates',t.report->>'VERDICT',
  (select count(*) from public.sw_plate_returns a where a.label=t.label and a.saved_at is not null),g.goal,null
 from public.sw_photo_credit c join public.sw_plate_returns t on c.ticket=t.id join public.sw_public_plates g using(label);
revoke all on public.sw_credit_rows from public,anon,authenticated,service_role;
create function public.sw_my_discoveries(proof text default null,received uuid[] default '{}',prefs jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare account uuid:=auth.uid(); owner_key text; code uuid; chosen uuid; linked uuid; opt public.sw_credit_options; result jsonb;
begin
 if account is null or not exists(select from auth.users u where u.id=account and u.email_confirmed_at is not null
     and u.email is not null and not coalesce(u.is_anonymous,false)) then raise exception 'Verified sign-in required';end if;
 if cardinality(received)>50 or (cardinality(received)>0 and (proof is null or proof !~ '^[0-9a-f]{64}$'))
 then raise exception 'Invalid claim';end if;
 owner_key:=encode(sha256(convert_to('visitor:'||proof,'UTF8')),'hex');
 for code in select distinct unnest(received) order by 1 loop
   select id into chosen from public.sw_guest_tickets where receipt=code and saved_at is not null and holder=owner_key for update;
   if chosen is not null then
     insert into public.sw_guest_credit(ticket,contributor) values(chosen,account) on conflict(ticket) do nothing;
     select contributor into linked from public.sw_guest_credit where ticket=chosen;
   else
     select id into chosen from public.sw_plate_returns where receipt=code and saved_at is not null and holder=owner_key for update;
     if chosen is null then raise exception 'Receipt unavailable';end if;
     insert into public.sw_photo_credit(ticket,contributor) values(chosen,account) on conflict(ticket) do nothing;
     select contributor into linked from public.sw_photo_credit where ticket=chosen;
   end if;
   if linked is distinct from account then raise exception 'Receipt unavailable';end if;
 end loop;
 if prefs is not null then
   if coalesce(prefs->>'byline','') !~ '^[[:alnum:] ._''-]{0,48}$' or jsonb_typeof(prefs->'alerts') is distinct from 'boolean'
    then raise exception 'Invalid preferences';end if;
   insert into public.sw_credit_options(contributor,byline,alerts) values(account,nullif(trim(prefs->>'byline'),''),(prefs->>'alerts')::boolean)
    on conflict(contributor) do update set byline=excluded.byline,alerts=excluded.alerts;
 end if;
 select * into opt from public.sw_credit_options where contributor=account;
 select jsonb_build_object('byline',opt.byline,'alerts',coalesce(opt.alerts,false),'linked',received,
 'contributions',coalesce(jsonb_agg(jsonb_build_object('number',c.number,'saved',c.saved_at,'kind',c.kind,'verdict',c.verdict,
 'receipt',c.receipt,'received',c.replies,'goal',c.goal,'catalog',c.catalog,
 'stage',case when u.released is null or r.approved_at is not null then u.stage end,
 'news',opt.alerts and u.changed>opt.seen and (u.released is null or r.approved_at is not null),
 'title',r.title) order by c.saved_at desc),'[]')) into result
 from public.sw_credit_rows c left join public.sw_credit_updates u using(receipt)
 left join public.sw_registry r on r.shard_id=u.released and r.approved_at is not null where c.contributor=account;
 update public.sw_credit_options set seen=now() where contributor=account;
 return result;
end $$;
revoke all on function public.sw_my_discoveries(text,uuid[],jsonb) from public,anon,authenticated,service_role;
grant execute on function public.sw_my_discoveries(text,uuid[],jsonb) to authenticated;
create function public.sw_public_credits() returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
 select coalesce(jsonb_agg(distinct jsonb_build_object('shard',r.shard_id,'byline',o.byline)),'[]')
 from public.sw_credit_updates u join public.sw_registry r on u.released=r.shard_id and r.approved_at is not null
 join public.sw_credit_rows c on c.receipt=u.receipt join public.sw_credit_options o using(contributor) where o.byline is not null
$$;
revoke all on function public.sw_public_credits() from public,anon,authenticated,service_role;
grant execute on function public.sw_public_credits() to anon,authenticated;
notify pgrst,'reload schema';
commit;
