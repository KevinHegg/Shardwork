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

export function identifyReply(raw) {
  const lines = raw
    .replaceAll("**", "")
    .replaceAll("`", "")
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^([a-z_]+)\s*:/i, (_, name) => name.toUpperCase() + ":"),
    );
  const field = (key) => {
    const found = lines.filter((line) => line.startsWith(key + ":"));
    check(
      found.length === 1,
      found.length
        ? "Paste only one reply at a time."
        : "Include the " + key + " line from your AI’s reply.",
    );
    return found[0].slice(key.length + 1).trim();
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
            "Check the community verdict.",
          );
        else if (!key.startsWith("SHARD_"))
          check(
            /^(none|\d*\.?\d+)$/i.test(v),
            "Check " + key + " in the community reply.",
          );
        return key + ": " + v;
      })
      .join("\n");
    check(report.length <= 2048, "Paste the short community reply.");
    return { id, hash, report, kind: photo ? "plates" : "curve", modelInfo };
  }
  return { id, hash };
}
