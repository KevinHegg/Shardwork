import { check, digest, prepare } from "./core.js";
import { plan, assess } from "./curves.js";
import { pixels, shuffle, visual, upload, cleanup } from "./images.js";
import { db, rpc } from "./server.js";
import { resolvability } from "./score.js";
import {
  normalize,
  sources,
  levels,
  types,
  nasa,
  get,
  csv,
  fits,
  sparse,
  candidates,
  targetKey,
  used,
} from "./archive.js";
const dasch = "https://api.starglass.cfa.harvard.edu/public/dasch/dr7/";
const kindOf = (type) =>
  type === "false_positive_control" ? "false-positive" : type;
const field = (r, ...names) =>
  names.map((k) => r[k]).find((x) => x !== undefined && x !== "");
async function plates(id, h, difficulty, previous = [], identify) {
  check(
    h.public_query === true &&
      typeof h.ra === "number" &&
      typeof h.dec === "number" &&
      h.ra >= 0 &&
      h.ra < 360 &&
      Math.abs(h.dec) <= 90 &&
      Array.isArray(h.controls),
    "Use approved public coordinates and control pixels",
  );
  const sky = { ra_deg: h.ra, dec_deg: h.dec },
    call = async (path, a) => (await get(dasch + path, a)).json();
  const cat = csv(
    await call("querycat", { refcat: "apass", ...sky, radius_arcsec: 4 }),
  );
  check(cat.length === 1, "Choose an unambiguous catalog source");
  const target = cat[0],
    ref_number = +field(target, "refNumber", "ref_number"),
    gsc_bin_index = +field(target, "gscBinIndex", "gsc_bin_index");
  check(
    Number.isSafeInteger(ref_number) && Number.isInteger(gsc_bin_index),
    "Catalog reference unavailable",
  );
  // Use the catalog source for uniqueness even if two queries differ by an arcsecond.
  await identify("DASCH:apass:" + gsc_bin_index + ":" + ref_number);
  const [lc, ex] = await Promise.all([
    call("lightcurve", { refcat: "apass", ref_number, gsc_bin_index }),
    call("queryexps", sky),
  ]);
  const key = (r) =>
    r.series +
    String(
      field(r, "platenum", "plateNumber", "plateNum", "plate_number"),
    ).padStart(5, "0");
  const exposures = new Map();
  for (const r of csv(ex)) {
    const k = key(r);
    if (!exposures.has(k)) exposures.set(k, []);
    exposures.get(k).push(r);
  }
  const rows = csv(lc)
    .map((r) => {
      const options = exposures.get(key(r)) || [];
      const sol = field(
        r,
        "solnum",
        "solutionNumber",
        "solNum",
        "solution_number",
      );
      const e =
        (sol === undefined
          ? options.length === 1
            ? options[0]
            : null
          : options.find(
              (x) =>
                field(
                  x,
                  "solnum",
                  "solutionNumber",
                  "solNum",
                  "solution_number",
                ) === sol,
            )) || {};
      return {
        series: r.series,
        plate_id: key(r),
        solution_number: +field(
          e,
          "solnum",
          "solutionNumber",
          "solNum",
          "solution_number",
        ),
        time:
          field(
            e,
            "expdate",
            "midpointDate",
            "midpoint",
            "dateAccDays",
            "dateObs",
            "jd",
            "midpointJd",
          ) ||
          field(
            r,
            "time",
            "date",
            "jd",
            "date_jd",
            "dateJd",
            "dateJD",
            "hjd",
            "dateHjd",
          ),
        mag: +field(r, "magcalMagdep", "magcal_magdep"),
        limit: +field(
          r,
          "limitingMagLocal",
          "limitingMag",
          "limitingMagnitude",
          "limiting_mag_local",
        ),
        fwhm: +field(
          r,
          "fwhmPix",
          "fwhm_pix",
          "fwhmDeg",
          "fwhm_deg",
          "fwhm",
          "fwhmImage",
          "fwhmWorld",
        ),
      };
    })
    .filter(
      (r) =>
        r.series &&
        !previous.some((prev) => prev.plate_id === r.plate_id) &&
        r.time &&
        r.mag > 0 &&
        r.mag < 30 &&
        r.limit > r.mag &&
        r.fwhm > 0 &&
        Number.isInteger(r.solution_number) &&
        r.solution_number >= 0,
    );
  let best = [];
  for (const row of rows) {
    const pool = rows.filter(
      (r) =>
        r.series === row.series &&
        Math.abs(r.limit - row.limit) < 0.35 &&
        Math.abs(r.fwhm / row.fwhm - 1) < 0.15,
    );
    if (pool.length > best.length) best = pool;
  }
  best = [...new Map(best.map((x) => [x.plate_id, x])).values()].sort(
    (a, b) => a.mag - b.mag,
  );
  check(
    best.length >= 6,
    "Not enough matched plate epochs. Check series, dates, depth and FWHM.",
  );
  // Vary contrast by narrowing the matched brightness range.
  const keep = Math.max(
    6,
    Math.ceil(best.length * { easy: 1, moderate: 0.8, hard: 0.6 }[difficulty]),
  );
  const offset = Math.floor((best.length - keep) / 2);
  best = best.slice(offset, offset + keep);
  const selected = shuffle(
    Array.from(
      { length: 6 },
      (_, i) => best[Math.round((i * (best.length - 1)) / 5)],
    ),
  );
  const dates = selected.map((x) => x.time);
  check(new Set(dates).size === 6, "Choose six distinct plate dates.");
  if (
    !dates.some((x, i) => i && x < dates[i - 1]) ||
    !dates.some((x, i) => i && x > dates[i - 1])
  )
    [selected[0], selected[1]] = [selected[1], selected[0]];
  const frames = [];
  for (const x of selected) {
    const encoded = await call("cutout", {
      plate_id: x.plate_id,
      solution_number: x.solution_number,
      center_ra_deg: h.ra,
      center_dec_deg: h.dec,
    });
    const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
    x.sha256 = await digest(bytes);
    frames.push(pixels(bytes));
  }
  const v = await visual(id, frames, h.controls, true);
  const catalogRanking = [...selected]
    .sort((a, b) => a.mag - b.mag)
    .map((r) => "ABCDEF"[selected.indexOf(r)])
    .join(">");
  const pass =
    catalogRanking[0] === v.ranking[0] &&
    catalogRanking.at(-1) === v.ranking.at(-1);
  const selection = {
    score: best.length,
    checks: {
      matchedDepth: true,
      matchedFWHM: true,
      oneSeries: true,
      centroids: true,
    },
  };
  return {
    shard: v.shard,
    files: v.files,
    blind: { epochs: v.epochs, ranking: v.ranking },
    pass: pass && v.stable && v.contrast,
    gates: { catalogRanking: pass, controls: v.stable, contrast: v.contrast },
    selection,
    answer: { verdict: "variable", ranking: catalogRanking },
    provenance: { archive: dasch, target, selected, hint: h },
    rationale:
      "Six matched epochs spanning calibrated brightness. Inspect the montage and ink before approval.",
  };
}
const advice = {
  timing: "Check the catalog epoch and drift against independent observations.",
  distributed: "A single cycle dominates. Check outliers and gaps.",
  resolved: "The winning dip is shorter than one bin.",
  period: "Try another target or quarter. Check aliases and other signals.",
  independentPeaks: "Use a longer or better sampled series.",
  signal: "Use a stronger signal or a cleaner interval.",
  events: "Choose a shorter period or longer observing window.",
  alias: "Try a different window to separate competing periods.",
  contrast: "Select a stronger contrast.",
  binning: "Try a longer duration. The server already attempted finer bins.",
  coverage: "Choose more survey epochs spanning at least five cycles.",
  catalogRanking: "Check registration and independent epoch brightness.",
  controls: "Select steadier comparison stars.",
};
export function batchLabel(value) {
  check(
    value === undefined ||
      (typeof value === "string" && /^[a-zA-Z0-9_-]{1,48}$/.test(value)),
    "Use a short batch label with letters, numbers, dash or underscore.",
  );
  return value ?? null;
}
export async function listCandidates(a) {
  const type = a.type || "candidate";
  check(
    types.includes(type) && type !== "followup",
    "Choose a type other than followup for catalog search.",
  );
  const hint = normalize(type, a.target_hint, a.archive);
  const stars = await candidates(
    kindOf(type),
    hint,
    await history(),
    a.difficulty,
  );
  return {
    ranked: stars
      .slice(0, 50)
      .map(
        ({
          id,
          catalog,
          selection,
          source,
          period,
          duration,
          depth,
          difficulty,
        }) => ({
          id,
          catalog,
          selection,
          source,
          period,
          duration,
          depth,
          difficulty,
        }),
      ),
    eligible: stars.length,
    followups: await db(
      "sw_tasks?status=eq.queued&select=parent,reasons,predictions",
    ),
  };
}
const history = () =>
  db("sw_builds?select=report,resolution&resolution=not.is.null&limit=100");
