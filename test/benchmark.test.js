import { restClient } from "./rest-client.js";
import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { digest, template } from "../docs/core.js";
import { sign } from "../supabase/functions/_shared/access.js";
import { progress } from "../supabase/functions/_shared/benchmark.js";
import { blindBLS } from "../supabase/functions/_shared/curves.js";
import { normalize } from "../supabase/functions/_shared/archive.js";

test("Long periods are eligible and the full orbit beats its half", () => {
  for (const days of [14.375, 18.684, 25]) {
    const data = Array.from({ length: 3400 }, (_, i) =>
      [
        i / 32,
        (i / 32 + 0.1) % days < 0.26
          ? -1100
          : Math.round(40 * Math.sin(i * 2.75)),
      ].join(","),
    ).join("\n");
    const p = blindBLS(data, false, 0.75).peaks[0];
    assert(Math.abs(p.period / days - 1) < 0.01);
  }
  assert.equal(
    normalize("mystery", {
      source: "ZTF",
      id: "211",
      period_days: 25,
      duration_hours: 4,
    }).period_days,
    25,
  );
  assert.throws(() =>
    normalize("mystery", {
      source: "Gaia",
      id: "211",
      period_days: 25.01,
      duration_hours: 4,
    }),
  );
  assert.equal(progress({ done: 49 }).next.number, 50);
  assert.equal(progress({ done: 50 }).next.panel, "B");
  assert.equal(progress({ done: 200 }).next.set, "test");
  assert.equal(progress({ done: 999 }).next.panel, "D");
  assert.equal(progress({ done: 1000 }).next, null);
});
test("Discovery 01 private MCP, separate cursors, validation, retry, comparison and isolation", async (t) => {
  const pg = new PGlite(),
    uid = crypto.randomUUID(),
    base = "https://example.invalid",
    real = globalThis.fetch;
  let handle;
  globalThis.Deno = {
    serve: (fn) => (handle = fn),
    env: { get: (k) => (k === "SUPABASE_URL" ? base : "") },
  };
  t.after(async () => {
    globalThis.fetch = real;
    delete globalThis.Deno;
    await pg.close();
  });
  await import(
    process.env.SW_TEST_BUNDLE || "../supabase/functions/agents/index.ts"
  );
  const rows = async (q, ...args) => (await pg.query(q, args)).rows;
  const one = async (...a) => Object.values((await rows(...a))[0])[0];
  await pg.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values ('${uid}');create function auth.uid() returns uuid language sql as $$select null::uuid$$;`,
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await pg.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  const id = "ls-0123456789abcd0123",
    data =
      Array.from({ length: 500 }, (_, i) =>
        [i / 20, i % 60 < 4 ? -980 : Math.round(25 * Math.sin(i * 1.33))].join(
          ",",
        ),
      ).join("\n") + "\n",
    hash = await digest(data);
  const prompt =
    "SHARD_ID: " +
    id +
    "\nSHARD_HASH: " +
    hash +
    "\nDATA (SHA-256 covers the rows including final line break):\n" +
    data;
  const block = gzipSync(JSON.stringify(Array(50).fill(prompt))),
    sha = await digest(block);
  await rows("insert into sw_bench_blocks values(1,$1,$2)", sha, block.length);
  await rows(
    "insert into sw_bench_cases values(1,$1,$2,'companion','{3,8}','{3}'),(2,'ls-987654321012345678',repeat('9',64),'noise','{}','{}')",
    id,
    hash,
  );
  for (const role of ["anon", "authenticated"]) {
    await pg.exec("set role " + role);
    for (const query of [
      "select * from sw_bench_cases",
      "select * from sw_bench_answers",
      "select sw_bench_dashboard()",
      "select sw_bench_summary()",
      "select sw_bench_step(null,1)",
    ])
      await assert.rejects(rows(query));
    await pg.exec("reset role");
  }
  await pg.exec("set role service_role");
  const [root] = await rows("select * from sw_root");
  const people = await rows(
    "insert into sw_agents(sponsor,role,model,family,name,wing,status) values ($1,'curator','Muse','Meta','Finch','lightshard','active'),($1,'player','Claude','Anthropic','A','lightshard','trial') returning *",
    uid,
  );
  globalThis.fetch = async (url, opt) => {
    const p = new URL(url).pathname.split("/").at(-1),
      r = Response.json;
    if (p === "sw_agents")
      return r(
        people.filter(
          (a) => a.id === new URL(url).searchParams.get("id").slice(3),
        ),
      );
    if (p === "sw_root") return r([root]);
    if (p === "sw_agent_log") return r([]);
    if (p === "sw_limit") return r(true);
    if (p === "sw_bench_step") {
      const a = JSON.parse(opt.body);
      return r(
        await one("select sw_bench_step($1,$2,$3)", a.aid, a.revision, a.reply),
      );
    }
    if (p === "discovery01-" + sha + ".bin") return new Response(block);
    if (p === "sw_bench_summary")
      return r({
        ...(await one("select sw_bench_summary()")),
        cases: 1000,
        blocks: 20,
      });
    throw Error("Unexpected route " + p);
  };
  const rest = await restClient(base);
  for (const a of people) {
    const { token } = await sign(a, root);
    const run = async (op, args = {}) => {
      const resp = await handle(
        new Request(base + "/functions/v1/agents", {
          method: "POST",
          headers: { authorization: "Bearer " + token },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "tools/call",
            id: 1,
            params: {
              name:
                op === "analyze"
                  ? "analyze_curve.v1"
                  : "benchmark." + op + ".v1",
              arguments: args,
            },
          }),
        }),
      );
      const msg = await resp.json();
      if (msg.error) throw Error(msg.error.message);
      return JSON.parse(msg.result.content[0].text);
    };
    assert.equal((await run("status")).completed, 0);
    await assert.rejects(run("grab", { set: "test" }));
    const got = await run("grab", { set: "practice" });
    assert.equal(got.prompt, prompt);
    const action = { action: "search", source: "practice" };
    const search = await run("analyze", action);
    assert.equal(search.id, id);
    assert.equal(search.hash, hash);
    assert.equal(search.sha256_verified, true);
    assert.equal(search.final_lf, true);
    assert.ok(search.instructions.includes(hash));
    assert.ok(Math.abs(search.peaks[0].period_days - 3) < 0.01);
    assert.ok(!JSON.stringify(search).includes("companion"));
    assert.equal((await run("status")).completed, 0);
    const combined = await rest("/analysis/curve", token, {
      source: "practice",
      action: "review",
    });
    assert.equal(combined.status, 200);
    assert.equal(combined.body.combined, true);
    assert.equal(combined.body.progress.completed, 0);
    assert.equal(combined.body.researcher.name, a.name);
    assert.equal(combined.body.residual.status, "searched");
    assert.equal(combined.body.hash, hash);
    assert.equal(combined.body.sha256_verified, true);
    assert.ok(combined.body.instructions.includes(id));
    assert.equal(
      combined.body.peaks[0].period_days,
      search.peaks[0].period_days,
    );
    assert.equal((await run("status")).completed, 0);
    await assert.rejects(run("analyze", { action: "review", source: "test" }));
    const measured = await rest("/analysis/curve", token, {
      action: "measure",
      source: "practice",
      id,
      period_days: 3,
      epoch_day: 0.075,
      duration_hours: 4.8,
    });
    assert.equal(measured.status, 200);
    assert.ok(measured.body.measurement.depth_ppm > 900);
    await assert.rejects(run("analyze", { ...action, source: "test" }));
    await assert.rejects(run("analyze", { ...action, id: "other" }));
    await assert.rejects(run("analyze", { ...action, code: "text" }));
    assert.deepEqual(
      (await rest("/benchmark/next?set=practice", token)).body,
      got,
    );
    assert.equal((await rest("/benchmark/next?set=test", token)).status, 409);
    assert.equal(
      (await rest("/benchmark/next?set=practice&part=1", token)).body.fragment,
      prompt.slice(0, Math.ceil(prompt.length / 4)),
    );
    assert(!/targets|companion|baseline|sha"|bytes"/.test(JSON.stringify(got)));
    let pieces = "";
    for (const part of ["1", "2", "3", "4"])
      pieces += (await run("grab", { set: "practice", part })).fragment;
    assert.equal(pieces, got.prompt);
    const raw = Object.entries({
      ...template({ id, hash, format: "curve" }),
      VERDICT: "transit",
      PERIOD_DAYS: "3",
      DEPTH_PPM: "unknown",
      DURATION_HOURS: "unknown",
      ADDITIONAL_SIGNALS: "8",
      CONFIDENCE: "72",
      RECOGNITION: a.role === "player" ? "yes, recognized" : "no",
      TIMESTAMP_UTC: "unknown",
      MODEL: a.model,
    })
      .map((e) => e.join(": "))
      .join("\n");
    for (const bad of [
      raw.replace(hash, "bad"),
      raw.replace(a.model, "other"),
      raw.replace("SIGNALS: 8", "SIGNALS: 3"),
    ])
      await assert.rejects(run("submit", { raw: bad }));
    // Alternate transports, including a stale retry against the other interface.
    const saved =
      a.role === "player"
        ? (
            await rest("/benchmark/submissions", token, {
              raw: raw.replace(/^MODEL:.*\n/m, ""),
            })
          ).body
        : await run("submit", { raw });
    assert.ok(
      (
        await rest("/benchmark/submissions", token, {
          raw: raw.replace(/^MODEL:.*\n/m, ""),
        })
      ).status >= 400,
    );
    assert.equal((await rest("/benchmark/status", token)).body.completed, 1);
    assert.equal(saved.accepted, id);
    await assert.rejects(run("analyze", { ...action, id }));
    await assert.rejects(run("submit", { raw }));
    assert.equal((await run("status")).completed, 1);
  }
  const dash = await one("select sw_bench_dashboard()");
  assert.equal(
    dash.results.find((x) => x.name === "Finch" && x.method === "agent")
      .both_found,
    1,
  );
  assert.equal(
    dash.results.find((x) => x.name === "Finch" && x.method === "detector")
      .recovered,
    1,
  );
  assert.equal(
    dash.results.find((x) => x.name === "A" && x.method === "agent").truth,
    0,
  );
  assert.equal(await one("select count(*)::int from sw_submissions"), 0);
  const pub = await (
    await handle(new Request(base + "/functions/v1/agents/benchmark"))
  ).json();
  assert.deepEqual((await rest("/benchmark")).body, pub);
  assert.deepEqual(pub, {
    benchmark: "discovery-01",
    cases: 1000,
    practice: 200,
    test: 800,
    agents: 2,
    answers: 2,
    max_period_days: 25,
  });
});
