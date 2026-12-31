"""Run against the private owner kit. Pipe only to the project owner's SQL editor."""
import json
import pathlib
import sys
kit = pathlib.Path(sys.argv[1])
key = json.loads((kit / 'key.json').read_text())
wide = {v['id']: v for f in (kit/'wide').glob('*.json') for v in json.loads(f.read_text())}
rows = []
for k in key:
    if k['category'] not in ('known','companion'):
        continue
    detector = wide[k['id']]
    assert k['hash'] == detector['hash']
    masks = [[t['period'],t['epoch'],t['duration_h']] for t in k['targets']]
    preds = [[t['period'],t['phase']*t['period']+t['hours']/48,t['hours']]
             for t in (detector.get('first'),detector.get('second')) if t and t['pass']]
    rows.append(dict(sid=k['id'],hash=k['hash'],kic=k['kic'],origin=k['start_bkjd'],masks=masks,predictions=preds))
assert len(rows)==200
print("""begin;
insert into public.sw_hosts select c.pos,r.kic,r.origin,r.masks,r.predictions from
jsonb_to_recordset('""" + json.dumps(rows,separators=(',',':'),allow_nan=False).replace("'","''")+"""'::jsonb)
r(sid text,hash text,kic int,origin float8,masks jsonb,predictions jsonb)
join public.sw_bench_cases c using(sid,hash) where c.kind in ('known','companion');
do $$begin if (select count(*) from public.sw_hosts)<>200 then raise exception 'Mismatched release';end if;end$$;
select public.sw_queue_signals();
commit;""")
