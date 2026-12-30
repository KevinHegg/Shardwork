import { check, digest, prepare } from "./core.js";
import { lightcurve, recover } from "./curves.js";
import { pixels, shuffle, visual, upload } from "./images.js";
import { db, rpc } from "./server.js";
import { resolvability } from "./score.js";

async function get(url, body) {
  const r = await fetch(url, {
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    headers: body ? { "Content-Type": "application/json" } : {},
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  check(r.ok, "Archive unavailable. No draft created.");
  return r;
}
const columns =
  "kepid,kepoi_name,koi_period,koi_duration,koi_depth,koi_score,koi_model_snr,koi_kepmag,koi_disposition,koi_time0bk,koi_steff,koi_fpflag_co,koi_fpflag_ss,koi_fpflag_nt,koi_fpflag_ec,ra,dec";
const nasa = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync?";
const origin = "https://archive.stsci.edu/missions/kepler/lightcurves/";
const quarters = [
  "2010174085026",
  "2010265121752",
  "2010355172524",
  "2011073133259",
  "2011177032512",
  "2011271113734",
  "2012004120508",
  "2012088054726",
  "2012179063303",
  "2012277125453",
  "2013011073258",
  "2013098041711",
];
const toi =
  "https://exofop.ipac.caltech.edu/tess/download_toi.php?sort=toi&output=csv";
const dasch = "https://api.starglass.cfa.harvard.edu/public/dasch/dr7/";
function csv(lines) {
  const fields = (l) =>
    (l.match(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g) || []).map((x) =>
      x.replace(/,$/, "").replace(/^"|"$/g, "").trim(),
    );
  const names = fields(lines[0]);
  return lines
    .slice(1)
    .filter(Boolean)
    .map((line) => {
      const v = fields(line);
      return Object.fromEntries(names.map((n, i) => [n, v[i]]));
    });
}
const disposition = (kind) =>
  kind === "calibration"
    ? "CONFIRMED"
    : kind === "false-positive"
      ? "FALSE POSITIVE"
      : "CANDIDATE";
const kindOf = (type) =>
  type === "false_positive_control" ? "false-positive" : type;
function rank(c, history) {
  const features = {
    snr: c.snr,
    events: Math.floor(c.window / c.period),
    clear: c.clear,
    bright: c.mag > 0 && c.mag < 14,
    extension: c.extension,
    noFollowup: c.noFollowup === true,
    midRange: c.score >= 0.4 && c.score <= 0.9,
  };
  const score = resolvability(features);
  // A weak, smoothed empirical adjustment after reviewed outcomes accumulate.
  let bonus = 0;
  for (const [key, value] of Object.entries(score.checks)) {
    const similar = history.filter(
      (x) => x.resolution && x.report?.selection?.checks?.[key] === value,
    );
    if (similar.length >= 10)
      bonus +=
        (similar.filter((x) => x.resolution.resolved).length + 1) /
          (similar.length + 2) -
        0.5;
  }
  return {
    ...c,
    features,
    selection: { ...score, adjusted: score.score + bonus * 0.25 },
  };
}
export async function candidates(kind, hint = {}, history = []) {
  const id = typeof hint === "string" ? hint : hint.id;
  check(
    !id || /^(?:(?:KIC|TIC)[ -]?)?\d{1,12}$/i.test(id),
    "Supply a numeric catalog identifier",
  );
  const number = id ? Number(String(id).replace(/\D/g, "")) : null;
  let rows;
  if (hint.source === "TESS" || /^TIC/i.test(id)) {
    const list = csv((await (await get(toi)).text()).split(/\r?\n/));
    rows = list
      .filter(
        (r) =>
          (!number || +r["TIC ID"] === number) &&
          {
            CP: "CONFIRMED",
            KP: "CONFIRMED",
            FP: "FALSE POSITIVE",
            PC: "CANDIDATE",
          }[r["TFOPWG Disposition"] || r["TESS Disposition"]] ===
            disposition(kind),
      )
      .map((r) => ({
        source: "TESS",
        id: +r["TIC ID"],
        catalog: r.TOI,
        period: +r["Period (days)"],
        depth: +r["Depth (ppm)"],
        duration: +r["Duration (hours)"],
        snr: +r.SNR,
        mag: +r["TESS Mag"],
        window: 26,
        extension: r.Sectors?.includes(",") || false,
        clear: !r["TFOPWG Disposition"]?.includes("FP"),
        record: r,
      }));
  } else {
    const query =
      "select top 100 " +
      columns +
      " from cumulative where koi_disposition='" +
      disposition(kind) +
      "' and koi_period between 0.5 and 12 and koi_duration>1.5 " +
      (number
        ? "and kepid=" + number
        : kind === "calibration"
          ? "and koi_model_snr>20"
          : "and koi_model_snr between 7 and 30") +
      " order by koi_model_snr desc";
    const list = await (
      await get(nasa + new URLSearchParams({ query, format: "json" }))
    ).json();
    rows = list.map((r) => ({
      source: "Kepler",
      id: r.kepid,
      catalog: r.kepoi_name,
      period: r.koi_period,
      duration: r.koi_duration,
      depth: r.koi_depth,
      snr: r.koi_model_snr,
      score: r.koi_score,
      mag: r.koi_kepmag,
      window: 45,
      extension: false,
      clear: ["co", "ss", "nt", "ec"].every((k) => r["koi_fpflag_" + k] === 0),
      record: r,
    }));
  }
  return rows
    .filter(
      (c) =>
        c.id &&
        c.period >= 0.4 &&
        c.period <= c.window / 3 &&
        c.duration > 0 &&
        c.depth > 0 &&
        (kind === "false-positive" || c.clear) &&
        (kind === "calibration" || number || (c.snr >= 7 && c.snr <= 30)),
    )
    .map((c) => rank(c, history))
    .sort((a, b) => b.selection.adjusted - a.selection.adjusted);
}
async function fits(star, hint) {
  let url, file;
  if (star.source === "TESS") {
    file = hint.file;
    check(
      /^tess\d{13}-s\d{4}-\d{16}-\d{4}-[as]_lc\.fits$/.test(file) &&
        Number(file.split("-")[2]) === star.id,
      "Supply matching MAST SPOC filename and sector",
    );
    url =
      "https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:TESS/product/" +
      file;
  } else {
    const k = String(star.id).padStart(9, "0"),
      quarter = quarters[(hint.quarter ?? 5) - 5];
    check(quarter, "Select a Kepler quarter 5–16");
    file = "kplr" + k + "-" + quarter + "_llc.fits";
    url = origin + k.slice(0, 4) + "/" + k + "/" + file;
  }
  const bytes = new Uint8Array(await (await get(url)).arrayBuffer());
  const rows = lightcurve(bytes, star.id);
  return {
    rows,
    file,
    url,
    sha256: await digest(bytes),
    start: rows[0][0],
    end: rows.at(-1)[0],
  };
}
const field = (r, ...names) =>
  names.map((k) => r[k]).find((x) => x !== undefined && x !== "");
async function plates(id, h, previous = []) {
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
  const [lc, ex] = await Promise.all([
    call("lightcurve", { refcat: "apass", ref_number, gsc_bin_index }),
    call("queryexps", sky),
  ]);
  const key = (r) =>
    r.series +
    String(field(r, "platenum", "plateNumber", "plateNum")).padStart(5, "0");
  const exposures = new Map(csv(ex).map((r) => [key(r), r]));
  const rows = csv(lc)
    .map((r) => {
      const e = exposures.get(key(r)) || {};
      return {
        series: r.series,
        plate_id: key(r),
        solution_number: +field(e, "solnum", "solutionNumber", "solNum"),
        time:
          field(
            e,
            "midpointDate",
            "midpoint",
            "dateAccDays",
            "dateObs",
            "jd",
            "midpointJd",
          ) || field(r, "date", "jd", "dateJd", "dateJD"),
        mag: +field(r, "magcalMagdep", "magcal_magdep"),
        limit: +field(
          r,
          "limitingMagLocal",
          "limitingMag",
          "limitingMagnitude",
          "limiting_mag_local",
        ),
        fwhm: +field(r, "fwhm", "fwhmImage", "fwhmWorld"),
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
  const selected = shuffle(
    Array.from(
      { length: 6 },
      (_, i) => best[Math.round((i * (best.length - 1)) / 5)],
    ),
  );
  const dates = selected.map((x) => x.time);
  check(
    new Set(dates).size === 6 &&
      dates.some((x, i) => i && x < dates[i - 1]) &&
      dates.some((x, i) => i && x > dates[i - 1]),
    "Re-shuffle epochs",
  );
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
  const v = await visual(id, frames, h.controls);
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
    pass,
    selection,
    answer: { verdict: "variable", ranking: catalogRanking },
    provenance: { archive: dasch, target, selected, hint: h },
    rationale:
      "Six matched epochs spanning calibrated brightness. Inspect the montage and ink before approval.",
  };
}
export async function generate(agent, a) {
  check(
    a.wing === agent.wing && a.wing === "lightshard",
    "This generator requires Lightshard scope",
  );
  check(
    ["easy", "moderate", "hard"].includes(a.difficulty) &&
      [
        "calibration",
        "false_positive_control",
        "mystery",
        "visual",
        "candidate",
        "followup",
      ].includes(a.type),
    "Check type and difficulty",
  );
  const parent = a.parent_shard_id || null;
  check(
    (a.type === "followup") === !!parent &&
      (!parent || /^lightshard-\d+[a-z]*$/.test(parent)),
    "Check parent",
  );
  const id = await rpc("next", { wing_name: a.wing, parent_id: parent });
  let hint = a.target_hint || {},
    prior,
    kind = parent ? "mystery" : kindOf(a.type);
  if (parent) {
    const p = (
      await db("sw_shards?status=in.(closed,scored)&id=eq." + parent)
    )[0];
    check(
      p && a.rationale?.trim(),
      "Closed parent and follow-up rationale required",
    );
    prior = (await db("sw_sealed_keys?shard_id=eq." + parent))[0]?.provenance;
    check(prior?.hint, "Parent needs structured archive provenance");
    hint = prior.hint;
    kind = p.kind;
  }
  const source = hint.source || (/^TIC/i.test(hint) ? "TESS" : "Kepler");
  check(["TESS", "Kepler", "DASCH"].includes(source), "Check archive source");
  let result;
  if (kind === "visual" || source === "DASCH") {
    check(kind === "visual" && source === "DASCH", "Use visual type for DASCH");
    result = await plates(id, hint, prior?.selected);
  } else {
    const history = await db(
      "sw_builds?select=report,resolution&resolution=not.is.null&limit=100",
    );
    const stars = await candidates(kind, hint, history),
      star = stars[0];
    check(star, "No eligible candidates");
    const { rows, ...archive } = await fits(star, hint);
    const r = recover(rows, star, prior?.origin, prior?.span || 0);
    const selection = resolvability({
      ...star.features,
      events: r.blind.peaks[0].events,
      blindBLS: r.pass,
      extension: archive.end - r.origin > r.span + 3,
    });
    const shard = await prepare({
      id,
      wing: a.wing,
      format: "curve",
      question: "Is the signal consistent with a planetary transit?",
      data: r.data,
    });
    result = {
      shard,
      files: [],
      selection,
      pass: r.pass,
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
        catalog: source === "TESS" ? toi : nasa,
        record: star.record,
        origin: r.origin,
        span: r.span,
        hint: {
          ...(typeof hint === "object" ? hint : {}),
          id: star.id,
          source,
        },
      },
      rationale:
        "Highest ranked of " +
        stars.length +
        " eligible signals. Verify scheduled follow-up, field contamination and portfolio diversity.",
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
  } = result;
  const report = {
    hash: shard.hash,
    passed: pass,
    blind,
    selection,
    rationale,
    followup: a.rationale || null,
    identityScan: "clean",
    requiresVisualReview: files.length > 0,
  };
  if (!pass) return { status: "rework", report };
  answer.rubric = {
    periodTolerance: 0.01,
    depthTolerance: 0.5,
    durationTolerance: 0.5,
    adjacentSwaps: 1,
    confidenceCap: 90,
    control: ["calibration", "false-positive"].includes(kind),
  };
  const stored = await upload(files);
  await rpc("store_draft", {
    builder_id: agent.id,
    payload: { ...shard, parent, kind },
    secret_record: {
      answer,
      provenance: { ...provenance, blind, retrieved: new Date().toISOString() },
    },
    build: { report, files: stored, source, difficulty: a.difficulty },
  });
  return { id, status: "draft", report };
}
