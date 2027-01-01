begin;
set local lock_timeout='4s';

-- Count only assignable, unused work. Reading stock issues no tickets.
create function public.sw_visit_stock(proof text default null) returns jsonb
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare who text; images int; stars int; ts timestamptz:=now()-interval '24 hours';
begin
 if proof is not null and proof !~ '^[a-f0-9]{64}$' then return '{}'::jsonb;end if;
 if not public.sw_limit('public-stock',300) then return '{}'::jsonb; end if;
 who:=encode(sha256(convert_to('visitor:'||proof,'UTF8')),'hex');
 if pg_database_size(current_database())>=(select db_budget from public.sw_capacity) then
   return '{"curve":0,"plates":0,"mix":0}'::jsonb; end if;
 select greatest(0,least(count(*),
  50-(select count(*) from public.sw_plate_returns where holder=who and issued>ts),
  2000-(select count(*) from public.sw_plate_returns where issued>ts))) into images
 from public.sw_public_plates p where p.available
 and (select count(saved_at) from public.sw_plate_returns t where t.label=p.label)<p.goal
 and not exists(select from public.sw_plate_returns t where t.label=p.label and t.holder=who and (t.saved_at is not null or t.expires>now()));
 -- Count search stars conservatively. An occasional catalog check can substitute.
 select greatest(0,least(count(*),
  50-(select count(*) from public.sw_guest_tickets where holder=who and issued>ts),
  2000-(select count(*) from public.sw_guest_tickets where issued>ts))) into stars
 from public.sw_guest_curves c join public.sw_curve_roles l using(seq) where c.available and l.lane='search'
 and (select count(saved_at) from public.sw_guest_tickets t where t.seq=c.seq)<c.goal
 and not exists(select from public.sw_guest_tickets t where t.seq=c.seq and t.holder=who and (t.saved_at is not null or t.expires>now()));
 return jsonb_build_object('curve',stars,'plates',images,'mix',least(50,stars+images));
end $$;
revoke all on function public.sw_visit_stock(text) from public,anon,authenticated,service_role;
grant execute on function public.sw_visit_stock(text) to anon;

-- Untrusted, optional observations. Never include notes in prompts, scoring or public data.
alter table public.sw_plate_returns add column science_note text check(length(science_note)<=1000);
alter table public.sw_guest_tickets add column science_note text check(length(science_note)<=1000);
create view public.sw_community_followup with (security_invoker=true) as
 with reports as (
 select 'plates' as kind,label as shard,report->>'VERDICT' as verdict,science_note from public.sw_plate_returns where saved_at is not null
 union all
 select 'curve',c.public_number::text,t.report->>'VERDICT',t.science_note from public.sw_guest_tickets t join public.sw_guest_curves c using(seq) where t.saved_at is not null)
 select kind,shard,count(*) as reports,count(science_note) as notes,
 count(distinct verdict)>1 as disagreement,
 case when count(distinct verdict)>1 then 'Blind review of conflicting interpretations'
 when kind='plates' then 'Check brightness against comparison stars and filters'
 else 'Compare frozen timing, aliases and independent observations' end as next_action
 from reports group by kind,shard
 having count(distinct verdict)>1 or bool_or(verdict in ('transit','variable','transient-outburst'));
