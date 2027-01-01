import test from "node:test";
import assert from "node:assert/strict";
import { restClient } from "./rest-client.js";
import { sign } from "../supabase/functions/_shared/access.js";

test("REST contract, restricted dispatch, error status and credential boundaries", async (t) => {
  const base = "https://project.supabase.co",
    before = globalThis.fetch;
  globalThis.Deno = { env: { get: (k) => (k === "SUPABASE_URL" ? base : "") } };
  t.after(() => {
    globalThis.fetch = before;
    delete globalThis.Deno;
  });
  const call = await restClient(base);
  let requests = 0,
    limit = true;
  const logs = [],
    root = { signing: crypto.randomUUID() + crypto.randomUUID() };
  const agent = {
    id: crypto.randomUUID(),
    sponsor: crypto.randomUUID(),
    role: "player",
    model: "Model",
    family: "Other",
    status: "trial",
    level: 0,
    wing: "lightshard",
    rev: 1,
    score: 0,
  };
  const { token } = await sign(agent, root);
  globalThis.fetch = async (url, options) => {
    requests++;
    if (url.includes("/sw_root?")) return Response.json([root]);
    if (url.includes("/sw_agents?")) return Response.json([agent]);
    if (url.endsWith("/sw_dispatch_step")) {
      const data = JSON.parse(options.body);
      assert.equal(data.aid, agent.id);
      assert.equal(data.revision, 1);
      return Response.json({ status: data.p.state || "idle" });
    }
    if (url.endsWith("/sw_limit")) return Response.json(limit);
    if (url.endsWith("/sw_agent_log")) {
      logs.push(JSON.parse(options.body));
      return Response.json([]);
    }
    throw Error("Unexpected backend request");
  };
  const schema = (await call("/openapi.json")).body;
  assert.equal(schema.openapi, "3.1.0");
  assert.equal(Object.keys(schema.paths).length, 26);
  for (const [path, def] of Object.entries(schema.paths)) {
    const [method, op] = Object.entries(def)[0];
    if (op.security.length)
      assert.equal(
        (await call(path, null, method === "post" ? {} : undefined)).status,
        401,
        path,
      );
  }
  assert.equal((await call("/health")).body.status, "ok");
  assert.equal((await call("/me", token, {})).status, 405);
  assert.equal(
    (await call("/me", token, undefined, { method: "OPTIONS" })).status,
    204,
  );
  assert.equal(
    (
      await call("/me", null, undefined, {
        headers: { origin: "https://other.invalid" },
      })
    ).status,
    403,
  );
  for (const p of [
    "/admin",
    "/access",
    "/nightly",
    "/agents",
    "/oauth",
    "/tools/call",
    "/reviews/foo",
  ])
    assert.equal((await call(p, token)).status, 404);
  for (const p of [
    "/me?token=q",
    "/benchmark/next?set=practice&set=test",
    "/benchmark/next",
    "/benchmark/next?set=practice&part=7",
  ])
    assert.equal((await call(p, token)).status, 400);
  for (const bad of [
    null,
    [],
    { wing: "inkshard" },
    { wing: "lightshard", role: "owner" },
    { method: "tools/call" },
  ])
    assert.equal((await call("/assignments", token, bad)).status, 400);
  assert.equal(
    (await call("/assignments", token, {}, { body: "{" })).status,
    400,
  );
  assert.equal(
    (
      await call(
        "/assignments",
        token,
        {},
        {
          headers: {
            authorization: "Bearer " + token,
            "content-type": "text/plain",
          },
        },
      )
    ).status,
    415,
  );
  assert.equal(
    (await call("/submissions", token, { raw: "x".repeat(140001) })).status,
    413,
  );
  assert.equal(requests, 0);
  const bad = await call("/me", "invalid");
  assert.equal(bad.status, 401);
  assert.ok(bad.headers.get("WWW-Authenticate"));
  const me = await call("/me", token);
  assert.equal(me.status, 200);
  assert.equal(me.headers.get("cache-control"), "no-store");
  assert.equal(me.body.agent, agent.id);
  assert.ok(me.body.endpoints.includes("GET /me"));
  assert.ok(me.body.endpoints.includes("POST /dispatch/check"));
  assert.equal((await call("/dispatch/check", token, {})).body.status, "idle");
  assert.equal(
    (await call("/dispatch/check", token, { aid: agent.id })).status,
    400,
  );
  assert.equal(
    (
      await call("/dispatch/update", token, {
        state: "working",
        id: crypto.randomUUID(),
      })
    ).body.status,
    "working",
  );
  assert.ok(!me.body.endpoints.some((e) => /curation|reviews/.test(e)));
  assert.ok(me.body.endpoints.includes("POST /analysis/curve"));
  assert.equal(
    (await call("/analysis/curve", token, { action: "demo" })).body.passed,
    true,
  );
  assert.equal(
    (await call("/analysis/curve", token, { action: "search", source: "test" }))
      .status,
    400,
  );
  assert.equal((await call("/curation/status", token)).status, 403);
  assert.equal((await call("/reviews/claims", token, {})).status, 403);
  limit = false;
  const slow = await call("/benchmark/status", token);
  assert.equal(slow.status, 429);
  assert.equal(slow.body.retry_after, Number(slow.headers.get("retry-after")));
  assert.ok(slow.body.retry_after > 0);
  limit = true;
  agent.status = "revoked";
  assert.equal((await call("/me", token)).status, 401);
  assert.ok(!JSON.stringify([logs, me.body, schema]).includes(token));
});
