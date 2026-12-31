"""Rank Q5 only. This screen is a triage heuristic, never a significance or validation test."""

import csv
import io
import sqlite3
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from astropy.io import fits
from astropy.timeseries import BoxLeastSquares
from scipy.ndimage import median_filter
from warehouse import digest


def read_search(kit, k, sha):
    blob = (kit / "fits" / f"{k}_5.fits").read_bytes()
    if digest(blob) != sha:
        raise ValueError("unverified curve")
    with fits.open(io.BytesIO(blob)) as hdus:
        if hdus[0].header["QUARTER"] != 5 or hdus[0].header["KEPLERID"] != k:
            raise ValueError("wrong observation")
        d = hdus[1].data
        m = (
            (d["SAP_QUALITY"] == 0)
            & np.isfinite(d["TIME"])
            & np.isfinite(d["PDCSAP_FLUX"])
            & (d["PDCSAP_FLUX"] > 0)
        )
        return {name: d[name][m].astype(float) for name in d.names}


def detrend(t, flux):
    segs = np.split(flux, np.flatnonzero(np.diff(t) > 0.15) + 1)
    base = np.concatenate(
        [
            median_filter(g, size=min(73, len(g) // 2 * 2 + 1), mode="reflect")
            for g in segs
        ]
    )
    return 1e6 * (flux / base - 1)


def screen(job):
    kit, k, sha, koi, tce = job
    d = read_search(kit, k, sha)
    t = d["TIME"] - d["TIME"][0]
    y = detrend(t, d["PDCSAP_FLUX"])
    scatter = 1.4826 * np.median(np.abs(y - np.median(y)))
    if not scatter > 0 or t[-1] < 75:
        return None
    # Clip only for prescreening. Unclipped values go to the solvers.
    model = BoxLeastSquares(t, np.clip(y, -10 * scatter, 6 * scatter), dy=scatter)
    period = 1.0 / np.arange(1 / 24, 1 / 1.25, 0.035 / t[-1])
    b = model.power(
        period, np.array([1.5, 2.5, 4, 6, 8]) / 24, objective="snr", oversample=4
    )
    i = np.argmax(b.power)
    p, e, w = b.period[i], b.transit_time[i], b.duration[i]
    n = np.rint((t - e) / p)
    dt = np.abs(t - e - p * n)
    events = []
    for j in np.unique(n[dt <= w / 2]):
        center = y[(n == j) & (dt <= w / 2)]
        out = y[(n == j) & (dt >= 0.8 * w) & (dt <= 1.75 * w)]
        if len(center) >= max(2, 0.55 * w / 0.020434) and len(out) >= 4:
            events.append(np.median(out) - center.mean())
    depths = np.asarray(events)
    supported = len(depths) >= 4 and np.count_nonzero(depths > 0) >= 0.7 * len(depths)
    rank = 0.0
    if supported:
        # Discard the strongest dip to reduce the impact of single outliers.
        rest = np.delete(depths, np.argmax(depths))
        rank = (
            np.mean(rest)
            * np.sqrt(len(rest))
            / max(np.std(rest, ddof=1), scatter / np.sqrt(w / 0.020434))
        )
    return dict(
        kic=k,
        sha=sha,
        group="known" if koi else "flagged" if tce else "search",
        rank=round(float(rank), 4),
        period=float(p),
        epoch=float(e),
        hours=float(w * 24),
        trial_snr=float(b.power[i]),
        events=len(events),
        positive=int((depths > 0).sum()),
        depth_ppm=float(b.depth[i]),
        noise_ppm=float(scatter),
    )


def run(kit):
    with sqlite3.connect(
        (kit / "index.sqlite").resolve().as_uri() + "?mode=ro", uri=True
    ) as db:
        jobs = [
            (kit, *r)
            for r in db.execute("""select kic,compact_sha256,cumulative_koi,dr25_tce
            from inventory where quarter=5 and split='search' and usable>=3300 order by kic""")
        ]
    path = kit / "triage.csv"
    cached = {}
    if path.exists():
        with path.open() as f:
            cached = {r["sha"]: r for r in csv.DictReader(f)}
    todo = [job for job in jobs if job[2] not in cached]
    if todo:
        with ProcessPoolExecutor(4) as pool:
            for r in pool.map(screen, todo, chunksize=4):
                if r:
                    cached[r["sha"]] = r
    results = [cached[j[2]] for j in jobs if j[2] in cached]
    if not results:
        raise ValueError("no eligible search data")
    with path.with_suffix(".tmp").open("w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=list(results[0]))
        writer.writeheader()
        writer.writerows(results)
    path.with_suffix(".tmp").replace(path)
    print("Ranked", len(results), "Q5 curves")


if __name__ == "__main__":
    run(Path(sys.argv[1]))
