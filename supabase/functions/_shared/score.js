const blind = (r) => /^no\b/i.test(r.parsed.RECOGNITION);
export function mark(run, key) {
  if (!key || !blind(run)) return null;
  const p = run.parsed;
  return (
    p.VERDICT === key.verdict &&
    (!key.period || Math.abs(p.PERIOD_DAYS / key.period - 1) <= 0.01) &&
    (!key.brightest || p.BRIGHTEST === key.brightest) &&
    (!key.ranking || p.RANKING === key.ranking)
  );
}
export function resolvability(x) {
  const checks = {
    snr: x.snr >= 7 && x.snr <= 30,
    events: x.events >= 3,
    binning: x.binning ?? null,
    blindRecovery: x.blindBLS ?? null,
    flags: x.clear === true,
    bright: x.bright === true,
    archive: x.extension === true,
    unassigned: x.noFollowup ?? null,
    ambiguous: x.midRange === true,
  };
  return {
    checks,
    score: Object.values(checks).filter(Boolean).length,
    preferred: Object.values(checks).every(Boolean),
  };
}
export function consensus(runs, calibration = []) {
  const groups = [];
  runs = runs.filter((r) => !r.flagged);
  const counts = new Map();
  for (const r of runs) counts.set(r.family, (counts.get(r.family) || 0) + 1);

  for (const r of [...runs].sort(
    (a, b) => (a.parsed.PERIOD_DAYS || 0) - (b.parsed.PERIOD_DAYS || 0),
  )) {
    const p = r.parsed,
      t = p.PERIOD_DAYS || 0;
    let g = groups.find(
      (g) =>
        g.verdict === p.VERDICT &&
        g.ranking === p.RANKING &&
        (t === g.t || (g.t && t / g.t <= 1.01)),
    );
    if (!g) {
      g = {
        verdict: p.VERDICT,
        t,
        ranking: p.RANKING,
        weight: 0,
        periods: 0,
        confidence: 0,
        families: new Set(),
        count: 0,
        max: t,
      };
      groups.push(g);
    }
    const c = calibration.find(
      (x) => x.player === r.player && x.model === r.model,
    );
    const accuracy =
      ((c?.quality != null ? c.quality * c.attempts : c?.hits || 0) + 1) /
      ((c?.attempts || 0) + 2);
    const weight = (accuracy * (blind(r) ? 1 : 0.15)) / counts.get(r.family);
    g.count++;
    g.weight += weight;
    g.periods += weight * t;
    g.max = t;
    g.confidence += weight * Math.min(p.CONFIDENCE / 100, accuracy);
    if (
      c?.attempts > 0 &&
      accuracy > 0.55 &&
      blind(r) &&
      r.family &&
      r.family !== "Other"
    )
      g.families.add(r.family);
  }
  groups.sort((a, b) => b.weight - a.weight);
  const g = groups[0];
  if (!g)
    return {
      verdict: "no runs",
      agreement: 0,
      score: 0,
      followup: true,
      escalate: false,
    };
  const agreement = g.weight / groups.reduce((s, c) => s + c.weight, 0);
  const consistency = g.t ? 1 - (g.max / g.t - 1) * 20 : 1;
  const score = (agreement * consistency * g.confidence) / g.weight;
  const escalate =
    g.families.size >= 2 && g.verdict !== "uncertain" && score >= 0.55;
  return {
    verdict: g.verdict,
    ranking: g.ranking,
    period: g.periods / g.weight || null,
    agreement,
    score,
    escalate,
    families: g.families.size,
    followup: groups.length > 1 || g.verdict === "uncertain",
    clusters: groups.map((x) => ({
      verdict: x.verdict,
      period: x.periods / x.weight || null,
      ranking: x.ranking,
      count: x.count,
    })),
  };
}

