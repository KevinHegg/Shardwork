"""Create a private source manifest. No photometry or future views in the queue."""

import hashlib
import json
import random
import sqlite3
import sys
from pathlib import Path
from urllib.parse import urlsplit

from fetch import sample, url, rows
from surveys import lists
from warehouse import digest


def generate(kit, surveys, pools):
    catalog = json.loads((kit / "catalogs.json").read_text())
    for name in ("stars.csv", "current.csv", "tce.csv"):
        if digest((kit / name).read_bytes()) != catalog[name]["sha256"]:
            raise ValueError("Catalog integrity failure")
    used = {
        (r["archive"], r["target"])
        for f in pools.glob("*.pool.json")
        for r in json.loads(f.read_text())
    }
    used.update(
        ("Kepler", str(r["kic"]))
        for f in (kit / "keys").glob("*.json")
        for r in json.loads(f.read_text())["cases"]
    )
    db = sqlite3.connect(
        (kit / "index.sqlite").resolve().as_uri() + "?mode=ro", uri=True
    )
    cached = dict(
        db.execute(
            "select kic,source_sha256 from inventory where quarter=5 and split='search' and usable>=3300 and not cumulative_koi and not dr25_tce"
        )
    )
    db.close()
    ranked = [
        int(r["kic"])
        for r in sorted(rows(kit / "triage.csv"), key=lambda r: -float(r["rank"]))
        if r["group"] == "search"
        and 0 < float(r["depth_ppm"]) < 1500
        and float(r["rank"]) > 0
        and int(r["events"]) >= 5
        and int(r["positive"]) >= 0.8 * int(r["events"])
        and int(r["kic"]) in cached
    ]
    candidates = sample(kit, 100000, 0)
    eligible = set(candidates)
    kp = [
        ["Kepler", str(k), urlsplit(url(k, 5)).path[1:], "Q6-Q9", cached.get(k)]
        for k in dict.fromkeys(ranked + candidates)
        if k in eligible and ("Kepler", str(k)) not in used
    ]
    stacks = [kp]
    for mission in ("TESS", "K2"):
        first, later, ids = lists(surveys, mission)
        random.Random(20270101).shuffle(ids)
        stacks.append(
            [
                [mission, k, first[k], later[k], None]
                for k in ids
                if (mission, k) not in used
            ]
        )
    print("Eligible sources (Kepler, TESS, K2)", list(map(len, stacks)))
    # Keep the mix independent of any researcher's findings.
    result = []
    for i in range(max(map(len, stacks))):
        for group in stacks:
            if i < len(group):
                result.append(group[i])
    return result


def stage(records, folder):
    folder.mkdir(mode=0o700, exist_ok=False)
    if len({(r[0], r[1]) for r in records}) != len(records):
        raise ValueError("Duplicate source")
    for i in range(0, len(records), 3000):
        packed = json.dumps(records[i : i + 3000], separators=(",", ":"))
        if "$" in packed or len(packed) > 900000:
            raise ValueError("Invalid manifest")
        h = hashlib.sha256(packed.encode()).hexdigest()
        sql = f"""do $seed$ declare v text:=$manifest${packed}$manifest$; begin
if encode(sha256(convert_to(v,'UTF8')),'hex')<>'{h}' then raise exception 'Corrupt manifest'; end if;
insert into public.sw_supply(archive,target,product,later,expected)
select j->>0,j->>1,j->>2,j->>3,j->>4 from jsonb_array_elements(v::jsonb) j
where not exists(select from public.sw_discovery_pool p where p.archive=j->>0 and p.target=j->>1)
on conflict(archive,target) do nothing;
end $seed$;
select count(*) as sources_{i // 3000} from public.sw_supply;"""
        (folder / f"source{i // 3000}.sql").write_text(sql)


if __name__ == "__main__":
    stage(generate(*map(Path, sys.argv[1:4])), Path(sys.argv[4]))
