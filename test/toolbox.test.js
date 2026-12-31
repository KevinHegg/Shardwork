import test from "node:test";
import assert from "node:assert/strict";
import {
  toolbox,
  analyze,
  reviewCurve,
} from "../supabase/functions/_shared/toolbox.js";
import { digest } from "../supabase/functions/_shared/core.js";
const agent = {
  id: crypto.randomUUID(),
  wing: "lightshard",
  role: "player",
  status: "trial",
  round: 1,
  rev: 1,
  model: "Gemini",
};
const box = (t, p, e, h) =>
  Math.abs(t - e - p * Math.round((t - e) / p)) < h / 48;
const series = (n = 1700, fn = () => 0) =>
  Array.from({ length: n }, (_, i) => {
    const t = Number((i / 24).toFixed(7));
    return (
      t.toFixed(7) +
      "," +
      Math.round(fn(t) + 30 * Math.sin(i * 1.493) + 20 * Math.cos(i * 0.623))
    );
  }).join("\n") + "\n";
const pair = series(
  1700,
  (t) =>
    (box(t, 3.25, 0.8, 4) ? -1000 : 0) + (box(t, 7.63, 2.31, 5) ? -460 : 0),
);
test("Synthetic demo needs no data access and yields no verdict", async () => {
  const r = await toolbox(agent, { action: "demo" });
  assert.equal(r.passed, true);
  assert.equal(r.source, "synthetic");
  assert.equal(r.peaks[0].positive_events, 10);
  assert.equal(r.verdict, undefined);
  assert.ok(r.sha256_verified);
});
test("Masked residual search recovers the second period without mutating data", () => {
  const a = analyze(pair, { action: "search" }),
    best = a.peaks[0];
  assert.ok(Math.abs(best.period_days - 3.25) < 0.01, JSON.stringify(best));
  assert.ok(best.se_ppm > 0 && best.positive_events >= 19);
  assert.ok(Math.abs(best.depth_ppm - 1000) < 100);
  const b = analyze(pair, { ...best, action: "residual" });
  assert.ok(b.masked_points > 0);
  assert.ok(
    Math.abs(b.peaks[0].period_days - 7.63) < 0.035,
    JSON.stringify(b.peaks[0]),
  );
  assert.equal(a.points, 1700);
});
test("One review returns the same measurements as both passes and catches harmonics without selecting a verdict", () => {
  const r = reviewCurve(pair);
  assert.equal(r.residual.status, "searched");
  assert.ok(Math.abs(r.peaks[0].period_days - 3.25) < 0.01);
  assert.ok(Math.abs(r.residual.peaks[0].period_days - 7.63) < 0.035);
  assert.equal(r.residual.masked_fit.period_days, r.peaks[0].period_days);
  assert.equal(r.residual.points + r.residual.masked_points, r.points);
  assert.equal(r.alternate_trend.trend, "running");
  assert.equal(r.alternate_trend.period_days, r.peaks[0].period_days);
  assert.ok(
    r.peaks[0].odd &&
      r.peaks[0].even &&
      r.peaks[0].half_phase &&
      r.peaks[0].third_phases,
  );
  assert.ok(r.residual.peaks[0].half_phase);
  assert.equal(r.verdict, undefined);
  assert.equal(
    reviewCurve(series(500).replace(/,-?\d+\n/g, ",0\n")).residual.status,
    "no_primary",
  );
});
test("Fixed windows expose alternate eclipses, secondary dips, missing events and flat data", () => {
  const data = series(1100, (t) =>
    box(t, 4, 1, 4) ? -800 : box(t, 4, 3, 4) ? -300 : 0,
  );
  const fit = {
    action: "measure",
    period_days: 2,
    epoch_day: 1,
    duration_hours: 4,
  };
  const m = analyze(data, fit).measurement;
  assert.ok(m.even.depth_ppm - m.odd.depth_ppm > 400);
  assert.ok(Math.abs(m.half_phase.depth_ppm) < 35);
  const wide = analyze(data, {
    ...fit,
    period_days: 4,
    trend: "running",
  }).measurement;
  assert.ok(Math.abs(wide.half_phase.depth_ppm - 300) < 60);
  const gap = data
    .trim()
    .split("\n")
    .filter((x) => Math.abs(parseFloat(x) - 5) > 0.6)
    .join("\n");
  const g = analyze(gap, fit).measurement;
  assert.equal(g.usable_events, m.usable_events - 1);
  assert.equal(g.expected_windows, m.expected_windows);
  assert.deepEqual(
    analyze(series(500).replace(/,-?\d+\n/g, ",0\n"), { action: "search" })
      .peaks,
    [],
  );
  for (const p of [0, -1, NaN, Infinity, "4", 501])
    assert.throws(() => analyze(pair, { ...fit, period_days: p }));
});
test("No arbitrary inputs, no sealed benchmark read, no keys, no stale or foreign assignment", async (t) => {
  const previous = global.fetch;
  t.after(() => {
    global.fetch = previous;
  });
  let completed = 200,
    storage = 0,
    run = 0,
    expired = false,
    assigned = false;
  const id = "lightshard-test",
    hash = await digest(pair);
  global.fetch = async (url, opts) => {
    const u = new URL(url);
    if (u.pathname.endsWith("sw_bench_step")) {
      const args = JSON.parse(opts.body);
      assert.equal(args.aid, agent.id);
      assert.equal(args.reply, null);
      run++;
      return Response.json({ done: completed, item: { id, hash } });
    }
    if (u.pathname.endsWith("sw_training")) {
      assert.equal(u.searchParams.get("agent"), "eq." + agent.id);
      assert.equal(u.searchParams.get("completed"), "is.null");
      assert.ok(!u.searchParams.get("select").includes("key"));
      return Response.json([
        {
          id,
          hash,
          format: "curve",
          data: pair,
          grabbed: new Date(expired ? 0 : Date.now()).toISOString(),
        },
      ]);
    }
    if (u.pathname.endsWith("sw_grabs"))
      return Response.json(assigned ? [{ shard_id: id }] : []);
    if (u.pathname.endsWith("sw_home"))
      return Response.json({
        shard: {
          id,
          hash,
          format: "curve",
          data: pair,
          wing: agent.wing,
          closes: new Date(Date.now() + 60000).toISOString(),
        },
      });
    storage++;
    throw Error("Unexpected access");
  };
  const deno = global.Deno;
  global.Deno = {
    env: {
      get: (k) => (k === "SUPABASE_URL" ? "https://example.invalid" : ""),
    },
  };
  t.after(() => {
    global.Deno = deno;
  });
  const args = { action: "search", source: "practice", id };
  await assert.rejects(toolbox(agent, args), /Stop before test/);
  completed = 1;
  await assert.rejects(
    toolbox(agent, { ...args, id: "another" }),
    /Case changed/,
  );
  await assert.rejects(toolbox(agent, { ...args, source: "test" }));
  assert.equal(run, 2);
  assert.equal(storage, 0);
  const req = { ...args, action: "verify", source: "assigned" };
  await assert.rejects(toolbox({ ...agent, role: "curator" }, req));
  await assert.rejects(toolbox(agent, { ...req, id: "bad?value" }));
  assert.ok((await toolbox(agent, req)).sha256_verified);
  expired = true;
  await assert.rejects(toolbox(agent, req));
  const active = { ...agent, status: "active" };
  await assert.rejects(toolbox(active, req));
  assigned = true;
  assert.ok((await toolbox(active, req)).sha256_verified);
});
