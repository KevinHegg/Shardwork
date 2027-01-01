"""Build private discovery pools. Never put the outputs under a web root."""

import json
import secrets
import sqlite3
import sys
from pathlib import Path

import numpy as np
from screen import read_search
from warehouse import digest, rows


def curve(time, flux):
    t = time - time[0]
    y = (flux / np.median(flux) - 1) * 1e6
    if (
        not np.isfinite(y).all()
        or np.max(abs(y)) >= 1e8
        or not np.all(np.diff(t) > 1e-6)
        or len(t) < 400
        or len(t) > 5000
    ):
        raise ValueError("Quality limits")
    # Preserve cadence, relative time in days and flux to one ppm.
    data = "".join(f"{x:.6f},{v:.0f}\n" for x, v in zip(t, y))
    if len(data) >= 80000:
        raise ValueError("Curve too large")
    return data


def build(kit, count, used):
    with sqlite3.connect(
        (kit / "index.sqlite").resolve().as_uri() + "?mode=ro", uri=True
    ) as db:
        allowed = dict(
            db.execute(
                "select kic,compact_sha256 from inventory where quarter=5 and split='search' and usable>=3300 and not cumulative_koi and not dr25_tce"
            )
        )
    used = used | {
        int(r["kic"])
        for f in (kit / "keys").glob("*.json")
        for r in json.loads(f.read_text())["cases"]
    }
    selection = []
    for r in sorted(rows(kit / "triage.csv"), key=lambda r: -float(r["rank"])):
        star = int(r["kic"])
        if (
            star in used
            or allowed.get(star) != r["sha"]
            or r["group"] != "search"
            or not 0 < float(r["depth_ppm"]) < 1500
            or float(r["rank"]) <= 0
            or int(r["events"]) < 5
            or int(r["positive"]) < 0.8 * int(r["events"])
        ):
            continue
        d = read_search(kit, star, r["sha"])
        data = curve(d["TIME"], d["PDCSAP_FLUX"])
        selection.append(
            dict(
                archive="Kepler",
                target=str(star),
                segment="Q5",
                source_sha=r["sha"],
                origin=float(d["TIME"][0]),
                reserved=["Q6", "Q7", "Q8", "Q9"],
                data=data,
            )
        )
        used.add(star)
        if len(selection) == count:
            break
    if len(selection) != count:
        raise ValueError("Not enough fresh targets")
    return selection


def store(dest, items):
    if not items or len({(i["archive"], i["target"]) for i in items}) != len(items):
        raise ValueError("Duplicate or empty pool")
    secrets.SystemRandom().shuffle(items)
    for i in items:
        i["sha"] = digest(i["data"].encode())
        i["points"] = i["data"].count("\n")
    if len({i["sha"] for i in items}) != len(items):
        raise ValueError("Duplicate curve")
    with dest.open("x") as f:
        json.dump(items, f, allow_nan=False)
    print(len(items), sum(i["points"] for i in items), digest(dest.read_bytes()))


if __name__ == "__main__":
    kit, dest = map(Path, sys.argv[1:3])
    used = {
        int(i["target"])
        for f in dest.parent.glob("*.pool.json")
        for i in json.loads(f.read_text())
        if i["archive"] == "Kepler"
    }
    store(dest, build(kit, int(sys.argv[3]), used))
