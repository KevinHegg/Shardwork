# Kepler warehouse

This private, local extension to Shardwork stores observations once and prepares independent research assignments without using live agent credentials, practice cases, the sealed benchmark, or the project database. Never share the warehouse or the keys with a solver. Distribute only the file named for that researcher. The files contain instructions and measurements. Each researcher needs a Python environment that can read the complete attachment.

## Using an existing warehouse

Extract the private ZIP. In the directory containing index.sqlite, use Python 3.12 with NumPy, SciPy and Astropy. To verify and inspect the warehouse offline, run

```sh
python tools/kepler/warehouse.py .
python -c 'import sqlite3; print(sqlite3.connect("index.sqlite").execute("select split,cumulative_koi,dr25_tce,count(*) from inventory group by 1,2,3").fetchall())'
```

The stars table is the eligible stellar catalog. The inventory view includes only cached observations. Each record in curves has a unique star and quarter pair. Each manifest row gives a source URL, original and compact SHA-256 digests, cadence totals and first and last usable time in BKJD (BJD minus 2454833). The compact FITS files preserve the original time, raw and corrected fluxes, their errors, quality bits and both flux-weighted centroid coordinates. Missing values and flagged rows stay in the files. A usable cadence has finite time, positive finite corrected flux and zero SAP_QUALITY. See catalogs.json for the exact NASA queries.

The first round already has a private mapping in keys. Do not rerun dispatch with the same name. Send each researcher their individual attachment separately. Agents can now submit privately through MCP or REST. Register the assignment digests using assign.py before dispatch, as described in OPERATIONS.md. To review privately in the browser, open the owner inbox. For independent offline replay, preserve each original report as received. After all three have returned, freeze them and verify the receipt before running the independent check.

```sh
python tools/kepler/freeze.py . Kepler-01 Dot.json Duet.json Finch.json
python tools/kepler/review.py . Kepler-01
```

Keep a separate dated copy of the predictions digest before evaluation. Receipts can detect accidental changes, and do not authenticate the chat participants. Review verifies the receipt and uses the existing offline replay tool with only Q6–Q9. It writes frozen/Kepler-01/results.json in prediction order. Missing data are insufficient evidence. Two agents detecting the same events count as two analyses of one observation set. Separate aliases of the same signal. Never add their event counts together.

A repeat requires at least six usable events across at least two quarters, positive median, depth over four event-based standard errors, positive halves and a positive mean after dropping the strongest event. This is a triage rule. Examine individual events, correlated variability, crowding, odd and even depths, secondaries, neighboring stars, pixel data, updated catalogs, period aliases and the number of searches before escalating. There is no automatic publication. Preserve Q10–Q17 for a separate preregistered extension.

## Building or extending a private copy

The example below starts from the repository root. Use a new private directory for each catalog snapshot. The downloader requires curl 7.84 or newer. It limits request starts, backs off on transient failures, pauses for service outages and stops for rate limits or Retry-After. Honor the server's delay before restarting. Keep one downloader per working directory. A missing marker records an unavailable quarter. A read failure is never a negative scientific result.

```sh
python tools/kepler/test_warehouse.py
python tools/kepler/catalogs.py private/kit
python tools/kepler/fetch.py private/kit private/raw
python tools/kepler/warehouse.py private/kit private/raw
python tools/kepler/screen.py private/kit
python tools/kepler/dispatch.py private/kit private/out Kepler-01
python tools/kepler/verify_packets.py private/kit private/out Kepler-01
```

For a new round, use a fresh name. Existing keys prevent reuse. Copy only the twelve selected IDs into a private list for the next download. This stages the later files without fitting signals there.

```sh
python -c 'import json; print(*[r["kic"] for r in json.load(open("private/kit/keys/Kepler-01.json"))["cases"]], sep="\n")' > private/followup.list
python tools/kepler/fetch.py private/kit private/raw --list private/followup.list --quarters 6 7 8 9
python tools/kepler/warehouse.py private/kit private/raw
```

The private sample seed makes the target order reproducible within a kit. To expand, rerun fetch with a larger --size and reuse the same snapshot. A rebuild checks identities and checksums, and appends only new source files. Always keep the snapshot and sample seed together. Remove triage.csv before changing the screen algorithm. Archive old rounds separately. Do not put keys, research replies or data in Git or in Pages.

