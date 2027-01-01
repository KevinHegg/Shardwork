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