export function similar(a, b) {
  const grams = (s) => {
    const w = s.toLowerCase().match(/[a-z0-9]+/g) || [];
    return new Set(w.slice(3).map((_, i) => w.slice(i, i + 4).join(" ")));
  };
  const x = grams(a),
    y = grams(b);
  return (
    x.size >= 4 &&
    [...x].filter((g) => y.has(g)).length / Math.max(x.size, y.size) > 0.8
  );
}
export function grade(run, key, prior = []) {
  const p = run.parsed,
    flags = [],
    rubric = key?.rubric || {};
  if (prior.some((r) => similar(p.EVIDENCE, r.parsed.EVIDENCE)))
    flags.push("similar evidence");
  const stamp = Date.parse(p.TIMESTAMP_UTC);
  if (
    stamp > Date.parse(run.created_at) + 300000 ||
    stamp < Date.parse(run.grabbed) - 300000
  )
    flags.push("timestamp");
  if (run.bound && p.MODEL.toLowerCase() !== run.model.toLowerCase())
    flags.push("model mismatch");
  if (
    key?.period &&
    p.PERIOD_DAYS === key.period &&
    String(key.period).split(".")[1]?.length >= 7
  )
    flags.push("catalog precision");
  const verified =
    !p.TARGET_IDENTIFICATION ||
    (!/unknown|unverified|unable|not verified/i.test(p.TARGET_IDENTIFICATION) &&
      /\d/.test(p.TARGET_IDENTIFICATION) &&
      /neighbo|control|centroid|registration/i.test(p.TARGET_IDENTIFICATION));
  const control = Boolean(key?.verdict) && rubric.control !== false;
  const truth =
    key?.verdict === "eclipsing-binary" ? "no-transit" : key?.verdict;
  const matched =
    (p.VERDICT === "eclipsing-binary" ? "no-transit" : p.VERDICT) === truth;
  const tests = {};
  if (key?.period && truth === "transit") {
    tests.period =
      Math.abs(p.PERIOD_DAYS / key.period - 1) <=
      (rubric.periodTolerance ?? 0.01);
    if (key.depth)
      tests.depth =
        Math.abs(p.DEPTH_PPM / key.depth - 1) <= (rubric.depthTolerance ?? 0.5);
    if (key.duration)
      tests.duration =
        Math.abs(p.DURATION_HOURS / key.duration - 1) <=
        (rubric.durationTolerance ?? 0.5);
  }
  if (key?.brightest) tests.anchor = p.BRIGHTEST === key.brightest;
  if (key?.ranking) {
    const expected = key.ranking.split(">"),
      actual = p.RANKING?.split(">") || [];
    const diff = expected.filter((x, i) => x !== actual[i]);
    tests.ranking =
      !diff.length ||
      (diff.length === 2 &&
        expected.indexOf(diff[1]) - expected.indexOf(diff[0]) === 1 &&
        expected[0] === actual[0] &&
        expected.at(-1) === actual.at(-1) &&
        rubric.adjacentSwaps === 1);
  }
  const eligible = control && blind(run);
  const correct = eligible
    ? matched &&
      verified &&
      !flags.length &&
      Object.values(tests).every(Boolean)
    : null;
  const conf = p.CONFIDENCE / 100;
  const over =
    p.CONFIDENCE > (rubric.confidenceCap ?? 90) &&
    (!control ||
      !verified ||
      (p.TARGET_IDENTIFICATION &&
        !/flux|aperture|photometr|ratio/i.test(p.EVIDENCE)));
  let points =
    eligible && matched && verified && !flags.length
      ? 1 - (truth === "uncertain" ? (conf - 0.5) ** 2 : (1 - conf) ** 2)
      : eligible
        ? 0.25 * (1 - conf ** 2)
        : 0;
  if (!blind(run) || flags.length) points = 0;
  if (eligible && matched && !correct) points *= 0.4;
  if (over) points *= 0.7;
  return {
    correct,
    points,
    flags,
    explanation: {
      verified,
      recognized: !blind(run),
      tests,
      overconfident: !!over,
    },
  };
}
export function commonFindings(runs) {
  const matches = {};
  for (const k of ["NEXT_STEPS", "REVIVAL_CONDITION", "ANOMALIES"]) {
    const seen = new Set();
    for (const r of runs) {
      const s = r.parsed[k]?.trim();
      if (!s || s.length < 12 || /^(none|unknown|nothing|no )/i.test(s))
        continue;
      if (seen.has(s.toLowerCase()) || [...seen].some((v) => similar(v, s)))
        (matches[k] ??= []).push(s);
      seen.add(s.toLowerCase());
    }
  }
  return matches;
}
