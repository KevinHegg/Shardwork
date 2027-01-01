begin;
set local lock_timeout='4s';
create or replace function public.sw_pack(session text,op text,items jsonb,token uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
 who text; seen jsonb; item jsonb; mode text; last_id uuid; r jsonb;
 result jsonb:='[]'; new_items jsonb:='[]'; stop text; observed text; stamp timestamptz; alt boolean; i int;
begin
 if session is null or session !~ '^[0-9a-f]{64}$' or op is null or op not in ('start','match','submit')
 or jsonb_typeof(items) is distinct from 'array' or octet_length(items::text)>85000
 or jsonb_array_length(items) not between 1 and 10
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

commit;
