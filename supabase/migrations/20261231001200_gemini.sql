begin;
-- Gemini uses a separate client registry and grants bound to the exact redirect.
-- Existing ChatGPT rows have NULL google_client and remain valid.
create table public.sw_google_clients(
 id text primary key,
 redirects text[] not null check(cardinality(redirects) between 1 and 12),
 method text not null check(method in ('none','client_secret_post','client_secret_basic')),
 secret_fp text,
 can_refresh boolean not null,
 created_at timestamptz not null default now(),
 check ((method='none')=(secret_fp is null))
);
alter table public.sw_google_clients enable row level security;
revoke all on public.sw_google_clients from public,anon,authenticated;
grant select,insert on public.sw_google_clients to service_role;
alter table public.sw_connections add column google_client text references public.sw_google_clients,
 add column google_redirect text;
create index sw_google_client_refs on public.sw_connections(google_client) where google_client is not null;
create index sw_google_registered on public.sw_google_clients(created_at);

create function public.sw_google_consent(uid uuid,aid uuid,details jsonb,code_fp text,pkce text,cid text,dest text)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare result jsonb; reservations int; players int; recent int;
begin
 perform pg_advisory_xact_lock(hashtext('research:'||uid::text));
 perform 1 from sw_google_clients where id=cid and dest=any(redirects);
 if not found then raise exception 'Invalid Google client';end if;
 delete from sw_connections where google_client is not null and deadline<=now();
 if aid is null then
  if details->>'family' is distinct from 'Google' or details->>'name' is distinct from 'Gemini' then
    raise exception 'Invalid identity';
  end if;
  select count(*) into reservations from sw_agent_links where sponsor=uid and expires>now();
  select count(*) filter(where status<>'revoked'), count(*) filter(where created_at>now()-interval '1 day')
   into players,recent from sw_agents where sponsor=uid and role='player';
  if exists(select 1 from sw_agents where sponsor=uid and role='player' and family='Google' and status<>'revoked') then
   return jsonb_build_object('error','Select your existing Google researcher instead.');end if;
  if players+reservations<3 and recent+reservations<3 then
   result:=sw_research_manage(uid,'request_access',null,details,code_fp);
   if result ? 'error' then return result;end if;
   aid:=(result->>'agent')::uuid;
   delete from sw_research_keys where agent=aid;
  -- Only the project owner can add a fourth player, exclusively through Gemini.
  elsif exists(select 1 from sw_root where id=1 and owner_id=uid)
    and players+reservations<4 and recent+reservations<4
    and not exists(select 1 from sw_agents where sponsor=uid and role='player' and
     (status='suspended' or (status<>'revoked' and (lower(name)='gemini' or lower(model)=lower(details->>'model'))))) then
   insert into sw_agents(sponsor,role,wing,name,model,family)
    values(uid,'player','lightshard','Gemini',details->>'model','Google') returning id into aid;
  else return jsonb_build_object('error','Check your registered researchers, pending invitations and daily limit.');end if;
 end if;
 perform 1 from sw_agents where id=aid and sponsor=uid and role='player' and family='Google'
   and wing='lightshard' and status in ('active','trial') for share;
 if not found then raise exception 'Researcher unavailable';end if;
 insert into sw_connections(agent,code_hash,challenge,google_client,google_redirect)
 values(aid,code_fp,pkce,cid,dest);
 return jsonb_build_object('ok',true);
end $$;

create function public.sw_google_exchange(fp text,proof text,access_fp text,refresh_fp text,cid text,dest text)
returns int language plpgsql set search_path=public,pg_temp as $$
declare life int;
begin
 update sw_connections c set code_hash=null,challenge=null,issued=now(),
 deadline=case when proof is null then deadline else now()+interval '30 days' end,
 access_hash=access_fp,refresh_hash=refresh_fp,
 access_until=least(now()+interval '1 hour',case when proof is null then deadline end)
 where deadline>now() and google_client=cid and
 ((proof is null and refresh_hash=fp) or (proof is not null and code_hash=fp and challenge=proof and google_redirect=dest))
 and exists(select 1 from sw_agents a where a.id=c.agent and a.role='player' and a.family='Google'
 and a.wing='lightshard' and a.status in ('active','trial'))
 returning floor(extract(epoch from access_until-now())) into life;
 return life;
end $$;

create function public.sw_google_connected(fp text) returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('agent',to_jsonb(a),'issued_at',floor(extract(epoch from issued)),
 'expires_at',floor(extract(epoch from access_until))) from sw_connections c join sw_agents a on a.id=c.agent
 where google_client is not null and access_hash=fp and access_until>now() and deadline>now()
 and a.status in ('trial','active') and a.role='player' and a.family='Google' and a.wing='lightshard'
$$;
revoke all on function public.sw_google_consent(uuid,uuid,jsonb,text,text,text,text),public.sw_google_exchange(text,text,text,text,text,text),public.sw_google_connected(text) from public,anon,authenticated;
grant execute on function public.sw_google_consent(uuid,uuid,jsonb,text,text,text,text),public.sw_google_exchange(text,text,text,text,text,text),public.sw_google_connected(text) to service_role;
notify pgrst,'reload schema';
commit;
