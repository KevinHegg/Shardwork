-- Operator only. Historical comparisons, limited to still-eligible work.
with eligible as (
 select s.seq,s.outcome prior,s.version,s.period_days,x.outcome current_result,x.details
 from public.sw_screens s join public.sw_discovery_pool d using(seq)
 join public.sw_curve_roles l using(seq)
 left join public.sw_screen_rechecks x on x.seq=s.seq and x.version=4
 where s.version<4 and d.enabled and l.lane='search'
 and not exists(select from public.sw_guest_curves where seq=s.seq)
 and not exists(select from public.sw_dispatch where discovery=s.seq)
 and not exists(select from public.sw_discovery_receipts where seq=s.seq)
)
select count(*) filter(where current_result is null) as pending,
 count(*) filter(where current_result is not null) as checked,
 count(*) filter(where prior='quiet' and current_result='flag') as newly_flagged,
 count(*) filter(where prior='flag' and current_result='quiet') as no_repeat,
 count(*) filter(where current_result='invalid') as unusable,
 count(*) filter(where details->'dip'->>'period' is null and details->'box'->>'period' is not null) as box_only
from eligible;
