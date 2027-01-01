"""Generate owner-only transactional imports. Do not put these in the repository."""

import json
import sys
from pathlib import Path

from warehouse import digest


def package(paths, out):
    batches = [json.loads(path.read_text()) for path in paths]
    # Interleave the archives early so short shifts can exercise each pipeline.
    mix = []
    while any(batches):
        for j, b in enumerate(batches):
            for _ in range(3 if j == 0 else 1):
                if b:
                    mix.append(b.pop())
    keys = set()
    for row in mix:
        k = (row["archive"], row["target"])
        if (
            k in keys
            or row["sha"] != digest(row["data"].encode())
            or not row["data"].endswith("\n")
        ):
            raise ValueError("Duplicate or corrupt row")
        keys.add(k)
    if len(keys) != len({r["sha"] for r in mix}):
        raise ValueError("Duplicate data")
    out.mkdir(exist_ok=False, mode=0o700)
    for i in range(0, len(mix), 13):
        data = json.dumps(mix[i : i + 13], allow_nan=False, separators=(",", ":"))
        if "$" in data:
            raise ValueError("Unexpected delimiter")
        sql = (
            """with added as (
insert into public.sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha)
select archive,target,segment,source_sha,origin,reserved,data,sha from jsonb_to_recordset($batch$"""
            + data
            + """$batch$::jsonb) as x(archive text,target text,segment text,source_sha text,origin float8,reserved jsonb,data text,sha text)
on conflict(sha) do nothing returning 1)
select count(*) as loaded_"""
            + str(i // 13)
            + """ from added;"""
        )
        (out / f"chunk{i // 13}.sql").write_text(sql)
    print("targets", len(keys), "data points", sum(r["points"] for r in mix))
    print("digest", digest("".join(sorted(r["sha"] for r in mix)).encode()))


if __name__ == "__main__":
    package([Path(p) for p in sys.argv[2:]], Path(sys.argv[1]))
