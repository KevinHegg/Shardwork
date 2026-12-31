"""Run frozen predictions offline using a private Kepler kit. No HTTP requests.

python tools/replay.py KIT private/predictions.json
Each array entry has kic, end_bkjd, period, epoch_bkjd and hours. Catalog
masks in current.csv are always applied, except to a named control (control_koi).
Uses numpy and astropy. Keep predictions and results outside the public site.
"""
import csv
import hashlib
import json
import math
from pathlib import Path
import sys

from astropy.io import fits
import numpy as np


def measure(t, y, p, epoch, width):
    cycles = np.rint((t - epoch) / p)
    distance = (t - epoch - p * cycles) / width
    for i in np.unique(cycles[np.abs(distance) <= 0.5]):
        u = distance[cycles == i]
        values = y[cycles == i]
        center = values[np.abs(u) <= 0.5]
        left = values[(u >= -1.45) & (u <= -0.7)]
        right = values[(u >= 0.7) & (u <= 1.45)]
        if len(center) >= max(2, 0.55 * width / 0.020434) and min(len(left), len(right)) >= 2:
            yield 1e6 * (1 - 2 * center.mean() / (left.mean() + right.mean()))


def replay(kit, prediction):
    kic = int(prediction["kic"])
    period, epoch, hours, end = (float(prediction[k]) for k in
                                  ("period", "epoch_bkjd", "hours", "end_bkjd"))
    if not (0 < hours < 24 * period and all(map(math.isfinite, (period, epoch, hours, end)))):
        raise ValueError("Invalid prediction")
    with (kit / "current.csv").open() as f:
        masks = [r for r in csv.DictReader(f) if int(r["kepid"]) == kic
                 and r["kepoi_name"] != prediction.get("control_koi")]
    with (kit / "manifest.csv").open() as f:
        files = sorted((int(r["quarter"]), r["compact_sha256"]) for r in csv.DictReader(f)
                       if int(r["kic"]) == kic)
    if not files or len(set(q for q, _ in files)) != len(files):
        raise ValueError("Missing or duplicate observations")
    depths, used = [], []
    for q, digest in files:
        path = kit / "fits" / f"{kic}_{q}.fits"
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError("Invalid compact file checksum")
        with fits.open(path) as hdus:
            header, data = hdus[0].header, hdus[1].data
            if header["KEPLERID"] != kic or header["QUARTER"] != q:
                raise ValueError("Wrong star or quarter")
            t, y = data["TIME"].astype(float), data["PDCSAP_FLUX"].astype(float)
            good = np.isfinite(t + y) & (data["SAP_QUALITY"] == 0) & (y > 0)
            if not good.any() or t[good].min() <= end:
                continue
            for r in masks:
                p, e, h = (float(r[k]) for k in ("koi_period", "koi_time0bk", "koi_duration"))
                good &= np.abs((t - e + p / 2) % p - p / 2) > 0.8 * h / 24
            values = list(measure(t[good], y[good], period, epoch, hours / 24))
            if values:
                used.append(q)
                depths.extend(values)
    n = len(depths)
    result = dict(period=period, quarters=used, events=n, state="insufficient")
    if n >= 2:
        d = np.array(depths)
        se = d.std(ddof=1) / np.sqrt(n)
        halves = [d[:n // 2].mean(), d[n // 2:].mean()]
        result.update(depth_ppm=round(float(d.mean()), 2), se_ppm=round(float(se), 2),
                      positive=int((d > 0).sum()), halves_ppm=[round(float(x), 2) for x in halves])
        if len(used) >= 2 and n >= 6:
            ok = (d.mean() > 4 * se and min(halves) > 0 and np.median(d) > 0
                  and np.delete(d, d.argmax()).mean() > 0)
            result["state"] = "review" if ok else "not reproduced"
    return result


if __name__ == "__main__":
    with Path(sys.argv[2]).open() as stream:
        for row in json.load(stream):
            print(json.dumps(replay(Path(sys.argv[1]), row)))
