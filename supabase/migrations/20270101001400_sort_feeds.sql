begin;
set local lock_timeout='4s';
update public.sw_news_sources set query=case key
 when 'firsts' then 'select pl_name,min(releasedate) as added from ps group by pl_name'
 when 'planets' then 'select pl_name,pl_rade,pl_orbper,sy_dist,discoverymethod,releasedate,disc_year from ps where default_flag=1 and disc_year>=LAST_YEAR'
 when 'candidates' then 'select toi,tid,pl_orbper,pl_rade,toi_created from toi where tfopwg_disp=''PC'''
 end, requested=null,pending=null,payload=null,updated=null where key in ('firsts','planets','candidates');
create or replace function public.sw_news_tick(refresh boolean) returns void language plpgsql
set search_path=pg_catalog,pg_temp as $$
declare s record; url text; request bigint; body text; data jsonb; current_month text:=to_char(now() at time zone 'UTC','YYYY-MM-01');
begin
 for s in select * from public.sw_news_sources for update skip locked loop
  begin
   if s.pending is not null and (s.requested>now()-interval '1 hour') then
     select content into body from net._http_response where id=s.pending and status_code=200 and octet_length(content)<2000000;
     if body is not null then
       if s.key='stories' then
         select jsonb_agg(jsonb_build_object('title',left(m[1],160),'url',m[2],'date',m[3])) into data
         from regexp_split_to_table(body,'<item>') part cross join lateral regexp_matches(part,'^\s*<title>([^<]+)</title>\s*<link>(https://science[.]nasa[.]gov/[^< ]+)</link>.*?<pubDate>([^<]+)</pubDate>','g') m
         where m[1] ~* '(exoplanet|alien world|TESS mission|planet hunter|newfound planet|discovery alert)';
       else
         data:=body::jsonb;
         -- TAP may limit the result before ordering it. Sort complete sets locally.
         if s.key in ('firsts','candidates','planets') then
           if jsonb_array_length(data)<(case s.key when 'planets' then 10 else 1000 end) then continue; end if;
           select jsonb_agg(entry order by stamp desc,entry::text) into data from
            (select entry,coalesce(entry->>'added',entry->>'toi_created',entry->>'releasedate') stamp
             from jsonb_array_elements(data) entry
             where coalesce(entry->>'added',entry->>'toi_created',entry->>'releasedate') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
             order by stamp desc,entry::text limit 20) ordered;
         end if;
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
       replace(replace(replace(replace(replace(replace(s.query,'MONTH_START',current_month),'LAST_YEAR',(extract(year from now())::int-1)::text),' ','+'),'''','%27'),'>','%3E'),'=','%3D') end;
     select net.http_get(url:=url,timeout_milliseconds:=22000) into request;
     update public.sw_news_sources set pending=request,requested=now() where key=s.key;
   end if;
  exception when others then raise warning 'Feed unavailable for % (%)',s.key,sqlstate;
  end;
 end loop;
end $$;
revoke all on function public.sw_news_tick(boolean) from public,anon,authenticated,service_role;

do $$begin
 if to_regnamespace('net') is not null then perform public.sw_news_tick(true); end if;
end $$;
commit;
