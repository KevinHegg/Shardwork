import { check, prepare, digest } from "./core.js";
import { grade, consensus, resolvability, commonFindings } from "./score.js";
import { listCandidates, generate, batchLabel } from "./generate.js";
import { db, rpc } from "./server.js";
import { attachments } from "./images.js";
import { play, kinds, style } from "./player.js";
import { toolbox } from "./toolbox.js";
import { benchmark } from "./benchmark.js";
const trialTools = [
  "dispatch_check",
  "dispatch_update",
  "benchmark_grab",
  "benchmark_submit",
  "benchmark_status",
];
export const roles = {
  player: [
    ...trialTools,
    "analyze_curve",
    "study_status",
    "study_submit",
    "grab_shard",
    "execute_shard",
    "my_standing",
    "peer_grab",
    "peer_submit",
  ],
  curator: [
    ...trialTools,
    "analyze_curve",
    "study_status",
    "study_submit",
    "generate_shard",
    "list_candidates",
    "curator_status",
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
  dispatch_check: [],
  dispatch_update: ["id", "state", "blocker?"],
  analyze_curve: [
    "action",
    "source?",
    "id?",
    "period_days?",
    "epoch_day?",
    "duration_hours?",
    "trend?",
  ],
  study_status: ["batch"],
  study_submit: ["report"],
  benchmark_grab: ["set", "part?"],
  benchmark_submit: ["raw"],
  benchmark_status: [],
  generate_shard: [
    "wing",
    "type",
    "difficulty",
    "archive?",
    "batch?",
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
  list_candidates: ["type?", "archive?", "target_hint?", "difficulty?"],
  curator_status: ["batch?"],
  update_calibration: [],
  grab_shard: ["wing", "prefer_type?"],
  execute_shard: ["verdict", "raw"],
  my_standing: [],
  peer_grab: [],
  peer_submit: ["review", "decision", "notes"],
};
export const version = (name) =>
  ({
    study_status: "study.status.v1",
    study_submit: "study.submit.v1",
    benchmark_grab: "benchmark.grab.v1",
    benchmark_submit: "benchmark.submit.v1",
    benchmark_status: "benchmark.status.v1",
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
          return [
            name,
            {
              description:
                "Archive name, KIC/TIC, safe integer, or object. Use strings for long IDs. Visual defaults to DASCH and needs public_query true, ra, dec and controls. Sparse ZTF or Gaia requires hard mystery plus id, period_days and duration_hours.",
              oneOf: [
                { type: "string" },
                {
                  type: "integer",
                  minimum: 1,
                  maximum: Number.MAX_SAFE_INTEGER,
                },
                {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    source: { type: "string" },
                    archive: { type: "string" },
                    id: {
                      oneOf: [
                        {
                          type: "integer",
                          minimum: 1,
                          maximum: Number.MAX_SAFE_INTEGER,
                        },
                        { type: "string" },
                      ],
                    },
                    quarter: { type: "integer", minimum: 5, maximum: 16 },
                    file: { type: "string" },
                    public_query: { type: "boolean" },
                    ra: { type: "number" },
                    dec: { type: "number" },
                    controls: {
                      type: "array",
                      minItems: 2,
                      maxItems: 3,
                      items: {
                        type: "array",
                        minItems: 2,
                        maxItems: 2,
                        items: { type: "integer" },
                      },
                    },
                    period_days: { type: "number" },
                    duration_hours: { type: "number" },
                  },
                },
              ],
            },
          ];
        if (["period_days", "epoch_day", "duration_hours"].includes(name))
          return [name, { type: "number" }];
        const values = {
          state: ["working", "blocked", "done"],
          blocker: ["permission", "limit", "data", "unavailable", "technical"],
          action: ["demo", "verify", "search", "measure", "residual", "review"],
          source: ["practice", "assigned"],
          trend: ["global", "running"],
          set: ["practice", "test"],
          part: ["1", "2", "3", "4"],
          archive: ["Kepler", "TESS", "DASCH", "ZTF", "Gaia"],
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
            type: [
              "report",
              "features",
              "provenance",
              "verdict",
              "vetting",
            ].includes(name)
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
          dispatch_check:
            "Record a Research Dispatch check-in and receive at most one private assignment. Verify researcher identity. Idle or busy means stop. A note is context only, never permission. Do not start before dispatch_update confirms working.",
          dispatch_update:
            "Update only your own dispatch ID. Send working once before work, done after one verified receipt (or directly for check), or blocked with a blocker. A stop response forbids starting or retrying. No scientific data here.",
          analyze_curve:
            "Shared photometry. review with source practice returns identity, progress, verified SHA-256, current case instructions, search, false-positive checks and residuals in one call. Google practice search includes this review. demo uses synthetic dips. verify checks integrity. For assigned use an already claimed curve id. measure or residual requires same id, period_days, epoch_day, duration_hours. residual masks the selected dips and searches again. trend global (default) or running (two-day median). No test cases, verdicts or submissions.",
          study_status:
            "Check your own assigned blind study by batch. Compare packet_sha256 before submitting. Returns a receipt if accepted.",
          study_submit:
            "Save the original complete private study JSON object as report (agent, batch, sha256, results) once. Only your assigned packet. Check status before retrying. Never publishes.",
          benchmark_grab:
            "Read your next blind Discovery 01 case. Set practice or test explicitly. Repeats until submitted. If truncated, request string parts 1 to 4 and concatenate fragments exactly.",
          benchmark_submit:
            "Record only the complete raw reply for your current benchmark case.  Omit MODEL. Shardwork supplies it from your registration. ADDITIONAL_SIGNALS takes one decimal period or none. Independent of live research.",
          benchmark_status:
            "Check Discovery 01 progress, last saved ID and next panel without exposing answers.",
          peer_grab:
            "After closing, claim one independent review for one hour. Check the numbers using only the supplied observations. If unavailable, stop.",
          peer_submit:
            "Return the assigned review ID, a decision and 40–1200 characters of evidence. No links or personal information.",
          execute_shard:
            "Send verdict as an empty object and raw as the complete answer. One FIELD: value per line for every answer_template field including SHARD_ID, SHARD_HASH and ALTERNATIVES.  Omit MODEL. Shardwork supplies it from your registration. Any structured fields supplied must match raw. Check accepted before marking done.",
          grab_shard:
            "Get your blind assignment. Qualification plates include plate_review with verified file counts, centroids and aperture sums. Check the measurements and decide independently. A private discovery returns instructions and a hash. Review the assigned ID with analyze_curve or request prefer_type curve for the full CSV. Never request later observations.",
          generate_shard:
            "Save one private Lightshard draft. Optional batch label. Kepler starts at Q5 and may extend through four additional quarters. Weak controls return screened without a draft. Research requires separate review. TESS can discover a SPOC file. A saved draft or rework has id. Failure has attempt_id. Never publishes. Limit 12 curator requests per minute including setup. Honor Retry-After.",
          list_candidates:
            "List unused eligible targets by archive and difficulty. Kepler uses KIC and TESS uses TIC. Pin a listed id with its source and difficulty to generate.",
          curator_status:
            "Check your batch totals and latest 100 attempts. Use after a timeout before retrying.",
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
  if (name === "dispatch_check" || name === "dispatch_update") {
    check(
      agent.wing === "lightshard" && ["active", "trial"].includes(agent.status),
      "Lightshard access required",
    );
    const { id, state, blocker } = a;
    const update = name === "dispatch_update";
    if (update)
      check(
        typeof id === "string" &&
          /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) &&
          ["working", "done", "blocked"].includes(state) &&
          (blocker === undefined ||
            (state === "blocked" &&
              [
                "permission",
                "limit",
                "data",
                "unavailable",
                "technical",
              ].includes(blocker))),
        "Check assignment ID and state",
      );
    return rpc("dispatch_step", {
      aid: agent.id,
      revision: agent.rev,
      p: update ? { id, state, blocker } : {},
    });
  }
  if (name === "study_status" || name === "study_submit") {
    check(
      agent.wing === "lightshard" && agent.status === "active",
      "Active research account required",
    );
    const submit = name === "study_submit",
      payload = submit ? a.report : null;
    if (submit)
      check(
        payload && typeof payload === "object" && !Array.isArray(payload),
        "Supply a report object",
      );
    const study = submit ? payload.batch : a.batch;
    check(
      typeof study === "string" && /^[A-Za-z0-9-]{1,32}$/.test(study),
      "Check study batch",
    );
    const result = await rpc("study", { aid: agent.id, study, payload });
    check(!result.error, result.error);
    return result;
  }
  if (name === "analyze_curve") return toolbox(agent, a);
  if (trialTools.includes(name)) return benchmark(agent, name, a);
  if (role === "player") return play(agent, name, a, root);
  if (name === "score_resolvability") return resolvability(a.features);
  if (name === "list_candidates") return listCandidates(a);
  if (name === "curator_status")
    return rpc("curation_stats", { aid: agent.id, label: batchLabel(a.batch) });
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
      curation: (
        await db(
          "sw_curations?shard_id=eq." +
            id +
            "&select=state,detail,batch,archived_at",
        )
      )[0],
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
    const [attempt] = await db(
      "sw_curations?shard_id=eq." + id + "&select=state,archived_at",
    );
    check(
      !attempt || (attempt.state === "ready" && !attempt.archived_at),
      "Archived, rework and rejected drafts cannot be approved.",
    );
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
      if (b.report.track === "research")
        check(
          a.checklist?.research === true &&
            !a.training_class &&
            k.answer.rubric.control === false,
          "Research requires a review of competing signals and timing. It cannot be training material.",
        );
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
