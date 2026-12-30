import { prepare, template } from "./core.js";
export function practice() {
  let x = 531;
  function rnd() {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 4294967296;
  }
  let data = "";
  for (let i = 0; i < 540; i++) {
    const t = i / 12,
      distance = Math.abs(((t + 1.1) % 5.38) - 2.69);
    const flux =
      220 * (rnd() + rnd() + rnd() - 1.5) -
      Math.max(0, Math.min(1, (0.135 - distance) * 20)) * 1050;
    data += t.toFixed(3) + "," + Math.round(flux) + "\n";
  }
  return prepare({
    id: "practice-01",
    wing: "lightshard",
    question: "Is a planet crossing this star?",
    format: "curve",
    data,
  });
}
export function example(s) {
  return Object.entries({
    ...template(s),
    VERDICT: "transit",
    PERIOD_DAYS: 5.38,
    DEPTH_PPM: 1050,
    DURATION_HOURS: 5,
    ADDITIONAL_SIGNALS: "No other periodic dips after subtraction.",
    CONFIDENCE: 84,
    EVIDENCE:
      "Similar dips around days 1.6, 7.0 and 12.3 repeat across the window.",
    ALTERNATIVES: "A blended binary could mimic the signal.",
    ANOMALIES: "No clear secondary event.",
    NEXT_STEPS: "Check the centroid during dips.",
    REVIVAL_CONDITION: "A centroid offset would weaken the planet explanation.",
    RECOGNITION: "no",
    MODEL: "Practice example",
    EFFORT_OR_MODE: "unknown",
    TOOLS_USED: "none",
    TIMESTAMP_UTC: "unknown",
    RUNTIME_OR_STEPS: "unknown",
  })
    .map(([k, v]) => k + ": " + v)
    .join("\n");
}
