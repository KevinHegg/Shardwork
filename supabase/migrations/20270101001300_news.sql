begin;
set local lock_timeout='4s';
-- Only fetch official publications. No visitor input or project identifiers leave the database.
create table public.sw_news_sources(
 key text primary key, query text, pending bigint, requested timestamptz, updated timestamptz, payload jsonb
);
alter table public.sw_news_sources enable row level security;
revoke all on public.sw_news_sources from public,anon,authenticated,service_role;
insert into public.sw_news_sources(key,query) values
 ('confirmed','select count(*) as total from ps where default_flag=1'),
 ('pending','select count(*) as total from toi where tfopwg_disp=''PC'''),
 ('candidates','select top 16 toi,tid,pl_orbper,pl_rade,toi_created from toi where tfopwg_disp=''PC'' order by toi_created desc,toi'),
 ('planets','select top 16 pl_name,pl_rade,pl_orbper,sy_dist,discoverymethod,releasedate,disc_year from ps where default_flag=1 order by releasedate desc,pl_name'),
 ('picks','select top 45 pl_name,pl_rade,pl_orbper,sy_dist,discoverymethod,disc_year from ps where default_flag=1 and pl_rade is not null and pl_orbper is not null and sy_dist is not null order by sy_dist'),
 ('firsts','select top 20 pl_name,min(releasedate) as added from ps group by pl_name order by added desc'),
 ('month','select pl_name,min(releasedate) as added from ps group by pl_name having min(releasedate)>=''MONTH_START'''),
 ('stories',null);

create function public.sw_news_tick(refresh boolean) returns void language plpgsql
set search_path=pg_catalog,pg_temp as $$
declare s record; url text; request bigint; body text; data jsonb; current_month text:=to_char(now() at time zone 'UTC','YYYY-MM-01');
begin
 for s in select * from public.sw_news_sources for update skip locked loop
  begin
   if s.pending is not null then
     select content into body from net._http_response where id=s.pending and status_code=200 and octet_length(content)<2000000;
     if body is not null then
       if s.key='stories' then
         select jsonb_agg(jsonb_build_object('title',left(m[1],160),'url',m[2],'date',m[3])) into data
         from regexp_matches(body,'<item[^>]*>\s*<title>([^<]+)</title>\s*<link>(https://science[.]nasa[.]gov/[^< ]+)</link>[^#]*?<pubDate>([^<]+)</pubDate>','g') m
         where m[1] ~* '(exoplanet|alien world|TESS mission|planet hunter|newfound planet|discovery alert)';
       else
         data:=body::jsonb;
       end if;
       if jsonb_typeof(data)='array' and jsonb_array_length(data)<=1000 and
         (case when s.key in ('confirmed','pending') then (data->0->>'total')::int>0
           when s.key='month' then to_char(s.requested at time zone 'UTC','YYYY-MM-01')=current_month
           when s.key='candidates' then data->0 ? 'toi'
           when s.key='stories' then data->0 ? 'url'
           else data->0 ? 'pl_name' end) then
           update public.sw_news_sources set payload=data,updated=now(),pending=null where key=s.key;
       end if;
     end if;
   end if;
   if refresh and (s.requested is null or s.requested<now()-interval '4 hours') then
     url:=case when s.key='stories' then 'https://science.nasa.gov/feed/' else
      'https://exoplanetarchive.ipac.caltech.edu/TAP/sync?format=json&query='||
       replace(replace(replace(replace(replace(s.query,'MONTH_START',current_month),' ','+'),'''','%27'),'>','%3E'),'=','%3D') end;
     select net.http_get(url:=url,timeout_milliseconds:=22000) into request;
     update public.sw_news_sources set pending=request,requested=now() where key=s.key;
   end if;
  exception when others then raise warning 'Feed unavailable for % (%)',s.key,sqlstate;
  end;
 end loop;
end $$;
revoke all on function public.sw_news_tick(boolean) from public,anon,authenticated,service_role;
create function public.sw_news() returns jsonb language sql stable security definer set search_path=pg_catalog,pg_temp as $$
 select jsonb_build_object('feeds',(select jsonb_object_agg(key,jsonb_build_object('data',payload,'updated',updated))
  from public.sw_news_sources where updated is not null),
 'stars',(select count(*) from (select seq from public.sw_discovery_receipts union select seq from public.sw_guest_tickets where saved_at is not null) stars),
 'community',(select count(*) from public.sw_guest_tickets where saved_at is not null),
 'images',(select count(*) from public.sw_plate_returns where saved_at is not null),
 'candidates',(select count(*) from public.sw_registry where approved_at is not null),
 'confirmed',(select count(distinct released) from public.sw_credit_updates join public.sw_registry on released=shard_id where stage='confirmed' and approved_at is not null))
$$;
revoke all on function public.sw_news() from public,anon,authenticated,service_role;
grant execute on function public.sw_news() to anon,authenticated;

-- Privacy boundary identical to the original guest allocation. Reserve at
-- least 100 untouched search stars for connected researchers. Never reissue
-- assigned targets, holds, catalog controls, or the later test observations.
create function public.sw_public_refill() returns int language plpgsql set search_path=pg_catalog,pg_temp as $$
declare amount int; added int;
begin
 if not pg_try_advisory_xact_lock(40270102) then return 0;end if;
 select greatest(0,55-count(*)) into amount from public.sw_guest_curves c join public.sw_curve_roles using(seq)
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
do $$begin
 if to_regnamespace('cron') is not null and to_regnamespace('net') is not null then
   perform cron.schedule('shardwork-news-fetch','17 */6 * * *','select public.sw_news_tick(true)');
   perform cron.schedule('shardwork-news-read','*/10 * * * *','select public.sw_news_tick(false)');
   perform cron.schedule('shardwork-public-stock','*/20 * * * *','select public.sw_public_refill()');
   perform public.sw_news_tick(true);
 end if;
end $$;
notify pgrst,'reload schema';
commit;
