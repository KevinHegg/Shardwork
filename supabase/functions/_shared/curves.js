import { check } from "./core.js";
export const median = (x) => {
  const a = [...x].sort((a, b) => a - b);
  return (a[a.length >> 1] + a[(a.length - 1) >> 1]) / 2;
};
export function header(bytes, start = 0) {
  const h = {},
    d = new TextDecoder();
  for (let i = start; i < Math.min(start + 288000, bytes.length); i += 80) {
    const s = d.decode(bytes.subarray(i, i + 80)),
      k = s.slice(0, 8).trim();
    if (k === "END") return { h, offset: Math.ceil((i + 80) / 2880) * 2880 };
    if (s[8] === "=")
      h[k] = s.slice(10).split("/")[0].trim().replaceAll("'", "").trim();
  }
  throw Error("Incomplete FITS header");
}
export function lightcurve(bytes, target) {
  const p = header(bytes),
    { h, offset } = header(bytes, p.offset);
  check(
    h.XTENSION === "BINTABLE" &&
      Number(p.h.KEPLERID || p.h.TICID || h.KEPLERID || h.TICID) ===
        Number(target),
    "Wrong archive target",
  );
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    cols = {};
  let stride = 0;
  for (let i = 1; i <= +h.TFIELDS; i++) {
    const m = h["TFORM" + i].match(/^(\d*)([DEJIKALB])$/);
    check(m, "Unsupported FITS field");
    const [_, n, type] = m;
    cols[h["TTYPE" + i]] = { type, at: stride };
    stride +=
      (+n || 1) * { D: 8, E: 4, J: 4, I: 2, K: 8, A: 1, L: 1, B: 1 }[type];
  }
  const q = cols.SAP_QUALITY || cols.QUALITY;
  check(
    stride === +h.NAXIS1 &&
      offset + stride * h.NAXIS2 <= bytes.length &&
      cols.TIME?.type === "D" &&
      cols.PDCSAP_FLUX?.type === "E" &&
      q?.type === "J",
    "Unsupported light curve",
  );
  const rows = [];
  for (let j = 0; j < +h.NAXIS2; j++) {
    const b = offset + j * stride,
      t = v.getFloat64(b + cols.TIME.at),
      f = v.getFloat32(b + cols.PDCSAP_FLUX.at);
    if (!v.getInt32(b + q.at) && isFinite(t) && isFinite(f) && f > 0)
      rows.push([t, f]);
  }
  check(rows.length >= 450, "Insufficient clean cadences");
  return rows;
}
// Centered time window skips flagged cadences and never interpolates gaps.
export function bin(
  rows,
  span,
  duration,
  origin = rows[0][0],
  fine = false,
  budget = 700,
) {
  const width = Math.max(
    span / budget,
    Math.min(span / (fine ? budget : 560), duration / 48),
  );
  // Keep local medians stable, then trim both sides of long gaps.
  const edges = [];
  for (let j = 1; j < rows.length; j++)
    if (rows[j][0] - rows[j - 1][0] > 0.5)
      edges.push([rows[j - 1][0] - 0.5, rows[j][0] + 0.5]);
  let masked = 0;
  const bins = new Map(),
    half = Math.max(0.75, duration / 8);
  // Maintain a sliding sorted window. Re-sorting thousands of short TESS
  // cadences for every sample can exhaust the edge function CPU budget.
  const window = [];
  const index = (v) => {
    let a = 0,
      b = window.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (window[m] < v) a = m + 1;
      else b = m;
    }
    return a;
  };
  let lo = 0,
    hi = 0;
  for (const [t, f] of rows) {
    if (t < origin || t >= origin + span) continue;
    while (hi < rows.length && rows[hi][0] <= t + half) {
      const flux = rows[hi++][1];
      window.splice(index(flux), 0, flux);
    }
    while (lo < hi && rows[lo][0] < t - half)
      window.splice(index(rows[lo++][1]), 1);
    const trend =
      (window[window.length >> 1] + window[(window.length - 1) >> 1]) / 2;
    const k = Math.floor((t - origin) / width);
    if (!bins.has(k)) bins.set(k, []);
    bins.get(k).push([t - origin, f / trend]);
  }
  const clean = [...bins.values()]
    .map((b) => [median(b.map((x) => x[0])), median(b.map((x) => x[1]))])
    .filter(([x]) => {
      const inGap = edges.some(([a, b]) => x + origin >= a && x + origin <= b);
      if (inGap) masked++;
      return !inGap;
    });
  check(clean.length > 0, "No clean observations after masking gaps.");
  const norm = median(clean.map((r) => r[1]));
  return {
    data: clean
      .map(
        ([t, f]) =>
          t.toFixed(4) + "," + Math.round((f / norm - 1) * 1e6) + "\n",
      )
      .join(""),
    widthHours: width * 24,
    masked,
    gaps: edges.length,
    count: clean.length,
    span,
  };
}
// Phase-binned, two-level least-squares box fit. No ephemeris enters the search.
export const MAX_PERIOD_DAYS = 25;
export function blindBLS(
  data,
  sparse = false,
  widthHours = 0,
  includePairs = false,
  discovery = false,
) {
  const rows = data
      .trim()
      .split("\n")
      .map((r) => r.split(",").map(Number)),
    span = rows.at(-1)[0] - rows[0][0];
  check(span > 0 && rows.length >= 25, "Insufficient data for blind analysis");
  const n = rows.length,
    mean = rows.reduce((a, r) => a + r[1], 0) / n;
  const sigma = Math.max(1, 1.4826 * median(rows.map((r) => Math.abs(r[1]))));
  const times = Float64Array.from(rows, (r) => r[0]),
    values = Float64Array.from(rows, (r) => r[1] - mean);
  const trials = [],
    N = 96,
    sums = new Float64Array(N * 2 + 1),
    nums = new Int32Array(N * 2 + 1);
  // Extended windows use a coarse pass then refine local maxima.
  // Neither the search grid nor peak selection sees the catalog ephemeris.
  const start = Math.max((includePairs ? 1 : 2.9) / span, 1 / MAX_PERIOD_DAYS),
    stop = discovery
      ? 1 / 1.25
      : sparse
        ? 0.4
        : Math.min(2.5, widthHours ? 4.5 / widthHours : 2.5),
    resolution = discovery ? 32 : span > 105 && !sparse ? 12 : 64,
    step = 1 / (span * resolution);
  function trial(f) {
    sums.fill(0);
    nums.fill(0);
    for (let j = 0; j < n; j++) {
      const a = times[j] * f,
        i = 1 + Math.floor((a - Math.floor(a)) * N);
      sums[i] += values[j];
      nums[i]++;
    }
    for (let i = 1; i <= N + 18; i++) {
      sums[i] += sums[i - 1] + (i > N ? sums[i - N] - sums[i - N - 1] : 0);
      nums[i] += nums[i - 1] + (i > N ? nums[i - N] - nums[i - N - 1] : 0);
    }
    let best = 0,
      phase = 0,
      length = 0,
      depth = 0;
    for (const w of [1, 2, 3, 4, 6, 9, 13, 18]) {
      if (w / N / f > 0.65 || (w / N / f) * 24 < widthHours) continue;
      for (let i = 0; i < N; i++) {
        const k = nums[i + w] - nums[i];
        if (k < 3 || k >= n / 3) continue;
        const sum = sums[i] - sums[i + w],
          norm = k * (1 - k / n),
          power = sum > 0 ? (sum * sum) / norm : 0;
        if (power > best) {
          best = power;
          phase = i / N;
          length = w / N;
          depth = sum / norm;
        }
      }
    }
    if (best)
      trials.push({
        period: 1 / f,
        phase,
        length,
        depth: Math.round(depth),
        power: best,
        snr: Math.sqrt(best) / sigma,
      });
  }
  for (let f = start; f <= stop; f += step) trial(f);
  if (!sparse) {
    const top = [...trials].sort((a, b) => b.power - a.power).slice(0, 96);
    for (const p of top)
      for (let i = -5; i <= 5; i++) {
        const f = 1 / p.period + (step * i) / 6;
        if (i && f >= start && f <= stop) trial(f);
      }
  }
  const peaks = [];
  for (const p of trials.sort((a, b) => b.power - a.power)) {
    if (peaks.some((x) => Math.abs(x.period / p.period - 1) < 0.01)) continue;
    const events = new Set(),
      deficits = new Map();
    for (const [t, y] of rows) {
      const phase = t / p.period - p.phase,
        cycle = Math.floor(phase);
      if (phase - cycle < p.length)
        deficits.set(cycle, (deficits.get(cycle) || 0) + mean - y);
    }
    const contributions = [...deficits.values()].map((x) => Math.max(0, x));
    p.largestShare =
      Math.max(0, ...contributions) /
      Math.max(
        1,
        contributions.reduce((a, b) => a + b, 0),
      );
    p.support = contributions.filter((v) => v > p.depth * 0.4).length;

    for (const [t, y] of rows)
      if (
        (t / p.period - p.phase + 1) % 1 < p.length &&
        y < mean - p.depth * 0.4
      )
        events.add(Math.floor(t / p.period - p.phase));
    p.events = events.size;
    p.durationHours = p.period * p.length * 24;
    peaks.push(p);
    if (peaks.length === 5) break;
  }
  if (peaks.length < 2) return { peaks, aliasMargin: 0, scatter: sigma };
  return {
    peaks,
    aliasMargin: 1 - peaks[1].power / peaks[0].power,
    scatter: sigma,
  };
}
// Compare timing only after the blind fit. Check both halves for drift.
export function timing(b, star, p) {
  if (!p || !Number.isFinite(star.epoch) || !Number.isFinite(b.origin))
    return null;
  const center = (p.phase + p.length / 2) * p.period;
  const offsets = [0.25, 0.5, 0.75].map((portion) => {
    const t =
      b.origin +
      center +
      Math.round((b.span * portion - center) / p.period) * p.period;
    const delta = t - star.epoch;
    return Math.abs(delta - Math.round(delta / star.period) * star.period) * 24;
  });
  return {
    offsetsHours: offsets,
    matched: offsets.every((h) => h <= star.duration / 2),
  };
}
export function assess(b, star, survey = false, research = false) {
  const blind = blindBLS(b.data, survey, survey ? 0 : b.widthHours),
    p = blind.peaks[0],
    epoch = timing(b, star, p);
  const agreement = {
    period: !!p && Math.abs(p.period / star.period - 1) <= 0.01,
    alias: blind.aliasMargin >= 0.08,
    ...((star.source && !survey) || Number.isFinite(star.epoch)
      ? { timing: epoch?.matched === true }
      : {}),
  };
  const gates = {
    independentPeaks: blind.peaks.length >= 2,
    signal: !!p && p.snr >= 7,
    events: !!p && Math.min(p.events, p.support) >= (survey ? 5 : 3),
    distributed: !!p && p.largestShare <= 0.5,
    contrast: !!p && p.depth >= blind.scatter * 0.5,
    ...(survey
      ? { coverage: b.count >= 40 && b.span >= 5 * star.period }
      : {
          binning: b.widthHours <= star.duration * 0.65,
          resolved: !!p && p.durationHours >= b.widthHours,
        }),
    ...(research ? {} : agreement),
  };
  const failed = Object.keys(gates).filter((k) => !gates[k]);
  return { ...b, blind, gates, epoch, agreement, failed, pass: !failed.length };
}
// Predict contrast on actual serialized rows across phases, without looking up
// when the expected transits occur. Avoid treating catalog SNR as local SNR.
export function screen(b, star) {
  const rows = b.data
    .trim()
    .split("\n")
    .map((x) => x.split(",").map(Number));
  const scatter = Math.max(1, 1.4826 * median(rows.map((x) => Math.abs(x[1]))));
  const duty = star.duration / 24 / star.period;
  const hits = median(
    Array.from({ length: 24 }, (_, i) =>
      rows.reduce(
        (n, [t]) => n + Number((t / star.period + i / 24) % 1 < duty),
        0,
      ),
    ),
  );
  const projected =
    star.depth > 0
      ? (star.depth * Math.sqrt(hits * (1 - hits / rows.length))) / scatter
      : null;
  return {
    projected,
    scatter,
    hits,
    viable:
      b.count >= 450 &&
      b.data.length <= 63000 &&
      b.widthHours <= star.duration * 0.65 &&
      b.span >= star.period * 3,
  };
}
export function plan(
  rows,
  star,
  origin = rows[0][0],
  minimum = 0,
  extended = false,
) {
  const available = rows.at(-1)[0] - origin;
  const short = Math.min(
    available,
    Math.max(
      Math.min(42, (star.duration * 0.65 * 560) / 24),
      star.period * 5,
      minimum + 10,
    ),
  );
  const spans = extended
    ? [Math.min(available, (star.duration * 0.649 * 4300) / 24)]
    : [...new Set([short, available])];
  let best;
  for (const span of spans) {
    if (span <= minimum + 0.1) continue;
    // Keep a copyable short window where possible. Longer series retain
    // resolution under a separate bounded data budget.
    const budget = extended ? 4300 : span === short ? 700 : 2450;
    const b = {
      ...bin(rows, span, star.duration, origin, budget > 700, budget),
      origin,
    };
    const pre = screen(b, star);
    if (!pre.viable) continue;
    const choice = { ...b, pre };
    if (!best || pre.projected > best.pre.projected) best = choice;
    if (pre.projected >= 9) break;
  }
  return best;
}
export function recover(rows, star, origin = rows[0][0], minimum = 0) {
  const b = plan(rows, star, origin, minimum);
  check(b, "No window with adequate observations and time resolution.");
  return assess(b, star);
}
