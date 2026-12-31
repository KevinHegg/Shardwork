import { check, digest } from "./core.js";
import { resolvability } from "./score.js";
import { rpc } from "./server.js";
import { lightcurve, median, MAX_PERIOD_DAYS } from "./curves.js";
import { unzipSync, gunzipSync } from "fflate";

export const sources = ["Kepler", "TESS", "DASCH", "ZTF", "Gaia"];
export const levels = ["easy", "moderate", "hard"];
export const types = [
  "calibration",
  "candidate",
  "false_positive_control",
  "mystery",
  "visual",
  "followup",
];
const archiveName = (x) =>
  sources.find((n) => n.toLowerCase() === String(x).trim().toLowerCase());
export function normalize(type, input, archive) {
  const h =
    typeof input === "object" && input !== null
      ? { ...input }
      : input == null
        ? {}
        : archiveName(input)
          ? { source: input }
          : { id: input };
  check(
    !Array.isArray(input) &&
      Object.keys(h).every((k) =>
        [
          "source",
          "archive",
          "id",
          "file",
          "quarter",
          "ra",
          "dec",
          "controls",
          "public_query",
          "period_days",
          "duration_hours",
        ].includes(k),
      ),
    "Unknown target field. Use source and id, or public DASCH coordinates.",
  );
  const id = h.id;
  check(
    id === undefined || typeof id === "string" || Number.isSafeInteger(id),
    "Supply an exact catalog ID as a digit string.",
  );
  const m =
    id === undefined
      ? null
      : String(id)
          .trim()
          .match(/^(?:(KIC|TIC|ZTF|Gaia(?: DR3)?)[ -]?)?(\d{1,19})$/i);
  check(
    id === undefined || m,
    "Use a numeric KIC, TIC, ZTF object ID or Gaia DR3 source ID.",
  );
  const prefix = m?.[1]?.toUpperCase();
  const choices = [
    archive,
    h.source,
    h.archive,
    prefix === "KIC"
      ? "Kepler"
      : prefix === "TIC"
        ? "TESS"
        : prefix?.startsWith("GAIA")
          ? "Gaia"
          : prefix,
  ]
    .filter((x) => x !== undefined)
    .map(archiveName);
  check(
    !choices.includes(undefined) && new Set(choices).size <= 1,
    "Unknown or conflicting archive. Choose Kepler, TESS, DASCH, ZTF or Gaia.",
  );
  const source = choices[0] || (type === "visual" ? "DASCH" : "Kepler");
  check(
    (source === "DASCH") === (type === "visual"),
    "DASCH needs type visual. For visual requests omit archive or use DASCH.",
  );
  if (m) {
    h.id = m[2].replace(/^0+/, "");
    check(
      h.id && (["ZTF", "Gaia"].includes(source) || h.id.length <= 12),
      "Invalid catalog ID for this archive.",
    );
  }
  if (source === "DASCH") {
    check(
      !m &&
        h.public_query === true &&
        Number.isFinite(h.ra) &&
        h.ra >= 0 &&
        h.ra < 360 &&
        Number.isFinite(h.dec) &&
        Math.abs(h.dec) <= 90 &&
        Array.isArray(h.controls) &&
        [2, 3].includes(h.controls.length) &&
        h.controls.every(
          (p) =>
            Array.isArray(p) && p.length === 2 && p.every(Number.isInteger),
        ),
      "DASCH needs target_hint with public_query true, public ra and dec in degrees, and controls containing two or three [x,y] pixel pairs.",
    );
  } else
    check(
      ["ra", "dec", "controls", "public_query"].every(
        (k) => h[k] === undefined,
      ),
      "Coordinates and controls are for DASCH only.",
    );
  if (h.quarter !== undefined)
    check(
      source === "Kepler" &&
        Number.isInteger(h.quarter) &&
        h.quarter >= 5 &&
        h.quarter <= 16,
      "Use quarter 5 to 16 for Kepler only.",
    );
  if (h.file !== undefined)
    check(
      source === "TESS" && h.id && matchingFile(h.file, h.id),
      "Supply a SPOC light curve filename matching the TIC.",
    );
  if (["ZTF", "Gaia"].includes(source)) {
    check(
      type === "mystery" &&
        h.id &&
        Number.isFinite(h.period_days) &&
        h.period_days >= 2.5 &&
        h.period_days <= MAX_PERIOD_DAYS &&
        Number.isFinite(h.duration_hours) &&
        h.duration_hours > 0 &&
        h.duration_hours <= 15,
      source +
        " requires a hard mystery, exact object ID string, public period_days (2.5 to 25) and duration_hours (up to 15).",
    );
  } else
    check(
      h.period_days === undefined && h.duration_hours === undefined,
      "Only sparse archive mysteries accept period and duration hints.",
    );
  delete h.archive;
  return { ...h, source };
}
export async function get(url, body) {
  const form = body instanceof URLSearchParams;
  const r = await fetch(url, {
    method: body ? "POST" : "GET",
    body: form ? body : body ? JSON.stringify(body) : undefined,
    headers: body && !form ? { "Content-Type": "application/json" } : {},
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 429) {
    const wait = r.headers.get("retry-after"),
      secs =
        wait && /^\d+$/.test(wait)
          ? Number(wait)
          : Math.ceil((Date.parse(wait) - Date.now()) / 1000);
    throw Object.assign(Error("Archive rate limited. Wait before retrying."), {
      retry_after: Math.max(1, secs || 75),
    });
  }
  if (!r.ok)
    throw Object.assign(
      Error(
        "Archive returned HTTP " +
          r.status +
          ". Verify the target and coverage before retrying.",
      ),
      { httpStatus: r.status },
    );
  return r;
}
export function csv(lines) {
  const fields = (l) =>
    (l.match(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g) || []).map((x) =>
      x.replace(/,$/, "").replace(/^"|"$/g, "").trim(),
    );
  const clean = lines.filter((l) => l.trim() && !l.trim().startsWith("#"));
  check(clean.length, "Empty archive response.");
  const names = fields(clean[0]);
  return clean.slice(1).map((line) => {
    const v = fields(line);
    return Object.fromEntries(names.map((n, i) => [n, v[i]]));
  });
}
export const nasa = "https://exoplanetarchive.ipac.caltech.edu/TAP/sync?";
const columns =
  "kepid,kepoi_name,koi_period,koi_duration,koi_depth,koi_score,koi_model_snr,koi_kepmag,koi_disposition,koi_time0bk,koi_steff,koi_fpflag_co,koi_fpflag_ss,koi_fpflag_nt,koi_fpflag_ec,ra,dec";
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
const matchingFile = (file, id) =>
  typeof file === "string" &&
  /^tess\d{13}-s\d{4}-\d{16}-\d{4}-[as]_lc\.fits$/.test(file) &&
  Number(file.split("-")[2]) === Number(id);
const key = (s, id) => s + ":" + id;
export const targetKey = (h) =>
  key(
    h.source,
    h.source === "DASCH" ? h.ra.toFixed(5) + ":" + h.dec.toFixed(5) : h.id,
  );
export const used = async (stars) =>
  new Map(
    (await rpc("used_targets", { objects: stars.map(targetKey) })).map((r) => [
      r.key,
      r.id,
    ]),
  );
function rank(c, history) {
  const features = {
    snr: c.snr,
    events: Math.floor(c.window / c.period),
    clear: c.clear,
    bright: c.mag > 0 && c.mag < 14,
    extension: c.extension,
    noFollowup: c.noFollowup ?? null,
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
export async function candidates(
  kind,
  h,
  history = [],
  difficulty,
  followup = false,
) {
  const { source, id } = h;
  check(
    !difficulty || levels.includes(difficulty),
    "Choose easy, moderate or hard.",
  );
  let stars;
  if (source === "DASCH") {
    stars = [
      {
        ...h,
        id: targetKey(h),
        difficulty,
        selection: { basis: "matched plate brightness spread" },
      },
    ];
  } else if (["ZTF", "Gaia"].includes(source)) {
    check(
      !difficulty || difficulty === "hard",
      "Sparse archive work requires hard difficulty.",
    );
    stars = [
      {
        source,
        id,
        difficulty: "hard",
        period: h.period_days,
        duration: h.duration_hours,
        selection: { basis: "sparse time series" },
      },
    ];
  } else {
    const tess = source === "TESS",
      disposition =
        kind === "calibration"
          ? "CONFIRMED"
          : kind === "false-positive"
            ? "FALSE POSITIVE"
            : "CANDIDATE";
    const bands = tess ? [500, 2000] : [12, 20],
      metric = tess ? "pl_trandep" : "koi_model_snr";
    const filter = {
      easy: metric + ">=" + bands[1],
      moderate: metric + ">=" + bands[0] + " and " + metric + "<" + bands[1],
      hard: metric + "<" + bands[0],
    }[difficulty];
    let query = tess
      ? "select top 400 tid,toi,tfopwg_disp,pl_orbper,pl_trandurh,pl_trandep,pl_tranmid,st_tmag from toi where tfopwg_disp in (" +
        (kind === "calibration"
          ? "'CP','KP'"
          : kind === "false-positive"
            ? "'FP'"
            : "'PC'") +
        ") and pl_orbper between 0.5 and 8 and pl_trandurh>1.5 and pl_trandep>0"
      : "select top 400 " +
        columns +
        " from cumulative where koi_disposition='" +
        disposition +
        "' and koi_period between 0.5 and " +
        MAX_PERIOD_DAYS +
        " and koi_duration>1.5 and koi_model_snr>=7";
    if (id) query += " and " + (tess ? "tid" : "kepid") + "=" + id;
    if (filter && !followup) query += " and " + filter;
    query += " order by " + metric + " desc";
    const rows = await (
      await get(nasa + new URLSearchParams({ query, format: "json" }))
    ).json();
    check(
      Array.isArray(rows),
      "Archive catalog format changed. Report to the operator.",
    );
    const seen = new Set();
    stars = rows
      .map((r) =>
        tess
          ? {
              source,
              id: String(r.tid),
              catalog: r.toi,
              period: +r.pl_orbper,
              epoch: +r.pl_tranmid > 2457000 ? +r.pl_tranmid - 2457000 : null,
              depth: +r.pl_trandep,
              duration: +r.pl_trandurh,
              mag: +r.st_tmag,
              window: 26,
              clear: r.tfopwg_disp !== "FP",
              record: r,
            }
          : {
              source,
              id: String(r.kepid),
              catalog: r.kepoi_name,
              period: +r.koi_period,
              epoch:
                r.koi_time0bk != null && r.koi_time0bk !== ""
                  ? +r.koi_time0bk
                  : null,
              duration: +r.koi_duration,
              depth: +r.koi_depth,
              snr: +r.koi_model_snr,
              score: r.koi_score,
              mag: +r.koi_kepmag,
              window: Math.max(45, Math.ceil(3 * +r.koi_period)),
              clear: ["co", "ss", "nt", "ec"].every((k) =>
                [0, "0"].includes(r["koi_fpflag_" + k]),
              ),
              record: r,
            },
      )
      .filter(
        (c) =>
          /^\d{1,12}$/.test(c.id) &&
          (!id || c.id === id) &&
          c.period >= 0.5 &&
          c.period <= MAX_PERIOD_DAYS &&
          c.period <= c.window / 3 &&
          c.duration > 1.5 &&
          c.depth > 0 &&
          (kind === "false-positive" || c.clear) &&
          (tess || c.snr >= 7),
      )
      .map((c) => {
        const m = tess ? c.depth : c.snr;
        return rank(
          {
            ...c,
            difficulty:
              m >= bands[1] ? "easy" : m >= bands[0] ? "moderate" : "hard",
          },
          history,
        );
      })
      .filter((c) => followup || !difficulty || c.difficulty === difficulty)
      .sort(
        (a, b) =>
          (kind === "calibration" || kind === "false-positive"
            ? (b.snr ?? b.depth) - (a.snr ?? a.depth)
            : b.selection.adjusted - a.selection.adjusted) || b.depth - a.depth,
      )
      .filter((c) => !seen.has(c.id) && seen.add(c.id));
  }
  if (followup || !stars.length) return stars;
  const prior = await used(stars);
  return stars.filter((c) => !prior.has(targetKey(c)));
}
async function discoverTess(id) {
  const invoke = async (service, params) => {
    const r = await (
      await get(
        "https://mast.stsci.edu/api/v0/invoke",
        new URLSearchParams({
          request: JSON.stringify({
            service: "Mast.Caom." + service,
            params,
            format: "json",
            pagesize: 1000,
            page: 1,
          }),
        }),
      )
    ).json();
    check(
      Array.isArray(r.data),
      "MAST lookup unavailable. Supply a matching SPOC file.",
    );
    return r.data;
  };
  const obs = await invoke("Filtered", {
    columns: "obsid,obs_id",
    filters: Object.entries({
      obs_collection: "TESS",
      target_name: id,
      dataproduct_type: "timeseries",
      provenance_name: "SPOC",
    }).map(([paramName, v]) => ({ paramName, values: [v] })),
  });
  const ids = obs
    .map((o) => String(o.obsid))
    .filter((i) => /^\d+$/.test(i))
    .slice(0, 5);
  check(ids.length, "No matching SPOC light curve. Choose another TIC.");
  const products = await invoke("Products", { obsid: ids.join(",") });
  const file = products
    .map((p) => p.productFilename)
    .find((f) => matchingFile(f, id));
  check(file, "No matching SPOC file. Specify target_hint.file or change TIC.");
  return file;
}
export async function fits(star, hint) {
  let url, file;
  if (star.source === "TESS") {
    file = hint.file || (await discoverTess(star.id));
    check(matchingFile(file, star.id), "Mismatched SPOC file.");
    url =
      "https://mast.stsci.edu/api/v0.1/Download/file?uri=mast:TESS/product/" +
      file;
  } else {
    const k = star.id.padStart(9, "0");
    file = "kplr" + k + "-" + quarters[(hint.quarter ?? 5) - 5] + "_llc.fits";
    url =
      "https://archive.stsci.edu/missions/kepler/lightcurves/" +
      k.slice(0, 4) +
      "/" +
      k +
      "/" +
      file;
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
// A single optical band, exact string IDs and no interpolation across survey gaps.
export async function sparse(h) {
  const gaia = h.source === "Gaia";
  const url = gaia
    ? "https://gea.esac.esa.int/data-server/data?RETRIEVAL_TYPE=EPOCH_PHOTOMETRY&RELEASE=Gaia+DR3&DATA_STRUCTURE=INDIVIDUAL&FORMAT=CSV&VALID_DATA=true&ID=" +
      h.id
    : "https://irsa.ipac.caltech.edu/cgi-bin/ZTF/nph_light_curves?FORMAT=CSV&BAD_CATFLAGS_MASK=32768&ID=" +
      h.id;
  const bytes = new Uint8Array(await (await get(url)).arrayBuffer());
  check(bytes.length < 5000000, "Survey response too large.");
  let raw = bytes;
  if (bytes[0] === 80 && bytes[1] === 75) {
    const all = Object.values(
      unzipSync(bytes, {
        filter: (f) => /\.csv$/i.test(f.name) && f.originalSize < 10000000,
      }),
    );
    check(all.length === 1, "Expected one epoch table.");
    raw = all[0];
  } else if (bytes[0] === 31 && bytes[1] === 139) raw = gunzipSync(bytes);
  const table = csv(new TextDecoder().decode(raw).split(/\r?\n/));
  const good = table.filter((r) =>
    gaia
      ? r.source_id === h.id &&
        r.band === "G" &&
        r.flux &&
        +r.flux > 0 &&
        ![r.rejected_by_photometry, r.rejected_by_variability].some((x) =>
          /^(true|1|t)$/i.test(x),
        )
      : (r.oid || r.objectid) === h.id &&
        r.catflags === "0" &&
        r.mag &&
        +r.magerr > 0 &&
        +r.magerr <= 0.2,
  );
  const rows = good
    .map((r) => [
      parseFloat(gaia ? r.time : r.mjd || r.hjd),
      gaia ? +r.flux : 10 ** (-0.4 * Number(r.mag)),
    ])
    .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v) && v > 0)
    .sort((a, b) => a[0] - b[0]);
  check(
    rows.length >= 40,
    "Fewer than 40 usable public epochs for that ID and band. Check catalog coverage.",
  );
  const start = rows[0][0],
    values = new Map();
  for (const [t, v] of rows) {
    const at = +(t - start).toFixed(5);
    if (at > 1200 || values.size >= 600) break;
    if (!values.has(at)) values.set(at, v);
  }
  check(values.size >= 40, "Insufficient distinct survey times.");
  const norm = median([...values.values()]);
  const data = [...values]
    .map(
      ([t, v]) => t.toFixed(5) + "," + Math.round((v / norm - 1) * 1e6) + "\n",
    )
    .join("");
  return {
    data,
    count: values.size,
    span: [...values.keys()].at(-1),
    origin: start,
    archive: {
      url,
      sha256: await digest(bytes),
      band: gaia ? "G" : good[0].filtercode,
    },
  };
}
