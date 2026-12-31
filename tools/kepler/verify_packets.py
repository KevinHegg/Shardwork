"""Verify the complete anonymous payload against its original Q5 compact source."""

import hashlib
import json
import sys
from pathlib import Path

from dispatch import ROLES, SEPARATOR, data_rows, packet
from screen import read_search


def verify(kit, out, batch):
    key = json.loads((kit / "keys" / f"{batch}.json").read_text())
    if key["batch"] != batch or len(set(r["kic"] for r in key["cases"])) != 12:
        raise ValueError("batch mismatch")
    all_labels = set()
    for agent in ROLES:
        name = out / f"{agent}-{batch}.txt"
        text = name.read_text()
        _, data = text.split(SEPARATOR)
        if hashlib.sha256(data.encode()).hexdigest() != key["packets"][agent]:
            raise ValueError("packet checksum error")
        by_id = {}
        for case in key["cases"]:
            d = read_search(kit, case["kic"], case["source"])
            label = case["labels"][agent]
            if (
                label in all_labels
                or d["TIME"][0] != case["origin"]
                or d["TIME"][-1] != case["end"]
            ):
                raise ValueError("duplicate label or bad origin")
            all_labels.add(label)
            by_id[label] = data_rows(label, d, agent == "Finch")
        order = list(dict.fromkeys(line.split(",")[0] for line in data.splitlines()))
        if (
            set(order) != set(by_id)
            or text != packet(agent, batch, [by_id[k] for k in order])[0]
        ):
            raise ValueError("data mismatch")
        print(agent, len(order), len(data.splitlines()), "rows verified")


if __name__ == "__main__":
    verify(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
