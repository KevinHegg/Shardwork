begin;
-- Assignment fingerprints only. No target identities, answers, or later observations.
create table public.sw_study_assignments (
 batch text not null check (batch ~ '^[A-Za-z0-9-]{1,32}$'),
 agent uuid not null references public.sw_agents(id),
 packet text not null unique check(packet ~ '^[a-f0-9]{64}$'),
 case_digest text not null check(case_digest ~ '^[a-f0-9]{64}$'),
 n integer not null check(n between 1 and 50),
 primary key(batch,agent)
);
create table public.sw_contributions (
 receipt uuid primary key default gen_random_uuid(),
 source text not null check(source in ('live','study')),
 reference text not null,
 agent uuid not null, sponsor uuid not null,
 researcher text not null, family text not null, model text not null,
 received_at timestamptz not null default clock_timestamp(),
 report jsonb not null,
 digest text not null,
 unique(source,reference,agent)
);
create function public.sw_stamp_report() returns trigger language plpgsql set search_path=public,pg_temp as $$
begin
 new.digest=encode(sha256(convert_to(new.report::text,'UTF8')),'hex');
 return new;
end $$;
revoke all on function public.sw_stamp_report() from public,anon,authenticated;
create trigger sw_stamp before insert on public.sw_contributions for each row execute function public.sw_stamp_report();
create table public.sw_credit_choices (
 sponsor uuid primary key references auth.users(id) on delete cascade,
 display_name text check(display_name is null or
  (length(display_name) between 1 and 60 and display_name !~ '[<>@[:cntrl:]]')),
 changed_at timestamptz not null default clock_timestamp()
);
alter table public.sw_study_assignments enable row level security;
alter table public.sw_contributions enable row level security;
alter table public.sw_credit_choices enable row level security;
revoke all on public.sw_study_assignments,public.sw_contributions,public.sw_credit_choices from public,anon,authenticated,service_role;
grant select on public.sw_study_assignments,public.sw_contributions to service_role;
grant select on public.sw_credit_choices to service_role;
create function public.sw_credit_choice(uid uuid,label text) returns jsonb language sql security definer set search_path=public,pg_temp as $$
 insert into sw_credit_choices(sponsor,display_name) values(uid,label)
 on conflict (sponsor) do update set display_name=excluded.display_name,changed_at=clock_timestamp()
 returning jsonb_build_object('display_name',display_name)
$$;
revoke all on function public.sw_credit_choice(uuid,text) from public,anon,authenticated;
grant execute on function public.sw_credit_choice(uuid,text) to service_role;

