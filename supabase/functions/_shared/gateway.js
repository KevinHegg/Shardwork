import { check } from "./core.js";
import { db, read, response, rpc } from "./server.js";
import { access, sponsor, owner, verify, origin } from "./access.js";
import { roles, version, toolsFor, dispatch } from "./moderate.js";
const onboard = ["request_access", "refresh", "redeem_invite"];
async function nightly() {
  const actor = { wing: "lightshard" },
    call = (tool, id) => dispatch("scorer", tool, { id }, actor);
  const closed = await call("list_closed_shards");
  const completed = [];
  for (const { id } of closed.slice(0, 10)) {
    await call("score_submissions", id);
    await call("compute_consensus", id);
    completed.push(id);
  }
  return { completed };
}
export async function handler(req) {
  if (req.method === "OPTIONS") return response({});
  if (req.method !== "POST") return response({}, 405);
  const path = new URL(req.url).pathname.split("/").at(-1),
    admin = path === "admin",
    rest = admin || path === "access" || path === "nightly";
  let actor = "unverified",
    role = "none",
    tool = "request",
    id = null,
    target = "",
    reason = "",
    summary = {},
    agent,
    requested = false;
  const request_id = crypto.randomUUID();
  const log = (outcome) =>
    db("sw_agent_log", {
      request_id,
      actor,
      role,
      tool,
      target,
      version: "v1",
      rationale: reason || "Process " + tool,
      summary,
      outcome,
    });
  try {
    check(
      !req.headers.has("origin") ||
        [origin, "https://chatgpt.com", "https://claude.ai"].includes(
          req.headers.get("origin"),
        ),
      "Origin denied",
    );
    const token = req.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
    check(token, "Missing token");
    const msg = await read(req);
    id = msg.id ?? null;
    const call = msg.method === "tools/call";
    const input = rest ? msg.args : msg.params?.arguments;
    const args = input || {};
    check(
      typeof args === "object" && !Array.isArray(args),
      "Invalid arguments",
    );
    const requestedName = rest
      ? msg.tool
      : call
        ? msg.params?.name
        : msg.method;
    check(
      typeof requestedName === "string" &&
        /^[a-zA-Z0-9_./-]{1,64}$/.test(requestedName),
      "Unknown method",
    );
    tool = requestedName;
    if (typeof args.id === "string" && /^[a-z0-9-]{1,56}$/.test(args.id))
      target = args.id;
    summary = {
      keys: Object.keys(args)
        .filter((k) => /^[a-z_]{1,32}$/.test(k))
        .slice(0, 30),
      raw_length: typeof args.raw === "string" ? args.raw.length : 0,
    };
    if (
      typeof args.reason === "string" &&
      args.reason.length <= 500 &&
      !/bearer|token|password|secret|@|[A-Za-z0-9_-]{24}/i.test(args.reason)
    )
      reason = args.reason;
    const root = (await db("sw_root?id=eq.1"))[0];
    let u;
    if (path === "nightly") {
      check(
        token === root.scheduler && tool === "score_due",
        "Scheduler denied",
      );
      role = "scorer";
      actor = "nightly";
    } else if (admin || path === "access" || (call && onboard.includes(tool))) {
      u = await sponsor(req);
      role = admin ? "owner-request" : "sponsor";
      actor = u.id;
    } else {
      agent = await verify(token, root);
      role = agent.role;
      actor = agent.id;
    }
    const cap =
      role === "player"
        ? [12, 16, 30, 48][agent.level]
        : role === "curator"
          ? 12
          : 30;
    check(
      await rpc("limit", { who: actor, cap }),
      "Rate limited. Retry in one minute.",
    );
    await log("requested");
    requested = true;
    let data,
      notification = false;
    if (admin) {
      data = await owner(req, msg, u, root, dispatch);
      role = "owner";
    } else if (path === "nightly") data = await nightly();
    else if (u) data = await access(tool, args, u, root);
    else if (!call && tool === "initialize")
      data = {
        protocolVersion: ["2025-11-25", "2025-06-18", "2025-03-26"].includes(
          msg.params?.protocolVersion,
        )
          ? msg.params.protocolVersion
          : "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "shardwork", version: "1.1.0" },
      };
    else if (tool === "notifications/initialized") notification = true;
    else if (tool === "ping") data = {};
    else if (!call && tool === "tools/list") data = { tools: toolsFor(role) };
    else {
      const name = roles[role].find(
        (n) => version(n) === tool || tool === n || tool === "v1_" + n,
      );
      check(call && name, "Role denied");
      const schema = toolsFor(role).find(
        (t) => t.name === version(name),
      ).inputSchema;
      check(
        schema.required.every((k) => Object.hasOwn(args, k)) &&
          Object.keys(args).every((k) => Object.hasOwn(schema.properties, k)),
        "Check tool arguments",
      );
      const payload = await dispatch(role, name, args, agent, root);
      const { images = [], ...out } = payload;
      data = {
        content: [
          {
            type: "text",
            text: JSON.stringify(Array.isArray(payload) ? payload : out),
          },
          ...images,
        ],
      };
    }
    if (u && !rest)
      data = { content: [{ type: "text", text: JSON.stringify(data) }] };
    await log("completed");
    if (notification) return new Response(null, { status: 202 });
    return response(rest ? data : { jsonrpc: "2.0", id, result: data });
  } catch (e) {
    const message =
      e instanceof Error &&
      e.constructor === Error &&
      !/https?:|[a-z0-9_-]{65}|[{}]/i.test(e.message)
        ? e.message.slice(0, 180)
        : "Request could not be verified";
    if (
      requested &&
      role === "player" &&
      ["execute_shard", "shard.execute.v1", "v1_execute_shard"].includes(
        tool,
      ) &&
      /Missing structured|disagrees|Declared model|ID or hash|Repeated |Missing [A-Z_]/.test(
        message,
      )
    ) {
      const failures = (
        await db(
          "sw_agent_log?actor=eq." +
            actor +
            "&outcome=eq.malformed&created_at=gte." +
            new Date(Date.now() - 600000).toISOString() +
            "&select=id",
        ).catch(() => [])
      ).length;
      if (failures >= 4)
        await rpc("strike", { aid: actor, version: agent.rev }).catch(() => {});
      await log("malformed").catch(() => {});
    } else await log("denied").catch(() => {});
    const status =
      actor === "unverified"
        ? 401
        : message.startsWith("Rate limited")
          ? 429
          : rest
            ? 400
            : 200;
    return response(
      rest
        ? { error: message }
        : { jsonrpc: "2.0", id, error: { code: -32602, message } },
      status,
    );
  }
}
