import { test } from "node:test";
import assert from "node:assert/strict";
import { digest, parse } from "../supabase/functions/_shared/core.js";
import { practice, example } from "../docs/practice.js";
import { sign } from "../supabase/functions/_shared/access.js";
import { randomUUID } from "node:crypto";

// Run the actual edge handlers against in-memory app secrets and a fake data API.
test("edge handlers reject anonymous writes and separate agent tools from owner actions", async () => {
  const ownerHash = await digest("owner@example.invalid");
  let hasPasskey = false;
  const root = { signing: randomUUID() + randomUUID() };
  const agent = {
    id: randomUUID(),
    rev: 1,
    role: "curator",
    status: "active",
    wing: "lightshard",
    level: 0,
    model: "a",
    family: "Other",
    score: 0,
  };
  const settings = {
    SUPABASE_URL: "https://example.invalid",
  };
  const fetchBefore = globalThis.fetch;
  let current,
    logs = [],
    records = [];
  globalThis.Deno = {
    env: { get: (k) => settings[k] },
    serve: (fn) => {
      current = fn;
    },
  };
  const { token: secret } = await sign(agent, root);
  const s = await practice();
  globalThis.fetch = async (url, options) => {
    const value = options.body ? JSON.parse(options.body) : null;
    if (url.includes("/sw_root?select=")) {
      assert.ok(
        url.includes("select=owner_id") && url.includes("passkey=is.null"),
      );
      return Response.json(
        !hasPasskey && url.endsWith("eq." + ownerHash)
          ? [{ owner_id: null }]
          : [],
      );
    }
    if (url.includes("/sw_root?")) return Response.json([root]);
    if (url.includes("/sw_agents?")) return Response.json([agent]);
    if (url.endsWith("sw_limit")) return Response.json(true);
    if (url.endsWith("auth/v1/user")) {
      if (options.headers.authorization === "Bearer owner-session")
        return Response.json({
          id: "owner",
          email: "Owner@example.invalid",
          email_confirmed_at: "verified",
        });
      if (options.headers.authorization === "Bearer other-session")
        return Response.json({
          id: "other",
          email: "other@example.invalid",
          email_confirmed_at: "verified",
        });
      return Response.json({ id: "player" });
    }
    if (url.endsWith("/sw_agent_log")) {
      logs.push(value);
      return Response.json([]);
    }
    if (url.endsWith("/sw_home"))
      return Response.json({ shard: s, history: [], entries: [] });
    if (url.endsWith("/sw_attempt")) return Response.json(true);
    if (url.endsWith("/sw_record")) {
      records.push(value);
      return new Response(null, { status: 204 });
    }
    throw Error("unrecognized route");
  };
  const post = async (path, payload, key) =>
    current(
      new Request("https://example.invalid/" + path, {
        method: "POST",
        headers: key ? { authorization: "Bearer " + key } : {},
        body: JSON.stringify(payload),
      }),
    );
  try {
    await import("../supabase/functions/agents/index.ts");
    const list = { jsonrpc: "2.0", method: "tools/list", id: 1 };
    assert.equal((await post("agents", list)).status, 401);
    const tools = (await (await post("agents", list, secret)).json()).result
      .tools;
    assert.equal(tools.length, 15);
    for (const key of ["dispatch_check.v1", "dispatch_update.v1"])
      assert.ok(tools.some((t) => t.name === key));
    assert.ok(tools.some((t) => t.name === "analyze_curve.v1"));
    for (const op of ["submit", "status"])
      assert.ok(tools.some((t) => t.name === "study." + op + ".v1"));
    for (const op of ["grab", "submit", "status"])
      assert.ok(tools.some((t) => t.name === "benchmark." + op + ".v1"));
    assert.ok(tools.some((t) => t.name === "curator_status.v1"));
    const approve = {
      name: "v1_publish",
      arguments: { id: "example-1", reason: "test role boundaries" },
    };
    const denied = await post(
      "agents",
      { ...list, method: "tools/call", params: approve },
      secret,
    );
    assert.match((await denied.json()).error.message, /Role denied/);
    assert.ok(logs.some((l) => l.outcome === "denied" && l.role === "curator"));
    assert.equal(
      (
        await post(
          "agents/admin",
          { tool: "publish", args: approve.arguments },
          secret,
        )
      ).status,
      401,
    );
    agent.status = "revoked";
    assert.equal((await post("agents", list, secret)).status, 401);
    await import("../supabase/functions/intake/index.ts");
    const status = { action: "setup_status", email: "owner@example.invalid" };
    assert.equal((await post("intake", status)).status, 401);
    assert.equal((await post("intake", status, "unverified")).status, 401);
    const setup = async (token) => (await post("intake", status, token)).json();
    assert.deepEqual(await setup("other-session"), { needs_enrollment: false });
    assert.deepEqual(await setup("owner-session"), { needs_enrollment: true });
    hasPasskey = true;
    assert.deepEqual(await setup("owner-session"), { needs_enrollment: false });
    const body = {
      action: "submit",
      id: s.id,
      model: "test",
      family: "OpenAI",
      raw: example(s),
    };
    assert.equal((await post("intake", body)).status, 400);
    assert.equal(
      (await post("intake", { ...body, raw: "bad" }, "test")).status,
      400,
    );
    assert.equal(records.length, 0);
    assert.equal((await post("intake", body, "test")).status, 200);
    assert.equal(records[0].uid, "player");
    assert.deepEqual(records[0].a, parse(s, body.raw));
  } finally {
    globalThis.fetch = fetchBefore;
    delete globalThis.Deno;
  }
});
