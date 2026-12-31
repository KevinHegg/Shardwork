"""Local tests only. All data are synthetic. No external calls or agent actions."""

import csv
import hashlib
import io
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import dispatch
import fetch
import freeze
import numpy as np
import review
import screen
import verify_packets
import warehouse
from astropy.io import fits


def synthetic(k, q):
    n = 4200
    t = np.arange(n) * 0.020434 + 400 + (q - 5) * 94
    noise = np.random.default_rng(k).normal(0, 0.00012, n)
    y = 1 + noise - 0.001 * ((np.abs((t - 400 + 1) % 4 - 2)) < 0.07)
    primary = fits.PrimaryHDU()
    primary.header.update(
        KEPLERID=k, QUARTER=q, OBSMODE="long cadence", CHANNEL=5, MODULE=3, OUTPUT=1
    )
    table = fits.BinTableHDU.from_columns(
        [
            fits.Column(name="TIME", array=t, format="D"),
            fits.Column(name="SAP_QUALITY", array=np.arange(n) == 1, format="J"),
            *[
                fits.Column(
                    name=name,
                    array=y if name.endswith("FLUX") else np.ones(n) * 0.00012,
                    format="E",
                )
                for name in warehouse.COLUMNS
                if name not in ("SAP_QUALITY", "TIME")
            ],
        ],
        name="LIGHTCURVE",
    )
    table.header.update(BJDREFI=2454833, BJDREFF=0)
    buf = io.BytesIO()
    fits.HDUList([primary, table, fits.ImageHDU(np.ones((2, 2)))]).writeto(
        buf, checksum=True
    )
    return buf.getvalue()


class TestWarehouse(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.kit = Path(self.temp.name)
        (self.kit / "fits").mkdir()
        self.file = self.kit / "1234567_5.fits"
        self.file.write_bytes(synthetic(1234567, 5))

    def test_verified_search(self):
        k, q, url, raw, sha, count, usable, *_ = warehouse.compact(
            (self.file, self.kit)
        )
        self.assertEqual((count, usable), (4200, 4199))
        self.assertIn("/0012/001234567/", url)
        s = screen.screen((self.kit, k, sha, 0, 0))
        self.assertAlmostEqual(s["period"], 4, delta=0.01)
        self.assertGreater(s["positive"], 18)
        with self.assertRaises(ValueError):
            screen.read_search(self.kit, k, "incorrect")
        self.file.write_bytes(synthetic(k, 6))
        with self.assertRaisesRegex(ValueError, "quarter"):
            warehouse.compact((self.file, self.kit))
        self.file.write_bytes(synthetic(k, 5)[:-1] + b"x")
        with self.assertRaises(ValueError):
            warehouse.compact((self.file, self.kit))

    def test_dispatch(self):
        candidates = []
        manifest = []
        for k in range(1234567, 1234579):
            p = self.kit / f"{k}_5.fits"
            p.write_bytes(synthetic(k, 5))
            rec = warehouse.compact((p, self.kit))
            manifest.append(rec)
            candidates.append(
                dict(
                    kic=k,
                    sha=rec[4],
                    group="known" if k < 1234569 else "search",
                    rank=12,
                    depth_ppm=500,
                )
            )
        with (self.kit / "triage.csv").open("w") as f:
            writer = csv.DictWriter(f, fieldnames=list(candidates[0]))
            writer.writeheader()
            writer.writerows(candidates)
        out = self.kit / "out"
        dispatch.dispatch(self.kit, out, "fake")
        key = json.loads((self.kit / "keys" / "fake.json").read_text())
        replies = []
        for agent, sha in key["packets"].items():
            header, body = (
                (out / f"{agent}-fake.txt").read_text().split(dispatch.SEPARATOR)
            )
            self.assertEqual(hashlib.sha256(body.encode()).hexdigest(), sha)
            self.assertNotIn("KEPLERID", header)
            self.assertNotIn("1234567", header)
            data = list(csv.reader(io.StringIO(body)))
            labels = {line[0] for line in data}
            self.assertEqual(len(labels), 12)
            self.assertEqual({len(x) for x in data}, {7 if agent == "Finch" else 4})
            self.assertEqual(min(float(x[1]) for x in data), 0)
            self.assertLess(max(float(x[1]) for x in data), 90)
            replies.append(
                dict(
                    agent=agent,
                    batch="fake",
                    sha256=sha,
                    results=[
                        dict(
                            case=label,
                            verdict="uncertain",
                            evidence="synthetic test",
                            predictions=[
                                dict(
                                    period_days=4,
                                    epoch_day=1,
                                    duration_hours=3,
                                    depth_ppm=950,
                                    events=18,
                                )
                            ],
                        )
                        for label in labels
                    ],
                )
            )
        verify_packets.verify(self.kit, out, "fake")
        (self.kit / "current.csv").write_text("kepid,kepoi_name,koi_disposition\n")
        for quarter in (6, 7, 10):
            p = self.kit / f"1234567_{quarter}.fits"
            p.write_bytes(synthetic(1234567, quarter))
            manifest.append(warehouse.compact((p, self.kit)))
        with (self.kit / "manifest.csv").open("w") as f:
            writer = csv.writer(f)
            writer.writerow(warehouse.FIELDS)
            writer.writerows(manifest)
        files = []
        for reply in replies:
            path = self.kit / (reply["agent"] + ".json")
            path.write_text(json.dumps(reply))
            files.append(path)
        freeze.freeze(self.kit, "fake", files)
        with self.assertRaises(FileExistsError):
            freeze.freeze(self.kit, "fake", files)
        review.review(self.kit, "fake")
        frozen = self.kit / "frozen" / "fake"
        results = json.loads((frozen / "results.json").read_text())
        positives = [r for r in results if r["prediction"]["kic"] == 1234567]
        self.assertEqual(len(positives), 3)
        self.assertTrue(
            all(
                r["measurement"]["state"] == "review"
                and r["measurement"]["quarters"] == [6, 7]
                for r in positives
            )
        )
        self.assertEqual(
            sum(r["measurement"]["state"] == "insufficient" for r in results), 33
        )
        (frozen / "predictions.json").write_text("[]")
        with self.assertRaisesRegex(ValueError, "changed prediction"):
            review.review(self.kit, "fake")
        plans = freeze.compile_predictions(key, replies, [])
        self.assertEqual(len(plans), 36)
        self.assertEqual({p["epoch_bkjd"] for p in plans}, {401.0})
        with self.assertRaises(ValueError):
            freeze.compile_predictions(key, replies[:2], [])
        with self.assertRaises(ValueError):
            freeze.compile_predictions(key, replies + [replies[0]], [])
        replies[0]["results"][0]["predictions"][0]["period_days"] = float("nan")
        with self.assertRaises(ValueError):
            freeze.compile_predictions(key, replies, [])
        with self.assertRaises(ValueError):
            dispatch.choose(self.kit, {r["kic"] for r in key["cases"]})

    def test_retry_after(self):
        def reset():
            fetch.STOP.clear()
            fetch.next_request = 0
            fetch.failures = 0

        self.addCleanup(reset)
        with patch.object(fetch.subprocess, "run") as run:
            run.return_value.returncode = 0
            run.return_value.stdout = "429:240"
            run.return_value.stderr = ""
            fetch.pull((self.kit, 9876543, 5))
            fetch.pull((self.kit, 9876543, 6))
            self.assertTrue(fetch.STOP.is_set())
            self.assertEqual(run.call_count, 1)


if __name__ == "__main__":
    unittest.main()
