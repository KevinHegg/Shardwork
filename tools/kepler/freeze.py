"""Combine three private JSON replies without accessing any later-quarter files."""

import argparse
import hashlib
import json
import math
import re
from datetime import datetime, timezone
from pathlib import Path

from fetch import rows


def number(v):
    return type(v) in (float, int) and math.isfinite(v)


def compile_predictions(key, replies, catalog):
    planned = []
    complete = set()
    for reply in replies:
        a = reply["agent"]
        if (
            a in complete
            or a not in key["packets"]
            or reply["batch"] != key["batch"]
            or reply["sha256"] != key["packets"][a]
        ):
            raise ValueError("duplicate agent or wrong packet")
        complete.add(a)
        cases = {r["labels"][a]: r for r in key["cases"]}
        for r in reply["results"]:
            sid = r["case"]
            if sid not in cases:
                raise ValueError("wrong or duplicate blind label")
            ref = cases.pop(sid)
            if (
                r["verdict"]
                not in ("transit-like", "uncertain", "artifact", "no signal")
                or not isinstance(r["evidence"], str)
                or not r["evidence"].strip()
            ):
                raise ValueError("verdict or evidence missing")
            predictions = r["predictions"]
            if (
                not isinstance(predictions, list)
                or len(predictions) > 2
                or (r["verdict"] == "transit-like" and not predictions)
            ):
                raise ValueError("invalid prediction list")
            for p in predictions:
                period, epoch, hours, depth = [
                    p[c]
                    for c in ("period_days", "epoch_day", "duration_hours", "depth_ppm")
                ]
                if not all(map(number, (period, epoch, hours, depth))) or not (
                    1.25 <= period <= 24
                    and 0 <= epoch <= ref["end"] - ref["origin"] + 1e-6
                    and 0 < hours < 24 * period
                    and depth > 0
                    and type(p["events"]) is int
                    and p["events"] > 0
                ):
                    raise ValueError("out of range prediction")
                row = dict(
                    agent=a,
                    case=sid,
                    kic=ref["kic"],
                    kind=ref["kind"],
                    end_bkjd=ref["end"],
                    period=period,
                    epoch_bkjd=ref["origin"] + epoch,
                    hours=hours,
                    depth_ppm=depth,
                    search_events=p["events"],
                    compact_sha256=ref["source"],
                )
                if ref["kind"] == "control":
                    # Expose only the matching known transit to the control replay.
                    for koi in catalog:
                        if (
                            int(koi["kepid"]) != ref["kic"]
                            or koi["koi_disposition"] != "CONFIRMED"
                        ):
                            continue
                        pk, ek, w = [
                            float(koi[f])
                            for f in ("koi_period", "koi_time0bk", "koi_duration")
                        ]
                        if (
                            abs(pk - period) < 0.005 * pk
                            and abs(math.remainder(row["epoch_bkjd"] - ek, pk))
                            <= max(w, hours) / 24
                        ):
                            row["control_koi"] = koi["kepoi_name"]
                            break
                planned.append(row)
        if cases:
            raise ValueError("incomplete batch")
    if complete != set(key["packets"]):
        raise ValueError("missing researcher")
    return planned


def freeze(kit, batch, files):
    def read(p):
        return json.loads(p.read_text())

    if not re.fullmatch(r"[A-Za-z0-9-]{1,32}", batch):
        raise ValueError("invalid batch")
    keyfile = kit / "keys" / f"{batch}.json"
    key = read(keyfile)
    if key["batch"] != batch:
        raise ValueError("key mismatch")
    curves = {
        int(r["kic"]): r for r in rows(kit / "manifest.csv") if r["quarter"] == "5"
    }
    for case in key["cases"]:
        record = curves[case["kic"]]
        if (
            record["compact_sha256"] != case["source"]
            or float(record["start_bkjd"]) != case["origin"]
            or float(record["end_bkjd"]) != case["end"]
        ):
            raise ValueError("search source or time origin mismatch")
    inputs = [p.read_bytes() for p in files]
    predictions = compile_predictions(
        key, [json.loads(b) for b in inputs], rows(kit / "current.csv")
    )
    out = kit / "frozen" / batch
    out.mkdir(parents=True)
    for i, b in enumerate(inputs):
        (out / f"reply-{i}.json").write_bytes(b)
    (out / "predictions.json").write_text(
        json.dumps(predictions, indent=2, allow_nan=False)
    )
    hashes = {
        p.name: hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(out.glob("*.json")) + [keyfile, kit / "current.csv"]
    }
    stamp = dict(frozen_utc=datetime.now(timezone.utc).isoformat(), sha256=hashes)
    (out / "receipt.json").write_text(json.dumps(stamp, indent=2))
    print("Frozen predictions", len(predictions), "SHA-256", hashes["predictions.json"])


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("kit", type=Path)
    ap.add_argument("batch")
    ap.add_argument("replies", nargs=3, type=Path)
    a = ap.parse_args()
    freeze(a.kit, a.batch, a.replies)
