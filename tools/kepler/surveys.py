"""Private TESS and K2 sample. Use only listed products with a distinct later visit."""

import io
import random
import re
import sys
import time
from pathlib import Path

import numpy as np
import requests
from astropy.io import fits
from discovery import curve, digest, store

base = "https://stpubdata.s3.amazonaws.com/"


def download(path, url):
    if path.exists():
        return path.read_bytes()
    time.sleep(2)
    r = requests.get(url, timeout=45)
    if r.status_code == 404:
        return None
    if r.headers.get("Retry-After") or r.status_code in (403, 429, 503):
        raise RuntimeError(
            "Pause. Honor Retry-After " + str(r.headers.get("Retry-After"))
        )
    r.raise_for_status()
    path.write_bytes(r.content)
    return r.content


def lists(root, mission):
    if mission == "TESS":

        def visit(i):
            src = download(
                root / ("tesslist" if i == 1 else "tess2"),
                f"https://archive.stsci.edu/missions/tess/download_scripts/sector/tesscurl_sector_{i}_lc.sh",
            ).decode()
            out = {}
            for name, k in re.findall(
                rf"(tess\d+-s000{i}-(\d{{16}})-\d+-s_lc.fits)", src
            ):
                out[str(int(k))] = (
                    f"tess/public/tid/s000{i}/"
                    + "/".join(k[j : j + 4] for j in range(0, 16, 4))
                    + "/"
                    + name
                )
            return out

        a, b = visit(1), visit(2)
        fields = [("toi", "tid", "toi"), ("tessps", "tic_id", "pscomppars")]
    else:

        def visit(c):
            out = {}
            for pre in (211, 212):
                path = f"k2/public/lightcurves/c{c}/{pre}"
                src = download(
                    root / f"k2-{c}-{pre}",
                    base + f"?list-type=2&prefix={path}&max-keys=1000",
                ).decode()
                for name, k in re.findall(
                    rf"<Key>({path}\d+/\d+/ktwo(\d+)-c{c:02d}_llc.fits)</Key>", src
                ):
                    out[k] = name
            return out

        a, b = visit(5), visit(18)
        fields = [("k2pc", "epic_hostname", "k2pandc")]
    blocked = set()
    for name, col, table in fields:
        data = download(
            root / name,
            f"https://exoplanetarchive.ipac.caltech.edu/TAP/sync?query=select+{col}+from+{table}&format=csv",
        ).decode()
        if not data.startswith(col) or len(data) < 500:
            raise ValueError("Catalog check failed")
        blocked.update(re.findall(r"\d+", data))
    return a, b, sorted(set(a) & set(b) - blocked)


def inspect(blob, k, mission):
    tess = mission == "TESS"
    with fits.open(io.BytesIO(blob)) as h:
        for hd in h:
            # Mission products can omit DATASUM. Verify the full padded HDU
            # directly by FITS 32-bit ones-complement sum (including CHECKSUM).
            info = hd.fileinfo()
            chunk = blob[info["hdrLoc"] : info["datLoc"] + info["datSpan"]]
            total = int(np.frombuffer(chunk, dtype=">u4").sum())
            while total >> 32:
                total = (total >> 32) + (total & 0xFFFFFFFF)
            if "CHECKSUM" not in hd.header or total != 0xFFFFFFFF:
                raise ValueError("Checksum")
        head = h[0].header
        if int(head["TICID" if tess else "KEPLERID"]) != int(k) or int(
            head["SECTOR" if tess else "CAMPAIGN"]
        ) != (1 if tess else 5):
            raise ValueError("Identity")
        d = h[1].data
        t = d["TIME"].astype(float)
        y = d["PDCSAP_FLUX"].astype(float)
        m = (
            (d["QUALITY" if tess else "SAP_QUALITY"] == 0)
            & np.isfinite(t)
            & np.isfinite(y)
            & (y > 0)
        )
        t, y = t[m], y[m]
        if (
            len(y) < (11000 if tess else 2300)
            or np.ptp(t) < (21 if tess else 60)
            or np.any(np.diff(t) <= 0)
        ):
            return
        if tess:
            # Ten-minute bins, no interpolation or bridging gaps.
            ix = np.floor((t - t[0]) * 144).astype(int)
            n = np.bincount(ix)
            good = n >= 4
            t, y = [np.bincount(ix, weights=v)[good] / n[good] for v in (t, y)]
        if len(y) < (2400 if tess else 2300) or np.max(np.diff(t)) > 8:
            return
        noise = 1.0484e6 * np.median(abs(np.diff(y))) / np.median(y)
        if not 0 < noise < (2000 if tess else 1200):
            return
        return float(t[0]), curve(t, y)


def run(root, dest, mission, number):
    a, b, pool = lists(root, mission)
    used = {
        i["target"]
        for f in dest.parent.glob("*.pool.json")
        for i in __import__("json").loads(f.read_text())
        if i["archive"] == mission
    }
    random.Random(20261231).shuffle(pool)
    print(mission, len(pool), "overlap after exclusions", flush=True)
    out = []
    for k in pool[: number * 6]:
        if k in used:
            continue
        blob = download(root / Path(a[k]).name, base + a[k])
        if not blob:
            continue
        x = inspect(blob, k, mission)
        if not x:
            continue
        origin, data = x
        out.append(
            dict(
                archive=mission,
                target=k,
                source=a[k],
                segment="S1" if mission == "TESS" else "C5",
                source_sha=digest(blob),
                origin=origin,
                reserved=[b[k]],
                data=data,
            )
        )
        print(mission, len(out), "passed", flush=True)
        if len(out) == number:
            break
    if len(out) != number:
        raise ValueError("Need more data")
    store(dest, out)


if __name__ == "__main__":
    run(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3], int(sys.argv[4]))
