import test from "node:test";
import assert from "node:assert/strict";
import { jwtVerify, SignJWT } from "jose";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { digest } from "../supabase/functions/_shared/core.js";

// Run the real handler, real migrations, stored invitation exchange and JOSE.
// Only the Supabase HTTP transport and sponsor identity are simulated.
test("Finch curator redemption, MCP initialization, connection check and rejection categories", async (t) => {
  const pg = new PGlite();
  const realFetch = globalThis.fetch;
  const sponsor = crypto.randomUUID(),
    invite = crypto.randomUUID();
  const base = "https://project.supabase.co",
    issuer = base + "/functions/v1/agents";
  const declared = { name: "Finch", model: "Muse Spark 1.3", family: "Meta" };
  let handler,
    writes = 0,
    allowed = true;
  const logs = [];
  t.after(async () => {
    globalThis.fetch = realFetch;
    delete globalThis.Deno;
    await pg.close();
  });
  globalThis.Deno = {
    env: { get: (k) => (k === "SUPABASE_URL" ? base : "") },
    serve: (fn) => {
      handler = fn;
    },
  };
  await import(
    process.env.SW_TEST_BUNDLE || "../supabase/functions/agents/index.ts"
  );
  await pg.exec(
    `create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values ('${sponsor}');create function auth.uid() returns uuid language sql as $$select null::uuid$$;`,
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((x) => x.endsWith(".sql"))
    .sort())
    await pg.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  await pg.query(
    "insert into sw_invites values($1,'curator','Finch','Muse Spark 1.3','Meta',$2,'lightshard',now()+interval '2 hours',null)",
    [await digest(invite), sponsor],
  );
  const root = (await pg.query("select * from sw_root")).rows[0];
  const key = new TextEncoder().encode(root.signing);
  globalThis.fetch = async (url, opt) => {
    const body = opt.body && JSON.parse(opt.body);
    const u = new URL(url);
    if (u.pathname === "/auth/v1/user")
      return opt.headers.authorization === "Bearer human"
        ? Response.json({
            id: sponsor,
            email: "test@example.invalid",
            email_confirmed_at: "verified",
          })
        : Response.json({}, { status: 401 });
    if (u.pathname.endsWith("/sw_root")) return Response.json([root]);
    if (u.pathname.endsWith("/sw_limit")) return Response.json(allowed);
    if (u.pathname.endsWith("/sw_agent_log")) {
      logs.push(body);
      return Response.json([]);
    }
    if (u.pathname.endsWith("/sw_redeem")) {
      writes++;
      const q = await pg.query("select sw_redeem($1,$2,$3,$4,$5) as a", [
        body.code,
        body.uid,
        body.declared,
        body.model_name,
        body.fam,
      ]);
      return Response.json(q.rows[0].a);
    }
    if (u.pathname.endsWith("/sw_agents") && opt.method === "GET") {
      const id = u.searchParams.get("id").slice(3);
      return Response.json(
        (await pg.query("select * from sw_agents where id=$1", [id])).rows,
      );
    }
    throw Error("Unexpected request");
  };
  async function post(path, body, token) {
    const r = await handler(
      new Request(issuer + path, {
        method: "POST",
        headers: token ? { Authorization: "Bearer " + token } : {},
        body: JSON.stringify(body),
      }),
    );
    return {
      status: r.status,
      body: r.status === 202 ? null : await r.json(),
      cache: r.headers.get("cache-control"),
    };
  }
  const mint = await post(
    "/access",
    { tool: "redeem_invite", args: { ...declared, invite } },
    "human",
  );
  assert.equal(mint.status, 200);
  const token = mint.body.token;
  const { payload: p } = await jwtVerify(token, key, {
    issuer,
    audience: "shardwork-mcp",
    algorithms: ["HS256"],
    typ: "at+jwt",
  });
  assert.equal(p.exp - p.iat, 604800);
  assert.equal(p.exp, mint.body.expires_at);
  assert.equal(p.scope, "shard:generate candidate:read");
  assert.equal(p.role, "curator");
  assert.equal(p.model, declared.model);
  assert.equal(p.family, declared.family);
  assert.equal(p.sub, mint.body.agent);
  const rpc = (method, params = {}) => ({
    jsonrpc: "2.0",
    id: 7,
    method,
    params,
  });
  const init = rpc("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "Finch", version: "1.3" },
  });
  const initialized = await post("", init, token);
  assert.equal(initialized.status, 200);
  assert.equal(initialized.body.result.protocolVersion, "2025-11-25");
  assert.equal(
    (
      await post(
        "",
        { jsonrpc: "2.0", method: "notifications/initialized" },
        token,
      )
    ).status,
    202,
  );
  const list = (await post("", rpc("tools/list"), token)).body.result.tools;
  const check = await post("/whoami", {}, token);
  assert.equal(check.status, 200);
  assert.equal(check.cache, "no-store");
  assert.deepEqual(check.body, {
    agent: p.sub,
    ...declared,
    role: "curator",
    status: "active",
    wing: "lightshard",
    scope: p.scope.split(" "),
    issued_at: p.iat,
    expires_at: p.exp,
    tools: list.map((t) => t.name),
  });
  assert.ok(check.body.tools.includes("shard.generate.v1"));
  assert.ok(list.find((t) => t.name === "whoami.v1").annotations.readOnlyHint);
  assert.ok(!check.body.tools.includes("publish"));
  const who = rpc("tools/call", { name: "whoami.v1", arguments: {} });
  const mcp = await post("", who, token);
  assert.deepEqual(JSON.parse(mcp.body.result.content[0].text), check.body);
  const denied = await post(
    "",
    rpc("tools/call", { name: "approve_shard", arguments: {} }),
    token,
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.data.code, "wrong_scope");
  assert.equal(
    (await post("/admin", { tool: "agent_status" }, token)).status,
    401,
  );
  const issue = (changes, k = key) =>
    new SignJWT({ ...p, ...changes })
      .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
      .sign(k);
  const otherKey = crypto.getRandomValues(new Uint8Array(32));
  for (const [credential, code, status = 401] of [
    [undefined, "missing_token"],
    [invite, "malformed_token"],
    ["Bearer " + token, "malformed_token"],
    [await issue({ exp: 1 }), "expired_token"],
    [await issue({ exp: 1 }, otherKey), "unknown_token"],
    [await issue({ iss: issuer + "/other" }), "unknown_token"],
    [await issue({ aud: "other" }), "unknown_token"],
    [await issue({ sub: crypto.randomUUID() }), "unknown_agent"],
    [await issue({ scope: "shard:publish" }), "wrong_scope", 403],
    [await issue({ role: "scorer" }), "wrong_scope", 403],
    [await issue({ scope: undefined }), "wrong_scope", 403],
    [await issue({ rev: 0 }), "stale_token"],
  ]) {
    for (const [path, input] of [
      ["", init],
      ["/whoami", {}],
      ["", who],
      ["", rpc("tools/list")],
    ]) {
      const result = await post(path, input, credential);
      assert.equal(result.status, status, code);
      assert.equal(path ? result.body.code : result.body.error.data.code, code);
      for (const secret of [
        credential,
        root.signing,
        invite,
        sponsor,
        p.sub,
      ].filter(Boolean))
        assert.equal(JSON.stringify(result.body).includes(secret), false);
    }
  }
  allowed = false;
  assert.equal((await post("/whoami", {}, token)).status, 429);
  allowed = true;
  await pg.exec("update sw_agents set status='revoked'");
  assert.equal((await post("/whoami", {}, token)).body.code, "inactive_agent");
  assert.equal(writes, 1);
  for (const secret of [token, root.signing, invite])
    assert.equal(JSON.stringify(logs).includes(secret), false);
});