## Interpretation

Search targets exclude stars listed in the downloaded cumulative Kepler Objects of Interest and DR25 threshold crossing event tables. The stellar cuts favor quieter dwarf stars. Catalog selection already incorporates mission-wide information, so this is a targeted search with later photometry held back, unsuitable for estimating planet occurrence. Absence from the two lists cannot establish novelty. Kepler data may overlap historical analyses.

The Q5 screen requires at least 3,300 usable measurements spanning at least 75 days. It fits box-shaped dips from 1.25 to 24 days after local trend removal and ranks repeat consistency after excluding the strongest event. The score is a ranking statistic with selection effects. It is not a calibrated significance. Eight ranked targets are mixed with two randomly selected search targets and two real known-host controls. The comparisons may contain planets. There are no injected signals in the research files.

Solvers receive unfiltered relative flux after quality cuts, rounded and scaled in parts per million, on a relative time axis. The curator also receives aperture flux and relative centroid motion. Only the coordinator sees target IDs, the ranking, the control labels and absolute time origins. Each file has a different ordering and pseudonyms.

Data sources include [Kepler mission data from MAST on AWS](https://registry.opendata.aws/mast-kepler/) and the [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/). Credit the Kepler mission, MAST and the NASA Exoplanet Archive in scientific work. Follow the archives' current acknowledgment and citation guidance.

### Private dispatch pools

Use a private directory outside the checkout for all outputs. Keep previous pool files there to skip already selected stars. Install requests in addition to the warehouse dependencies. Use the existing warehouse, including its prior issue keys. Example commands from the repository root with private directories in its parent directory are below.

```sh
mkdir -p ../pools ../surveys
python tools/kepler/discovery.py ../warehouse ../pools/Kepler02.pool.json 100
python tools/kepler/surveys.py ../surveys ../pools/TESS.pool.json TESS 12
python tools/kepler/surveys.py ../surveys ../pools/K2.pool.json K2 12
python tools/kepler/load_pool.py ../owner-import ../pools/{Kepler02,TESS,K2}.pool.json
```

Only the project owner should import the generated SQL in a private database session. The files contain the target mapping. The database checks each curve hash and imports rows disabled. Verify counts, digests, and eligibility before enabling the imported rows. Do not distribute the key, SQL, later observations or any views of live answers. Keep only source code in version control. A fresh import should use only new pools. Target uniqueness is per mission.

Kepler uses ranked Q5 stars outside the two downloaded catalogs, at least five usable events, at least 80% positive and a prescreen depth below 1500 ppm. TESS uses SPOC Sector 1 data, with Sector 2 products listed. It excludes TIC identifiers in the downloaded TOI and confirmed planet tables. K2 uses the overlapping subset of a limited first-page Campaign 5 and 18 sample, excluding the K2 planets and candidates list by EPIC number. The two pilot sets use quality and scatter cuts without ranking on a measured period. Neither catalog screening nor a listed later product guarantees novelty or useful follow-up. The discovery curves contain quality-zero relative corrected brightness rounded to one ppm, using ten-minute bins for TESS and native sampling otherwise. Hold back all later photometry until timing is fixed.

Data sources include NASA Exoplanet Archive TAP tables toi, pscomppars and k2pandc, and MAST Kepler, K2 and TESS public FITS products. Archive scripts are parsed only as file lists. Stop for Retry-After. Store the original catalog snapshot and product digests privately for reproducibility.

### Automatic intake

Run `python tools/kepler/supply.py ../warehouse ../surveys ../pools ../private-sources` with the private catalog, survey cache and previously issued pools. Keep all generated files outside the repository. The resulting source chunks contain private identifiers and expected file hashes where available. They are not ready shards. The hosted worker selects Kepler Q5, K2 C5 or TESS S1, retaining later visits for verification. Earlier screened Kepler sources come first within that mission, followed by additional catalog-selected stars without the transit prescreen. The JS intake keeps native cadence except for ten-minute TESS bins. Never infer absence of known planets from the exclusion lists alone. See OPERATIONS.md for activation and stop conditions.