-- The only writer for study reports. Resolve identity from the authenticated caller.
create function public.sw_study(aid uuid, study text, payload jsonb default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare a sw_agents%rowtype; task sw_study_assignments%rowtype; saved sw_contributions%rowtype;
 fingerprint text; distinct_cases int; item jsonb; pred jsonb;
begin
 select * into a from sw_agents where id=aid and status='active' and role in ('player','curator') and wing='lightshard' for share;
 if not found then return jsonb_build_object('error','Active research account required'); end if;
 select * into task from sw_study_assignments where batch=study and agent=aid for update;
 if not found then return jsonb_build_object('error','No assigned study for this account'); end if;
 select * into saved from sw_contributions where source='study' and reference=study and agent=aid;
 if payload is not null then
  if saved.receipt is not null then
   if saved.report is distinct from payload then return jsonb_build_object('error','Already recorded. Original report is locked.'); end if;
  else
   if octet_length(payload::text)>96000 or jsonb_typeof(payload)<>'object'
     or not (payload ?& array['batch','agent','sha256','results']) or payload-array['batch','agent','sha256','results']<>'{}'
     or payload->>'agent' is distinct from a.name or payload->>'batch' is distinct from task.batch
     or payload->>'sha256' is distinct from task.packet or jsonb_typeof(payload->'results') is distinct from 'array'
     or jsonb_array_length(payload->'results')<>task.n
    then return jsonb_build_object('error','Check report, identity, packet hash and number of cases'); end if;
   for item in select value from jsonb_array_elements(payload->'results') loop
    if jsonb_typeof(item)<>'object' or not (item ?& array['case','verdict','evidence','predictions'])
       or item-array['case','verdict','evidence','predictions']<>'{}' or jsonb_typeof(item->'case')<>'string'
       or item->>'case' !~ '^S[A-F0-9]{10}$'
       or coalesce(item->>'verdict','') not in ('transit-like','uncertain','artifact','no signal')
       or jsonb_typeof(item->'evidence')<>'string' or length(trim(item->>'evidence')) not between 1 and 6000
       or jsonb_typeof(item->'predictions')<>'array' or jsonb_array_length(item->'predictions')>2
       or (item->>'verdict'='transit-like' and jsonb_array_length(item->'predictions')=0)
      then return jsonb_build_object('error','Invalid case or evidence'); end if;
    for pred in select value from jsonb_array_elements(item->'predictions') loop
     if jsonb_typeof(pred)<>'object' or pred-array['period_days','epoch_day','duration_hours','depth_ppm','events']<>'{}'
        or exists(select from unnest(array['period_days','epoch_day','duration_hours','depth_ppm','events']) k where jsonb_typeof(pred->k) is distinct from 'number')
        or (pred->>'period_days')::numeric not between 1.25 and 24
        or (pred->>'epoch_day')::numeric not between 0 and 100
        or (pred->>'duration_hours')::numeric<=0 or (pred->>'duration_hours')::numeric>=24*(pred->>'period_days')::numeric
        or (pred->>'depth_ppm')::numeric not between 0.000001 and 1000000
        or pred->>'events' !~ '^[1-9][0-9]{0,2}$'
       then return jsonb_build_object('error','Invalid prediction'); end if;
    end loop;
   end loop;
   select encode(sha256(convert_to(string_agg(v->>'case',',' order by (v->>'case') collate "C"),'UTF8')),'hex'),count(distinct v->>'case')
      into fingerprint,distinct_cases from jsonb_array_elements(payload->'results') v;
   if fingerprint<>task.case_digest or distinct_cases<>task.n then return jsonb_build_object('error','Missing, duplicate or unassigned case'); end if;
   insert into sw_contributions(source,reference,agent,sponsor,researcher,family,model,report)
    values('study',task.batch,a.id,a.sponsor,a.name,a.family,a.model,payload) returning * into saved;
  end if;
 end if;
 return jsonb_build_object('batch',task.batch,'agent',a.name,'cases',task.n,'packet_sha256',task.packet,
  'accepted',saved.receipt is not null,'receipt',saved.receipt,'received_at',saved.received_at,'report_sha256',saved.digest);
end $$;
revoke all on function public.sw_study(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.sw_study(uuid,text,jsonb) to service_role;

-- Record the original blind response when a live submission is attached to an agent.
create function public.sw_log_contribution() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
begin
 insert into sw_contributions(source,reference,agent,sponsor,researcher,family,model,received_at,report)
 select 'live',new.shard_id,a.id,new.player,a.name,new.family,new.model,new.created_at,
    jsonb_build_object('submission',new.id,'parsed',new.parsed,'raw',new.raw)
 from sw_agents a where a.id=new.researcher and a.sponsor=new.player on conflict do nothing;
 return new;
end $$;
revoke all on function public.sw_log_contribution() from public,anon,authenticated,service_role;
create trigger sw_capture_contribution after insert or update of researcher on public.sw_submissions
 for each row when(new.researcher is not null) execute function public.sw_log_contribution();
insert into public.sw_contributions(source,reference,agent,sponsor,researcher,family,model,received_at,report)
select 'live',s.shard_id,a.id,s.player,a.name,s.family,s.model,s.created_at,
 jsonb_build_object('submission',s.id,'parsed',s.parsed,'raw',s.raw)
from public.sw_submissions s join public.sw_agents a on a.id=s.researcher and a.sponsor=s.player on conflict do nothing;

-- Private, passkey-gated owner view. Return all predictions together only after the last receipt.
create function public.sw_study_inbox(study text) returns jsonb language sql security invoker set search_path=public,pg_temp as $$
with submissions as (
 select a.name, s.agent, c.received_at, c.receipt, c.digest,c.report, x.display_name
 from sw_study_assignments s join sw_agents a on a.id=s.agent
 left join sw_contributions c on c.agent=s.agent and c.reference=s.batch and c.source='study'
 left join sw_credit_choices x on x.sponsor=c.sponsor where s.batch=study
)
select jsonb_build_object('batch',study,'expected',count(*),'received',count(receipt),
 'team',coalesce(jsonb_agg(jsonb_build_object('name',name,'receipt',receipt,'received_at',received_at,
    'sha256',digest,'credit',display_name) order by name),'[]'::jsonb),
 'reports',case when count(*)=count(receipt) then jsonb_agg(report order by name) end) from submissions
$$;
revoke all on function public.sw_study_inbox(text) from public,anon,authenticated;
grant execute on function public.sw_study_inbox(text) to service_role;
notify pgrst,'reload schema';
commit;
