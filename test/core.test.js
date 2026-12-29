import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  prepare,
  parse,
  streak,
  blind,
} from "../supabase/functions/_shared/core.js";
import {
  mark,
  resolvability,
  consensus,
} from "../supabase/functions/_shared/score.js";
import { toolsFor, dispatch } from "../supabase/functions/_shared/moderate.js";
import { practice, example } from "../docs/practice.js";
const s = await practice(),
  raw = example(s),
  a = parse(s, raw);
test("same parser on both sides and full hash required", () => {
  assert.equal(
    readFileSync("docs/core.js", "utf8"),
    readFileSync("supabase/functions/_shared/core.js", "utf8"),
  );
  assert.equal(a.PERIOD_DAYS, 5.38);
  for (const bad of [
    raw.replace(s.hash, "abc"),
    raw.replace("84", "104"),
    raw.replace("ANOMALIES", ""),
    raw + "\nVERDICT: transit",
    raw.replace("5.38", "none"),
  ])
    assert.throws(() => parse(s, bad));
});
test("blind prompt checks", async () => {
  for (const leak of [
    "KIC 1234",
    "1897-03-04",
    "RA 17:23:01",
    "J2000",
    "12.12345, -12.34567",
    "https://example.com",
  ])
    assert.throws(() => blind(leak));
  await assert.rejects(prepare({ ...s, data: "1,100\n0,1\n" }));
});
const run = (family, period, recognition = "no") => ({
  model: "model",
  player: family,
  family,
  parsed: { ...a, PERIOD_DAYS: period, RECOGNITION: recognition },
});
const cal = ["A", "B"].map((player) => ({
  player,
  model: "model",
  hits: 8,
  attempts: 8,
}));
test("calibration and independent families gate escalation", () => {
  const x = run("A", 4),
    y = run("B", 4.03);
  assert.equal(consensus([x, y], cal).escalate, true);
  assert.equal(consensus([x, y]).escalate, false);
  assert.equal(consensus([x, x], cal).escalate, false);
  assert.equal(consensus([x, run("B", 4, "yes")], cal).escalate, false);
  assert.equal(consensus([x, run("B", 4.1)], cal).followup, true);
  assert.equal(mark(x, { verdict: "transit", period: 4 }), true);
  assert.equal(mark(x, { verdict: "eclipsing-binary" }), false);
  assert.equal(mark(run("A", 4, "unknown"), { verdict: "transit" }), null);
  assert.equal(resolvability({ snr: 8, events: 4 }).preferred, false);
});
test("no agent can publish or approve", async () => {
  for (const role of ["curator", "registry", "followup", "scorer"]) {
    assert.ok(toolsFor(role).length >= 3);
    for (const name of ["publish", "approve_shard", "approve_registry_entry"])
      await assert.rejects(
        dispatch(role, name, { reason: "test" }),
        /Role denied/,
      );
  }
});
test("streak uses distinct UTC days", () =>
  assert.equal(
    streak(["2026-12-25", "2026-12-26", "2026-12-26"], new Date("2026-12-27")),
    2,
  ));
