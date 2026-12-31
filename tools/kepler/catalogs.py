"""Create one immutable catalog snapshot in a NEW private directory."""

import csv
import json
import secrets
import subprocess
import sys
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlencode

TAP = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync"
QUERIES = {
    "stars.csv": "select kepid,kepmag,teff,logg,rrmscdpp06p0 from keplerstellar where st_delivname='q1_q17_dr25_stellar' and kepmag between 10 and 14.5 and logg>=4.1 and teff between 3500 and 6200 and rrmscdpp06p0 between 5 and 70",
    "current.csv": "select kepid,kepoi_name,koi_period,koi_duration,koi_time0bk,koi_disposition,koi_depth from cumulative",
    "tce.csv": "select distinct kepid from q1_q17_dr25_tce",
}


def receipt(kit):
    meta = {}
    for name, query in QUERIES.items():
        file = kit / name
        with file.open() as stream:
            records = list(csv.DictReader(stream))
        if len(records) < 1000 or not all(int(r["kepid"]) > 0 for r in records):
            raise ValueError(f"Catalog incomplete: {name}")
        meta[name] = dict(
            endpoint=TAP,
            query=query,
            rows=len(records),
            sha256=sha256(file.read_bytes()).hexdigest(),
            saved_utc=datetime.fromtimestamp(
                file.stat().st_mtime, tz=timezone.utc
            ).isoformat(),
        )
    with (kit / "catalogs.json").open("x") as stream:
        json.dump(meta, stream, indent=2)


if __name__ == "__main__":
    kit = Path(sys.argv[1])
    kit.mkdir(parents=True)
    for name, query in QUERIES.items():
        url = TAP + "?" + urlencode(dict(query=query, format="csv"))
        subprocess.run(
            ["curl", "-fsS", "--max-time", "180", "-o", str(kit / name), url],
            check=True,
        )
    (kit / "sample.seed").write_bytes(secrets.token_bytes(32))
    receipt(kit)
