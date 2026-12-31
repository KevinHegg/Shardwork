"""Download public MAST Kepler long cadence FITS to a PRIVATE staging directory."""

import argparse
import csv
import hashlib
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

STAMPS = dict(
    enumerate(
        """2010174085026 2010265121752 2010355172524 2011073133259
2011177032512 2011271113734 2012004120508 2012088054726 2012179063303 2012277125453
2013011073258 2013098041711 2013131215648""".split(),
        5,
    )
)
STOP = threading.Event()
LOCK = threading.Lock()
next_request = 0.0
failures = 0


def pace():
    global next_request
    while not STOP.is_set():
        with LOCK:
            now = time.monotonic()
            if now >= next_request:
                next_request = now + 0.66
                return True
            wait = next_request - now
        STOP.wait(wait)
    return False


def url(kic, q):
    k = f"{int(kic):09d}"
    return f"https://stpubdata.s3.amazonaws.com/kepler/public/lightcurves/{k[:4]}/{k}/kplr{k}-{STAMPS[q]}_llc.fits"


def rows(path):
    with path.open() as f:
        return list(csv.DictReader(f))


def sample(kit, size, controls):
    stars = {int(r["kepid"]) for r in rows(kit / "stars.csv")}
    flagged = {int(r["kepid"]) for r in rows(kit / "tce.csv")}
    koi = rows(kit / "current.csv")
    flagged.update(int(r["kepid"]) for r in koi)
    known = {
        int(r["kepid"])
        for r in koi
        if r["koi_disposition"] == "CONFIRMED"
        and 2 < float(r["koi_period"]) < 15
        and 250 < float(r["koi_depth"] or 0) < 3000
    }

    seed = (kit / "sample.seed").read_bytes()

    def pick(pool, n):
        return sorted(
            pool, key=lambda k: hashlib.sha256(seed + str(k).encode()).digest()
        )[:n]

    return pick(stars & known, controls) + pick(stars - flagged, size)


def pull(job):
    global failures, next_request
    dst, k, q = job
    out = dst / f"{k}_{q}.fits"
    if out.exists() or out.with_suffix(".missing").exists() or STOP.is_set():
        return
    part = out.with_suffix(".part")
    for delay in (0, 12, 35):
        if STOP.wait(delay) or not pace():
            return
        r = subprocess.run(
            [
                "curl",
                "-sS",
                "--max-time",
                "60",
                "-o",
                str(part),
                "-w",
                "%{http_code}:%header{retry-after}",
                url(k, q),
            ],
            check=False,
            capture_output=True,
            text=True,
        )
        status, _, retry = r.stdout.partition(":")
        if r.returncode == 0 and status == "200":
            with part.open("rb") as f:
                if f.read(8) == b"SIMPLE  " and part.stat().st_size % 2880 == 0:
                    with LOCK:
                        failures = 0
                    part.replace(out)
                    return
        part.unlink(missing_ok=True)
        with LOCK:
            if status not in ("400", "404"):
                failures += 1
                if status == "503":
                    next_request = max(next_request, time.monotonic() + 25)
            outage = failures >= 8
        if retry.strip() or status in ("403", "429") or outage:
            STOP.set()
            print("Archive paused", status, retry, flush=True)
            break
        if status == "404":
            out.with_suffix(".missing").touch()
        if status in ("404", "400"):
            break
    print("Unavailable", k, q, status, r.stderr[:100], flush=True)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("kit", type=Path)
    ap.add_argument("raw", type=Path)
    ap.add_argument("--size", type=int, default=2200)
    ap.add_argument("--controls", type=int, default=40)
    ap.add_argument("--workers", type=int, choices=range(1, 13), default=6)
    ap.add_argument(
        "--list", type=Path, help="Private list of KIC numbers, one per line"
    )
    ap.add_argument("--quarters", nargs="+", type=int, choices=STAMPS, default=[5])
    args = ap.parse_args()
    args.raw.mkdir(exist_ok=True, parents=True)
    keys = (
        list(map(int, args.list.read_text().split()))
        if args.list
        else sample(args.kit, args.size, args.controls)
    )
    with ThreadPoolExecutor(args.workers) as pool:
        jobs = [
            (args.raw, k, q)
            for k in dict.fromkeys(keys)
            for q in dict.fromkeys(args.quarters)
        ]
        for i, _ in enumerate(pool.map(pull, jobs), 1):
            if STOP.is_set():
                raise SystemExit(
                    "Stopped. Check service availability and honor Retry-After before resuming."
                )
            if i % 50 == 0:
                print(i, "of", len(jobs), flush=True)
