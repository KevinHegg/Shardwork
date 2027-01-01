begin;
-- A verified account may attach only the individual lead selected on the
-- issuing browser. No public read policy, no email in scientific tables.
create table public.sw_guest_credit(
 ticket uuid primary key references public.sw_guest_tickets(id),
 contributor uuid not null references auth.users(id) on delete cascade,
 verified_at timestamptz not null default clock_timestamp()
);
alter table public.sw_guest_credit enable row level security;
revoke all on public.sw_guest_credit from public,anon,authenticated,service_role;
create index sw_guest_credit_by_user on public.sw_guest_credit(contributor);

create function public.sw_guest_credit_claim(proof text,received uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare account uuid:=auth.uid(); chosen uuid; linked uuid;
begin
 if account is null or proof is null or proof !~ '^[0-9a-f]{64}$' or received is null
  or not exists(select from auth.users u where u.id=account and u.email_confirmed_at is not null
    and u.email is not null and not coalesce(u.is_anonymous,false)) then
    raise exception 'Verified sign-in required'; end if;
 select id into chosen from public.sw_guest_tickets t where t.receipt=received
   and t.saved_at is not null and t.report->>'VERDICT'='transit'
   and t.holder=encode(sha256(convert_to('visitor:'||proof,'UTF8')),'hex') for update;
 if chosen is null then raise exception 'Receipt unavailable'; end if;
 insert into public.sw_guest_credit(ticket,contributor) values(chosen,account) on conflict(ticket) do nothing;
 select contributor into linked from public.sw_guest_credit where ticket=chosen;
 if linked is distinct from account then raise exception 'Receipt unavailable'; end if;
 return jsonb_build_object('linked',received,'contributions',(
 select jsonb_agg(jsonb_build_object('number',q.public_number,'saved',q.saved_at,'receipt',q.receipt) order by q.saved_at desc)
 from (select g.public_number,t.saved_at,t.receipt from public.sw_guest_credit c
   join public.sw_guest_tickets t on c.ticket=t.id join public.sw_guest_curves g on g.seq=t.seq
   where c.contributor=account order by t.saved_at desc limit 100) q));
end $$;
revoke all on function public.sw_guest_credit_claim(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.sw_guest_credit_claim(text,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
