import test from "node:test";
import assert from "node:assert/strict";
import { blind, digest, parse } from "../docs/core.js";
import {
  simulation,
  normalized,
} from "../supabase/functions/_shared/player.js";
import {
  visual,
  simulatedFrames,
} from "../supabase/functions/_shared/images.js";
import { blindBLS, recover } from "../supabase/functions/_shared/curves.js";
import { consensus, grade } from "../supabase/functions/_shared/score.js";
import { practice, example } from "../docs/practice.js";
import { owner } from "../supabase/functions/_shared/access.js";
test("rejects exposure IDs, compact catalog names, WCS and dates", () => {
  for (const s of [
    "KIC12345",
    "TIC-7171",
    "b12345",
    "plate #572",
    "2026/12/31",
    "CRPIX1",
    "RA=45",
  ])
    assert.throws(() => blind(s));
});
test("blind recovery uses only the serialized curve", async () => {
  const s = await practice();
  const b = blindBLS(s.data);
  assert.ok(Math.abs(b.peaks[0].period / 5.38 - 1) < 0.01);
  const rows = Array.from({ length: 3200 }, (_, i) => [
    i / 48,
    1 + 0.00005 * Math.sin(i * 1.47) - (i % 192 < 10 ? 0.002 : 0),
  ]);
  assert.ok(recover(rows, { duration: 5, period: 4 }).pass);
  assert.equal(recover(rows, { duration: 5, period: 7 }).pass, false);
});
test("onboarding payloads vary, contain no answer, and verify all seven attachments", async () => {
  const a = await simulation("transit"),
    b = await simulation("transit");
  assert.notEqual(a.task.hash, b.task.hash);
  const v = await simulation("visual");
  assert.equal(v.files.length, 7);
  for (const file of v.files)
    assert.ok(v.task.data.includes(await digest(file.bytes)));
  assert.ok(!v.task.prompt.includes(v.key.ranking));
  const { frames, controls } = simulatedFrames();
  frames[1].data.fill(1);
  await assert.rejects(visual("lightshard-test", frames, controls), /centroid/);
});
test("typed answers must agree, copied evidence is flagged, recognition cannot calibrate", async () => {
  const s = await practice(),
    raw = example(s),
    p = parse(s, raw),
    agent = { model: p.MODEL };
  assert.deepEqual(normalized(s, raw, p, agent), p);
  assert.throws(() => normalized(s, raw, { ...p, DEPTH_PPM: 1 }, agent));
  const run = { parsed: p },
    key = { verdict: "transit", period: 5.38 };
  assert.ok(grade(run, key).correct);
  assert.equal(grade(run, key, [run]).points, 0);
  assert.equal(
    grade({ parsed: { ...p, RECOGNITION: "yes, recognized" } }, key).correct,
    null,
  );
  assert.ok(
    grade({ parsed: { ...p, CONFIDENCE: 99 } }, { verdict: "no-transit" })
      .points < 0.01,
  );
});
test("one family cannot outvote a second by cloning participants", () => {
  const parsed = {
    VERDICT: "transit",
    PERIOD_DAYS: 4,
    RECOGNITION: "no",
    CONFIDENCE: 95,
  };
  const a = { family: "a", parsed },
    b = { family: "b", parsed: { ...parsed, VERDICT: "no-transit" } };
  const c = consensus([...Array(10).fill(a), b]);
  assert.ok(Math.abs(c.agreement - 0.5) < 0.001);
  assert.ok(!c.escalate);
});
test("owner enrollment is locked and denies a different verified address", async () => {
  for (const root of [
    {},
    { owner_email_hash: await digest("owner@example.invalid") },
  ])
    await assert.rejects(
      owner(
        {},
        { tool: "enroll" },
        { email: "different@example.invalid" },
        root,
      ),
      /locked/,
    );
});
