"""Emit a private prefix-count seed. No identifiers or answers leave the kit."""
import hashlib
import json
from pathlib import Path
import sys

kit = Path(sys.argv[1])
key = {row["id"]: row for row in json.loads((kit / "key.json").read_text())}
stars, counts, ordered = set(), [], []
for split in ("dev", "test"):
    for panel in "ABCD":
        for line in (kit / "blind" / f"{split}-{panel}.jsonl").read_text().splitlines():
            item = json.loads(line)
            meta = key[item["id"]]
            assert meta["hash"] == item["hash"]
            stars.add(meta["kic"])
            counts.append(len(stars))
            ordered.append(item["hash"])
assert len(ordered) == len(set(ordered)) == 1000 and len(stars) == 300
digest = hashlib.sha256("".join(ordered).encode()).hexdigest()
print(f"""do $$ begin
 if (select encode(sha256(convert_to(string_agg(hash,'' order by pos),'UTF8')),'hex')
     from public.sw_bench_cases) is distinct from '{digest}' then
    raise exception 'Wrong Discovery 01 release';
 end if;
 insert into public.sw_mission_coverage(counts) values(array{counts}::smallint[])
 on conflict(singleton) do update set counts=excluded.counts;
end $$;""")
