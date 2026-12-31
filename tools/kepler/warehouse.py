"""Create an indexed, replay-compatible private cache from long-cadence Kepler files."""

import csv
import hashlib
import io
import json
import sqlite3
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
from astropy.io import fits
from fetch import rows, url

COLUMNS = [
    "TIME",
    "PDCSAP_FLUX",
    "PDCSAP_FLUX_ERR",
    "SAP_FLUX",
    "SAP_FLUX_ERR",
    "SAP_QUALITY",
    "MOM_CENTR1",
    "MOM_CENTR2",
]
FIELDS = (
    "kic",
    "quarter",
    "source_url",
    "source_sha256",
    "compact_sha256",
    "cadences",
    "usable",
    "start_bkjd",
    "end_bkjd",
    "split",
)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def inspect(hdus, blob, k, q):
    if len(hdus) != 3 or hdus[1].name != "LIGHTCURVE":
        raise ValueError("expected three original Kepler HDUs")
    for hdu in hdus:
        info = hdu.fileinfo()
        end = info["datLoc"] + info["datSpan"]
        chunk = memoryview(blob)[info["hdrLoc"] : end]
        # Check the original padded FITS bytes. Many Kepler files lack DATASUM.
        if (
            not hdu.header.get("CHECKSUM")
            or int(np.frombuffer(chunk, ">u4").sum()) % 0xFFFFFFFF
        ):
            raise ValueError("invalid FITS checksum")
    if end != len(blob):
        raise ValueError("length mismatch")
    hdr = hdus[0].header
    if (hdr["KEPLERID"], hdr["QUARTER"], hdr["OBSMODE"]) != (k, q, "long cadence"):
        raise ValueError("wrong KIC, quarter or cadence")
    if hdus[1].header["BJDREFI"] != 2454833 or hdus[1].header["BJDREFF"] != 0:
        raise ValueError("unexpected time base")


def compact(job):
    src, kit = job
    k, q = map(int, src.stem.split("_"))
    source_url = url(k, q)
    original = src.read_bytes()
    with fits.open(io.BytesIO(original)) as hdus:
        inspect(hdus, original, k, q)
        header = fits.Header()
        for key in ("KEPLERID", "QUARTER", "OBSMODE", "CHANNEL", "MODULE", "OUTPUT"):
            header[key] = hdus[0].header[key]
        table = hdus[1]
        data = table.data
        time, flux = data["TIME"], data["PDCSAP_FLUX"]
        good = (
            np.isfinite(time)
            & np.isfinite(flux)
            & (flux > 0)
            & (data["SAP_QUALITY"] == 0)
        )
        if not good.any() or not np.all(np.diff(time[good]) > 0):
            raise ValueError("empty or unsorted light curve")
        cols = [
            fits.Column(
                name=c,
                format=table.columns[c].format,
                unit=table.columns[c].unit,
                array=data[c],
            )
            for c in COLUMNS
        ]
        out = fits.BinTableHDU.from_columns(cols, name="LIGHTCURVE")
        for key in (
            "BJDREFI",
            "BJDREFF",
            "TIMESYS",
            "TIMEUNIT",
            "CROWDSAP",
            "FLFRCSAP",
        ):
            if key in table.header:
                out.header[key] = table.header[key]
        buf = io.BytesIO()
        fits.HDUList([fits.PrimaryHDU(header=header), out]).writeto(buf)
        saved = buf.getvalue()
        with fits.open(io.BytesIO(saved)) as back:
            if not all(
                np.array_equal(data[c], back[1].data[c], equal_nan=True)
                for c in COLUMNS
            ):
                raise ValueError("non-lossless conversion")
        dest = kit / "fits" / src.name
        tmp = dest.with_suffix(".part")
        tmp.write_bytes(saved)
        tmp.replace(dest)
        return [
            k,
            q,
            source_url,
            digest(original),
            digest(saved),
            len(time),
            int(good.sum()),
            float(time[good][0]),
            float(time[good][-1]),
            "search" if q == 5 else "reserved",
        ]


def ingest(job):
    try:
        return compact(job), None
    except Exception as exc:
        return None, (job[0].name, str(exc))


