// Bounded, deterministic photometry. No supplied code, target lookup or answer keys.
import { check, digest } from "./core.js";
import { db, rpc } from "./server.js";
import { progress, readPrompt } from "./benchmark.js";
import { blindBLS, median } from "./curves.js";

const engine = "Shardwork shared BLS 1.0";
const round = (x, d = 2) => (Number.isFinite(x) ? Number(x.toFixed(d)) : null);
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const mad = (a) => {
  const m = median(a);
  return 1.4826 * median(a.map((v) => Math.abs(v - m)));
};
const phase = (t, p, e) => t - e - p * Math.round((t - e) / p);
const columns = ["period_days", "epoch_day", "duration_hours"];

function parseRows(data) {
  const rows = data
    .trim()
    .split("\n")
    .map((line) =>
      line
        .trim()
        .split(/\s*,\s*|\s+/)
        .map((v) => (v ? Number(v) : NaN)),
    );
  check(
    rows.length >= 25 &&
      rows.length <= 10000 &&
      rows.every(
        ([x, y, ...z], i) =>
          !z.length &&
          Number.isFinite(x) &&
          Number.isFinite(y) &&
          Math.abs(y) < 1e9 &&
          x >= 0 &&
          x <= 1000 &&
          (!i || x > rows[i - 1][0]),
      ),
    "Unsupported light curve",
  );
  const span = rows.at(-1)[0] - rows[0][0];
  check(span >= 1 && span <= 400, "Unsupported observation span");
  return rows;
}
function clean(rows, trend) {
  const center = median(rows.map((r) => r[1]));
  let lo = 0,
    hi = 0;
  return rows.map(([t, v]) => {
    if (trend === "global") return [t, v - center];
    while (lo < rows.length && rows[lo][0] < t - 1) lo++;
    while (hi < rows.length && rows[hi][0] <= t + 1) hi++;
    check(hi - lo <= 600, "Cadence too dense");
    const window = rows.slice(lo, hi).map((r) => r[1]);
    return [t, v - (window.length >= 7 ? median(window) : center)];
  });
}
// Each event gets equal weight. Require local observations on both sides.
// Use the larger of event scatter and a white-noise estimate as a rough SE.
function summarize(events, sigma) {
  const n = events.length;
  if (!n) return { usable_events: 0, depth_ppm: null, se_ppm: null };
  const depth = mean(events.map((e) => e.depth));
  const scatter =
    n > 1
      ? Math.sqrt(
          events.reduce((s, e) => s + (e.depth - depth) ** 2, 0) /
            (n * (n - 1)),
        )
      : 0;
  const white =
    (sigma * Math.sqrt(events.reduce((s, e) => s + e.variance, 0))) / n;
  return {
    usable_events: n,
    positive_events: events.filter((e) => e.depth > 0).length,
    depth_ppm: round(depth),
    se_ppm: n > 1 ? round(Math.max(white, scatter)) || null : null,
  };
}
function windows(rows, p, e, w) {
  const groups = new Map();
  const edge = Math.min(2.5 * w, 0.44 * p);
  for (const [t, y] of rows) {
    const cycle = Math.round((t - e) / p),
      dt = t - e - cycle * p;
    if (Math.abs(dt) > edge) continue;
    if (!groups.has(cycle))
      groups.set(cycle, { inside: [], left: [], right: [] });
    const bin = groups.get(cycle);
    if (Math.abs(dt) <= w / 2) bin.inside.push(y);
    else if (Math.abs(dt) >= 0.7 * w) (dt < 0 ? bin.left : bin.right).push(y);
  }
  const events = [];
  for (const [cycle, { inside, left, right }] of groups) {
    if (!inside.length || !left.length || !right.length) continue;
    events.push({
      cycle,
      day: e + p * cycle,
      depth: (median(left) + median(right)) / 2 - mean(inside),
      variance:
        1 / inside.length +
        (Math.PI / 8) * (1 / left.length + 1 / right.length),
      points: inside.length,
    });
  }
  return events;
}
function measure(rows, fit, sigma, detail = true) {
  const { period_days: p, epoch_day: e, duration_hours: h } = fit,
    w = h / 24;
  const events = windows(rows, p, e, w);
  const count = Math.max(
    0,
    Math.floor((rows.at(-1)[0] - e + w / 2) / p) -
      Math.ceil((rows[0][0] - e - w / 2) / p) +
      1,
  );
  const positive = events.map((v) => Math.max(0, v.depth)),
    total = positive.reduce((a, b) => a + b, 0);
  const parity = (k) =>
    summarize(
      events.filter((v) => Math.abs(v.cycle % 2) === k),
      sigma,
    );
  const result = {
    ...fit,
    ...summarize(events, sigma),
    expected_windows: count,
    single_point_events: events.filter((x) => x.points === 1).length,
    largest_positive_share: total
      ? round(Math.max(...positive) / total, 3)
      : null,
  };
  if (!detail) return result;
  const even = parity(0),
    odd = parity(1);
  return {
    ...result,
    even,
    odd,
    half_phase: summarize(windows(rows, p, e + p / 2, w), sigma),
    third_phases:
      w < p / 7
        ? [1, 2].map((k) =>
            summarize(windows(rows, p, e + (k * p) / 3, w), sigma),
          )
        : null,
    event_sample_columns: ["day", "depth_ppm", "points"],
    first_events: events
      .slice(0, 12)
      .map((x) => [round(x.day, 6), round(x.depth), x.points]),
  };
}
function fitInput(a, rows) {
  const [p, e, h] = columns.map((k) => a[k]);
  check(
    [p, e, h].every(Number.isFinite) &&
      p >= 0.2 &&
      p <= 50 &&
      e >= 0 &&
      e <= rows.at(-1)[0] + p &&
      h >= 0.05 &&
      h <= 16 &&
      h <= p * 6,
    "Use numeric period_days (0.2 to 50), epoch_day and duration_hours (0.05 to 16, up to a quarter orbit)",
  );
  return { period_days: p, epoch_day: e, duration_hours: h };
}
export function analyze(data, a, discovery = false) {
  const input = parseRows(data),
    trend = a.trend ?? "global";
  check(["global", "running"].includes(trend), "Choose global or running");
  const fit = ["measure", "residual"].includes(a.action)
    ? fitInput(a, input)
    : null;
  // Mask first, so the selected dips cannot influence a new running median.
  const keep =
    a.action === "residual"
      ? input.filter(
          ([t]) =>
            Math.abs(phase(t, fit.period_days, fit.epoch_day)) >
            (0.6 * fit.duration_hours) / 24,
        )
      : input;
  check(
    keep.length >= 25 && keep.at(-1)[0] - keep[0][0] >= 1,
    "Too few residual observations",
  );
  const rows = clean(keep, trend);
  const differences = rows.slice(1).map(([t], i) => t - rows[i][0]);
  const sigma = mad(rows.map((r) => r[1])),
    span = rows.at(-1)[0] - rows[0][0];
  const result = {
    trend,
    points: rows.length,
    span_days: round(span, 5),
    median_spacing_hours: round(24 * median(differences), 4),
    largest_gap_days: round(Math.max(...differences), 4),
    scatter_ppm: round(sigma),
    raw_scatter_ppm: round(mad(keep.map((r) => r[1]))),
    caveats:
      "Depth is positive for dimming. Approximate event SE excludes search trials and correlated noise. Sparse events, gaps, blends and variability can mimic transits. Shared calculations are not independent confirmation.",
  };
  if (a.action === "verify") return result;
  if (a.action === "measure")
    return { ...result, measurement: measure(rows, fit, sigma) };
  if (fit)
    Object.assign(result, {
      masked_fit: fit,
      masked_points: input.length - rows.length,
      mask_width_factor: 1.2,
    });
  const min = discovery ? 1.25 : 0.4,
    max = Math.min(25, span);
  const search = blindBLS(
    rows.map((r) => r.join(",")).join("\n"),
    false,
    0,
    true,
    discovery,
  );
  result.period_range_days = [min, round(max, 5)];
  result.method =
    "Phase-binned box least squares. Ranking SNR uses global scatter, not a false-alarm probability. Follow-up depths use equal-weight events with local data on both sides. Odd/even tests double period. Half/third phases test shorter aliases and eclipses.";
  result.peaks = search.peaks.slice(0, 4).map((b, i) => {
    const p = b.period;
    const guess = {
      period_days: round(p, 9),
      epoch_day: round(((b.phase + b.length / 2) % 1) * p, 9),
      duration_hours: round(b.durationHours, 7),
    };
    return {
      rank_snr: round(b.snr),
      box_depth_ppm: b.depth,
      ...measure(rows, guess, sigma, i === 0),
    };
  });
  return result;
}
// Reuse both existing fits on one verified snapshot. Only the researcher
// decides which peaks deserve a transit classification.
export function reviewCurve(data, trend = "global", discovery = false) {
  const primary = analyze(data, { action: "search", trend }, discovery);
  const best = primary.peaks[0];
  if (!best)
    return { ...primary, residual: { status: "no_primary", peaks: [] } };
  const { period_days, epoch_day, duration_hours } = best;
  const timing = { period_days, epoch_day, duration_hours };
  // Compare fixed timing across baselines without optimizing a second time.
  const alternate = trend === "global" ? "running" : "global";
  const rows = parseRows(data);
  const filtered = clean(rows, alternate);
  const alt = measure(filtered, timing, mad(filtered.map((r) => r[1])), false);
  const result = { ...primary, alternate_trend: { trend: alternate, ...alt } };
  let second;
  try {
    second = analyze(data, { action: "residual", trend, ...timing }, discovery);
  } catch (error) {
    if (error.message !== "Too few residual observations") throw error;
    return {
      ...result,
      residual: { status: "insufficient_data", masked_fit: timing, peaks: [] },
    };
  }
  const {
    masked_points,
    mask_width_factor,
    points,
    scatter_ppm,
    period_range_days,
    peaks,
  } = second;
  // Preserve the detailed follow-up, but avoid duplicating instructions,
  // caveats and long samples of individual events in limited clients.
  result.residual = {
    status: "searched",
    masked_fit: timing,
    masked_points,
    mask_width_factor,
    points,
    scatter_ppm,
    period_range_days,
    peaks: peaks
      .slice(0, 3)
      .map(({ first_events, event_sample_columns, ...peak }) => ({
        ...peak,
        period_ratio_to_primary: round(peak.period_days / period_days, 5),
      })),
  };
  return result;
}
function synthetic() {
  return (
    Array.from({ length: 650 }, (_, i) => {
      const t = i / 20,
        depth = Math.abs(phase(t, 3.25, 0.8)) < 0.09 ? 900 : 0;
      return [
        t,
        Math.round(40 * Math.sin(1.67 * i) + 20 * Math.cos(0.45 * i)) - depth,
      ].join(",");
    }).join("\n") + "\n"
  );
}
async function assigned(agent, id) {
  check(
    agent.role === "player" &&
      typeof id === "string" &&
      /^[a-z][a-z0-9-]{2,55}$/.test(id),
    "Use your already assigned curve ID",
  );
  let item;
  if (agent.status === "trial") {
    const [row] = await db(
      "sw_training?agent=eq." +
        agent.id +
        "&round=eq." +
        agent.round +
        "&id=eq." +
        id +
        "&completed=is.null&select=grabbed,task->>id,task->>hash,task->>data,task->>format",
    );
    if (row && Date.parse(row.grabbed) + 86400000 > Date.now()) item = row;
  } else {
    if (id.startsWith("hunt-")) {
      const hunt = await rpc("discovery_current", {
        aid: agent.id,
        revision: agent.rev,
      });
      check(
        hunt?.id === id && hunt.format === "curve",
        "No matching private curve assignment",
      );
      return hunt;
    }
    const [grab] = await db(
      "sw_grabs?agent=eq." +
        agent.id +
        "&shard_id=eq." +
        id +
        "&select=shard_id",
    );
    check(grab?.shard_id === id, "Grab an assignment first");
    const { shard } = await rpc("home", { uid: agent.sponsor });
    if (shard?.wing === agent.wing && Date.parse(shard.closes) > Date.now())
      item = shard;
  }
  check(
    item?.id === id && item.format === "curve",
    "No matching open curve assignment",
  );
  return item;
}
export async function toolbox(agent, a) {
  check(
    agent.wing === "lightshard" &&
      ["active", "trial"].includes(agent.status) &&
      ["player", "curator"].includes(agent.role),
    "Lightshard registration required",
  );
  check(
    ["demo", "verify", "search", "measure", "residual", "review"].includes(
      a.action,
    ),
    "Choose an analysis action",
  );
  const demo = a.action === "demo";
  const fitting = ["measure", "residual"].includes(a.action);
  check(
    fitting || columns.every((k) => !Object.hasOwn(a, k)),
    "Provide timing only for measure or residual",
  );
  // Previously connected Gemini clients can have the old action enum cached.
  const combined =
    a.action === "review" ||
    (agent.family === "Google" &&
      a.source === "practice" &&
      a.action === "search");
  let id, hash, data, instructions, source, practice;
  if (demo) {
    check(
      a.source === undefined && a.id === undefined && a.trend === undefined,
      "Demo takes action only",
    );
    data = synthetic();
    id = "synthetic-demo";
    hash = "3ee162095c8f208c8406e67ec4b1c32d6817cb65fc5557cb1275bbc9b0775e99";
    source = "synthetic";
  } else if (a.source === "practice") {
    const state = await rpc("bench_step", {
      aid: agent.id,
      revision: agent.rev,
      reply: null,
    });
    check(
      state.done >= 0 && state.done < 200 && state.item,
      "Only current practice cases are supported. Stop before test.",
    );
    practice = progress(state);
    const item = state.item;
    check(
      a.id === item.id ||
        (a.id === undefined &&
          ["verify", "search", "review"].includes(a.action)),
      "Case changed or missing ID. Check benchmark status",
    );
    const prompt = await readPrompt(item, state.done % 50);
    const marker = "including final line break):\n";
    const split = prompt.indexOf(marker) + marker.length;
    data = prompt.slice(split);
    id = item.id;
    hash = item.hash;
    check(data.endsWith("\n"), "Missing final newline");
    if (combined || !a.id || a.action === "verify")
      instructions = prompt.slice(0, split).trim();
    source = "practice";
  } else {
    check(a.source === "assigned", "Choose practice or assigned");
    ({ id, hash, data } = await assigned(agent, a.id));
    source = "assigned";
  }
  check(
    typeof data === "string" && hash === (await digest(data)),
    "SHA-256 mismatch",
  );
  const discovery = source === "assigned" && id.startsWith("hunt-");
  const result = combined
    ? reviewCurve(data, a.trend, discovery)
    : analyze(data, demo ? { action: "search" } : a, discovery);
  const report = {
    engine: discovery ? "Shardwork discovery BLS 1.0" : engine,
    source,
    action: a.action,
    id,
    hash,
    sha256_verified: true,
    final_lf: data.endsWith("\n"),
    model: agent.model,
    ...result,
  };
  if (combined) {
    report.combined = true;
    report.researcher = {
      name: agent.name,
      family: agent.family,
      role: agent.role,
      status: agent.status,
      wing: agent.wing,
    };
    if (practice) report.progress = practice;
  }
  if (instructions) report.instructions = instructions;
  if (demo) {
    report.injected_period_days = 3.25;
    report.passed =
      Math.abs((result.peaks[0]?.period_days ?? 0) - 3.25) < 0.01 &&
      result.peaks[0]?.positive_events === 10;
  }
  return report;
}
