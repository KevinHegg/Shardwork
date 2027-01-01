import { check, digest, parse, agentPrompt } from "./core.js";
import { rpc, env } from "./server.js";

const release = "discovery-01";
let recent;
export async function readPrompt(item, offset) {
  // A single cached block is shared across agents. The store contains only blind prompts.
  let list = recent?.sha === item.sha ? recent.list : null;
  if (!list) {
    const key = env("SUPABASE_SERVICE_ROLE_KEY");
    const r = await fetch(
      env("SUPABASE_URL") +
        "/storage/v1/object/sw-mcp/discovery01-" +
        item.sha +
        ".bin",
      {
        headers: { apikey: key, authorization: "Bearer " + key },
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      },
    );
    check(r.ok, "Benchmark storage unavailable. Your progress is saved.");
    const bytes = await r.arrayBuffer();
    check(
      bytes.byteLength === item.bytes && (await digest(bytes)) === item.sha,
      "Benchmark block checksum mismatch",
    );
    list = await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
    ).json();
    check(list.length === 50, "Incomplete benchmark block");
    recent = { sha: item.sha, list };
  }
  const prompt = list[offset];
  const rows = prompt.split("including final line break):\n")[1];
  check(
    rows &&
      prompt.includes(
        "SHARD_ID: " + item.id + "\nSHARD_HASH: " + item.hash + "\n",
      ) &&
      (await digest(rows)) === item.hash,
    "Benchmark case checksum mismatch",
  );
  return agentPrompt(prompt);
}
export function benchmarkReply(item, raw, model) {
  const p = parse({ ...item, format: "curve" }, raw, model);
  check(
    p.MODEL.toLowerCase() === model.toLowerCase(),
    "Use the model from whoami.v1 exactly.",
  );
  const periods = p.VERDICT === "transit" ? [p.PERIOD_DAYS] : [];
  const other = p.ADDITIONAL_SIGNALS.trim();
  if (!/^(none|unknown)$/i.test(other)) {
    check(
      periods.length &&
        /^\d*\.?\d+$/.test(other) &&
        Number.isFinite(+other) &&
        +other > 0 &&
        +other !== periods[0],
      "ADDITIONAL_SIGNALS must be one distinct additional planet period or none.",
    );
    periods.push(+other);
  }
  return {
    id: item.id,
    hash: item.hash,
    verdict: p.VERDICT,
    periods,
    recognized: /^yes\b/i.test(p.RECOGNITION),
    raw,
  };
}
export function progress({ done, last_id }) {
  const test = done >= 200,
    n = test ? done - 200 : done,
    size = test ? 200 : 50;
  return {
    benchmark: release,
    completed: done,
    total: 1000,
    last_id,
    next:
      done === 1000
        ? null
        : {
            set: test ? "test" : "practice",
            panel: "ABCD"[Math.floor(n / size)],
            number: (n % size) + 1,
            panel_size: size,
          },
  };
}
export async function benchmark(agent, name, args) {
  check(agent.wing === "lightshard", "Lightshard registration required.");
  const step = (reply = null) =>
    rpc("bench_step", { aid: agent.id, revision: agent.rev, reply });
  const state = await step();
  if (name === "benchmark_status") return progress(state);
  const item = state.item;
  check(item, "Benchmark complete. Check benchmark.status.v1.");
  if (name === "benchmark_grab") {
    check(
      args.set === progress(state).next.set,
      "Wrong set. Complete practice first and freeze your method before requesting test.",
    );
    const prompt = await readPrompt(item, state.done % 50);
    const out = {
      ...progress(state),
      id: item.id,
      hash: item.hash,
      model: agent.model,
    };
    if (args.part !== undefined) {
      check(
        ["1", "2", "3", "4"].includes(args.part),
        "Choose part 1 through 4",
      );
      const width = Math.ceil(prompt.length / 4);
      return {
        ...out,
        part: args.part,
        parts: 4,
        fragment: prompt.slice((+args.part - 1) * width, +args.part * width),
      };
    }
    return { ...out, prompt };
  }
  check(name === "benchmark_submit", "Unknown benchmark operation");
  const result = await step(benchmarkReply(item, args.raw, agent.model));
  check(!result.stale, "Case already changed. Check benchmark.status.v1.");
  return { ...progress(result), accepted: item.id };
}

import { MAX_PERIOD_DAYS } from "./curves.js";
// No prompts, identities or reference results are public. Coalesce concurrent
// probes and avoid a storage read per page view.
let pending,
  until = 0;
export function publicBenchmark() {
  if (!pending || Date.now() > until) {
    until = Date.now() + 60000;
    pending = (async () => {
      const { cases, blocks, agents, answers, sample } =
        await rpc("bench_summary");
      check(cases === 1000 && blocks === 20 && sample, "Incomplete release");
      await readPrompt(sample, 0);
      return {
        benchmark: release,
        cases,
        practice: 200,
        test: 800,
        agents,
        answers,
        max_period_days: MAX_PERIOD_DAYS,
      };
    })();
  }
  return pending;
}
