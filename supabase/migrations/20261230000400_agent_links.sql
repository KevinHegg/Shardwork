begin;
-- A private capability for one new trial. The fragment and the resulting key
-- are never stored here. Serialize all mutations with sw_research_manage.
create table public.sw_agent_links (
 id uuid primary key default gen_random_uuid(),
 sponsor uuid not null references auth.users(id) on delete cascade,
 fingerprint text unique not null check(fingerprint ~ '^[a-f0-9]{64}$'),
 expires timestamptz not null default clock_timestamp()+interval '30 minutes'
);
create index sw_link_owner on public.sw_agent_links(sponsor);
create index sw_link_expiry on public.sw_agent_links(expires);
alter table public.sw_agent_links enable row level security;
revoke all on public.sw_agent_links from public,anon,authenticated;
grant select,insert,update,delete on public.sw_agent_links to service_role;

create function public.sw_agent_link(operation text,uid uuid default null,link_id uuid default null,
 link_hash text default null,details jsonb default null,key_hash text default null)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare who uuid; ticket sw_agent_links; result jsonb; pending int;
 invalid constant jsonb:='{"error":"Link unavailable. Ask the operator to check My researchers before creating a new link."}';
begin
 if operation='claim' then
  select sponsor into who from sw_agent_links where fingerprint=link_hash and expires>clock_timestamp();
  if not found then return invalid; end if;
 else
  who:=uid;
  if who is null then raise exception 'Missing sponsor';end if;
 end if;
 perform pg_advisory_xact_lock(hashtext('research:'||who::text));
 if operation='claim' then
  select * into ticket from sw_agent_links where fingerprint=link_hash and sponsor=who
    and expires>clock_timestamp() for update;
  if not found or key_hash is null or details is null then return invalid;end if;
  -- Limit mistakes and guesses even when a valid link leaks.
  if not sw_limit('claim:'||ticket.id::text,4) then return '{"limited":true}'::jsonb;end if;
  result:=sw_research_manage(who,'request_access',null,details,key_hash);
  if not (result ? 'error') then
    delete from sw_agent_links where id=ticket.id;
  end if;
  return result;
 elsif operation='mine' then
  return sw_research_manage(who,'mine',null,'{}',null) || jsonb_build_object('links',coalesce((
   select jsonb_agg(jsonb_build_object('id',id,'expires',expires) order by expires)
   from sw_agent_links where sponsor=who and expires>clock_timestamp()),'[]'::jsonb));
 elsif operation='cancel' then
  delete from sw_agent_links where id=link_id and sponsor=who;
  return jsonb_build_object('cancelled',found);
 elsif operation='issue' then
  delete from sw_agent_links where expires<=clock_timestamp();
  if exists(select from sw_agents where sponsor=who and role='player' and status='suspended') then
    return jsonb_build_object('error','Registration paused for suspended accounts.');end if;
  select count(*) into pending from sw_agent_links where sponsor=who;
  if pending+(select count(*) from sw_agents where sponsor=who and role='player' and status<>'revoked')>=3
    or pending+(select count(*) from sw_agents where sponsor=who and role='player' and created_at>now()-interval '1 day')>=3 then
    return jsonb_build_object('error','Three places available per account and per day. Cancel an unused link or try later.');end if;
  insert into sw_agent_links(sponsor,fingerprint) values(who,link_hash) returning * into ticket;
  return jsonb_build_object('id',ticket.id,'expires',ticket.expires);
 end if;
 raise exception 'Unknown link operation';
end $$;
revoke all on function public.sw_agent_link(text,uuid,uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.sw_agent_link(text,uuid,uuid,text,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
