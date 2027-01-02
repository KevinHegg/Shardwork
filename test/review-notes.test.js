import { test } from "node:test";
import assert from "node:assert/strict";
import { notesFor } from "../docs/review-notes.js";

test("Only scientific fields in the reply are included by default", () => {
  const [one, two] = notesFor(
    [
      "EVIDENCE: preamble",
      "```",
      "SHARD_ID: a",
      "**EVIDENCE:** 6 aperture sizes, variation 0.4–1.1%.",
      "CAVEATS: Only 3 images.",
      "NOTES: A guess",
      "SHARD_ID: b",
      "EVIDENCE: test@example.com",
      "CAVEATS: https://example.org",
      "```",
      "EVIDENCE: chat after the response",
    ].join("\r\n"),
    2,
  );
  assert.equal(
    one.text,
    "EVIDENCE: 6 aperture sizes, variation 0.4–1.1%.\nCAVEATS: Only 3 images.",
  );
  assert.equal(one.suggestion, "NOTES: A guess");
  assert.equal(two.text, "");
  assert.equal(two.omitted, true);
});
test("Long notes and identifiers are skipped without changing batch positions", () => {
  const notes = notesFor(
    "SHARD_ID: a\nEVIDENCE: " +
      "z".repeat(1000) +
      "\nSHARD_ID: b\nEVIDENCE: SHARD_ID: other\nSHARD_ID: c\nCAVEAT: One comparison star",
    3,
  );
  assert.deepEqual(
    notes.map((n) => n.text),
    ["", "", "CAVEAT: One comparison star"],
  );
  assert.deepEqual(notesFor("SHARD_ID: a\nEVIDENCE: comparison", 2), []);
});

import { identifyReply, unfoldReply } from "../docs/return-reply.js";
test("Decimal observations survive, contacts stay out", () => {
  for(const value of ["Mid-dip days 1.25 10.45 19.65 28.85.", "Period 9.20345 - 9.21345 days."])
    assert.equal(notesFor("SHARD_ID: a\nEVIDENCE: "+value,1)[0].text,"EVIDENCE: "+value);
  for(const value of ["(540) 555-0123","540.555.0123","5405550123","+1 540 555 0123","+44 20 7946 0958"])
    assert.equal(notesFor("SHARD_ID: a\nEVIDENCE: "+value,1)[0].omitted,true);
});
test("Community formatting is unambiguous, exact and unit specific", () => {
  const raw = ["SHARD_ID: "+crypto.randomUUID(),"SHARD_HASH: "+"a".repeat(64),"VERDICT: transit","PERIOD_DAYS: 9.2 days","EPOCH_DAY: .3 d","DURATION_HOURS: 2 hours","DEPTH_PPM: 1,200 ppm","EVENTS: 3","VERDICT: transit"].map(x=>"- "+x).join("\n");
  assert.match(identifyReply(raw).report,/PERIOD_DAYS: 9.2\nEPOCH_DAY: 0.3\nDURATION_HOURS: 2\nDEPTH_PPM: 1200\nEVENTS: 3$/);
  assert.match(identifyReply(raw.replaceAll("transit","NO TRANSIT")).report,/VERDICT: no-transit/);
  for (const change of ["~900","1,20","100-200","500 days","200 ± 2"])
    assert.throws(()=>identifyReply(raw.replace("1,200 ppm",change)));
  assert.throws(()=>identifyReply(raw+"\nVERDICT: uncertain"),/Conflicting/);
});

test("Collapsed fields keep the same measurements, attribution and privacy checks", () => {
  const fields = [
    "SHARD_ID: " + crypto.randomUUID(), "**SHARD_HASH:** " + "c".repeat(64),
    "VERDICT: transit", "PERIOD_DAYS: 9.2 days", "EPOCH_DAY: 0.3",
    "DURATION_HOURS: 2", "DEPTH_PPM: 1,200 ppm", "EVENTS: 3",
    "MODEL: Test model", "EVIDENCE: Three dips.", "CAVEATS: test@example.org",
  ];
  const raw = fields.join("\u00a0");
  const normalized = unfoldReply(raw);
  assert.deepEqual(identifyReply(normalized), identifyReply(fields.join("\n")));
  const [note] = notesFor("```\n" + normalized + "\n```\nEVIDENCE: outside", 1);
  assert.equal(note.text, "EVIDENCE: Three dips.");
  assert.equal(note.omitted, true);
  assert.throws(() => identifyReply(unfoldReply(raw.replace("c".repeat(64), "abc"))), /64-character/);
  assert.throws(() => identifyReply(unfoldReply(raw + " VERDICT: uncertain")), /Conflicting/);
  assert.throws(() => identifyReply(unfoldReply(raw.replace("1,200 ppm", "100-200"))), /DEPTH_PPM/);
  const prose = "The assistant mentioned VERDICT: uncertain and EVIDENCE: other.";
  assert.equal(unfoldReply(prose), prose);
});
