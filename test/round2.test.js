import { holdout } from "../supabase/functions/_shared/investigate.js";
import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  fit,
  measure,
  evaluate,
} from "../supabase/functions/_shared/investigate.js";
import { consent } from "../supabase/functions/_shared/oauth.js";

test("lock phase before independent observations and reject flat holdouts", () => {
  const t = Array.from({ length: 3600 }, (_, i) => i * 0.020434);
  const flux = (x) => (Math.abs(((x + 1) % 3) - 1.5) < 0.07 ? -0.003 : 0);
  const pred = fit(t.map((x) => [x, flux(x) * 1e6].join(",")).join("\n"), 3);
  assert.ok(Math.abs(pred[1] - 0.5) < 0.04);
  const later = (dip) =>
    [90, 180].map((start) =>
      measure(
        t.map((x) => [x + start, 1 + dip(x)]),
        0,
        pred,
      ),
    );
  assert.equal(evaluate(later(flux)).state, "review");
  assert.equal(evaluate(later(() => 0)).state, "not reproduced");
  assert.equal(evaluate([[]]).state, "insufficient");
});

test("research-only ChatGPT, code and refresh replay, retiring, private queue", async (t) => {
  const pg = new PGlite(),
    uid = crypto.randomUUID(),
    original = global.fetch;
  const url = "https://example.invalid",
    prefix = url + "/functions/v1/agents",
    resource = prefix + "/researcher";
  let handler;
  global.Deno = {
    serve: (fn) => (handler = fn),
    env: { get: (k) => (k === "SUPABASE_URL" ? url : "") },
  };
  t.after(async () => {
    global.fetch = original;
    delete global.Deno;
    await pg.close();
  });
  await import(
    process.env.SW_TEST_BUNDLE || "../supabase/functions/agents/index.ts"
  );
  await pg.exec(
    "create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values ('" +
      uid +
      "');create function auth.uid() returns uuid language sql as $$select null::uuid$$;",
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await pg.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  const one = async (q, args = []) =>
    Object.values((await pg.query(q, args)).rows[0])[0];
  await pg.exec("set role authenticated");
  for (const q of [
    "select * from sw_connections",
    "select sw_claim_signal()",
    "select sw_queue_signals()",
    "select sw_checks_dashboard()",
  ])
    await assert.rejects(pg.exec(q));
  await pg.exec("set role service_role");
  global.fetch = async (url, o) => {
    const path = new URL(url).pathname.split("/").at(-1),
      r = Response.json.bind(Response);
    if (path === "sw_root") return r([{}]);
    if (path === "sw_agent_log") return r([]);
    if (path === "sw_limit") return r(true);
    if (path === "sw_bench_step") return r({ done: 0, last_id: null });
    if (["sw_consent", "sw_connected", "sw_exchange"].includes(path)) {
      const a = Object.values(JSON.parse(o.body));
      return r(
        await one(
          "select " +
            path +
            "(" +
            a.map((_, i) => "$" + (i + 1)).join(",") +
            ")",
          a,
        ),
      );
    }
    throw Error("unexpected endpoint " + path);
  };
  const pkce = "a".repeat(64);
  const params = new URLSearchParams({
    client_id: "https://chatgpt.com/oauth/client.json",
    resource,
    redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
    scope: "research",
    state: "test",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(pkce).digest("base64url"),
  });
  const auth = (p) => handler(new Request(prefix + "/oauth/authorize?" + p));
  assert.equal((await auth(params)).status, 302);
  assert.equal((await auth(params + "&state=x")).status, 400);
  assert.equal(
    (await auth(params.toString().replace("connector_platform", "bad"))).status,
    400,
  );
  const a = {
    request: params.toString(),
    allow: true,
    model: "ChatGPT Dot (version undisclosed)",
  };
  await assert.rejects(consent(a, crypto.randomUUID()));
  const { redirect } = await consent(a, uid);
  assert.equal(await one("select count(*)::int from sw_research_keys"), 0);
  const id = await one("select id from sw_agents");
  await assert.rejects(consent({ ...a, id }, crypto.randomUUID()));
  const post = async (o) =>
    handler(
      new Request(prefix + "/oauth/token", {
        method: "POST",
        body: new URLSearchParams({
          client_id: params.get("client_id"),
          resource,
          ...o,
        }),
      }),
    );
  const req = {
    grant_type: "authorization_code",
    code: new URL(redirect).searchParams.get("code"),
    redirect_uri: params.get("redirect_uri"),
    code_verifier: pkce,
  };
  assert.equal((await post({ ...req, resource: prefix })).status, 400);
  assert.equal(
    (await post({ ...req, code_verifier: "c".repeat(64) })).status,
    400,
  );
  const token = await (await post(req)).json();
  assert.ok(token.access_token);
  assert.equal((await post(req)).status, 400);
  const modern = async (method, name, headers = {}) => {
    const version = "2026-07-28";
    return handler(
      new Request(resource, {
        method: "POST",
        headers: {
          authorization: "Bearer " + token.access_token,
          "mcp-protocol-version": version,
          "mcp-method": method,
          ...(name ? { "mcp-name": name } : {}),
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method,
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": version,
              "io.modelcontextprotocol/clientInfo": {
                name: "test",
                version: "1",
              },
              "io.modelcontextprotocol/clientCapabilities": {},
            },
            ...(name ? { name, arguments: {} } : {}),
          },
        }),
      }),
    );
  };
  const probe = await (await modern("server/discover")).json();
  assert.equal(probe.result.resultType, "complete");
  assert.ok(probe.result.supportedVersions.includes("2026-07-28"));
  assert.deepEqual(probe.result.capabilities, { tools: {} });
  assert.equal(probe.result.cacheScope, "private");
  assert.equal(
    (await modern("server/discover", undefined, { authorization: "" })).status,
    401,
  );
  const list = (await (await modern("tools/list")).json()).result;
  assert.equal(list.ttlMs, 0);
  assert.equal(list.resultType, "complete");
  assert.ok(
    list.tools.find((t) => t.name === "v1_benchmark_status").annotations
      .readOnlyHint,
  );
  assert.ok(!list.tools.some((t) => t.name.includes("generate")));
  assert.equal(
    (await modern("tools/call", "whoami_v1", { "mcp-name": "fake" })).status,
    400,
  );
  for (const name of ["whoami_v1", "v1_benchmark_status"]) {
    const result = (await (await modern("tools/call", name)).json()).result;
    assert.equal(result.resultType, "complete");
    assert.equal(result.isError, false);
    const details = JSON.parse(result.content[0].text);
    if (name === "whoami_v1") assert.equal(details.name, "Dot");
    else assert.equal(details.completed, 0);
  }
  const call = (token, name) =>
    handler(
      new Request(resource, {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: JSON.stringify({
          id: 1,
          method: name ? "tools/call" : "tools/list",
          params: { name, arguments: {} },
        }),
      }),
    );
  const tools = (
    await (await call(token.access_token)).json()
  ).result.tools.map((t) => t.name);
  assert.ok(
    tools.includes("v1_benchmark_grab") &&
      tools.includes("whoami_v1") &&
      !tools.join().includes("generate"),
  );
  assert.equal(
    (await call(token.access_token, "v1_generate_shard")).status,
    403,
  );
  assert.equal((await call(token.access_token, "whoami_v1")).status, 200);
  const renew = {
    grant_type: "refresh_token",
    refresh_token: token.refresh_token,
  };
  const next = await (await post(renew)).json();
  assert.equal((await post(renew)).status, 400);
  assert.equal((await call(token.access_token)).status, 401);
  assert.equal((await call(next.access_token)).status, 200);
  await one("select sw_research_manage($1,'retire',$2,'{}',null)", [uid, id]);
  assert.equal((await call(next.access_token)).status, 401);
  await pg.exec(
    "reset role;insert into sw_bench_cases values(1,'ls-123456789012345678',repeat('a',64),'known','{3}','{4}'),(2,'ls-234567890123456789',repeat('b',64),'noise','{}','{}');insert into sw_bench_answers select id,1,'ok','transit','{4,5}',false,now() from sw_agents;insert into sw_bench_answers select id,2,'ok','transit','{6}',false,now() from sw_agents;select sw_queue_signals();select sw_queue_signals()",
  );
  assert.equal(await one("select count(*)::int from sw_checks"), 4);
  assert.equal(
    await one("select count(*)::int from sw_checks where state='simulation'"),
    1,
  );
  assert.equal((await one("select sw_claim_signal()")).tries, 1);
  assert.equal((await one("select sw_checks_dashboard()")).counts.queued, 2);
});

test("resume partial Kepler downloads without reusing a different prediction", async () => {
  const calls = [];
  const fake = async (_, { quarter: q }) => {
    calls.push(q);
    if (q === 7 && calls.length <= 2) throw Error("Timeout");
    return { rows: [], start: q * 90, end: q * 90 + 88, sha256: String(q) };
  };
  const attempt = (saved, p = 4) =>
    holdout(6, 123, 0, 90, [p, 1, 3], [], saved, fake);
  const first = await attempt(null);
  assert.ok(first.error);
  const next = await attempt(first.checkpoint);
  assert.deepEqual(calls, [6, 7, 8, 9, 7]);
  assert.equal(next.files.length, 4);
  await attempt(first.checkpoint, 5);
  assert.deepEqual(calls.slice(5), [6, 7, 8, 9]);
});
