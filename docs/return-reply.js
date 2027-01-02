import { parse, check } from "./core.js";

// Normalize only the browser form. Keep the shared parser and the server's
// schema strict. Never extract a point estimate from a range or ambiguity.
export function reviewReply(shard, raw) {
  check(raw.length <= 16000, "Paste up to 16,000 characters");
  let note = "";
  let text = raw;
  if (shard.format === "plates") {
    text = raw.replace(
      /^([ \t]*(?:\*\*)?CHANGE_MAGNITUDES:(?:\*\*)?[ \t]*\d*\.?\d+)[ \t]+(\([^\r\n()]+\))[ \t]*$/m,
      (_, field, detail) => {
        note = detail;
        return field;
      },
    );
    if (note) {
      text = text.replace(
        /^([ \t]*(?:\*\*)?EVIDENCE:(?:\*\*)?[ \t]*\S[^\r\n]*)$/m,
        (_, evidence) => evidence + " Magnitude estimate " + note,
      );
      check(
        text.includes("Magnitude estimate " + note),
        "Include an EVIDENCE line for the measurement note.",
      );
    }
  }
  const parsed = parse(shard, text);
  const label = {
    variable: "Possible change in brightness",
    "transient-outburst": "Possible outburst, a temporary brightening",
    "no-change": "No clear change in brightness",
    artifact: "Possible image defect",
    uncertain: "Too little evidence to tell",
    transit: "Possible dip as something crosses the star",
    "no-transit": "No clear repeating dips",
    "eclipsing-binary": "Two stars may be passing in front of each other",
  }[parsed.VERDICT];
  const details = [
    parsed.MODEL,
    label ?? parsed.VERDICT,
    "AI’s own confidence in this answer · " + parsed.CONFIDENCE + " out of 100",
  ];
  if (shard.format === "plates" && parsed.RANKING?.includes(">"))
    details.push("Brightest to faintest · " + parsed.RANKING.split(">").join(" → "));
  if (parsed.CHANGE_MAGNITUDES != null)
    details.push("Brightness change of " + parsed.CHANGE_MAGNITUDES + " magnitudes");
  return { text, parsed, summary: details.join(" · "), note };
}

// Chat apps can collapse all the fields of a reply into one paragraph.
// Restore boundaries only on lines that already begin with a form field.
// Keep fences intact so notes outside the answer stay private.
const formFields = [
  "SHARD_ID", "SHARD_HASH", "VERDICT", "TARGET_VERIFIED",
  "RANKING_BRIGHT_TO_FAINT", "CONFIDENCE", "PERIOD_DAYS", "EPOCH_DAY",
  "DURATION_HOURS", "DEPTH_PPM", "EVENTS", "MODEL", "PROVIDER", "EFFORT_OR_MODE",
].join("|");
const noteFields = "EVIDENCE|CAVEATS?|ALTERNATIVES|UNCERTAINTIES|ANOMALIES|NOTES?";
const startsField = new RegExp("^(" + formFields + ")[ \\t]*:", "i");
const inlineField = new RegExp(
  "(\\S)[ \\t\\u00a0]+(?=(?:\\*\\*|`)?(?:" + formFields + "|" + noteFields + ")(?:\\*\\*|`)?[ \\t]*:)",
  "gi",
);
export function unfoldReply(raw) {
  return raw.split("\n").map((line) =>
    startsField.test(cleanFields(line).trimStart())
      ? line.replace(inlineField, "$1\n")
      : line
  ).join("\n");
}

// Strip only list markers that immediately precede named fields.
export function cleanFields(raw) {
  return raw.replaceAll("**", "").replaceAll("`", "")
    .replace(/^[ \t]*(?:[-*+•]|\d+[.)])[ \t]+(?=[a-z_]+\s*:)/gim, "");
}
const units = {
  PERIOD_DAYS: /[ \t]*(?:days?|d)$/i,
  EPOCH_DAY: /[ \t]*(?:days?|d)$/i,
  DURATION_HOURS: /[ \t]*(?:hours?|hrs?|h)$/i,
  DEPTH_PPM: /[ \t]*ppm$/i,
  EVENTS: /[ \t]*events?$/i,
};
function measurement(key, value) {
  if (/^none$/i.test(value)) return "none";
  let n = value.replace(units[key], "");
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(n)) n = n.replaceAll(",", "");
  check(/^\d*\.?\d+$/.test(n) && (key !== "EVENTS" || /^\d+$/.test(n)),
    "Check " + key + ". Use one exact number in the requested units or none. Leave out ranges and estimates.");
  return n.startsWith(".") ? "0" + n : n;
}

export function identifyReply(raw) {
  const lines = cleanFields(raw)
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^([a-z_]+)\s*:/i, (_, name) => name.toUpperCase() + ":"),
    );
  const field = (key) => {
    const found = lines.filter((line) => line.startsWith(key + ":"));
    const values = new Set(found.map(line => line.slice(key.length + 1).trim()));
    check(values.size, "Include the " + key + " line from your AI’s reply.");
    check(values.size === 1, "Conflicting " + key + " values. Keep one answer for this shard.");
    return [...values][0];
  };
  const id = field("SHARD_ID"),
    hash = field("SHARD_HASH");
  check(
    /^[a-f0-9]{64}$/.test(hash),
    "Include the full 64-character SHARD_HASH from the original prompt.",
  );
  if (/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) {
    const photo = lines.some((line) => line.startsWith("TARGET_VERIFIED:"));
    const modelInfo = {};
    for (const [key, alias] of [
      ["MODEL", "model"],
      ["PROVIDER", "provider"],
      ["EFFORT_OR_MODE", "effort"],
    ]) {
      if (lines.some((line) => line.startsWith(key + ":"))) {
        const value = field(key);
        if (value && !/^(unknown|none|n\/a|undisclosed)$/i.test(value))
          modelInfo[alias] = value;
      }
    }
    const keys = photo
      ? [
          "SHARD_ID",
          "SHARD_HASH",
          "VERDICT",
          "TARGET_VERIFIED",
          "RANKING_BRIGHT_TO_FAINT",
          "CONFIDENCE",
        ]
      : [
          "SHARD_ID",
          "SHARD_HASH",
          "VERDICT",
          "PERIOD_DAYS",
          "EPOCH_DAY",
          "DURATION_HOURS",
          "DEPTH_PPM",
          "EVENTS",
        ];
    const report = keys
      .map((key) => {
        let v = field(key);
        if (key === "VERDICT") v = v.toLowerCase().replace(/[ \t]+/g, "-");
        if (photo && key === "RANKING_BRIGHT_TO_FAINT")
          v = v.replace(/\s/g, "").toUpperCase();
        if (photo) {
          if (!key.startsWith("SHARD_"))
            check(
              /^[a-zA-Z0-9>_-]+$/.test(v),
              "Check " + key + " in the image reply.",
            );
          return key + ": " + v;
        }
        if (key === "VERDICT")
          check(
            /^(transit|no-transit|uncertain)$/i.test(v),
            "Use one verdict. Choose transit, no-transit or uncertain.",
          );
        else if (!key.startsWith("SHARD_")) v = measurement(key, v);
        return key + ": " + v;
      })
      .join("\n");
    check(report.length <= 2048, "Paste the short community reply.");
    return { id, hash, report, kind: photo ? "plates" : "curve", modelInfo };
  }
  return { id, hash };
}
