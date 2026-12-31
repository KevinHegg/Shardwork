import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { restClient } from "./rest-client.js";
import { sign } from "../supabase/functions/_shared/access.js";
import { handler } from "../supabase/functions/_shared/gateway.js";

test("Only assigned agents can file. REST, MCP and owner inbox share locked receipts", async (t) => {
  const db = new PGlite(),
    uid = crypto.randomUUID(),
    base = "https://project.supabase.co";
  const before = globalThis.fetch;
  globalThis.Deno = { env: { get: (k) => (k === "SUPABASE_URL" ? base : "") } };
  t.after(() => {
    globalThis.fetch = before;
    delete globalThis.Deno;
    return db.close();
  });
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;insert into auth.users values ('${uid}');`,
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  const actors = (
    await db.query(
      `insert into sw_agents(sponsor,role,name,model,family,wing,status) values ('${uid}','player','A','m','Other','lightshard','active'),('${uid}','curator','B','m','Other','lightshard','active'),('${uid}','player','B','trialmodel','Other','lightshard','trial') returning *`,
    )
  ).rows;
  const batch = "Trial",
    sha256 = "a".repeat(64),
    labels = ["S1111111111", "S2222222222"],
    digest = createHash("sha256").update(labels.join(",")).digest("hex");
  const report = {
    batch,
    agent: "A",
    sha256,
    results: labels.map((id) => ({
      case: id,
      verdict: "no signal",
      evidence: "dummy",
      predictions: [],
    })),
  };
  for (const [i, a] of actors.slice(0, 2).entries())
    await db.query("insert into sw_study_assignments values ($1,$2,$3,$4,2)", [
      batch,
      a.id,
      i ? "b".repeat(64) : sha256,
      digest,
    ]);
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    for (const query of [
      "select * from sw_contributions",
      "select * from sw_credit_choices",
      "select * from sw_study_assignments",
      "select sw_study(null,'Trial')",
      "select sw_study_inbox('Trial')",
      "select sw_credit_choice(null,'Me')",
    ])
      await assert.rejects(db.query(query));
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  const root = { signing: crypto.randomUUID() + crypto.randomUUID() },
    call = await restClient(base);
  const [one, two, trial] = await Promise.all(
    actors.map(async (a) => (await sign(a, root)).token),
  );
  const logs = [];
  globalThis.fetch = async (url, o) => {
    if (url.includes("/sw_root?")) return Response.json([root]);
    if (url.includes("/sw_agents?"))
      return Response.json(actors.filter((a) => url.endsWith(a.id)));
    if (url.endsWith("/sw_limit")) return Response.json(true);
    if (url.endsWith("/sw_agent_log")) {
      logs.push(o.body);
      return Response.json([]);
    }
    if (url.endsWith("/sw_study")) {
      const { aid, study, payload } = JSON.parse(o.body);
      return Response.json(
        (await db.query("select sw_study($1,$2,$3) v", [aid, study, payload]))
          .rows[0].v,
      );
    }
    throw Error("Unexpected request");
  };
  const status = "/studies/status?batch=" + batch,
    submit = (r, k = one) => call("/studies/reports", k, { report: r });
  const inbox = async () =>
    (await db.query("select sw_study_inbox('Trial') v")).rows[0].v;
  assert.equal((await call(status, one)).body.accepted, false);
  assert.equal(
    (await call("/me", trial)).body.endpoints.some((e) =>
      e.includes("studies"),
    ),
    false,
  );
  for (const k of [trial, two])
    assert.notEqual((await submit(report, k)).status, 200);
  for (const r of [
    { ...report, sha256: "c".repeat(64) },
    { ...report, results: [report.results[0], report.results[0]] },
    { ...report, results: [] },
    { ...report, email: "a@b.com" },
  ])
    assert.notEqual((await submit(r)).status, 200);
  const receipt = (await submit(report)).body;
  assert.ok(receipt.accepted && receipt.receipt);
  assert.deepEqual((await submit(report)).body, receipt);
  assert.equal((await submit({ ...report, results: [] })).status, 409);
  assert.equal((await inbox()).reports, null);
  assert.deepEqual((await call(status, one)).body, receipt);
  const second = { ...report, agent: "B", sha256: "b".repeat(64) };
  const m = await handler(
    new Request(base + "/agents", {
      method: "POST",
      headers: { authorization: "Bearer " + two },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "study.submit.v1", arguments: { report: second } },
      }),
    }),
  );
  assert.ok(JSON.parse((await m.json()).result.content[0].text).receipt);
  assert.deepEqual((await inbox()).reports, [report, second]);
  await db.query("select sw_credit_choice($1,'Alias')", [uid]);
  assert.equal((await inbox()).team[0].credit, "Alias");
  await db.query("select sw_credit_choice($1,null)", [uid]);
  assert.equal((await inbox()).team[0].credit, null);
  await assert.rejects(db.query("delete from sw_contributions"));
  assert.doesNotMatch(logs.join(""), /dummy|S1111111111/);
});
