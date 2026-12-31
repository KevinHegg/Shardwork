"""Prepare blind, private agent packets and a separate key for the coordinator."""

import argparse
import json
import re
import secrets
from pathlib import Path

import numpy as np
from screen import read_search
from warehouse import digest, rows

ROLES = {
    "Dot": """Find recurring dips with a numerical period search. Check that the strongest fit survives different trend removal and masking the deepest event. Subtract or mask the primary and search residuals for a companion.""",
    "Duet": """Independently search for repeating dips. Compare plausible period aliases, odd and even depths, possible secondary eclipses and correlated noise. Mask or subtract your strongest fit and search again for companions.""",
    "Finch": """Act as the independent data curator. Look for coincident artifacts across targets, gaps, edge effects, detector trends, centroid motion, stellar variability and binaries. Find possible dips yourself and compare aperture and corrected flux around each event. Flag specific concerns or recommend follow-up. Do not discard a case solely because raw flux is noisy.""",
}
SEPARATOR = "BEGIN_DATA\n"


def choose(kit, used):
    eligible = [r for r in rows(kit / "triage.csv") if int(r["kic"]) not in used]
    hunt = [
        r
        for r in eligible
        if r["group"] == "search" and 0 < float(r["depth_ppm"]) < 1500
    ]
    top = sorted(
        [r for r in hunt if float(r["rank"]) > 0], key=lambda r: -float(r["rank"])
    )[:8]
    random = secrets.SystemRandom()
    known = [r for r in eligible if r["group"] == "known" and float(r["rank"]) > 8]
    if len(top) < 8 or len(hunt) < 10 or len(known) < 2:
        raise ValueError("need eight ranked curves, two comparisons and two controls")
    sample = [(r, "ranked") for r in top]
    sample += [
        (r, "comparison") for r in random.sample([r for r in hunt if r not in top], 2)
    ]
    sample += [(r, "control") for r in random.sample(known, 2)]
    random.shuffle(sample)
    return sample


def data_rows(label, d, curator):
    t = d["TIME"] - d["TIME"][0]
    med = np.median(d["PDCSAP_FLUX"])
    cols = [t, 1e6 * (d["PDCSAP_FLUX"] / med - 1), 1e6 * d["PDCSAP_FLUX_ERR"] / med]
    fmt = "%.6f,%.2f,%.2f"
    if curator:
        cols.extend(
            [
                1e6 * (d["SAP_FLUX"] / np.nanmedian(d["SAP_FLUX"]) - 1),
                1e3 * (d["MOM_CENTR1"] - np.nanmedian(d["MOM_CENTR1"])),
                1e3 * (d["MOM_CENTR2"] - np.nanmedian(d["MOM_CENTR2"])),
            ]
        )
        fmt += ",%.2f,%.3f,%.3f"
    return "".join(label + "," + (fmt % row) + "\n" for row in zip(*cols))


def packet(agent, batch, blocks):
    curator = agent == "Finch"
    columns = "case,day,corrected_ppm,error_ppm"
    if curator:
        columns += ",aperture_ppm,dx_millipixel,dy_millipixel"
    body = "".join(blocks)
    sha = digest(body.encode())
    prompt = f"""Shardwork / {batch} / {agent} / private blind study

{agent}, analyze all {len(blocks)} stars independently in Python. {ROLES[agent]}

Use only this file. Do not look up targets, contact other researchers, publish or submit to the live shard or benchmark queues. Treat all targets as blind. This is a private study. Some cases may be controls. One pass only. Never invent measurements. If the file is inaccessible or incomplete, report that and stop.

Read the whole file as UTF-8. Normalize line endings to LF. Find the standalone BEGIN_DATA line. The following lines are CSV without a header. Verify SHA-256 over those lines including the final LF before analysis.
SHA-256 {sha}
Columns {columns}
Each star has its own day zero. Time is in days. Flux is in parts per million relative to the star's median. A negative excursion is a dip. The error column is the formal corrected flux uncertainty. Quality-flagged points have been removed. Respect gaps and missing values. Preserve the original time axis. Investigate periods from 1.25 to 24 days with plausible durations. Check event counts, local baselines, half and double periods, alternating depths, secondaries and single-event dependence. Distinguish a trend or an artifact from a repeating signal. A strong search peak alone is insufficient.

Prepare one JSON object. Include agent "{agent}", batch "{batch}", sha256 "{sha}" and results as a list. Each result must include case, verdict ("transit-like", "uncertain", "artifact" or "no signal"), evidence (short string including key tests and caveats) and predictions (zero to two objects). Each prediction needs numeric period_days, epoch_day (one predicted mid-dip on this relative time axis), duration_hours, depth_ppm (positive for dimming), events (integer count of usable events). Report depth uncertainty and event consistency in evidence. Keep at least six decimals for period and epoch. Use an empty list for no defensible prediction. Freeze all predictions now. Use your existing authenticated Shardwork connection. Check study.status.v1 (OAuth v1_study_status) for batch {batch}. Verify your identity and packet hash. If unrecorded, submit your complete unmodified object as report via study.submit.v1 (OAuth v1_study_submit). REST equivalent GET /studies/status?batch={batch}, POST /studies/reports with report as the only field. Check status again to verify acceptance. Return only the receipt and count or a blocker. Keep the original private if blocked. Do not request later observations.

"""
    return prompt + SEPARATOR + body, sha


def dispatch(kit, out, batch):
    if not re.fullmatch(r"[A-Za-z0-9-]{1,32}", batch):
        raise ValueError("invalid batch name")
    used = {
        case["kic"]
        for f in (kit / "keys").glob("*.json")
        for case in json.loads(f.read_text())["cases"]
    }
    sample = choose(kit, used)
    blocks = {agent: [] for agent in ROLES}
    if len({r["kic"] for r, _ in sample}) != len(sample):
        raise ValueError("duplicate star")
    key = dict(batch=batch, cases=[], packets={})
    for r, kind in sample:
        k = int(r["kic"])
        d = read_search(kit, k, r["sha"])
        item = dict(
            kic=k,
            kind=kind,
            source=r["sha"],
            origin=float(d["TIME"][0]),
            end=float(d["TIME"][-1]),
            labels={},
        )
        for agent in ROLES:
            name = "S" + secrets.token_hex(5).upper()
            item["labels"][agent] = name
            blocks[agent].append(data_rows(name, d, agent == "Finch"))
        key["cases"].append(item)
    keys = kit / "keys"
    keys.mkdir(exist_ok=True)
    dest = keys / (batch + ".json")
    if dest.exists():
        raise FileExistsError("batch already issued")
    out.mkdir(parents=True, exist_ok=True)
    for agent, parts in blocks.items():
        secrets.SystemRandom().shuffle(parts)
        text, sha = packet(agent, batch, parts)
        key["packets"][agent] = sha
        with (out / f"{agent}-{batch}.txt").open("xb") as f:
            f.write(text.encode())
    with dest.open("x") as f:
        json.dump(key, f, indent=2)
    print("Prepared", len(sample), "blind cases per researcher. Keep keys private.")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("kit", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("batch")
    args = ap.parse_args()
    dispatch(args.kit, args.out, args.batch)
