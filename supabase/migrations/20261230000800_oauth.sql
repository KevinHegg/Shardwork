begin;
-- One pinned public client, callback, resource and scope. Only digests persist.
create table public.sw_connections(
 id uuid primary key default gen_random_uuid(),
 agent uuid not null references public.sw_agents on delete cascade,
 code_hash text unique, challenge text, access_hash text unique, refresh_hash text unique,
 issued timestamptz, access_until timestamptz,
 deadline timestamptz not null default now()+interval '2 minutes'
);
alter table public.sw_connections enable row level security;
revoke all on public.sw_connections from public,anon,authenticated;
grant select,insert,update,delete on public.sw_connections to service_role;
create index sw_connection_agent on public.sw_connections(agent);
create function public.sw_consent(uid uuid,aid uuid,details jsonb,code_fp text,pkce text)
returns jsonb language plpgsql set search_path=public,pg_temp as $$
declare result jsonb; pending integer;
begin
 perform pg_advisory_xact_lock(hashtext('research:'||uid::text));
 delete from sw_connections where deadline<=now();
 if aid is null then
  select count(*) into pending from sw_agent_links where sponsor=uid and expires>now();
  if pending+(select count(*) from sw_agents where sponsor=uid and role='player' and status<>'revoked')>=3
    or pending+(select count(*) from sw_agents where sponsor=uid and role='player' and created_at>now()-interval '1 day')>=3 then
   return jsonb_build_object('error','All three places are in use or reserved. Check My researchers.');end if;
  result:=sw_research_manage(uid,'request_access',null,details,code_fp);
  if result ? 'error' then return result; end if;
  aid:=(result->>'agent')::uuid;
  -- Reuse the quota logic without leaving a usable key.
  delete from sw_research_keys where agent=aid;
 end if;
 perform 1 from sw_agents where id=aid and sponsor=uid and role='player' and family='OpenAI'
 and wing='lightshard' and status in ('active','trial') for share;
 if not found then raise exception 'Researcher unavailable';end if;
 insert into sw_connections(agent,code_hash,challenge) values(aid,code_fp,pkce);
 return jsonb_build_object('ok',true);
end $$;
create function public.sw_exchange(fp text,proof text,access_fp text,refresh_fp text)
returns int language plpgsql set search_path=public,pg_temp as $$
declare life int;
begin
 update sw_connections c set code_hash=null,challenge=null,issued=now(),
 deadline=case when proof is null then deadline else now()+interval '30 days' end,
 access_hash=access_fp,refresh_hash=refresh_fp,
 access_until=least(now()+interval '1 hour',case when proof is null then deadline end)
 where deadline>now() and ((proof is null and refresh_hash=fp) or (proof is not null and code_hash=fp and challenge=proof))
 and exists(select 1 from sw_agents a where a.id=c.agent and a.role='player' and a.family='OpenAI'
 and a.wing='lightshard' and a.status in ('active','trial'))
 returning floor(extract(epoch from access_until-now())) into life;
 return life;
end $$;
create function public.sw_connected(fp text) returns jsonb language sql stable set search_path=public,pg_temp as $$
 select jsonb_build_object('agent',to_jsonb(a),'issued_at',floor(extract(epoch from issued)),
 'expires_at',floor(extract(epoch from access_until))) from sw_connections c join sw_agents a on a.id=c.agent
 where access_hash=fp and access_until>now() and deadline>now() and a.status in ('trial','active')
 and a.role='player' and a.family='OpenAI' and a.wing='lightshard'
$$;
create function public.sw_disconnect() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 if tg_table_name='sw_agents' then delete from sw_connections where agent=new.id;
 else delete from sw_connections where agent=new.agent; end if;
 return new;
end $$;
create trigger sw_stop_connection after update of status on public.sw_agents for each row
 when (new.status not in ('trial','active')) execute function public.sw_disconnect();
create trigger sw_key_rotation after insert or update on public.sw_research_keys for each row execute function public.sw_disconnect();
revoke all on function public.sw_disconnect(),public.sw_consent(uuid,uuid,jsonb,text,text),public.sw_exchange(text,text,text,text),public.sw_connected(text) from public,anon,authenticated;
grant execute on function public.sw_consent(uuid,uuid,jsonb,text,text),public.sw_exchange(text,text,text,text),public.sw_connected(text) to service_role;
commit;
