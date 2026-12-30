import { check, prepare, digest } from "./core.js";
import { grade, consensus, resolvability, commonFindings } from "./score.js";
import { candidates, generate } from "./generate.js";
import { db, rpc } from "./server.js";
import { attachments } from "./images.js";
import { play, kinds, style } from "./player.js";
export const roles = {
  player: [
    "grab_shard",
    "execute_shard",
    "my_standing",
    "peer_grab",
    "peer_submit",
  ],
  curator: [
    "generate_shard",
    "list_candidates",
    "score_resolvability",
    "attach_provenance",
    "draft_followup_shard",
  ],
  scorer: [
    "list_closed_shards",
    "score_submissions",
    "update_calibration",
    "compute_consensus",
    "flag_disagreement",
  ],
  registry: ["draft_registry_entry", "record_prediction", "check_escalation"],
  owner: [
    "review",
    "approve_shard",
    "approve_registry_entry",
    "publish",
    "record_resolution",
  ],
};
const shapes = {
  generate_shard: [
    "wing",
    "type",
    "difficulty",
    "target_hint?",
    "parent_shard_id?",
    "rationale?",
  ],
  draft_followup_shard: ["parent_shard_id", "rationale"],
  attach_provenance: ["id", "provenance"],
  score_resolvability: ["features"],
  draft_registry_entry: ["id", "title", "summary", "links", "vetting"],
  record_prediction: ["id", "prediction"],
  list_closed_shards: [],
  list_candidates: ["type?", "target_hint?"],
  update_calibration: [],
  grab_shard: ["wing", "prefer_type?"],
  execute_shard: ["verdict", "raw"],
  my_standing: [],
  peer_grab: [],
  peer_submit: ["review", "decision", "notes"],
};
export const version = (name) =>
  ({
    generate_shard: "shard.generate.v1",
    grab_shard: "shard.grab.v1",
    peer_grab: "peer.grab.v1",
    peer_submit: "peer.submit.v1",
    execute_shard: "shard.execute.v1",
  })[name] || name + ".v1";
export function toolsFor(role) {
  if (role === "owner") return [];
  return (roles[role] || []).map((tool) => {
    const keys = [...(shapes[tool] || ["id"]), "reason?"];
    const properties = Object.fromEntries(
      keys.map((k) => {
        const name = k.replace("?", "");
        if (name === "links")
          return [name, { type: "array", items: { type: "string" } }];
        if (name === "target_hint")
          return [name, { oneOf: [{ type: "string" }, { type: "object" }] }];
        const values = {
          decision: ["support", "uncertain", "challenge"],
          difficulty: ["easy", "moderate", "hard"],
          wing: ["lightshard"],
          prefer_type: ["curve", "plates"],
          type: [
            "calibration",
            "false_positive_control",
            "mystery",
            "candidate",
            "visual",
            "followup",
          ],
        };
        return [
          name,
          {
            type: ["features", "provenance", "verdict", "vetting"].includes(
              name,
            )
              ? "object"
              : "string",
            ...(values[name] ? { enum: values[name] } : {}),
          },
        ];
      }),
    );
    return {
      name: version(tool),
      description:
        {
          peer_grab:
            "After closing, claim one independent review for one hour. Check the numbers using only the supplied observations. If unavailable, stop.",
          peer_submit:
            "Return the assigned review ID, a decision and 40–1200 characters of evidence. No links or personal information.",
          execute_shard:
            "Submit all fields as verdict plus the matching raw response. Use the declared model name.",
          grab_shard:
            "Get your blind assignment. Analyze only the supplied data and attachments.",
          generate_shard:
            "Create a private draft from archive observations. Never publishes.",
        }[tool] || tool.replaceAll("_", " "),
      inputSchema: {
        type: "object",
        properties,
        required: keys.filter((k) => !k.endsWith("?")),
        additionalProperties: false,
      },
    };
  });
}
const vetted = (v) =>
  v &&
  ["centroid", "odd_even", "secondary", "blend"].every(
    (k) => typeof v[k] === "string" && v[k].trim(),
  );
