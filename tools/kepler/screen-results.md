# Blind screen v4 — paired Kepler experiment

The benchmark used 32 real Kepler Q5 long-cadence light curves from the private warehouse, ordered by compact file digest after filtering to the search split, excluding known KOIs and DR25 threshold crossing events. Each star had one unmodified trial and four exposure-integrated, trapezoidal injections at the same random epoch and period. The eight periods range from 0.83 to 15.7 days. The detector saw only relative times and normalized flux. Neither the archived data nor the injected measurements are part of the repository.

A recovery is a period within 1% of the injected period. The last column accepts a match from either detector, counting a trial only once. It does not imply a blind solver would pick the right period if the detectors disagree.

| Injected depth | Original v2 | All supporting dips v3 | Coverage-aware dips v4 | BLS v4 | Either v4 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 50 ppm | 0 | 0 | 0 | 1 | 1 |
| 125 ppm | 1 | 2 | 2 | 10 | 11 |
| 200 ppm | 5 | 6 | 8 | 23 | 24 |
| 800 ppm | 17 | 29 | 30 | 30 | 30 |
| Total of 128 | 23 | 37 | 40 | 64 | 66 |

Of the 128 injections, 11 previously unflagged trials were flagged, 10 with a matching period from at least one detector. Both new detectors and the original flagged the same one unmodified star. Real light curves may contain genuine signals, so this is not a noise-only false-alarm estimate. One star failed the original clean-sample test in all five trials and stays in the denominators. This is a small paired experiment on selected stars. Precision at 50 ppm is particularly uncertain. No sensitivity estimate for the full mission or discovery count follows from it.

Run in an isolated local PostgreSQL database with all migrations and the test auth schema from test/sprint.test.js. Use Python with NumPy, Astropy and psycopg 3, and set PGPORT, PGUSER and PGDATABASE for that local instance. Supply the private ZIP outside the checkout. The script uses read-only transactions restricted to localhost.

```sh
python tools/kepler/paired_screen.py /private/Kepler-Warehouse-01.zip --stars 32 --workers 4
```

## Operating the worker

Apply migrations in order through 20270102000200. The existing five-minute job calls sw_screen_tick within the approved window. It first rechecks eligible older rows, then screens fresh stars. To run only the backlog, an operator can call `select public.sw_screen_next(true)` once per transaction. The same window, lock, 288-operation allowance and database headroom guard both paths. An empty backlog returns empty. The owner-only supabase/screen_review.sql query counts still-eligible records. The original dashboard counts first screens, so a replay is not another unique star.

V4 counts clean three-point centers within 0.06 day of predicted events and requires 60% support over observed cycles with a minimum of three. The second detector folds detrended data in 48 phase bins across 0.6–25 days with local refinement. It requires a score of at least nine, stronger dimming than brightening, positive support in both halves and no single dominant event. The score is not a probability. These two analyses share the same measurements and do not constitute independent confirmation. Only the priority flag reaches the allocator. No period or identity enters the blind prompt. Keep both fits private for later comparison with frozen predictions.

V4 stores the first result on new rows and appends historical comparisons to sw_screen_rechecks. The pre-existing retry exception for invalid version 1 rows keeps the original snapshot there as well. Existing flags remain eligible for priority. No completed receipt, public round, agent schedule or holdout data changes. To pause, close the existing worker window. Do not revert to an earlier worker without reviewing the version checks.

Sources include the Kepler mission, MAST and the NASA Exoplanet Archive. See the warehouse README for quality cuts and provenance.
