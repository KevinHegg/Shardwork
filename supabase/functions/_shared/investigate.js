import { rpc, db } from "./server.js";
import { readPrompt } from "./benchmark.js";
import { fits } from "./archive.js";
import { median } from "./curves.js";
const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
const phase = (t, p, e) => t - e - p * Math.round((t - e) / p);
const keep = (t, masks) =>
  masks.every(([p, e, h]) => Math.abs(phase(t, p, e)) > (0.8 * h) / 24);
const round = (x) => Math.round(10 * x) / 10;

// Freeze the predicted phase and width on the discovery window only.
export function fit(data, p, masks = []) {
  const rows = data
    .trim()
    .split("\n")
    .map((s) => s.split(",").map(Number))
    .filter(([t, f]) => Number.isFinite(t + f) && keep(t, masks));
  if (rows.length < 30) return null;
  const center = median(rows.map((r) => r[1])),
    limit = 8 * Math.max(1, median(rows.map((r) => Math.abs(r[1] - center))));
  const n = Math.ceil(p * 96);
  const sums = new Float64Array(n),
    counts = new Int32Array(n);
  for (const [t, f] of rows) {
    const j = ((Math.floor((t / p) * n) % n) + n) % n;
    sums[j] += Math.max(-limit, Math.min(limit, center - f));
    counts[j]++;
  }
  let best = 0,
    prediction = null;
  for (const h of [1.5, 2.5, 4, 6, 9, 12, 14]) {
    if (h / 24 > p * 0.25) continue;
    const w = Math.max(1, Math.round((n * h) / 24 / p));
    let total = 0,
      k = 0;
    for (let j = 0; j < n + w - 1; j++) {
      total += sums[j % n];
      k += counts[j % n];
      if (j >= w) {
        total -= sums[j - w];
        k -= counts[j - w];
      }
      if (j >= w - 1 && k >= 4 && total / Math.sqrt(k) > best) {
        best = total / Math.sqrt(k);
        prediction = [p, (((j + 1 - w / 2) % n) * p) / n, ((w * p) / n) * 24];
      }
    }
  }
  return prediction;
}
// One locally normalized depth per observed transit. Require data on both sides.
export function measure(rows, origin, [p, e, h], masks = []) {
  const events = new Map(),
    width = h / 24;
  for (const [absolute, f] of rows) {
    const t = absolute - origin,
      d = phase(t, p, e),
      r = Math.abs(d) / width;
    if (r > 1.45 || (r > 0.5 && r < 0.7) || !keep(t, masks)) continue;
    const j = Math.round((t - e) / p);
    if (!events.has(j)) events.set(j, [[], [], []]);
    events.get(j)[r <= 0.5 ? 0 : d < 0 ? 1 : 2].push(f);
  }
  const depths = [];
  for (const [inside, left, right] of events.values()) {
    if (
      inside.length < Math.max(2, (0.55 * width) / 0.020434) ||
      left.length < 2 ||
      right.length < 2
    )
      continue;
    const ref = (mean(left) + mean(right)) / 2;
    depths.push(1e6 * (1 - mean(inside) / ref));
  }
  return depths;
}
export function evaluate(groups) {
  const d = groups.flat(),
    n = d.length;
  const stats = { events: n, positive: d.filter((x) => x > 0).length };
  if (n < 2) return { state: "insufficient", stats };
  const depth = mean(d),
    error = Math.sqrt(mean(d.map((x) => (x - depth) ** 2)) / (n - 1));
  const halves = [d.slice(0, n >> 1), d.slice(n >> 1)].map(mean);
  Object.assign(stats, {
    depth_ppm: round(depth),
    error_ppm: round(error),
    halves_ppm: halves.map(round),
  });
  if (n < 6 || groups.filter((g) => g.length).length < 2)
    return { state: "insufficient", stats };
  const repeat =
    depth > 4 * error &&
    halves.every((x) => x > 0) &&
    median(d) > 0 &&
    mean(d.filter((_, i) => i !== d.indexOf(Math.max(...d)))) > 0;
  return { state: repeat ? "review" : "not reproduced", stats };
}
export async function investigate() {
  const j = await rpc("claim_signal");
  if (!j) return { idle: true };
  const save = async (state, report = {}, wait = 0) => {
    const updated = await db(
      "sw_checks?id=eq." + j.id + "&state=eq.running&tries=eq." + j.tries,
      {
        state,
        report,
        updated: new Date().toISOString(),
        due: new Date(Date.now() + wait * 1000).toISOString(),
      },
      "PATCH",
    );
    return { state: updated.length ? state : "lease expired" };
  };
  try {
    const d = j.details;
    if (!d) return save("manual", { note: "Missing private provenance" });
    let { origin, kic, masks = [], predictions = [] } = d,
      first = 6,
      end,
      kind = "original curve fit";
    let predicted = predictions.find(([p]) => Math.abs(p - j.period) < 1e-8);
    if (predicted) kind = "detector";
    if (j.reason === "missed control") {
      predicted = masks[0];
      masks = masks.slice(1);
      kind = "catalog control";
    }
    if (!j.pos) {
      const v = d.v;
      origin = +v.origin;
      kic = v.hint?.id || v.file?.match(/^kplr(\d+)/)?.[1];
      end = Math.max(+v.end || 0, origin + (+v.span || 0));
      first =
        Math.max(
          5,
          v.quarter || 5,
          ...(v.segments || []).map((s) => s.quarter || 5),
        ) + 1;
    }
    if (!Number.isFinite(origin) || !(kic > 0) || first > 16)
      return save("manual", { note: "No later supported Kepler window" });
    if (!predicted) {
      const data = j.pos
        ? (await readPrompt(d, (j.pos - 1) % 50)).split(
            "including final line break):\n",
          )[1]
        : d.data;
      if (!j.pos && +d.answer?.period > 0) {
        const known = fit(data, +d.answer.period);
        if (known) masks.push(known);
      }
      predicted = fit(data, j.period, masks);
    }
    if (!predicted || predicted[2] / 24 > predicted[0] * 0.3)
      return save("insufficient", { note: "No reliable original prediction" });
    const groups = [],
      files = [],
      missing = [];
    // Fix the holdout before inspecting flux. Never refit or search these quarters.
    for (let q = first; q <= Math.min(16, first + 3); q++) {
      let result;
      try {
        result = await fits(
          { source: "Kepler", id: String(+kic) },
          { quarter: q },
        );
      } catch (e) {
        if (e.httpStatus === 404) {
          missing.push(q);
          continue;
        }
        throw e;
      }
      if (result.start <= (end ?? origin + 90)) {
        missing.push(q);
        continue;
      }
      end = result.end;
      groups.push(measure(result.rows, origin, predicted, masks));
      files.push({ quarter: q, sha256: result.sha256 });
    }
    const { state, stats } = evaluate(groups);
    return save(state, {
      ...stats,
      kind,
      epoch_days: predicted[1],
      hours: predicted[2],
      quarters: files.map((f) => f.quarter),
      missing,
      files,
    });
  } catch (e) {
    return save(
      j.tries >= 4 ? "unavailable" : "queued",
      {
        note: "Could not verify archive or original observations",
        http: e.httpStatus || null,
      },
      Math.max(e.retry_after || 0, 90 * 2 ** j.tries),
    );
  }
}
