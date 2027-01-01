export async function digest(data) {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data;
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
export function check(ok, msg) {
  if (!ok) throw new Error(msg);
}
export function blind(text) {
  check(
    !/\b(?:(?:KIC|KOI|TIC|Kepler|TOI|Gaia|HIP|HD|NGC|Messier|GSC|ASASSN|2MASS|EPIC)[- +]?\d+|[a-z]{1,3}\d{4,6}|plate[- #]+\w*\d+|(?:RA|DEC)\s*[=:]|(?:CRVAL|CRPIX|CTYPE|CD[12]_)\d|(?:18|19|20)\d{6})\b/i.test(
      text,
    ),
    "Identity or plate metadata detected",
  );
  check(
    !/(?:\b(?:KOI|KIC|Kepler|TIC|Gaia|DASCH|RA|DEC|J2000|MJD|BJD)\b|\b(?:1[6789]|20)\d\d[-/.]\d{1,2}[-/.]\d{1,2}|\b\d{1,2}[-/.]\d{1,2}[-/.](?:1[6789]|20)\d{2}|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d{1,2},?\s+\d{4}|\d{1,3}[:h°]\d{1,2}[:m′']\d|[+-]?\d{1,3}\.\d{4,}\s*[, ]\s*[+-]?\d{1,2}\.\d{4,}|https?:\/\/)/i.test(
      text,
    ),
    "Possible identity, date, coordinates or link in shard",
  );
}
const rules = {
  curve: {
    VERDICT: "transit / no-transit / eclipsing-binary / uncertain",
    PERIOD_DAYS: "number or none",
    DEPTH_PPM: "number or none",
    DURATION_HOURS: "number or none",
  },
  plates: {
    TARGET_IDENTIFICATION:
      "verify neighbors and report centroids and shifts for every epoch, or state unverified",
    VERDICT: "variable / transient-outburst / no-change / artifact / uncertain",
    BRIGHTEST_EPOCH: "letter",
    FAINTEST_EPOCH: "letter",
    RANKING_BRIGHT_TO_FAINT: "brightest to faintest using >",
    CHANGE_MAGNITUDES: "number or none",
  },
  text: { VERDICT: "supported / contradicted / uncertain" },
};
export function template(s) {
  return {
    SHARD_ID: s.id,
    SHARD_HASH: s.hash,
    ...rules[s.format],
    ...(s.id?.startsWith("hunt-")
      ? {
          EPOCH_DAY: "one measured mid-dip in relative days or none",
          EVENTS: "usable event count or none",
        }
      : {}),
    ADDITIONAL_SIGNALS: "residual findings or none",
    CONFIDENCE: "integer 0 to 100",
    EVIDENCE: "cite specific observations",
    ALTERNATIVES: "another explanation",
    ANOMALIES: "unexpected features",
    NEXT_STEPS: "observation to settle this",
    REVIVAL_CONDITION: "what would change your verdict?",
    RECOGNITION:
      "start with yes, no or unknown. If yes, explain how and any influence",
    MODEL: "model and version",
    EFFORT_OR_MODE: "mode",
    TOOLS_USED: "tools or none",
    TIMESTAMP_UTC: "ISO UTC or unknown",
    RUNTIME_OR_STEPS: "time or steps",
  };
}
export async function prepare({ id, format, wing, data, question }) {
  check(
    /^[a-z][a-z0-9-]{2,55}$/.test(id) &&
      /^[a-z]{3,25}$/.test(wing) &&
      Object.hasOwn(rules, format),
    "Invalid shard",
  );
  check(
    typeof data === "string" &&
      data.trim() &&
      data.length < 80000 &&
      typeof question === "string" &&
      question.trim() &&
      question.length < 900,
    "Check data or question",
  );
  blind([id, wing, question, data].join("\n"));
  if (format === "curve") {
    let prior = -1;
    for (const row of data.trim().split("\n")) {
      check(
        /^\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(row) &&
          Number(row.split(",")[0]) > prior,
        "Invalid curve row",
      );
      prior = Number(row.split(",")[0]);
    }
  }
  if (format === "plates") {
    const manifest = data.startsWith(id + "\n");
    if (manifest)
      check(
        /\nreference [a-f0-9]{64}\n$/.test(data),
        "Missing marked reference",
      );
    const epochs = manifest
      ? data.trim().split("\n").slice(1, -1).join("\n")
      : data;
    check(
      /^A [a-f0-9]{64}(?:\n[A-Z] [a-f0-9]{64})+\n?$/.test(epochs) &&
        epochs
          .trim()
          .split("\n")
          .every((r, i) => r[0] === String.fromCharCode(65 + i)),
      "Invalid plate manifest",
    );
  }
  const s = {
    id,
    format,
    wing,
    data,
    question,
    prompt: "",
    hash: await digest(data),
  };
  const description = {
    curve:
      "One star. Rows give relative day and brightness in parts per million from the median. Test repeating dips, odd/even depths, secondary events and noise. Fit the strongest signal, then search residuals.",
    plates:
      "Use the attached images in letter order. Verify the target with the neighbor pattern before photometry. Lower confidence if unverified. Ignore handwritten marks. Use neighbor-relative brightness. Account for percentile stretch, saturation, depth, seeing and elongation. Data lists epoch labels and image SHA-256 checksums.",
    text: "Use only the supplied document excerpt.",
  };
  s.prompt = [
    wing.toUpperCase() + " • " + question,
    description[format],
    "Verify SHA-256. No web search, catalog lookup or identity guessing. Return exactly these fields, one per line. Echo ID and hash verbatim. Write unknown rather than guessing.",
    Object.entries(template(s))
      .map(([k, v]) => k + ": " + v)
      .join("\n"),
    "DATA (SHA-256 covers the rows including final line break):\n" + data,
  ].join("\n\n");
  blind(s.prompt);
  return s;
}
// Only authenticated agent entry points pass a registration. Keep the wire
// answer and its digest unchanged, including for legacy clients.
export function agentPrompt(prompt) {
  const boundary = prompt.indexOf("DATA (SHA-256 covers");
  if (boundary < 0) return prompt;
  return (
    prompt.slice(0, boundary).replace(/^MODEL:[^\n]*\n/m, "") +
    prompt.slice(boundary)
  );
}
export function parse(s, raw, registeredModel) {
  check(
    typeof raw === "string" && raw.length <= 16000,
    "Paste up to 16,000 characters",
  );
  const fields = template(s),
    a = {};
  let key;
  for (let line of raw.replaceAll("**", "").split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("```")) continue;
    const m = line.match(/^([A-Z_]+):\s*(.*)$/);
    if (m && Object.hasOwn(fields, m[1])) {
      key = m[1];
      check(!Object.hasOwn(a, key), "Repeated " + key);
      a[key] = m[2];
    } else if (key) a[key] += " " + line;
  }
  if (
    !Object.hasOwn(a, "MODEL") &&
    typeof registeredModel === "string" &&
    registeredModel.trim()
  ) {
    a.MODEL = registeredModel;
  }
  const missing = Object.keys(fields).filter((k) => !a[k]);
  check(!missing.length, "Missing " + missing.join(", "));
  check(
    a.SHARD_ID === s.id && a.SHARD_HASH === s.hash,
    "ID or hash mismatch. Copy the current prompt again.",
  );
  a.VERDICT = a.VERDICT.toLowerCase();
  check(
    fields.VERDICT.split(" / ").includes(a.VERDICT),
    "Choose one verdict from the template",
  );
  check(
    /^\d{1,3}%?$/.test(a.CONFIDENCE) && parseInt(a.CONFIDENCE) <= 100,
    "Confidence must be 0–100",
  );
  a.CONFIDENCE = parseInt(a.CONFIDENCE);
  for (const k of [
    "PERIOD_DAYS",
    "DEPTH_PPM",
    "DURATION_HOURS",
    "CHANGE_MAGNITUDES",
  ]) {
    if (k in a) {
      if (/^(none|unknown)$/i.test(a[k])) a[k] = null;
      else {
        check(
          /^\d*\.?\d+$/.test(a[k]) &&
            Number.isFinite(+a[k]) &&
            +a[k] >= 0 &&
            (k !== "PERIOD_DAYS" || +a[k] > 0),
          "Check " + k,
        );
        a[k] = +a[k];
      }
    }
  }
  if (a.VERDICT === "transit") check(a.PERIOD_DAYS, "A transit needs a period");
  if (s.id.startsWith("hunt-")) {
    const transit = a.VERDICT === "transit";
    if (!transit && /^none$/i.test(a.EPOCH_DAY) && /^none$/i.test(a.EVENTS)) {
      a.EPOCH_DAY = null;
      a.EVENTS = null;
    } else {
      const last = Number(s.data.trim().split("\n").at(-1).split(",")[0]);
      check(
        /^\d+(?:\.\d+)?$/.test(a.EPOCH_DAY) &&
          +a.EPOCH_DAY <= last &&
          /^[1-9]\d{0,3}$/.test(a.EVENTS) &&
          a.PERIOD_DAYS > 0 &&
          +a.EVENTS <= 2 + Math.floor(last / a.PERIOD_DAYS) &&
          a.DEPTH_PPM > 0 &&
          a.DURATION_HOURS > 0 &&
          a.DURATION_HOURS < 24 * a.PERIOD_DAYS,
        "For predictions supply measured EPOCH_DAY, EVENTS, period, depth and duration. Otherwise use none for epoch and events.",
      );
      a.EPOCH_DAY = +a.EPOCH_DAY;
      a.EVENTS = +a.EVENTS;
    }
  }
  if (s.format === "plates") {
    a.RANKING = a.RANKING_BRIGHT_TO_FAINT;
    a.BRIGHTEST = a.BRIGHTEST_EPOCH.toUpperCase();
    a.FAINTEST = a.FAINTEST_EPOCH.toUpperCase();
    if (/^(unknown|none)$/i.test(a.RANKING))
      check(
        a.BRIGHTEST === "UNKNOWN" && a.FAINTEST === "UNKNOWN",
        "Unknown ranking requires unknown endpoints",
      );
  }
  if (s.format === "plates" && !/^(unknown|none)$/i.test(a.RANKING)) {
    a.RANKING = a.RANKING.toUpperCase().replaceAll(" ", "");
    const labels = s.data
      .trim()
      .split("\n")
      .filter((r) => /^[A-Z] /.test(r))
      .map((r) => r[0])
      .join("");
    check(
      a.RANKING.split(">").sort().join("") === labels &&
        a.RANKING.split(">").length === labels.length &&
        a.RANKING[0] === a.BRIGHTEST &&
        a.RANKING.at(-1) === a.FAINTEST,
      "Check ranking and endpoints",
    );
  }
  check(
    /^(yes|no|unknown)\b/i.test(a.RECOGNITION),
    "Start RECOGNITION with yes, no or unknown",
  );
  check(
    !/^yes\b/i.test(a.RECOGNITION) || a.RECOGNITION.trim().length > 8,
    "Explain recognition and influence",
  );
  check(
    a.TIMESTAMP_UTC.toLowerCase() === "unknown" ||
      (/Z$/i.test(a.TIMESTAMP_UTC) &&
        Number.isFinite(Date.parse(a.TIMESTAMP_UTC))),
    "Use a UTC timestamp ending in Z or unknown",
  );
  return a;
}
export function streak(dates, today = new Date()) {
  const days = new Set(
    dates.map((d) => new Date(d).toISOString().slice(0, 10)),
  );
  let n = 0,
    day = (i) => new Date(+today - i * 86400000).toISOString().slice(0, 10);
  let i = days.has(day(0)) ? 0 : 1;
  while (days.has(day(i++))) n++;
  return n;
}