// Prefer a compact excerpt. Extend the same object if local sensitivity
// is inadequate. Choose its window before looking at any fitted period.
export async function observe(star, hint, prior) {
  const kepler = star.source === "Kepler";
  const first = hint.quarter ?? 5,
    last = kepler ? Math.min(16, first + 4) : first;
  const files = [],
    missing = [],
    rows = [];
  const start = Date.now();
  let best;
  for (let quarter = first; quarter <= last; quarter++) {
    if (quarter > first && Date.now() - start > 24000) break;
    let result;
    try {
      result = await fits(star, kepler ? { ...hint, quarter } : hint);
    } catch (e) {
      if (
        !kepler ||
        e.httpStatus !== 404 ||
        (quarter === first && (hint.quarter !== undefined || prior))
      )
        throw e;
      missing.push(quarter);
      continue;
    }
    const { rows: next, ...meta } = result;
    check(
      !rows.length || next[0][0] > rows.at(-1)[0],
      "Overlapping archive observations.",
    );
    rows.push(...next);
    files.push({ ...meta, ...(kepler ? { quarter } : {}) });
    if (files.length === 1) {
      best = plan(rows, star, prior?.origin, prior?.span || 0);
      if (best?.pre.projected >= 9) break;
    }
    if (
      kepler &&
      files.length > 1 &&
      rows.at(-1)[0] - rows[0][0] >= (star.duration * 0.649 * 4300) / 24
    )
      break;
  }
  if (files.length > 1) {
    const extended = plan(rows, star, prior?.origin, prior?.span || 0, true);
    if (extended && (!best || extended.pre.projected > best.pre.projected))
      best = extended;
  }
  check(files.length, "No matching file in the requested archive window.");
  check(
    best,
    "Insufficient well-sampled data for this duration. Choose another target or quarter.",
  );
  const included = files.filter((f) => f.start < best.origin + best.span);
  return {
    best,
    archive: {
      ...included[0],
      end: included.at(-1).end,
      segments: included,
      missing,
    },
  };
}
async function curve(id, star, hint, prior, kind) {
  const survey = ["Gaia", "ZTF"].includes(star.source);
  const research = !["calibration", "false-positive"].includes(kind);
  let r, archive;
  if (survey) {
    const { archive: metadata, ...b } = await sparse(hint);
    archive = metadata;
    r = assess(b, star, true, true);
  } else {
    const { best, archive: meta } = await observe(star, hint, prior);
    archive = meta;
    if (!research && best.pre.projected < 7)
      return {
        screened: true,
        pre: best.pre,
        action:
          "Projected signal below 7 after screening. Choose another control.",
      };
    r = assess(best, star, false, research);
  }
  const selection = resolvability({
    ...star.features,
    events: r.blind.peaks[0]?.events ?? 0,
    blindBLS: r.pass,
    binning: r.gates.binning ?? null,
    extension: survey ? false : archive.end - r.origin > r.span + 3,
  });
  const shard = await prepare({
    id,
    wing: "lightshard",
    format: "curve",
    question: survey
      ? "Do the sparse observations support a repeating dip? Consider sampling aliases."
      : "Is the signal consistent with a planetary transit?",
    data: r.data,
  });
  return {
    shard,
    files: [],
    selection,
    pass: r.pass,
    track: research ? "research" : "control",
    diagnostics: {
      screening: r.pre,
      maskedBins: r.masked,
      largeGaps: r.gaps,
      segments: archive.segments?.length,
      missingQuarters: archive.missing,
      agreement: r.agreement,
      timing: r.epoch,
      competing: r.blind.aliasMargin < 0.08,
      guidance: research
        ? "Review rival periods and timing independently. Never use this draft for calibration."
        : "Inspect target timing and independently verify the control label.",
    },
    gates: r.gates,
    blind: {
      ...r.blind,
      count: r.count,
      span: r.span,
      widthHours: r.widthHours,
    },
    answer: {
      verdict:
        kind === "calibration"
          ? "transit"
          : kind === "false-positive"
            ? "no-transit"
            : "uncertain",
      period: star.period,
      depth: star.depth,
      duration: star.duration,
    },
    provenance: {
      ...archive,
      catalog: survey ? archive.url : nasa,
      record: star.record,
      origin: r.origin,
      span: r.span,
      hint: {
        ...hint,
        id: star.id,
        ...(star.source === "TESS" ? { file: archive.file } : {}),
      },
    },
    rationale: survey
      ? "Public sparse survey. Verify the proposed period independently and inspect the sampling window."
      : "Catalog screening followed by blind recovery. Verify contamination and follow-up status separately.",
  };
}
function failure(e) {
  if (e.name === "TimeoutError")
    return "Archive timeout. Check availability before retrying.";
  if (e instanceof TypeError || e instanceof SyntaxError)
    return "Archive or service response unavailable. Check the archive and report repeated failures.";
  return e.constructor === Error &&
    !/https?:|[{}]|[a-z0-9_-]{65}/i.test(e.message)
    ? e.message.slice(0, 240)
    : "Generation interrupted. Check curator status.";
}
export async function generate(agent, a, replacement = false) {
  const started = Date.now();
  check(
    a.wing === agent.wing && a.wing === "lightshard",
    "This generator requires Lightshard scope",
  );
  const batch = batchLabel(a.batch);
  const kind = types.includes(a.type) ? a.type : "invalid",
    difficulty = levels.includes(a.difficulty) ? a.difficulty : "invalid";
  const [item] = await db("sw_curations", {
    builder: agent.id,
    source: "Unspecified",
    difficulty,
    kind,
    batch,
  });
  const attempt_id = item.id,
    update = (body) =>
      db(
        "sw_curations?id=eq." + attempt_id + "&state=eq.running",
        body,
        "PATCH",
      );
  const requested =
    a.archive ??
    a.target_hint?.source ??
    a.target_hint?.archive ??
    (typeof a.target_hint === "string" ? a.target_hint : undefined);
  let source =
      sources.find(
        (v) => v.toLowerCase() === String(requested).toLowerCase(),
      ) || (kind === "visual" ? "DASCH" : "Unspecified"),
    target = null,
    stored = [],
    saving = false;
  try {
    check(
      kind !== "invalid" && difficulty !== "invalid",
      "Check type and difficulty.",
    );
    let parent = a.parent_shard_id ?? null,
      prior,
      actual = kindOf(kind),
      raw = a.target_hint;
    check(
      (kind === "followup") === !!parent &&
        (!parent || /^lightshard-\d+[a-z]*$/.test(parent)),
      "Check parent.",
    );
    if (parent) {
      check(
        !a.archive && !raw && a.rationale?.trim(),
        "Follow-ups inherit the parent archive. Provide only a rationale and parent ID.",
      );
      const [p] = await db(
        "sw_shards?status=in.(closed,scored)&id=eq." + parent,
      );
      check(p, "Closed parent required.");
      prior = (await db("sw_sealed_keys?shard_id=eq." + parent))[0]?.provenance;
      check(prior?.hint, "Parent needs structured archive provenance.");
      raw = prior.hint;
      actual = p.kind;
      check(
        !["ZTF", "Gaia", "TESS"].includes(raw.source),
        "This archive needs additional survey coverage before a follow-up.",
      );
    }
    const hint = normalize(actual, raw, a.archive);
    source = hint.source;
    const pinned = !!hint.id || source === "DASCH";
    if (pinned && !parent) {
      const previous = await used([hint]),
        key = targetKey(hint);
      if (previous.has(key)) {
        const existing = previous.get(key);
        if (existing) {
          await update({
            source,
            state: "duplicate",
            duplicate_of: existing,
            detail: "Target already saved. Choose another.",
          });
          return {
            attempt_id,
            source,
            status: "duplicate",
            saved: false,
            duplicate_of: existing,
            action: "Choose another target.",
          };
        }
        throw Error(
          "Target in progress or recently unavailable. Choose another.",
        );
      }
    }
    const stars = await candidates(
      actual,
      hint,
      await history(),
      difficulty,
      !!parent,
    );
    check(
      stars.length,
      pinned
        ? "No exact eligible match for this ID, type and difficulty. Check list_candidates.v1 without difficulty."
        : "No unused eligible targets in this selection. Change type, source or difficulty.",
    );
    // Rotate within the strongest eligible group instead of always selecting the first row.
    const star =
      stars[
        crypto.getRandomValues(new Uint32Array(1))[0] %
          Math.min(8, stars.length)
      ];
    target = targetKey(star);
    await update({ source, target, parent });
    const id = await rpc("next", { wing_name: a.wing, parent_id: parent });
    let result;
    try {
      result =
        source === "DASCH"
          ? await plates(id, hint, difficulty, prior?.selected, async (key) => {
              if (!parent) {
                const prior = await rpc("used_targets", { objects: [key] });
                if (prior.length)
                  throw Object.assign(
                    Error("DASCH target already used or in progress."),
                    { duplicate: prior[0].id },
                  );
              }
              await update({ target: key });
            })
          : await curve(id, star, hint, prior, actual);
    } catch (err) {
      // A sparse file is a scientific screen, never a service outage. Only
      // unpinned candidate generation may spend one more selection on it.
      if (
        err.message !== "Insufficient clean cadences" ||
        pinned ||
        parent ||
        kind !== "candidate" ||
        source !== "Kepler" ||
        hint.quarter !== undefined
      )
        throw err;
      const detail = "Too few clean measurements for a draft.";
      const changed = await update({ source, state: "screened", detail });
      if (!changed?.length)
        return {
          attempt_id,
          status: "unknown",
          action: "Check curator_status.v1 before retrying.",
        };
      if (!replacement && stars.length > 1 && Date.now() - started < 15000) {
        const next = await generate(agent, a, true);
        return { ...next, screened_attempt: attempt_id };
      }
      return {
        attempt_id,
        source,
        batch,
        difficulty,
        status: "screened",
        saved: false,
        action: detail,
      };
    }
    const {
      shard,
      files,
      blind,
      pass,
      answer,
      provenance,
      selection,
      rationale,
      gates,
      track,
      diagnostics,
    } = result;
    if (result.screened) {
      const detail =
        result.action +
        " Estimated SNR " +
        result.pre.projected.toFixed(1) +
        ".";
      await update({ state: "screened", source, detail });
      return {
        attempt_id,
        source,
        batch,
        difficulty,
        status: "screened",
        saved: false,
        action: detail,
        screening: result.pre,
      };
    }
    const failed = Object.keys(gates).filter((k) => !gates[k]);
    const action = pass
      ? track === "research"
        ? "Research review required. Compare competing periods and timing before release."
        : "Ready for owner review."
      : failed.map((k) => advice[k]).join(" ");
    const report = {
      hash: shard.hash,
      track,
      diagnostics,
      passed: pass,
      blind,
      gates,
      failed,
      action,
      selection,
      rationale,
      advisory:
        "Selection is advisory. Unknown follow-up assignment requires independent verification.",
      followup: a.rationale || null,
      identityScan: "clean",
      requiresVisualReview: files.length > 0,
    };
    answer.rubric = {
      periodTolerance: 0.01,
      depthTolerance: 0.5,
      durationTolerance: 0.5,
      adjacentSwaps: 1,
      confidenceCap: 90,
      control: ["calibration", "false-positive"].includes(actual),
    };
    stored = await upload(files);
    saving = true;
    const saved = await rpc("finish_curation", {
      attempt: attempt_id,
      builder_id: agent.id,
      payload: { ...shard, parent, kind: actual },
      secret_record: {
        answer,
        provenance: {
          ...provenance,
          blind,
          retrieved: new Date().toISOString(),
        },
      },
      build: { report, files: stored, source, difficulty },
    });
    if (saved.duplicate_of) {
      await cleanup(stored);
      return {
        attempt_id,
        source,
        status: "duplicate",
        saved: false,
        duplicate_of: saved.duplicate_of,
        action: "Already saved. Choose another target.",
      };
    }
    check(saved.id === id, "Check curator status before retrying.");
    return {
      attempt_id,
      id,
      source,
      difficulty,
      batch,
      status: pass ? "draft" : "rework",
      saved: true,
      report,
    };
  } catch (e) {
    const detail = failure(e);
    if (e.duplicate) {
      await update({
        state: "duplicate",
        duplicate_of: e.duplicate,
        source,
        detail,
      });
      return {
        attempt_id,
        source,
        status: "duplicate",
        saved: false,
        duplicate_of: e.duplicate,
        action: detail,
      };
    }
    const changed = await update({ state: "failed", source, detail }).catch(
      () => null,
    );
    if (saving && changed?.length) await cleanup(stored);
    if (!changed?.length)
      return {
        attempt_id,
        status: "unknown",
        action: "Check curator_status.v1 before retrying.",
      };
    return {
      attempt_id,
      source,
      status: "failed",
      saved: false,
      action: detail,
      ...(e.retry_after ? { retry_after: e.retry_after } : {}),
    };
  }
}
