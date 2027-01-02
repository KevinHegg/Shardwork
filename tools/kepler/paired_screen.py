"""Offline paired injection trial on a private Kepler warehouse (Q5 search only).
Use an isolated local PostgreSQL instance with the Shardwork migrations applied.
No star identifiers, source photometry, or uninjected periods in the output.
"""
import argparse
import hashlib
import io
import json
import sqlite3
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import monotonic

import numpy as np
import psycopg
from astropy.io import fits

DEPTHS = [0, 50, 125, 200, 800]
PERIODS = [0.83, 1.25, 1.93, 2.78, 4.35, 5.64, 9.92, 15.7]


def sample(path, count):
    with zipfile.ZipFile(path) as z, sqlite3.connect(":memory:") as d:
        root = "Kepler-Warehouse-01/"
        d.deserialize(z.read(root + "index.sqlite"))
        d.execute("pragma query_only=on")
        for k, sha in d.execute(
            """select kic,compact_sha256 from inventory where split='search'
            and quarter=5 and usable>=3300 and not cumulative_koi and not dr25_tce
            order by compact_sha256"""
        ):
            blob = z.read(root + f"fits/{k}_5.fits")
            if hashlib.sha256(blob).hexdigest() != sha:
                raise ValueError("FITS checksum mismatch")
            with fits.open(io.BytesIO(blob)) as h:
                if h[0].header['QUARTER'] != 5 or h[0].header['KEPLERID'] != k:
                    raise ValueError("Wrong source observation")
                t, y, q = [h[1].data[x] for x in ('TIME','PDCSAP_FLUX','SAP_QUALITY')]
                ok = np.isfinite(t) & np.isfinite(y) & (q == 0) & (y > 0)
                t, y = t[ok].astype(float), y[ok].astype(float)
            if 3300 <= len(t) <= 5000 and 75 <= np.ptp(t) <= 100 and (np.diff(t)>0).all():
                yield t - t[0], y / np.median(y)
                count -= 1
                if not count:
                    return
        raise ValueError("Not enough eligible sources")


def before(filename):
    # Run the original read-only ranking CTEs on identical serialized rows.
    src = (Path(__file__).resolve().parents[2] / "supabase/migrations" / filename).read_text()
    body = src[src.index("with pts as materialized")+4:src.index("   if n is not null")]
    return ("with c as (select %s::text data)," + body.replace("c.data", "(select data from c)")
            .replace(" into n,span,p,hits", ""))


V2 = before("20270101002400_screen_gaps.sql")
V3 = before("20270102000000_screen_support.sql")


def score(args):
    i, (t, y) = args
    p = PERIODS[i % len(PERIODS)]
    epoch = np.random.default_rng(13001+i).uniform(0,p)
    width = 0.09*p**(1/3)
    # Exposure-integrated trapezoid. Same times, phase and noise at every depth.
    tt = t[:,None] + np.linspace(-0.5,0.5,12)*np.median(np.diff(t))
    delta = np.abs((tt-epoch+p/2)%p-p/2)
    profile = np.clip((width/2-delta)/(0.18*width),0,1).mean(axis=1)
    results = []
    with psycopg.connect(host="127.0.0.1", connect_timeout=3) as db:
        db.execute("set transaction read only")
        for depth in DEPTHS:
            flux = (y*(1-depth*1e-6*profile)-1)*1e6
            raw = ''.join(f'{x:.6f},{v:.0f}\n' for x,v in zip(t,flux))
            start = monotonic()
            row = db.execute('select public.sw_blind_screen(%s,%s)',
                             (raw, hashlib.sha256(raw.encode()).hexdigest())).fetchone()[0]
            elapsed = monotonic()-start
            def classify(guess):
                if not guess:
                    return 'absent'
                if not depth:
                    return 'flag'
                return 'match' if abs(guess/p - 1)<=0.01 else 'other'
            def reference(query):
                result = db.execute(query, (raw,)).fetchone()
                return classify(result[2] if result else None)
            results.append(dict(case=i, period=p if depth else None, depth=depth,
                                v2=reference(V2), v3=reference(V3),
                                dip=classify((row.get('dip') or {}).get('period')),
                                box=classify((row.get('box') or {}).get('period')),
                                outcome=row['outcome'],seconds=round(elapsed,3)))
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("warehouse", type=Path)
    parser.add_argument("--stars",type=int,default=32)
    parser.add_argument("--workers",type=int,default=2)
    a = parser.parse_args()
    with ThreadPoolExecutor(max_workers=a.workers) as pool:
        for result in pool.map(score,enumerate(sample(a.warehouse,a.stars))):
            for row in result:
                print(json.dumps(row),flush=True)