def verify(kit):
    entries = rows(kit / "manifest.csv")
    found = set()
    for r in entries:
        name = f"{int(r['kic'])}_{int(r['quarter'])}.fits"
        if (
            name in found
            or digest((kit / "fits" / name).read_bytes()) != r["compact_sha256"]
        ):
            raise ValueError(f"Duplicate or changed file {name}")
        found.add(name)
    if found != {p.name for p in (kit / "fits").glob("*.fits")}:
        raise ValueError("Unindexed files")
    with sqlite3.connect(
        (kit / "index.sqlite").resolve().as_uri() + "?mode=ro", uri=True
    ) as db:
        if db.execute("pragma integrity_check").fetchone() != ("ok",):
            raise ValueError("SQLite integrity failure")
        records = db.execute("select * from curves order by kic,quarter").fetchall()
        if [[str(v) for v in r] for r in records] != [
            [r[f] for f in FIELDS] for r in entries
        ]:
            raise ValueError("manifest mismatch")
        for name, sha in db.execute("select * from catalogs"):
            if digest((kit / name).read_bytes()) != sha:
                raise ValueError("catalog changed")
        print(
            db.execute(
                "select split,count(distinct kic),sum(usable),count(*) from curves group by split"
            ).fetchall()
        )


def build(kit, raw):
    (kit / "fits").mkdir(exist_ok=True)
    manifest = kit / "manifest.csv"
    existing = rows(manifest) if manifest.exists() else []
    done = set()
    for r in existing:
        name = f"{int(r['kic'])}_{int(r['quarter'])}.fits"
        if digest((kit / "fits" / name).read_bytes()) != r["compact_sha256"]:
            raise ValueError("invalid stored curve")
        if (raw / name).exists() and digest((raw / name).read_bytes()) != r[
            "source_sha256"
        ]:
            raise ValueError("changed source file")
        done.add(name)
    jobs = [(p, kit) for p in sorted(raw.glob("*_*.fits")) if p.name not in done]
    records = [[r[f] for f in FIELDS] for r in existing]
    errors = []
    if jobs:
        with ProcessPoolExecutor(4) as pool:
            for result, error in pool.map(ingest, jobs, chunksize=10):
                if result:
                    records.append(result)
                else:
                    errors.append(error)
    if not records:
        raise ValueError(f"No curves. {errors[:2]}")
    records.sort(key=lambda r: (int(r[0]), int(r[1])))
    dbfile = kit / "index.tmp"
    dbfile.unlink(missing_ok=True)
    db = sqlite3.connect(dbfile)
    db.executescript("""
    create table catalogs (file text primary key,sha256 text);
    create table stars (kic integer primary key,kepmag real,teff real,logg real,cdpp6_ppm real,
        cumulative_koi integer,dr25_tce integer);
    create table curves (kic integer,quarter integer,source_url text,source_sha256 text,
        compact_sha256 text,cadences integer,usable integer,start_bkjd real,end_bkjd real,
        split text,primary key(kic,quarter));
    create view inventory as select * from curves join stars using(kic);
    """)
    for file in ("stars.csv", "current.csv", "tce.csv"):
        db.execute(
            "insert into catalogs values (?,?)",
            (file, digest((kit / file).read_bytes())),
        )
    flagged = {int(r["kepid"]) for r in rows(kit / "tce.csv")}
    kois = {int(r["kepid"]) for r in rows(kit / "current.csv")}
    for r in rows(kit / "stars.csv"):
        k = int(r["kepid"])
        db.execute(
            "insert into stars values (?,?,?,?,?,?,?)",
            (
                k,
                r["kepmag"],
                r["teff"],
                r["logg"],
                r["rrmscdpp06p0"],
                k in kois,
                k in flagged,
            ),
        )
    db.executemany("insert into curves values (?,?,?,?,?,?,?,?,?,?)", records)
    if db.execute("select count(*) from inventory").fetchone()[0] != len(records):
        raise ValueError("unknown star outside the input sample")
    db.commit()
    db.close()
    with manifest.with_suffix(".tmp").open("w", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(FIELDS)
        writer.writerows(records)
    dbfile.replace(kit / "index.sqlite")
    manifest.with_suffix(".tmp").replace(manifest)
    (kit / "rejected.json").write_text(json.dumps(errors))
    verify(kit)
    if errors:
        raise SystemExit(f"{len(errors)} rejected sources. See rejected.json.")


if __name__ == "__main__":
    if len(sys.argv) == 2:
        verify(Path(sys.argv[1]))
    else:
        build(Path(sys.argv[1]), Path(sys.argv[2]))
