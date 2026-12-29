import { check, digest } from "../_shared/core.js";
import { db, env, read, response, user } from "../_shared/server.js";
import { roles, dispatch, toolsFor } from "../_shared/moderate.js";
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return response({});
  if (req.method !== "POST") return response({}, 405);
  const owner = new URL(req.url).pathname.endsWith("/admin");
  let id: string | number | null = null,
    actor = "unverified",
    tool = "invalid",
    target = "",
    reason = "",
    logged = false;
  const log = (outcome: string) =>
    db("sw_agent_log", { actor, tool, rationale: reason, target, outcome });
  try {
    const token = req.headers.get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
    check(token, "Missing token");
    let role = "";
    if (owner) {
      check(
        env("SW_OWNER_ID") && (await user(req)) === env("SW_OWNER_ID"),
        "Owner only",
      );
      role = "owner";
      actor = "owner";
    } else {
      const keys = JSON.parse(env("SW_AGENT_HASHES") || "{}");
      const key = keys[await digest(token)];
      check(
        key && Object.hasOwn(roles, key.role) && key.role !== "owner",
        "Invalid agent",
      );
      role = key.role;
      actor = key.id;
    }
    const msg = await read(req);
    id = msg.id ?? null;
    const result = (value: unknown) =>
      response({ jsonrpc: "2.0", id, result: value });
    if (!owner) {
      if (msg.method === "initialize")
        return result({
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "shardwork", version: "1.0.0" },
        });
      if (msg.method === "notifications/initialized")
        return new Response(null, { status: 202 });
      if (msg.method === "ping") return result({});
      if (msg.method === "tools/list") return result({ tools: toolsFor(role) });
      check(
        msg.method === "tools/call" && msg.params?.name?.startsWith("v1_"),
        "Unknown method",
      );
    }
    const a = owner ? msg.args : msg.params.arguments;
    tool = String(owner ? msg.tool : msg.params.name.slice(3)).slice(0, 80);
    target = String(a?.id || a?.shard?.id || "").slice(0, 56);
    reason = String(a?.reason || "").slice(0, 500);
    await log("requested");
    logged = true;
    const data = await dispatch(role, tool, a);
    await log("completed");
    return owner
      ? response(data)
      : result({ content: [{ type: "text", text: JSON.stringify(data) }] });
  } catch (e) {
    if (logged) await log("denied or failed").catch(() => {});
    const message = e instanceof Error ? e.message : "Invalid request";
    return owner
      ? response({ error: message }, 400)
      : response(
          { jsonrpc: "2.0", id, error: { code: -32602, message } },
          actor === "unverified" ? 401 : 200,
        );
  }
});
