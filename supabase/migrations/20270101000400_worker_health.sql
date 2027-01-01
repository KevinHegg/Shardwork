begin;
-- A failed receipt can be ambiguous. Keep that product out of circulation
-- and record only the stage and a safe error class, never the packet.
create function public.sw_restock_error(ticket uuid,stage text,category text)
returns boolean language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
begin
 if stage not in ('skip','loaded','retry','pause') or category !~ '^[A-Za-z0-9_-]{1,32}$' then return false; end if;
 perform 1 from public.sw_supply_policy for update;
 update public.sw_supply set state='failed',lease=null where lease=ticket and state='leased';
 if not found then return false; end if;
 update public.sw_supply_policy set enabled=false,reason=stage||':'||category where singleton;
 return true;
end $$;
revoke all on function public.sw_restock_error(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.sw_restock_error(uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
