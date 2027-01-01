begin;
set local lock_timeout='4s';
-- Public pilot remeasurement only. Never draw from training or private plate storage.
create table public.sw_public_plates (
  label text primary key check(label ~ '^P[0-9]{3}$'),
  sha text not null unique check(sha ~ '^[0-9a-f]{64}$'),
  epochs int not null check(epochs between 2 and 12),
  goal int not null default 3 check(goal between 1 and 50),
  available boolean not null default true
);
insert into public.sw_public_plates(label,sha,epochs) values
('P003','6b119a15f26386f9f2e82c286f5837ac58b8dac3d85b03d9652fc4206f570148',4),
('P005','d65344a81c5dcdc5bebabd1cf5df0d549c2b34f3e0dc7779a679a3781742792a',6);
create table public.sw_plate_returns (
 id uuid primary key default gen_random_uuid(), label text not null references public.sw_public_plates,
 holder text not null check(holder ~ '^[0-9a-f]{64}$'), issued timestamptz not null default clock_timestamp(),
 expires timestamptz not null default clock_timestamp()+interval '24 hours',
 saved_at timestamptz, receipt uuid unique, report jsonb,
 check((saved_at is null and receipt is null and report is null) or
 (saved_at is not null and receipt is not null and report is not null and saved_at<=expires))
);
create index sw_plate_holder on public.sw_plate_returns(holder,issued desc);
create index sw_plate_balance on public.sw_plate_returns(label,issued desc);
create unique index sw_plate_single on public.sw_plate_returns(holder,label) where saved_at is not null;
alter table public.sw_plate_returns enable row level security;
alter table public.sw_public_plates enable row level security;
revoke all on public.sw_plate_returns,public.sw_public_plates from public,anon,authenticated,service_role;
grant select on public.sw_plate_returns,public.sw_public_plates to service_role;

-- Self-reported model labels never count as evidence of independent review.
alter table public.sw_guest_tickets add column model_info jsonb;
alter table public.sw_plate_returns add column model_info jsonb;

-- Parse only the canonical fields. No chat transcript, remote URL, or free text.
create function public.sw_public_fields(raw text,epochs int) returns jsonb
language plpgsql immutable set search_path=pg_catalog,pg_temp as $$
declare obj jsonb:='{}'; line text; k text; v text; verdict text; letters text;
begin
 if raw is null or octet_length(raw)>2048 then return null; end if;
 foreach line in array string_to_array(raw,chr(10)) loop
   if line !~ '^[A-Z_]+: [a-zA-Z0-9.>_-]+$' then return null;end if;
   k:=split_part(line,': ',1); v:=lower(split_part(line,': ',2));
   if obj?k then return null;end if;
   obj:=obj||jsonb_build_object(k,v);
 end loop;
 if not obj ?& array['SHARD_ID','SHARD_HASH','VERDICT'] then return null;end if;
 verdict:=obj->>'VERDICT';
 if epochs is not null then
   if verdict not in ('variable','transient-outburst','no-change','artifact','uncertain') or
      not obj ?& array['RANKING_BRIGHT_TO_FAINT','CONFIDENCE','TARGET_VERIFIED'] or
      obj-array['SHARD_ID','SHARD_HASH','VERDICT','RANKING_BRIGHT_TO_FAINT','CONFIDENCE','TARGET_VERIFIED']<>'{}'::jsonb or
      obj->>'CONFIDENCE' !~ '^(100|[1-9]?[0-9])$' or obj->>'TARGET_VERIFIED' not in ('yes','no') or
      (obj->>'TARGET_VERIFIED'='no' and verdict<>'uncertain') then return null;end if;
   letters:=upper(obj->>'RANKING_BRIGHT_TO_FAINT');
   if letters='NONE' then
      if verdict in ('variable','transient-outburst') then return null;end if;
   elsif letters !~ '^[A-L](>[A-L])+$' or obj->>'TARGET_VERIFIED'='no' or
      (select string_agg(x,'' order by x) from unnest(string_to_array(letters,'>')) x)<>left('ABCDEFGHIJKL',epochs)
      then return null;end if;
   return obj||jsonb_build_object('CONFIDENCE',(obj->>'CONFIDENCE')::int,'RANKING_BRIGHT_TO_FAINT',letters);
 end if;
 if verdict not in ('transit','no-transit','uncertain') or
   obj-array['SHARD_ID','SHARD_HASH','VERDICT','PERIOD_DAYS','EPOCH_DAY','DURATION_HOURS','DEPTH_PPM','EVENTS']<>'{}'::jsonb then return null;end if;
 foreach k in array array['PERIOD_DAYS','EPOCH_DAY','DURATION_HOURS','DEPTH_PPM','EVENTS'] loop
   v:=obj->>k;
   if v is null then return null;end if;
   if verdict='transit' then
     if v !~ '^[0-9]{1,7}([.][0-9]{1,9})?$' or (k='EVENTS' and v !~ '^[0-9]+$') then return null;end if;
     obj:=obj||jsonb_build_object(k,v::numeric);
   elsif v='none' then obj:=obj||jsonb_build_object(k,null);
   else return null;end if;
 end loop;
 if verdict='transit' and ((obj->>'PERIOD_DAYS')::numeric not between 0.000000001 and 25
 or (obj->>'DURATION_HOURS')::numeric<=0 or (obj->>'DEPTH_PPM')::numeric not between 0.000000001 and 1000000
 or (obj->>'EVENTS')::int<3) then return null;end if;
 return obj;
end $$;
revoke all on function public.sw_public_fields(text,int) from public,anon,authenticated;

-- Scoped, sessionless PostgREST endpoint for copies of the site. ID + fingerprint
-- allow one return, never access to another browser's saved receipt or account.
create function public.sw_community(session text,op text,previous uuid default null,raw text default null,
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
    not public.sw_limit('visitor:'||encode(sha256(convert_to(ip||':'||floor(extract(epoch from now())/86400)::text,'UTF8')),'hex'),30)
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
       or (select count(*) from public.sw_plate_returns where holder=who and issued>now()-interval '24 hours')>=25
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
revoke all on function public.sw_community(text,text,uuid,text,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.sw_community(text,text,uuid,text,text,text,jsonb) to anon;
notify pgrst,'reload schema';
commit;
