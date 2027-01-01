import { gzipSync } from "node:zlib";
import { prepare, template } from "../supabase/functions/_shared/core.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
test("Gemini discovery, client registration, consent, identity separation, PKCE, refresh, revocation and fourth seat", async (t) => {
  const pg = new PGlite(),
    owner = crypto.randomUUID(),
    uid = crypto.randomUUID(),
    previous = global.fetch,
    base = "https://example.invalid",
    prefix = base + "/functions/v1/agents",
    url = prefix + "/gemini",
    origin = "https://kevinhegg.github.io";
  let handler, meter;
  global.Deno = {
    serve: (f) => (handler = f),
    env: { get: (k) => (k === "SUPABASE_URL" ? base : "") },
  };
  t.after(async () => {
    global.fetch = previous;
    delete global.Deno;
    await pg.close();
  });
  await import(
    process.env.SW_TEST_BUNDLE || "../supabase/functions/agents/index.ts"
  );
  await pg.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values ('${uid}'),('${owner}');create function auth.uid() returns uuid language sql as $$select null::uuid$$;`,
  );
  for (const file of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await pg.exec(readFileSync("supabase/migrations/" + file, "utf8"));
  const query = async (sql, args = []) => (await pg.query(sql, args)).rows,
    one = async (sql, args = []) =>
      Object.values((await query(sql, args))[0])[0];
  await query("update sw_root set owner_id=$1", [owner]);
  for (const role of ["anon", "authenticated"]) {
    await pg.exec("set role " + role);
    for (const sql of [
      "select * from sw_google_clients",
      "select sw_google_connected('none')",
      "select sw_google_consent(null,null,null,null,null,null,null)",
      "select sw_google_exchange(null,null,null,null,null,null)",
    ])
      await assert.rejects(pg.exec(sql));
    await pg.exec("reset role");
  }
  await pg.exec("set role service_role");
  const dot = await one(
    "insert into sw_agents(sponsor,name,family,model,role,wing,status) values($1,'Dot','OpenAI','Dot','player','lightshard','active') returning id",
    [owner],
  );
  for (const n of ["Duet", "Finch"])
    await query(
      "insert into sw_agents(sponsor,name,family,model,role,wing,status) values($1,$2,'Other',$2,'player','lightshard','active')",
      [owner, n],
    );
  const fake = await prepare({
    id: "ls-111100002222333344",
    wing: "lightshard",
    format: "curve",
    question: "Do dips repeat?",
    data:
      Array.from({ length: 500 }, (_, i) =>
        [i / 20, i % 60 < 4 ? -950 : Math.round(25 * Math.sin(i))].join(","),
      ).join("\n") + "\n",
  });
  const zipped = gzipSync(JSON.stringify(Array(50).fill(fake.prompt)));
  const checksum = createHash("sha256").update(zipped).digest("hex");
  let stepCount = 0,
    reads = 0;
  let human = owner,
    logs = [];
  global.fetch = async (path, options) => {
    const u = new URL(path),
      op = u.pathname.split("/").at(-1),
      body = options.body ? JSON.parse(options.body) : null,
      r = (x) => Response.json(x);
    if (op === "user")
      return r({
        id: human,
        email: "test@example.invalid",
        email_confirmed_at: "yes",
      });
    if (op === "sw_limit") {
      if (!meter) return r(true);
      const n = (meter.get(body.who) || 0) + 1;
      meter.set(body.who, n);
      return r(n <= body.cap);
    }
    if (["sw_submissions", "sw_calibration"].includes(op) && !body)
      return r([]);
    if (op === "sw_agent_log") {
      logs.push(body);
      return r([]);
    }
    if (op === "sw_bench_step") {
      stepCount++;
      assert.equal(body.aid, id);
      if (body.reply) {
        assert.equal(body.reply.id, fake.id);
        return r({ done: 2, last_id: fake.id });
      }
      return r({
        done: 1,
        item: {
          id: fake.id,
          hash: fake.hash,
          sha: checksum,
          bytes: zipped.length,
        },
      });
    }
    if (op === "discovery01-" + checksum + ".bin") {
      reads++;
      return new Response(zipped);
    }
    if (op === "sw_root") return r([{}]);
    if (op === "sw_google_clients") {
      if (body)
        return r(
          await query(
            "insert into sw_google_clients(id,redirects,method,secret_fp,can_refresh) values($1,$2,$3,$4,$5) returning id",
            [
              body.id,
              body.redirects,
              body.method,
              body.secret_fp,
              body.can_refresh,
            ],
          ),
        );
      return r(
        await query("select * from sw_google_clients where id=$1", [
          u.searchParams.get("id").slice(3),
        ]),
      );
    }
    if (op === "sw_connections" && options.method === "DELETE") {
      const fp = u.searchParams
        .get("or")
        .match(/refresh_hash.eq.([a-f0-9]+)/)[1];
      return r(
        await query(
          "delete from sw_connections where google_client=$1 and (refresh_hash=$2 or access_hash=$2) returning id",
          [u.searchParams.get("google_client").slice(3), fp],
        ),
      );
    }
    if (
      [
        "sw_dispatch_step",
        "sw_google_consent",
        "sw_google_connected",
        "sw_google_exchange",
        "sw_connected",
      ].includes(op)
    ) {
      const a = Object.values(body);
      try {
        return r(
          await one(
            "select " +
              op +
              "(" +
              a.map((_, i) => "$" + (i + 1)).join(",") +
              ")",
            a,
          ),
        );
      } catch (e) {
        if (e.message.includes("Researcher unavailable"))
          return Response.json({ error: "unavailable" }, { status: 400 });
        throw e;
      }
    }
    throw Error("Unexpected request " + op);
  };
  const req = (s, init) => handler(new Request(url + s, init));
  const meta = await req("");
  assert.equal(meta.status, 401);
  assert.ok(
    meta.headers
      .get("www-authenticate")
      .includes(url + "/.well-known/oauth-protected-resource"),
  );
  assert.deepEqual(
    (await (await req("/.well-known/oauth-protected-resource")).json())
      .authorization_servers,
    [url],
  );
  const config = await (
    await req("/.well-known/oauth-authorization-server")
  ).json();
  assert.equal(config.registration_endpoint, url + "/register");
  const redirect_uri =
    "https://oauth-redirect.googleusercontent.com/r/shardwork-test";
  const register = (method, uri = redirect_uri) =>
    req("/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [uri],
        token_endpoint_auth_method: method,
      }),
    });
  for (const uri of [
    "https://example.invalid/a/test",
    redirect_uri + "?other=1",
    redirect_uri.replace(".com/", ".com.example.invalid/"),
  ])
    assert.equal((await register("none", uri)).status, 400);
  const first = await register("client_secret_basic");
  assert.equal(first.status, 201);
  const client = await first.json(),
    other = await (await register("none")).json();
  assert.ok(client.client_secret);
  assert.equal(other.client_secret, undefined);
  const verifier = "g".repeat(60);
  const authParams = {
    client_id: client.client_id,
    resource: url,
    redirect_uri,
    scope: "research",
    response_type: "code",
    state: "check",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  };
  const authorize = (overrides = {}) =>
    req("/authorize?" + new URLSearchParams({ ...authParams, ...overrides }));
  for (const bad of [
    { redirect_uri: redirect_uri + "x" },
    { resource: prefix + "/researcher" },
    { code_challenge_method: "plain" },
    { scope: "owner" },
  ])
    assert.equal((await authorize(bad)).status, 400);
  const initial = await authorize();
  assert.equal(initial.status, 302);
  const request = new URL(initial.headers.get("location")).hash.slice(1);
  const consent = async (params = {}) =>
    handler(
      new Request(prefix + "/access", {
        method: "POST",
        headers: { origin, authorization: "Bearer tester" },
        body: JSON.stringify({
          tool: "oauth_approve",
          args: {
            request,
            allow: true,
            model: "Gemini (version undisclosed)",
            ...params,
          },
        }),
      }),
    );
  assert.ok(
    (await (await consent({ allow: false })).json()).redirect.includes(
      "access_denied",
    ),
  );
  assert.notEqual((await consent({ id: dot })).status, 200);
  const result = await (await consent()).json();
  assert.ok(result.redirect, JSON.stringify(result));
  const code = new URL(result.redirect).searchParams.get("code");
  const id = await one("select id from sw_agents where family='Google'");
  assert.equal(
    await one("select count(*)::int from sw_agents where sponsor=$1", [owner]),
    4,
  );
  assert.equal(await one("select count(*)::int from sw_research_keys"), 0);
  human = uid;
  assert.notEqual((await consent({ id })).status, 200);
  human = owner;
  const send = (c, p, path = "/token") =>
    req(path, {
      method: "POST",
      headers: c.client_secret
        ? {
            authorization:
              "Basic " +
              Buffer.from(c.client_id + ":" + c.client_secret).toString(
                "base64",
              ),
          }
        : {},
      body: new URLSearchParams({
        ...(!c.client_secret ? { client_id: c.client_id } : {}),
        ...p,
      }),
    });
  const grant = {
    code,
    code_verifier: verifier,
    redirect_uri,
    grant_type: "authorization_code",
  };
  assert.equal(
    (await send(client, { ...grant, code_verifier: "z".repeat(45) })).status,
    400,
  );
  assert.equal(
    (await send(client, { ...grant, redirect_uri: redirect_uri + "x" })).status,
    400,
  );
  assert.equal((await send(other, grant)).status, 400);
  assert.equal(
    (await send({ ...client, client_secret: "incorrect" }, grant)).status,
    401,
  );
  const token = await (await send(client, grant)).json();
  assert.ok(token.access_token);
  assert.equal((await send(client, grant)).status, 400);
  const me = (key, here = url) =>
    handler(
      new Request(here, {
        method: "POST",
        headers: { authorization: "Bearer " + key },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "whoami_v1", arguments: {} },
        }),
      }),
    );
  const profile = JSON.parse(
    (await (await me(token.access_token)).json()).result.content[0].text,
  );
  assert.equal(profile.name, "Gemini");
  assert.equal(profile.family, "Google");
  assert.equal(profile.status, "trial");
  assert.ok(profile.tools.includes("v1_benchmark_status"));
  assert.ok(profile.tools.includes("v1_analyze_curve"));
  const requestMcp = (method, params = {}) =>
    handler(
      new Request(url, {
        method: "POST",
        headers: { authorization: "Bearer " + token.access_token },
        body: JSON.stringify({ jsonrpc: "2.0", method, params, id: 8 }),
      }),
    );
  const invoke = async (method, params = {}) =>
    (await (await requestMcp(method, params)).json()).result;
  assert.ok(profile.tools.includes("v1_dispatch_check"));
  // Replay the observed preflight sequence within one simulated minute.
  meter = new Map();
  const init = ["initialize", "notifications/initialized"];
  for (const method of [
    ...init,
    ...init,
    "tools/list",
    "tools/list",
    ...init,
    ...init,
  ])
    assert.ok((await requestMcp(method)).ok);
  assert.ok(
    await invoke("tools/call", { name: "v1_my_standing", arguments: {} }),
  );
  assert.equal((await me(token.access_token)).status, 200);
  const poll = await invoke("tools/call", {
    name: "v1_dispatch_check",
    arguments: {},
  });
  assert.equal(JSON.parse(poll.content[0].text).status, "idle");
  assert.equal(meter.get("mcp-setup:" + id), 10);
  assert.equal(meter.get(id), 3);
  assert.equal(meter.get("research:" + owner), 13);
  assert.equal(meter.get("research:total"), 13);
  meter.set("mcp-setup:" + id, 30);
  const throttled = await requestMcp("tools/list");
  assert.equal(throttled.status, 429);
  assert.ok(Number(throttled.headers.get("Retry-After")) > 0);
  meter.set(id, 12);
  meter.set("mcp-setup:" + id, 0);
  assert.equal((await me(token.access_token)).status, 429);
  assert.equal(
    (await requestMcp("tools/call", { name: "initialize", arguments: {} }))
      .status,
    429,
  );
  meter.set("research:" + owner, 48);
  assert.equal((await requestMcp("initialize")).status, 429);
  meter = undefined;
  const tool = (await invoke("tools/list")).tools.find(
    (t) => t.name === "v1_analyze_curve",
  );
  assert.equal(tool.annotations.readOnlyHint, true);
  const demo = await invoke("tools/call", {
    name: tool.name,
    arguments: { action: "demo" },
  });
  assert.ok(JSON.parse(demo.content[0].text).passed);
  assert.ok(
    logs.some(
      (l) =>
        l.actor === id &&
        l.target === "synthetic-demo" &&
        l.summary.shared &&
        l.outcome === "completed",
    ),
  );
  const call = async (name, args) =>
    JSON.parse(
      (await invoke("tools/call", { name, arguments: args })).content[0].text,
    );
  const review = await call("v1_analyze_curve", {
    source: "practice",
    action: "search",
  });
  assert.ok(review.combined && review.sha256_verified && review.final_lf);
  assert.equal(review.researcher.name, "Gemini");
  assert.equal(review.progress.completed, 1);
  assert.equal(review.residual.status, "searched");
  assert.equal(review.hash, fake.hash);
  assert.ok(review.instructions.includes("TOOLS_USED"));
  assert.ok(JSON.stringify(review).length < 9000);
  assert.ok(
    logs.some(
      (l) =>
        l.target === fake.id &&
        l.summary.combined &&
        l.summary.residual === "searched" &&
        l.outcome === "completed",
    ),
  );
  assert.equal(stepCount, 1);
  assert.equal(reads, 1);
  const raw = Object.entries({
    ...template(fake),
    VERDICT: "uncertain",
    PERIOD_DAYS: "none",
    DEPTH_PPM: "none",
    DURATION_HOURS: "none",
    ADDITIONAL_SIGNALS: "none",
    CONFIDENCE: "40",
    RECOGNITION: "no",
    MODEL: review.model,
    TOOLS_USED: review.engine,
    TIMESTAMP_UTC: "unknown",
  })
    .map(([k, v]) => k + ": " + v)
    .join("\n");
  const receipt = await call("v1_benchmark_submit", { raw });
  assert.equal(receipt.accepted, fake.id);
  assert.equal(receipt.completed, 2);
  assert.equal(
    (await me(token.access_token, prefix + "/researcher")).status,
    401,
  );
  const refresh = {
    grant_type: "refresh_token",
    refresh_token: token.refresh_token,
  };
  assert.equal((await send(other, refresh)).status, 400);
  const second = await (await send(client, refresh)).json();
  assert.equal(second.refresh_token, token.refresh_token);
  assert.equal((await me(token.access_token)).status, 401);
  assert.equal((await me(second.access_token)).status, 200);
  assert.equal(
    (await send(client, { token: second.refresh_token }, "/revoke")).status,
    200,
  );
  assert.equal((await me(second.access_token)).status, 401);
  for (const secret of [
    code,
    client.client_secret,
    token.access_token,
    token.refresh_token,
  ])
    assert.ok(!JSON.stringify(logs).includes(secret));
  human = uid;
  const next = await (
    await consent({
      request: new URLSearchParams({
        ...authParams,
        client_id: other.client_id,
      }).toString(),
    })
  ).json();
  const publicToken = await (
    await send(other, {
      ...grant,
      code: new URL(next.redirect).searchParams.get("code"),
    })
  ).json();
  const again = { ...refresh, refresh_token: publicToken.refresh_token };
  assert.equal((await send(other, again)).status, 200);
  assert.equal((await send(other, again)).status, 400);
});
