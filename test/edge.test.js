import { test } from "node:test";
import assert from "node:assert/strict";
import { digest, parse } from "../supabase/functions/_shared/core.js";
import { practice, example } from "../docs/practice.js";
import { randomUUID } from "node:crypto";

// Run the actual edge handlers against in-memory app secrets and a fake data API.
test("edge handlers reject anonymous writes and separate agent tools from owner actions", async () => {
  const secret = randomUUID();
  const settings = {
    SW_AGENT_HASHES: JSON.stringify({
      [await digest(secret)]: { id: "curator1", role: "curator" },
    }),
    SW_OWNER_ID: randomUUID(),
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
  const s = await practice();
  globalThis.fetch = async (url, options) => {
    const value = options.body ? JSON.parse(options.body) : null;
    if (url.endsWith("auth/v1/user")) return Response.json({ id: "player" });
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
    assert.equal(tools.length, 4);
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
    assert.equal(logs.length, 2);
    assert.equal(
      (
        await post(
          "agents/admin",
          { tool: "publish", args: approve.arguments },
          secret,
        )
      ).status,
      400,
    );
    await import("../supabase/functions/intake/index.ts");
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
