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
    binning: x.blindBLS === true,
    flags: x.clear === true,
    bright: x.bright === true,
    archive: x.extension === true,
    unassigned: x.noFollowup === true,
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
    const accuracy = ((c?.hits || 0) + 1) / ((c?.attempts || 0) + 2);
    const weight = accuracy * (blind(r) ? 1 : 0.15);
    g.count++;
    g.weight += weight;
    g.periods += weight * t;
    g.max = t;
    g.confidence += weight * Math.min(p.CONFIDENCE / 100, accuracy);
    if (blind(r) && r.family && r.family !== "Other") g.families.add(r.family);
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
