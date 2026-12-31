"""Verify frozen replies, then measure only the prespecified Q6–9 validation window."""

import argparse
import csv
import hashlib
import json
import os
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from fetch import rows
from freeze import compile_predictions

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from replay import replay


def review(kit, batch):
    if not re.fullmatch(r"[A-Za-z0-9-]{1,32}", batch):
        raise ValueError("invalid batch")
    src = kit / "frozen" / batch
    keyfile = kit / "keys" / f"{batch}.json"
    hashes = json.loads((src / "receipt.json").read_text())["sha256"]
    files = [src / f"reply-{n}.json" for n in range(3)]
    path = src / "predictions.json"
    for p in [*files, path, keyfile, kit / "current.csv"]:
        if hashlib.sha256(p.read_bytes()).hexdigest() != hashes[p.name]:
            raise ValueError("changed prediction, response, catalog or batch key")
    predictions = json.loads(path.read_text())
    if (
        compile_predictions(
            json.loads(keyfile.read_text()),
            [json.loads(f.read_text()) for f in files],
            rows(kit / "current.csv"),
        )
        != predictions
    ):
        raise ValueError("predictions do not match agent returns")
    manifest = rows(kit / "manifest.csv")
    selected = [
        r for r in manifest if 6 <= int(r["quarter"]) <= 9 and r["split"] == "reserved"
    ]
    search = {int(r["kic"]): r for r in manifest if int(r["quarter"]) == 5}
    results = []
    with TemporaryDirectory(dir=kit) as td:
        tmp = Path(td)
        (tmp / "fits").mkdir()
        (tmp / "current.csv").write_bytes((kit / "current.csv").read_bytes())
        with (tmp / "manifest.csv").open("w", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(manifest[0]))
            writer.writeheader()
            writer.writerows(selected)
        requested = {p["kic"] for p in predictions}
        for r in selected:
            if int(r["kic"]) in requested:
                name = f"{int(r['kic'])}_{int(r['quarter'])}.fits"
                os.link(kit / "fits" / name, tmp / "fits" / name)
        for p in predictions:
            q5 = search[p["kic"]]
            if p["compact_sha256"] != q5["compact_sha256"] or p["end_bkjd"] != float(
                q5["end_bkjd"]
            ):
                raise ValueError("original observation mismatch")
            coverage = sorted(
                int(r["quarter"]) for r in selected if int(r["kic"]) == p["kic"]
            )
            result = (
                replay(tmp, p)
                if coverage
                else dict(events=0, state="insufficient", quarters=[])
            )
            results.append(dict(prediction=p, available=coverage, measurement=result))
    with (src / "results.json").open("x") as f:
        json.dump(results, f, indent=2, allow_nan=False)
    print(
        len(results),
        "prediction checks. Compare aliases and controls separately before interpreting any repeats.",
    )


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("kit", type=Path)
    ap.add_argument("batch")
    args = ap.parse_args()
    review(args.kit, args.batch)
