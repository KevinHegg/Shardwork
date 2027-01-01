import { replay } from "./replay.js";
import { restock } from "./restock.js";
import { investigate } from "./investigate.js";
import { gemini, googleChallenge, googleConnected } from "./gemini.js";
import { oauth, challenge, connected } from "./oauth.js";
import { publicBenchmark } from "./benchmark.js";
import { check } from "./core.js";
import { db, read, response, rpc } from "./server.js";
import {
  canReview,
  claimResearcher,
  access,
  sponsor,
  owner,
  ownerLogin,
  verify,
  origin,
  scopes,
  AgentAuthError,
} from "./access.js";
import { roles, version, toolsFor, dispatch } from "./moderate.js";
const who = "whoami.v1";
const modernVersion = "2026-07-28";
const serverInfo = { name: "shardwork", version: "1.14.0" };
const privateList = { ttlMs: 0, cacheScope: "private" };
const alias = (t) =>
  t.name === who
    ? "whoami_v1"
    : "v1_" + roles.player.find((n) => version(n) === t.name);
const available = (role, agent) => [
  ...toolsFor(role).filter(
    (t) =>
      (!t.name.startsWith("dispatch_") || agent.wing === "lightshard") &&
      (!t.name.startsWith("study.") ||
        (agent.status === "active" && agent.wing === "lightshard")) &&
      (!t.name.startsWith("peer.") || canReview(agent)) &&
      ((!t.name.startsWith("benchmark.") && t.name !== "analyze_curve.v1") ||
        agent.wing === "lightshard"),
  ),
  {
    name: who,
    description:
      "Check this agent’s verified identity, expiry and available tools.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];
function profile({ agent: a, issued_at, expires_at }) {
  return {
    agent: a.id,
    name: a.name,
    model: a.model,
    family: a.family,
    role: a.role,
    status: a.status,
    wing: a.wing,
    scope: scopes(a),
    issued_at,
    expires_at,
    tools: available(a.role, a).map(a.oauth ? alias : (t) => t.name),
  };
}
// Bound unauthenticated traffic in memory before any persistent work.
// Worker counters are a burst guard. Shared database counters enforce quotas.
const bursts = new Map();
function admit(group, cap) {
  const minute = Math.floor(Date.now() / 60000);
  let row = bursts.get(group);
  if (!row || row.minute !== minute) {
    row = { minute, n: 0 };
    bursts.set(group, row);
  }
  return ++row.n <= cap;
}
function limited(rest, id = null, wait) {
  const after = wait || 61 - (Math.floor(Date.now() / 1000) % 60);
  const message = "Rate limited. Retry after " + after + " seconds.";
  const result = response(
    rest
      ? { error: message, retry_after: after }
      : {
          jsonrpc: "2.0",
          id,
          error: { code: -32029, message, data: { retry_after: after } },
        },
    429,
  );
  result.headers.set("Retry-After", String(after));
  result.headers.set("Access-Control-Expose-Headers", "Retry-After");
  return result;
}
const allow = (who, cap) => rpc("limit", { who, cap });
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
// This is the only endpoint that accepts a one-time agent link. Never put
// its Authorization header or the returned connector key into audit logs.
async function register(req) {
  if (!admit("register", 60)) return limited(true);
  const invite = req.headers
    .get("authorization")
    ?.match(/^Bearer (swi_[A-Za-z0-9_-]{43})$/i)?.[1];
  if (!invite)
    return response({ error: "A private agent link is required." }, 401);
  if (Number(req.headers.get("content-length")) > 2048)
    return response({ error: "Request too large" }, 413);
  try {
    const details = await read(req, 2048);
    if (!(await allow("claims:total", 30))) return limited(true);
    const result = await claimResearcher(invite, details);
    if (result.limited) return limited(true);
    return response(result, result.error ? 409 : 201);
  } catch (e) {
    if (
      [
        "Supply model",
        "Supply name",
        "Supply family",
        "Select model family",
        "Send only name, model and family.",
        "Use a public agent nickname and model only.",
      ].includes(e.message)
    )
      return response({ error: e.message }, 400);
    if (
      e instanceof SyntaxError ||
      ["Missing body", "Too large"].includes(e.message)
    )
      return response({ error: "Supply a small JSON object." }, 400);
    return response(
      {
        error:
          "Registration unavailable. Check My researchers before retrying.",
      },
      503,
    );
  }
}
export async function handler(req) {
  if (req.method === "OPTIONS") return response({});
  const route = new URL(req.url).pathname
    .replace(/^\/functions\/v1/, "")
    .replace(/\/$/, "");
  if (route.startsWith("/agents/oauth/"))
    return admit("oauth", 120)
      ? oauth(req, route.slice("/agents/oauth".length))
      : limited(true);
  if (route.startsWith("/agents/gemini/"))
    return admit("gemini-oauth", 120)
      ? gemini(req, route.slice("/agents/gemini".length))
      : limited(true);
  const google = route === "/agents/gemini";
  const dedicated = google || route === "/agents/researcher";
  const deny = google ? googleChallenge : challenge;
  if (dedicated && !req.headers.has("authorization")) return deny();
  if (
    req.method === "GET" &&
    ["/agents/benchmark", "/functions/v1/agents/benchmark"].includes(
      new URL(req.url).pathname,
    )
  ) {
    if (!admit("benchmark_public", 90)) return limited(true);
    try {
      return response(await publicBenchmark());
    } catch {
      return response({ error: "Benchmark temporarily unavailable" }, 503);
    }
  }
  if (req.method !== "POST") return response({}, 405);
  const pathname = new URL(req.url).pathname;
  if (["/agents/register", "/functions/v1/agents/register"].includes(pathname))
    return register(req);
  const lane = pathname.split("/").at(-1);
  const privateLane = ["owner-login", "admin", "nightly", "access"].includes(
    lane,
  );
  if (!admit(privateLane ? lane : "mcp", privateLane ? 90 : 480))
    return limited(privateLane || lane === "whoami");
  if (Number(req.headers.get("content-length")) > 140000)
    return response({ error: "Request too large" }, 413);
  if (
    ["/agents/owner-login", "/functions/v1/agents/owner-login"].includes(
      pathname,
    )
  )
    return ownerLogin(req);
  const path = pathname.split("/").at(-1),
    admin = path === "admin",
    diagnostic = path === "whoami",
    rest = diagnostic || admin || path === "access" || path === "nightly";
  let actor = "unverified",
    role = "none",
    tool = "request",
    id = null,
    target = "",
    reason = "",
    summary = {},
    verified,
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
        (google && req.headers.get("origin") === "https://gemini.google.com") ||
        [origin, "https://chatgpt.com", "https://claude.ai"].includes(
          req.headers.get("origin"),
        ),
      "Origin denied",
    );
    const auth = req.headers.get("authorization");
    if (!auth) throw new AgentAuthError("missing_token");
    const token = auth.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token || token.length > 8192)
      throw new AgentAuthError("malformed_token");
    const msg = diagnostic ? { tool: who } : await read(req);
    id = msg.id ?? null;
    const call = msg.method === "tools/call";
    const headerVersion = req.headers.get("mcp-protocol-version");
    const bodyVersion =
      msg.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
    const discover = dedicated && msg.method === "server/discover";
    const modern =
      dedicated &&
      (discover ||
        headerVersion === modernVersion ||
        bodyVersion === modernVersion);
    // Older callers use initialize. Modern clients mirror request metadata
    // in headers. Reject ambiguous routing before executing a tool.
    if (
      modern &&
      (headerVersion === modernVersion ||
        bodyVersion === modernVersion ||
        req.headers.has("mcp-method")) &&
      (headerVersion !== bodyVersion ||
        req.headers.get("mcp-method") !== msg.method ||
        (call && req.headers.get("mcp-name") !== msg.params?.name))
    ) {
      return response(
        {
          jsonrpc: "2.0",
          id,
          error: { code: -32020, message: "HeaderMismatch" },
        },
        400,
      );
    }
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
    tool = dedicated && requestedName === "whoami_v1" ? who : requestedName;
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
    if (/^(v1_)?study[._]/.test(tool) || tool === "credit_choice") reason = "";
    const analysisCall =
      call &&
      ["analyze_curve", "analyze_curve.v1", "v1_analyze_curve"].includes(tool);
    if (analysisCall || tool.includes("dispatch")) {
      reason = "";
      target = "";
    }
    const isSponsor =
      admin ||
      path === "access" ||
      (!dedicated && call && onboard.includes(tool));
    if (
      (path === "access" || (call && onboard.includes(tool))) &&
      !(await allow("sponsor:entry", 90))
    )
      return limited(rest, id);
    if (!privateLane && !(await allow("mcp:entry", 480)))
      return limited(rest, id);
    const root = (await db("sw_root?id=eq.1"))[0];
    let u;
    if (path === "nightly") {
      check(
        token === root.scheduler &&
          [
            "score_due",
            "investigate_due",
            "restock_due",
            "replay_due",
          ].includes(tool),
        "Scheduler denied",
      );
      role = "scorer";
      actor = "nightly";
    } else if (isSponsor) {
      if (tool === "oauth_approve" || tool === "pair_approve")
        check(
          req.headers.get("origin") === origin && path === "access",
          "Origin denied",
        );
      u = await sponsor(req);
      role = admin ? "owner-request" : "sponsor";
      actor = u.id;
    } else {
      verified = google
        ? await googleConnected(token)
        : dedicated
          ? await connected(token)
          : await verify(token, root);
      if (!verified) return deny(true);
      if (dedicated) verified.agent.oauth = true;
      agent = verified.agent;
      role = agent.role;
      actor = agent.id;
    }
    const cap =
      role === "player"
        ? [12, 16, 30, 48][agent.level]
        : role === "curator"
          ? 12
          : 30;
    // Some managed clients negotiate MCP again before every tool call.
    // Only protocol methods get a separate budget. The account and project
    // limits below still count every request, including handshakes.
    const setup =
      dedicated &&
      role === "player" &&
      !call &&
      [
        "initialize",
        "notifications/initialized",
        "tools/list",
        "server/discover",
      ].includes(msg.method);
    if (!(await allow(setup ? "mcp-setup:" + actor : actor, setup ? 30 : cap)))
      return limited(rest, id);
    if (
      role === "sponsor" &&
      [
        "request_access",
        "renew",
        "refresh",
        "retire",
        "network_opt",
        "issue_link",
        "cancel_link",
        "oauth_approve",
        "pair_approve",
      ].includes(tool) &&
      (!(await allow("registration:" + actor, 6)) ||
        !(await allow("registration:total", 30)))
    )
      return limited(rest, id);
    if (
      call &&
      (/^(v1_)?benchmark[._]/.test(tool) || analysisCall) &&
      agent &&
      (!(await allow("bench:" + agent.sponsor, 36)) ||
        !(await allow("bench:total", 120)))
    )
      return limited(rest, id);
    if (
      call &&
      /^(v1_)?study[._]/.test(tool) &&
      agent &&
      (!(await allow("study:" + agent.sponsor, 18)) ||
        !(await allow("study:total", 90)))
    )
      return limited(rest, id);
    if (role === "player") {
      if (
        !(await allow("research:" + agent.sponsor, 48)) ||
        !(await allow("research:total", 240))
      )
        return limited(rest, id);
      if (
        [
          "grab_shard",
          "shard.grab.v1",
          "v1_grab_shard",
          "peer_grab",
          "peer.grab.v1",
          "v1_peer_grab",
        ].includes(tool) &&
        (!(await allow("draw:" + actor, 6)) || !(await allow("draw:total", 48)))
      )
        return limited(rest, id);
    }
    await log("requested");
    requested = true;
    let data,
      notification = false;
    if (diagnostic) data = profile(verified);
    else if (admin) {
      data = await owner(req, msg, u, root, dispatch);
      role = "owner";
    } else if (path === "nightly")
      data =
        tool === "replay_due"
          ? await replay()
          : tool === "restock_due"
            ? await restock()
            : tool === "investigate_due"
              ? await investigate()
              : await nightly();
    else if (u) data = await access(tool, args, u, root);
    else if (discover)
      data = {
        supportedVersions: [modernVersion, "2025-11-25"],
        capabilities: { tools: {} },
        _meta: { "io.modelcontextprotocol/serverInfo": serverInfo },
        ...privateList,
      };
    else if (!call && tool === "initialize")
      data = {
        protocolVersion: ["2025-11-25", "2025-06-18", "2025-03-26"].includes(
          msg.params?.protocolVersion,
        )
          ? msg.params.protocolVersion
          : "2025-11-25",
        capabilities: { tools: {} },
        serverInfo,
      };
    else if (tool === "notifications/initialized") notification = true;
    else if (tool === "ping") data = {};
    else if (!call && tool === "tools/list")
      data = {
        ...(modern ? privateList : {}),
        tools: dedicated
          ? available(role, agent).map((t) => ({
              ...t,
              name: alias(t),
              annotations: {
                readOnlyHint: [
                  who,
                  "analyze_curve.v1",
                  "study.status.v1",
                  "benchmark.status.v1",
                  "benchmark.grab.v1",
                  "my_standing.v1",
                ].includes(t.name),
                openWorldHint: false,
                destructiveHint: false,
              },
              securitySchemes: [{ type: "oauth2", scopes: ["research"] }],
            }))
          : available(role, agent),
      };
    else if (call && tool === who) {
      check(Object.keys(args).length === 0, "Check tool arguments");
      data = {
        content: [{ type: "text", text: JSON.stringify(profile(verified)) }],
      };
    } else {
      const name = roles[role].find(
        (n) => version(n) === tool || tool === n || tool === "v1_" + n,
      );
      if (!call || !name || (name.startsWith("peer_") && !canReview(agent)))
        throw new AgentAuthError("wrong_scope");
      const schema = toolsFor(role).find(
        (t) => t.name === version(name),
      ).inputSchema;
      check(
        schema.required.every((k) => Object.hasOwn(args, k)) &&
          Object.keys(args).every((k) => Object.hasOwn(schema.properties, k)),
        "Check tool arguments",
      );
      const payload = await dispatch(role, name, args, agent, root);
      if (analysisCall) {
        target = payload.id;
        summary = {
          engine: payload.engine,
          action: payload.action,
          source: payload.source,
          trend: payload.trend,
          shared: true,
          ...(payload.combined
            ? {
                combined: true,
                residual: payload.residual.status,
                masked_fit: payload.residual.masked_fit ?? null,
                alternate_trend: payload.alternate_trend?.trend ?? null,
              }
            : {}),
          ...(payload.measurement || payload.masked_fit
            ? {
                period_days: args.period_days,
                epoch_day: args.epoch_day,
                duration_hours: args.duration_hours,
              }
            : {}),
        };
      }
      if (role === "curator" && payload.attempt_id) {
        summary = {
          ...summary,
          attempt_id: payload.attempt_id,
          generation: payload.status,
        };
        target = payload.id || payload.duplicate_of || "";
      }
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
    if (modern && !notification)
      data = {
        resultType: "complete",
        ...(call ? { isError: false } : {}),
        ...data,
      };
    await log("completed");
    if (notification) return new Response(null, { status: 202 });
    return response(rest ? data : { jsonrpc: "2.0", id, result: data });
  } catch (e) {
    if (e instanceof AgentAuthError) {
      if (dedicated && e.status === 401) return deny(true);
      // An unauthenticated caller controls the request body. Never persist
      // free text from a rejected request or echo it as diagnostic data.
      reason = "Authentication check";
      target = "";
      summary = { auth_error: e.code };
      if (
        ![
          "initialize",
          "tools/list",
          who,
          "ping",
          "notifications/initialized",
        ].includes(tool)
      )
        tool = "request";
      if (actor !== "unverified") await log("denied").catch(() => {});
      const result = response(
        rest
          ? { error: e.message, code: e.code }
          : {
              jsonrpc: "2.0",
              id:
                typeof id === "number" ||
                (typeof id === "string" && /^[\w-]{1,64}$/.test(id))
                  ? id
                  : null,
              error: {
                code: e.status === 403 ? -32003 : -32001,
                message: e.message,
                data: { code: e.code },
              },
            },
        e.status,
      );
      result.headers.set(
        "WWW-Authenticate",
        e.status === 403
          ? 'Bearer error="insufficient_scope"'
          : e.code === "missing_token"
            ? 'Bearer realm="shardwork"'
            : 'Bearer error="invalid_token"',
      );
      return result;
    }
    if (e.retry_after && role === "curator") {
      await log("denied").catch(() => {});
      return limited(rest, id, e.retry_after);
    }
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
    } else if (actor !== "unverified") await log("denied").catch(() => {});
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