revoke all on public.sw_community_followup from public,anon,authenticated,service_role;
create or replace function public.sw_pack(session text,op text,items jsonb,token uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
 who text; seen jsonb; item jsonb; mode text; last_id uuid; r jsonb;
 result jsonb:='[]'; new_items jsonb:='[]'; stop text; observed text; stamp timestamptz; alt boolean; i int;
begin
 if session is null or session !~ '^[0-9a-f]{64}$' or op is null or op not in ('start','match','submit')
 or jsonb_typeof(items) is distinct from 'array' or octet_length(items::text)>85000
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
       observed:=nullif(btrim(item->>'note'),'');
       if op='submit' and observed is not null and (jsonb_typeof(item->'note')<>'string' or length(observed)>1000
          or observed ~* '(@|https?:|www[.]|SHARD_ID:|SHARD_HASH:|[a-f0-9]{32})') then
         result:=result||jsonb_build_array(jsonb_build_object('error','note')); continue;
       end if;
       stamp:=clock_timestamp();
       r:=public.sw_community(session,op,(item->>'id')::uuid,case when op='submit' then item->>'report' end,
           item->>'hash',mode,coalesce(item->'modelInfo','{}'));
       -- Only the initial validated save may attach a note. Receipt replays stay immutable.
       if op='submit' and observed is not null and r->>'status'='saved' then
         if mode='plates' then
           update public.sw_plate_returns set science_note=observed where id=(r->>'id')::uuid
             and holder=who and saved_at>=stamp and science_note is null;
         else
           update public.sw_guest_tickets set science_note=observed where id=(r->>'id')::uuid
             and holder=who and saved_at>=stamp and science_note is null;
         end if;
       end if;
     exception when data_exception then r:='{"error":"invalid"}'; end;
   end if;
   result:=result||jsonb_build_array(r);
 end loop;
 if op='start' and new_items<>'[]'::jsonb then insert into public.sw_public_packs(holder,token,tickets) values(who,token,new_items); end if;
 return jsonb_build_object('results',result,'stop',stop);
end $$;
revoke all on function public.sw_pack(text,text,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.sw_pack(text,text,jsonb,uuid) to anon;

-- Prefer blind cross-checks on the next eligible draw. Existing jobs and caps are untouched.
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
     when runs>=1 and (r.candidate or r.disagreement) then 2 when r.n is null then 3 when v.independent then 4
     when r.unclear then 5 else 6 end,r.first_seen,p.seq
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
   select p.seq into item from sw_discovery_pool p join sw_curve_roles lanes using(seq) left join sw_review_queue r using(seq) where p.enabled and lanes.lane in (desired,'search') and
    not exists(select from sw_dispatch d where d.agent=aid and d.discovery=p.seq)
    and not exists(select from sw_dispatch d where d.discovery=p.seq and d.state in ('queued','received','working') and d.expires>now())
    and (r.n is null or (r.n<3 and a.family<>'Other' and not(a.family=any(r.families))))
    order by (lanes.lane=desired) desc,case when r.candidate and not(a.sponsor=any(r.owners)) then 0
        when r.candidate or r.disagreement then 1 when r.n is null then 2 else 3 end,p.seq limit 1;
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


-- Grow over successive stock runs, keeping an untouched reserve for the agents.
create or replace function public.sw_public_refill() returns int language plpgsql set search_path=pg_catalog,pg_temp as $$
declare amount int; added int;
begin
 if not pg_try_advisory_xact_lock(40270102) then return 0;end if;
 select greatest(0,500-count(*)) into amount from public.sw_guest_curves c join public.sw_curve_roles using(seq)
 where c.available and lane='search' and (select count(*) from public.sw_guest_tickets t where t.seq=c.seq and saved_at is not null)<c.goal;
 if amount=0 or pg_database_size(current_database())+2097152>=(select db_budget from public.sw_capacity) then return 0;end if;
 lock table public.sw_dispatch in share row exclusive mode nowait;
 with eligible as (
 select p.seq,row_number() over(order by p.seq) as n from public.sw_discovery_pool p join public.sw_curve_roles using(seq)
 where p.enabled and lane='search' and not exists(select from public.sw_dispatch d where d.discovery=p.seq)
 and not exists(select from public.sw_discovery_receipts r where r.seq=p.seq)
 and not exists(select from public.sw_guest_curves g where g.seq=p.seq)
 and not exists(select from public.sw_curations c where c.target=p.archive||':'||p.target)
 ), ranked as (select seq from eligible where n>100 order by n desc limit least(amount,10)),
 points as materialized (
 select p.seq,split_part(line,',',1)::numeric as t,split_part(line,',',2)::numeric as y
 from ranked r join public.sw_discovery_pool p using(seq)
 cross join lateral string_to_table(p.data,chr(10)) line
 where line ~ '^[0-9]+([.][0-9]+)?,-?[0-9]+$'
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

 get diagnostics added=row_count; return added;
exception when lock_not_available then return 0;
end $$;
revoke all on function public.sw_public_refill() from public,anon,authenticated,service_role;

-- Three panels per anonymized PNG. The fingerprint binds the one-line manifest.
insert into public.sw_public_plates(label,sha,epochs)
select label,encode(sha256(convert_to('ABC '||file_hash||chr(10),'UTF8')),'hex'),3 from (values
 ('P101','ff34937395527bf90848efec254d9c37afaab636d7d3f62167f8e111032559b8'),
 ('P102','5c57e44127c05b495910568823dd7988666bc55a78da2eec7cc66bbdef8d509e'),
 ('P103','906e58ce66669ea3093ae7ee84ab69ad05fd77c3ce01c3f4602325ece7df10bb'),
 ('P104','45f7d571c0e17818cf9e1f12d7d8e3f687f3e165a726f35c3ee0473b0ff0276c'),
 ('P105','e1730c4d0bb3efcfba5d3e4b58a7c8904c4c385d91dea4b4497cc7cf6f5079f9'),
 ('P106','6b21e3895c7e6c9f98e4365cae88ed61626b2a56be944c38f4e6de3b09532b40'),
 ('P107','e597a140968677b53528e092caa41d3135a1212f77aa6bee53c3823cb9b6bfad'),
 ('P108','19b78e172b657cee542b655576f5d7b7e1022cc72ccd35b3ada734d43232faf7'),
 ('P109','c307f7332d0562b51c03cf0970d13a615d17d49a6c014450198cc407ada4b757'),
 ('P110','571d9898c7dc38a05e9649af1780d4fa1a3ae0fa4d85a982175eca32609373f9'),
 ('P111','a25ac8b11093dd2682a4f4b2035606b32fbbaa1c1965ae1327de98108704d133'),
 ('P112','b8e116daea94d3b38c146fcd38093c4a9a7e73060184fb567bebb550896bb665'),
 ('P113','2754c095a13cf05d60e324fbcec971f15a661c706b255dde4f851d5f892c7aaf'),
 ('P114','f2053232400e78ec60f4fdbbb787f57912ada4a34a5db8693467d28f943253d6'),
 ('P115','ddeefda0d7a8a98d04385da6f5ddfffa2bd29a2688250a8bbd942aca8e9226b2'),
 ('P116','1d2f9faddb4f61db90e1d876434443c84f7692c3c217df42d3268aab25c1e133'),
 ('P117','746f7ee618c831c798086fe74b76ed9302f980cc63c235faecc87ef6e0dddb3b'),
 ('P118','0bde29d05292e234861561687a7e3648a8c286b683e89d56876745862521e17a'),
 ('P119','144f2a23e8859fef3e152693168a07ebd2f7171b88f2ffb6532d5753fe97106e'),
 ('P120','f59e355557fe3ca76f71912a3b8594c451d1a86efb7f2df7963a169817ffd566'),
 ('P121','68a79051ca0453640e46df50c25aefb788567fa6493e192adca0fe9a4aa1afc2'),
 ('P122','12fe65980a97c3697a6dbf0d174ca493efe9b7f73a4d3620327cd5af8d82761e'),
 ('P123','9424417b9e8f9dfb97607a5ba4a87e4aef0b1efce50e0a573190410ce41c1567'),
 ('P124','abe4bb06d0db8597c6f985a195059d63e0e00179ceed7c4f8554db0f511ab42c'),
 ('P125','2d72d1fa9fc67c8827c525acaa9d4536d92c1f50f165b10e8307b9a258840547'),
 ('P126','19980b6f9d7d2ea08ae9b18fabb66ff80d30559e07b53b7997f0a83fbf54f961'),
 ('P127','fb258f7e333412e6d40cb4a6cde003389964677d1b3980cfe619b737a14056da'),
 ('P128','27cf72940ee48db4064f6f598162ead52c5f6d53acd63a04106fa5a272daa776'),
 ('P129','cb3dc6ce12b52af13d41475b73ba44190d265a7498f6845d8bc8425ab57831e4'),
 ('P130','2ccb0cc580877b7b267e1ba144eeca1746fa85ea8e05eff1c780ba81eeb9d056'),
 ('P131','557924175f52cf046ef089291ff949d26f0805f0c6def0d5ceea6a9165067c26'),
 ('P132','a20b78381a9195f12870bc4080394bbfd810d7e2ed2d0a4d7acd0f187df346b9'),
 ('P133','fd93d4e6b30c67445a9cfde4884e76395212ea310ef6c4145363b4f1ccb77946'),
 ('P134','a653e9b4d4ec7279fafdff564e040f21be7874dbca1346bd8180324e61ce4d36'),
 ('P135','3683f785bd5945afe09ae28bb96853022d7d4f8c8503aee52dee0951991a6668'),
 ('P136','4908c6db2ff745961f247d5d8c5efea3e116c9b520a20cbe998b4c83ea683ef8'),
 ('P137','22fef63340d4cef42c5bd934c8b2838d4f74c185bbb9a8c8c0a4299556daf4f1'),
 ('P138','b6b560cb9f01cad3646788c26d36ed2fda7feec903a3fe9ddc2d0d8d20c575ec'),
 ('P139','feb64c20d87c34c7858c5e5f7469a25580df2947516792799577b83bea7001d1'),
 ('P140','2e13e2c156c7bf8a4257036dc42a8245f709ca257c081961bfc476adbb12a8a2'),
 ('P141','7fadc121e567e3aba32d90ce5cefcc4a38405f127faeb411ae6cc282309cd8c9'),
 ('P142','e9bc7f06d79ef0123ff9041e8b354eaf515292d617dd7677dae08b9b1f107bea'),
 ('P143','dbf9f8c41356472400d0d38a72c6f42efbef372ca8125a0c40a347efbf92190c'),
 ('P144','e15dfaa345c71194e2e76a5956c114cf3d194a12b86b392eee9579b89e3ce912'),
 ('P145','6f03e2761028c409019904a64d32da302929709ed4fb11f105191004465dd0cc'),
 ('P146','e0b4b249ed60820c8cda869417f601b6f01b34870e66c0d616f66d6e5cc292e9'),
 ('P147','5d2830453400968064f2385f9ae1c2d93a284277311c9ca7e218c97945fefe26'),
 ('P148','825a1293751cbf4072d2c3e1807b3fb82393b6d2bf22d098a043d6f2fc84c3a6'),
 ('P149','4313c2291a20c2776448fc4e1b9152384af65956465c667f47797733e21e05f6'),
 ('P150','b322068b89a7095e369ac537ca217658b3bcf900b994c29c39367890f39516b8'),
 ('P151','fbbef3e3c9a787156c0cc9a8b35a832b18c37c680a2cc45b7aab478cb965fb32'),
 ('P152','a22cb63b93d07f870c5f6c139ffe3cfc09ddcb4e434d56d6809897e79373e930'),
 ('P153','3b4ddcda03dcac3425aa4275b170f03b9ca93c68421cbcfab1c689b9e65a61f1'),
 ('P154','e752047a3e23235bfdd2667c5020a7f14940bc68a6b0fcaec39850078180947b'),
 ('P155','5d94638e3801a7c1b4d045b0bb65e373c1c757714f1b8be9b486dbcc0b14cc14'),
 ('P156','c7050e901ffee90ba9608abb3d6b08e105ed4bc6dd231820e0a2269b2a665aac'),
 ('P157','b866799f66fa469f00f738d67ffc96edd56e8c63eaa94cd1395765c0fb6c62e6'),
 ('P158','f5ed5e949a929f0a544038b0ad444499caaa66d0b68ec2d67ebf3c575b1a70db'),
 ('P159','ec6a38e4b7ce90393fe7e79c1ce399e44ab9e805148ea1e6b017e9851f38cd1e'),
 ('P160','426a6261fab4e366f0af4703c0c6848ea21d65c4eadbeb8d1aa85c1d79dbb780'),
 ('P161','94ebaa3128404e87389dc5fd2f403e22228ab24b6329b96c5bb5a041d334fb73'),
 ('P162','daa74cc1e3fb38bf331aafe15b3ace3a50a802e48311284a7cc9cb720805833e'),
 ('P163','42de61323e974684b9b9e0d3a53cdd569cc3a6ed81bbcfa6ecc4a5b601af952b'),
 ('P164','9257f6f5380ff6e77e4022e9ad8ab4bc87459779df1068b834f29603f4922d0f'),
 ('P165','bfdb84e9fa60d5e6f68e0cf18705e513c885f4728488ffc2e76961aa999a59ba'),
 ('P166','56d35c92debff482d8b13246b6fe71f6c9625bcd59659b6400e2dc29e636f7e0'),
 ('P167','3e39cb25ab3a854e8dea7d2ab21cfb838c7dd77bbb187676cade0233007f797e'),
 ('P168','330f6605de2c285a70eafdd9d5b88043c5479c4a0b8e152647b1bc9627d79742'),
 ('P169','8b0294f69f9c2518c81f227d10ad342e9ee04aca0949337b6042a629188f1bb2'),
 ('P170','4bf051eeeb69db6271d3bf2ad3db943c6b9c60b1f357b22ae5b747a36924f46b'),
 ('P171','65ee4b4731d0eb98a4e81de9b776dda4b7e84d00d2cb834d5adf17cfe24d404c'),
 ('P172','8f460c6e6a3cd5b6b402f1d9abb1d9f03a605b715ca2c9f1295fdf729310d72c'),
 ('P173','32168a4463a7675579c7f08b5bc364d21e5c94044de5a6e5339a930287ffc3ab'),
 ('P174','6d9d7e2e8a1f4dbf5f32c7cd18ec66535aab890ee0bcc6c4caf6c45b5f95ad7b'),
 ('P175','3eede37d59e8b7236417564052ee085145eaa606523aca6c1a4bb6f825aca0f4'),
 ('P176','678bce9a815f6ef79ddbd4a4848fee83e6dbc375eef521786768ae4728e02108'),
 ('P177','61df680ecb7cbef2cb1361ac987912a837358459e91932b88df0843c29131cd9'),
 ('P178','cc9b441ef8ea50e487884d010788a2c682ba464f7067a16ba71f6ce910fae725'),
 ('P179','dfed2c83cf949a20285f8330af755d2ad26525b3f6b84073e650112b13a3bba9'),
 ('P180','3c2b38a862d62f153edf7d6b2d5923070ed7f7b4c14b34c392dc42c23eedc26c'),
 ('P181','c6e544ed52aca736162b2bf26eef02058c8993e83b29bb5b8927c166608cf7fa'),
 ('P182','87f23d6997e88e37afd22be492a6af9eeae090d6852005ca21ac0c160bbb0afc'),
 ('P183','f86272ffdf718a560ce63028ecc87a17caf455b25f7b39a6e3c4f647c9e8cbb6'),
 ('P184','56121422550702a1b77958d210cbdccf0881eb183a42843fdedd010fe925da64'),
 ('P185','e6dd47d8cac4ae993a6aa34af56c52f54dc4dfca46a55488934a1ee9d75e0aca'),
 ('P186','c2afb18580688e4b9a83d77c0699274c8a46951d06dfeb98e27ef489747eccee'),
 ('P187','4538142b8e22e0b37e93ad2e95d695905d9aad93b1725a848ba8387e0c220e6e'),
 ('P188','b080546f402319b5b7942308659382e4462aabbb24fda2bde5fa6a755965ffd5'),
 ('P189','e5d32f11bdf6dd8f236f525b87e855c114cc71d79a28675d3030d068fe5a80ac'),
 ('P190','b9a041c5f1c61f9ab6859ae25c8def4ec34418d33679e29e6bcd27ead2c723a2'),
 ('P191','f706820a643c5675928fc829c532e71f682cd819cdd2198d5d8e1d25b41f65c6'),
 ('P192','1ddd78437f18f607449981677562849cf471bd91f967b16a009980da45a3add3'),
 ('P193','c3dae5179018e18ab4b2fb8ab317244a303b21c576908277cc9f1cb3fe20674b'),
 ('P194','7075ddf8f16e5c512d1cf558f665694a5fdef4ccfbba4f58c326f104e1585a62'),
 ('P195','9ac8d37a0e8e0c6f13007e3d2f2c0ab9a54933266240cca1152dbd8b38adce80'),
 ('P196','d52c0f222bbc3b1e56f7b843b02344541dc9295ca5c3c1044718414e374aca34'),
 ('P197','07b4c76b104c6e62091fca23078eaaf032543bb7f9a6f8780ee3ee179ab7e2e4'),
 ('P198','1b9ee4beb80528bd2673de1f41c3627799a124cd6045584900e4f8cb82803132')
) a(label,file_hash);
notify pgrst,'reload schema';
commit;
