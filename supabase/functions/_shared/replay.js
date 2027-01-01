// Scheduler only. One archive product per budgeted lease. Never fit the
// prediction again, even after a retry. No target or results in the response.
import { check } from "./core.js";
import { product, verifiedRows } from "./restock.js";
import { measure, evaluate } from "./investigate.js";
import { rpc } from "./server.js";

const stamps = [
  "2010265121752",
  "2010355172524",
  "2011073133259",
  "2011177032512",
];
export function reservedFile(p, i) {
  const key = p.reserved[i];
  check(
    /^\d{1,16}$/.test(p.target) && typeof key === "string",
    "Invalid window",
  );
  if (p.archive === "Kepler") {
    check(
      p.target.length <= 9 && stamps[i] && key === "Q" + (6 + i),
      "Quarter mismatch",
    );
    const k = p.target.padStart(9, "0");
    return {
      segment: 6 + i,
      product: `kepler/public/lightcurves/${k.slice(0, 4)}/${k}/kplr${k}-${stamps[i]}_llc.fits`,
    };
  }
  check(i === 0 && p.reserved.length === 1, "Unexpected visit");
  if (p.archive === "TESS") {
    const m = key.match(
      /^tess\/public\/tid\/s0002\/(?:\d{4}\/){4}tess\d+-s0002-(\d{16})-\d+-s_lc\.fits$/,
    );
    check(m && m[1] === p.target.padStart(16, "0"), "Sector mismatch");
    return { segment: 2, product: key };
  }
  const m = key.match(
    /^k2\/public\/lightcurves\/c18\/\d+\/\d+\/ktwo(\d+)-c18_llc\.fits$/,
  );
  check(p.archive === "K2" && m && m[1] === p.target, "Campaign mismatch");
  return { segment: 18, product: key };
}

export function summarize(parts) {
  const groups = parts.map((x) => x.depths || []);
  const { state, stats } = evaluate(groups);
  stats.segments = groups.filter((g) => g.length).length;
  stats.missing = parts.filter((x) => x.missing).length;
  // One reserved visit is useful evidence but can never pass the two-visit gate.
  return { outcome: state, stats };
}

export async function observe(
  { prediction: p, parts },
  fetchProduct = product,
) {
  const spec = reservedFile(p, parts.length);
  check(
    [p.origin, p.period, p.epoch, p.hours, +p.end_day].every(Number.isFinite) &&
      p.period >= 0.4 &&
      p.period <= 25 &&
      p.epoch >= 0 &&
      p.epoch <= +p.end_day &&
      p.hours > 0 &&
      p.hours <= 7.2 * p.period,
    "Invalid prediction",
  );
  const file = await fetchProduct({
    ...spec,
    archive: p.archive,
    target: p.target,
  });
  if (file.result === "pause")
    return { outcome: "pause", delay_seconds: file.delay_seconds };
  let part;
  if (file.result === "skip") part = { missing: true };
  else {
    const rows = verifiedRows(file.bytes, p, spec.segment);
    const prev = parts.filter((x) => !x.missing).at(-1);
    check(
      rows[0][0] > (prev?.end ?? p.origin + Number(p.end_day)) &&
        rows.every(([t], i) => !i || t > rows[i - 1][0]) &&
        !parts.some((x) => x.sha === file.source_sha),
      "Overlapping observations",
    );
    const depths = measure(
      rows,
      p.origin,
      [p.period, p.epoch, p.hours],
      [],
      p.archive === "TESS" ? 1 / 720 : 0.020434,
    );
    check(depths.every(Number.isFinite), "Invalid measurement");
    part = {
      segment: spec.segment,
      sha: file.source_sha,
      start: rows[0][0],
      end: rows.at(-1)[0],
      depths,
    };
  }
  const all = [...parts, part];
  return {
    part,
    ...(all.length === p.reserved.length
      ? summarize(all)
      : { outcome: "queued" }),
  };
}
export async function replay() {
  const job = await rpc("replay_claim");
  if (!job) return { status: "idle" };
  let result;
  try {
    result = await observe(job);
  } catch {
    result = { outcome: "retry" };
  }
  const saved = await rpc("replay_finish", {
    ticket: job.ticket,
    part: null,
    stats: null,
    delay_seconds: 0,
    ...result,
  });
  return { status: saved ? "recorded" : "expired" };
}