export async function dispatch(role, name, a, agent, root) {
  check(
    Object.hasOwn(roles, role) && roles[role].includes(name),
    "Role denied",
  );
  if (role === "player") return play(agent, name, a, root);
  if (name === "score_resolvability") return resolvability(a.features);
  if (name === "list_candidates") {
    const history = await db(
      "sw_builds?select=report,resolution&resolution=not.is.null&limit=100",
    );
    const list = await candidates(
      a.type === "false_positive_control"
        ? "false-positive"
        : a.type || "candidate",
      a.target_hint,
      history,
    );
    return {
      ranked: list.map(
        ({ id, catalog, selection, source, period, duration, depth }) => ({
          id,
          catalog,
          selection,
          source,
          period,
          duration,
          depth,
        }),
      ),
      followups: await db(
        "sw_tasks?status=eq.queued&select=parent,reasons,predictions",
      ),
    };
  }
  if (name === "generate_shard") return generate(agent, a);
  if (name === "draft_followup_shard")
    return generate(agent, {
      ...a,
      type: "followup",
      wing: agent.wing,
      difficulty: "hard",
    });
  if (name === "list_closed_shards") {
    await rpc("close");
    return db(
      "sw_shards?status=eq.closed&wing=eq." +
        agent.wing +
        "&select=id,wing,format",
    );
  }
  if (name === "update_calibration") {
    await rpc("refresh");
    return { updated: true };
  }
  const { id } = a;
  check(
    typeof id === "string" && /^[a-z][a-z0-9-]{2,55}$/.test(id),
    "Check shard ID",
  );
  const path = "?shard_id=eq." + id,
    get = async (t) => (await db("sw_" + t + path))[0];
  const patch = async (route, body) => {
    const rows = await db(route, body, "PATCH");
    check(rows.length === 1, "Invalid state transition");
    return { id, updated: true };
  };
  const s = (await db("sw_shards?id=eq." + id))[0];
  check(
    s && (role === "owner" || s.wing === agent.wing),
    "Missing shard or wing scope",
  );
  const change = (from, body) =>
    patch("sw_shards?id=eq." + id + "&status=eq." + from, body);
  if (name === "attach_provenance") {
    check(
      s.status === "draft" && a.provenance && typeof a.provenance === "object",
      "Draft required",
    );
    return patch("sw_builds" + path + "&builder=eq." + agent.id, {
      additional_provenance: a.provenance,
    });
  }
  if (name === "review") {
    const build = await get("builds");
    return {
      shard: s,
      build,
      sealed: await get("sealed_keys"),
      registry: await get("registry"),
      consensus: await get("consensus"),
      images: build?.files.length
        ? await attachments({ ...s, closes: null }, build.files, false)
        : [],
    };
  }
  if (name === "record_resolution") {
    check(
      s.status === "scored" && typeof a.resolved === "boolean" && a.evidence,
      "Closed review and evidence required",
    );
    return patch("sw_builds" + path, {
      resolution: { resolved: a.resolved, evidence: a.evidence },
    });
  }
  if (name === "approve_shard" || name === "publish") {
    const b = await get("builds"),
      k = await get("sealed_keys"),
      verified = await prepare(s);
    check(
      b?.report.passed &&
        b.report.hash === verified.hash &&
        s.hash === verified.hash &&
        verified.prompt === s.prompt &&
        k?.answer?.rubric &&
        k.provenance?.blind,
      "Review the generation report",
    );
    if (s.format === "plates")
      await attachments({ ...s, closes: null }, b.files);
    if (name === "approve_shard") {
      check(
        s.status === "draft" &&
          a.hash === s.hash &&
          [
            "selection",
            "blind",
            "identity",
            "images",
            "rubric",
            "portfolio",
          ].every((k) => a.checklist?.[k] === true),
        "Complete review for this hash",
      );
      if (a.training_class)
        check(
          kinds.includes(a.training_class) && k.answer.rubric.control,
          "Only approved known controls may enter training",
        );
      await patch("sw_builds" + path + "&checklist=is.null", {
        checklist: a.checklist,
        training_class: a.training_class || null,
      });
      return change("draft", { status: "approved" });
    }
    const start = Date.parse(a.opens);
    check(
      !b.training_class && start >= Date.now() - 60000 && a.hash === s.hash,
      "Check reviewed hash and start time",
    );
    return change("approved", {
      status: "published",
      opens: new Date(start).toISOString(),
      closes: new Date(start + 86400000).toISOString(),
    });
  }
  check(["closed", "scored"].includes(s.status), "Shard must be closed");
  if (name === "flag_disagreement") {
    if (!(await db("sw_tasks?parent=eq." + id).then((x) => x.length)))
      await db("sw_tasks", {
        parent: id,
        reasons: [a.reason || "Manual disagreement"],
      });
    return patch("sw_consensus" + path, { followup: true });
  }
  if (name === "compute_consensus" || name === "score_submissions") {
    check(s.status === "closed", "Already scored");
    const runs = await db(
      "sw_submissions" +
        path +
        "&select=id,player,researcher,model,family,created_at,parsed,sw_grades(points,flags)&order=created_at.asc&limit=1000",
    );
    check(runs.length < 1000, "Batch limit reached. Review before scoring.");
    const control = ["calibration", "false-positive"].includes(s.kind);
    if (name === "score_submissions") {
      const key = (await get("sealed_keys"))?.answer;
      check(!control || key?.verdict, "Missing control key");
      const grabs = await db(
        "sw_grabs" +
          path +
          "&select=agent,grabbed,sw_agents(sponsor,model,fingerprint)",
      );
      const results = {};
      for (const [i, r] of runs.entries()) {
        const grab = grabs.find(
          (g) =>
            (r.researcher
              ? g.agent === r.researcher
              : g.sw_agents.sponsor === r.player) &&
            g.sw_agents.model.toLowerCase() === r.model,
        );
        const baseline = grab?.sw_agents.fingerprint,
          sig = style(r.parsed);
        const result = grade(
          { ...r, grabbed: grab?.grabbed, bound: !!grab },
          control ? key : { ...key, rubric: { control: false } },
          runs.slice(0, i),
        );
        if (
          baseline &&
          sig.words > Math.max(80, baseline.words * 5) &&
          sig.digits < baseline.digits / 5
        ) {
          result.flags.push("style shift");
          result.points = 0;
          if (control) result.correct = false;
        }
        results[r.id] = result;
      }
      await rpc("grade_batch", { sid: id, results });
      return {
        scored: runs.length,
        flagged: Object.values(results).filter((x) => x.flags.length).length,
      };
    }
    for (const r of runs) {
      check(r.sw_grades, "Score submissions first");
      r.flagged = !!r.sw_grades.flags.length;
    }
    const cal = await db(
      "sw_calibration?wing=eq." + s.wing + "&format=eq." + s.format,
    );
    check(cal.length < 1000, "Calibration batch limit reached");
    const report = consensus(runs, cal);
    if (
      control ||
      !["transit", "variable", "transient-outburst"].includes(report.verdict)
    )
      report.escalate = false;
    const common = commonFindings(runs.filter((r) => !r.flagged));
    if (
      !control &&
      runs.length &&
      (report.followup || Object.keys(common).length)
    ) {
      report.followup = true;
      if (!(await db("sw_tasks?parent=eq." + id)).length)
        await db("sw_tasks", {
          parent: id,
          reasons: { clusters: report.clusters, common },
          predictions: runs
            .filter((r) => !r.flagged)
            .map((r) => r.parsed.REVIVAL_CONDITION),
        });
    }
    await rpc("finish", { sid: id, report });
    return report;
  }
  const c = await get("consensus");
  if (name === "check_escalation") return c;
  check(c?.result.escalate, "Requires cross-family consensus");
  if (name === "draft_registry_entry") {
    check(
      a.title &&
        a.summary &&
        Array.isArray(a.links) &&
        a.links.length &&
        a.links.every((l) => new URL(l).protocol === "https:") &&
        vetted(a.vetting),
      "Include HTTPS provenance and vetting",
    );
    const runs = await db(
      "sw_submissions" +
        path +
        "&select=created_at,parsed,sw_players(handle),sw_grades(flags)&order=created_at.asc",
    );
    const credit = runs
      .filter(
        (r) =>
          !r.sw_grades.flags.length &&
          r.parsed.VERDICT === c.result.verdict &&
          /^no\b/i.test(r.parsed.RECOGNITION) &&
          (!c.result.period ||
            Math.abs(r.parsed.PERIOD_DAYS / c.result.period - 1) <= 0.01) &&
          (!c.result.ranking || c.result.ranking === r.parsed.RANKING),
      )
      .map((r) => r.sw_players.handle + " · " + r.created_at)
      .join(", ");
    await db("sw_registry", {
      shard_id: id,
      title: a.title,
      summary: a.summary,
      credit,
      links: a.links,
      packet: {
        status: "candidate",
        hash: s.hash,
        consensus: c.result,
        vetting: a.vetting,
      },
    });
    return { status: "draft" };
  }
  const g = await get("registry");
  check(g && !g.approved_at, "Unpublished entry required");
  if (name === "record_prediction") {
    check(
      typeof a.prediction === "string" && a.prediction.trim(),
      "Prediction required",
    );
    return patch(
      "sw_registry" + path + "&approved_at=is.null&revision=eq." + g.revision,
      {
        predictions: [...g.predictions, a.prediction],
        revision: g.revision + 1,
      },
    );
  }
  check(
    name === "approve_registry_entry" &&
      g.revision === a.revision &&
      a.packet_reviewed &&
      a.language_reviewed &&
      vetted(g.packet.vetting),
    "Review this packet before publication",
  );
  return patch(
    "sw_registry" + path + "&approved_at=is.null&revision=eq." + g.revision,
    { approved_at: new Date().toISOString() },
  );
}
