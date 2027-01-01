begin;
set local lock_timeout='4s';
-- Private, revocable research credit only. No Supabase refresh token on the site.
create table public.sw_credit_devices (
  key_hash text primary key,
  holder text unique not null,
  contributor uuid not null references auth.users(id) on delete cascade,
  address_hash text not null,
  remembered boolean not null,
  expires timestamptz not null
);
create index on public.sw_credit_devices(expires);
alter table public.sw_credit_devices enable row level security;
revoke all on public.sw_credit_devices from public,anon,authenticated,service_role;

-- Factor out the unchanged receipt checks. Only the two wrappers below
-- may supply an account, from a verified JWT or a validated device.
create function public.sw_credit_for(account uuid,proof text,received uuid[],prefs jsonb,link_only boolean default false)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
declare owner_key text; code uuid; chosen uuid; linked uuid; opt public.sw_credit_options; result jsonb;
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
 if link_only then return '{}'::jsonb; end if;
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
revoke all on function public.sw_credit_for(uuid,text,uuid[],jsonb,boolean) from public,anon,authenticated,service_role;
create or replace function public.sw_my_discoveries(proof text default null,received uuid[] default '{}',prefs jsonb default null)
returns jsonb language sql security definer set search_path=pg_catalog,pg_temp as $$
 select public.sw_credit_for(auth.uid(),proof,received,prefs)
$$;

create function public.sw_credit_device(proof text,action text,device text default null,
 remember boolean default false,received uuid[] default '{}',prefs jsonb default null,items jsonb default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
 d public.sw_credit_devices; account uuid; address text; secret text; owner_key text;
 result jsonb:='{}'; ids uuid[]; total bigint; issued timestamptz;
begin
 if proof is null or proof !~ '^[0-9a-f]{64}$' or action is null then raise exception 'Invalid visit'; end if;
 owner_key:=encode(sha256(convert_to('visitor:'||proof,'UTF8')),'hex');
 if action='connect' then
   account:=auth.uid();
   if account is null then raise exception 'Verified sign-in required'; end if;
   perform pg_advisory_xact_lock(hashtextextended('credit:'||owner_key,0));
   delete from public.sw_credit_devices where expires<=now();
   if exists(select from public.sw_credit_devices where holder=owner_key and contributor<>account)
   then raise exception 'Sign out before switching'; end if;
   result:=public.sw_credit_for(account,proof,received,null);
   select lower(email) into strict address from auth.users where id=account;
   secret:=replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
   insert into public.sw_credit_devices values(
    encode(sha256(convert_to(secret,'UTF8')),'hex'),owner_key,account,
    encode(sha256(convert_to(address,'UTF8')),'hex'),remember,
    now()+case when remember then interval '30 days' else interval '30 minutes' end)
    on conflict(holder) do update set key_hash=excluded.key_hash,expires=excluded.expires,
      remembered=excluded.remembered,address_hash=excluded.address_hash
    returning * into d;
   result:=result||jsonb_build_object('device',secret);
 else
   if device is null or device !~ '^[0-9a-f]{64}$' then return '{"expired":true}';end if;
   select * into d from public.sw_credit_devices where holder=owner_key
    and key_hash=encode(sha256(convert_to(device,'UTF8')),'hex') for update;
   if not found then return '{"expired":true}';end if;
   account:=d.contributor;
   select lower(email) into address from auth.users where id=account and email_confirmed_at is not null
     and not coalesce(is_anonymous,false);
   if action='logout' or d.expires<=clock_timestamp() or address is null or
      d.address_hash<>encode(sha256(convert_to(address,'UTF8')),'hex') then
     delete from public.sw_credit_devices where key_hash=d.key_hash;
     return '{"expired":true}';
   end if;
   if action in ('touch','submit','prefs','claim') and not d.remembered then
     update public.sw_credit_devices set expires=clock_timestamp()+interval '30 minutes'
       where key_hash=d.key_hash returning * into d;
   end if;
   if action in ('history','claim','prefs') then
     result:=public.sw_credit_for(account,proof,case when action='claim' then received else '{}'::uuid[] end,
           case when action='prefs' then prefs end);
   elsif action='submit' then
     -- Reuse the anonymous validator and its rate limits. Only a new save
     -- in this transaction gets automatic credit, never a resumed receipt.
     issued:=clock_timestamp();
     result:=public.sw_pack(proof,'submit',items,null);
     select coalesce(array_agg(t.receipt),'{}') into ids from (
       select receipt,saved_at,holder from public.sw_guest_tickets
       union all select receipt,saved_at,holder from public.sw_plate_returns
     ) t join jsonb_array_elements(result->'results') x on t.receipt=(x->>'receipt')::uuid
     where t.holder=owner_key and t.saved_at>=issued and x->>'status'='saved';
     if cardinality(ids)>0 then
       perform public.sw_credit_for(account,proof,ids,null,true);
     end if;
     result:=result||jsonb_build_object('credited',ids);
   elsif action not in ('status','touch') then raise exception 'Invalid action';end if;
 end if;
 select (select count(*) from public.sw_guest_credit where contributor=account)
       +(select count(*) from public.sw_photo_credit where contributor=account) into total;
 return result||jsonb_build_object('masked',left(address,1)||'•••@'||split_part(address,'@',2),
    'total',total,'remember',d.remembered,'expires',d.expires);
end $$;
revoke all on function public.sw_credit_device(text,text,text,boolean,uuid[],jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.sw_credit_device(text,text,text,boolean,uuid[],jsonb,jsonb) to anon,authenticated;
notify pgrst,'reload schema';
commit;
