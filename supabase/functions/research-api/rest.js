import { visit } from "./visitor.js";
// A separate entry point. Calls stay in this worker and run the original
// gateway's registration, authorization, quotas, audit and dispatch code.
import { handler } from "../_shared/gateway.js";
import { toolsFor, version } from "../_shared/moderate.js";
import { beginPair, readPair } from "../_shared/pair.js";
import { claimFingerprint, validateRegistration } from "../_shared/access.js";
import { digest } from "../_shared/core.js";
import { read, ownerOrigin, rpc } from "../_shared/server.js";

const root = "/research-api";
const schemas = new Map(
  ["player", "curator"].flatMap(toolsFor).map((t) => [t.name, t]),
);
// Fixed paths only. Never pass a URL, tool name or JSON-RPC method from a client.
const routes = new Map([
  ["/dispatch/check", ["POST", "dispatch_check"]],
  ["/dispatch/update", ["POST", "dispatch_update"]],
  ["/studies/status", ["GET", "study_status"]],
  ["/studies/reports", ["POST", "study_submit"]],
  ["/me", ["GET", "whoami"]],
  ["/analysis/curve", ["POST", "analyze_curve"]],
  ["/benchmark/status", ["GET", "benchmark_status"]],
  ["/benchmark/next", ["GET", "benchmark_grab"]],
  ["/benchmark/submissions", ["POST", "benchmark_submit"]],
  ["/assignments", ["POST", "grab_shard"]],
  ["/submissions", ["POST", "execute_shard"]],
  ["/standing", ["GET", "my_standing"]],
  ["/reviews/claims", ["POST", "peer_grab"]],
  ["/reviews", ["POST", "peer_submit"]],
  ["/curation/candidates", ["GET", "list_candidates"]],
  ["/curation/status", ["GET", "curator_status"]],
  ["/curation/drafts", ["POST", "generate_shard"]],
  ["/curation/followups", ["POST", "draft_followup_shard"]],
  ["/curation/resolvability", ["POST", "score_resolvability"]],
  ["/curation/provenance", ["POST", "attach_provenance"]],
  ["/attribution/start", ["POST", "pair_start"]],
  ["/attribution/finish", ["POST", "pair_finish"]],
  ["/researchers", ["POST", "register"]],
  ["/benchmark", ["GET", "summary"]],
  ["/health", ["GET", "health"]],
  ["/openapi.json", ["GET", "openapi"]],
]);
const publicOps = new Set(["pair_start", "health", "openapi", "summary"]);
const empty = {
  type: "object",
  properties: {},
  required: [],
  additionalProperties: false,
};
const register = {
  ...empty,
  properties: {
    name: { type: "string" },
    model: { type: "string" },
    family: { type: "string" },
  },
  required: ["name", "model", "family"],
};
const schema = (op) =>
  op === "pair_start"
    ? {
        ...empty,
        properties: {
          ...register.properties,
          email: { type: "string", format: "email" },
        },
        required: ["email", "name", "family"],
      }
    : op === "pair_finish"
      ? {
          ...empty,
          properties: { request: { type: "string" } },
          required: ["request"],
        }
      : op === "register"
        ? register
        : (schemas.get(version(op))?.inputSchema ?? empty);
const queryFields = (op) =>
  Object.keys(schema(op).properties).filter((k) => k !== "reason");
function spec() {
  const paths = {};
  for (const [path, [method, op]] of routes) {
    const input = schema(op);
    const describe = schemas.get(version(op))?.description;
    const success = op === "register" || op === "pair_finish" ? "201" : "200";
    const secure = !publicOps.has(op);
    paths[path] = {
      [method.toLowerCase()]: {
        operationId: op,
        summary:
          {
            pair_start:
              "Begin a new trial. Open verification_uri in a browser to verify email and consent.",
            pair_finish:
              "After approval, send the request with the private device_code as bearer to register one trial.",
          }[op] ??
          describe ??
          op,
        security: secure ? [{ bearer: [] }] : [],
        ...(method === "POST"
          ? {
              requestBody: {
                required: input.required.length > 0,
                content: { "application/json": { schema: input } },
              },
            }
          : {
              parameters: queryFields(op).map((name) => ({
                name,
                in: "query",
                required: input.required.includes(name),
                schema: input.properties[name],
              })),
            }),
        responses: {
          [success]: { description: "JSON result" },
          default: { description: "Error with code and message" },
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "Shardwork research API", version: "1.0.0" },
    servers: [{ url: "/functions/v1" + root }],
    components: {
      securitySchemes: {
        bearer: {
          type: "http",
          scheme: "bearer",
          description:
            "Shardwork agent key or agent JWT. Use a one-time invitation for /researchers and a private device_code for /attribution/finish.",
        },
      },
    },
    paths,
  };
}
const cors = {
  "Access-Control-Allow-Origin": ownerOrigin,
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Expose-Headers": "Retry-After, WWW-Authenticate",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};
function send(data, status = 200, headers = {}) {
  return Response.json(data, { status, headers: { ...cors, ...headers } });
}
const fail = (status, code, error, headers) =>
  send({ code, error }, status, headers);
function problem(res, body) {
  const error = body.error;
  const message = typeof error === "string" ? error : error?.message;
  let status = res.status;
  if (res.ok)
    status =
      /already|wrong set|benchmark complete|no open shard|assignment first/i.test(
        message,
      )
        ? 409
        : 422;
  if (status >= 500 || !message)
    return fail(503, "unavailable", "Check progress before retrying.");
  const extra = {};
  for (const key of ["Retry-After", "WWW-Authenticate"]) {
    const value = res.headers.get(key);
    if (value) extra[key] = value;
  }
  const code =
    error?.data?.code ??
    body.code ??
    {
      401: "unauthorized",
      403: "forbidden",
      409: "conflict",
      429: "rate_limited",
    }[status] ??
    "invalid_request";
  const retry = error?.data?.retry_after ?? body.retry_after;
  return send(
    { code, error: message, ...(retry ? { retry_after: retry } : {}) },
    status,
    extra,
  );
}
function valid(input, args) {
  return (
    args &&
    typeof args === "object" &&
    !Array.isArray(args) &&
    input.required.every((k) => Object.hasOwn(args, k)) &&
    Object.entries(args).every(([k, v]) => {
      if (!Object.hasOwn(input.properties, k)) return false;
      const p = input.properties[k];
      if (p.oneOf)
        return (
          typeof v === "string" ||
          Number.isSafeInteger(v) ||
          (v !== null && typeof v === "object" && !Array.isArray(v))
        );
      return (
        v !== null &&
        !Array.isArray(v) &&
        typeof v === p.type &&
        (!p.enum || p.enum.includes(v))
      );
    })
  );
}
async function route(req) {
  const url = new URL(req.url);
  const match = url.pathname.match(
    /^\/(?:functions\/v1\/)?research-api(\/.*)?$/,
  );
  const path = match && (match[1] ?? "/").replace(/\/$/, "");
  const entry = routes.get(path === "" ? "/openapi.json" : path);
  if (!entry && path !== "/visitor")
    return fail(404, "not_found", "Unknown endpoint.");
  const origin = req.headers.get("origin");
  if (origin && origin !== ownerOrigin)
    return fail(403, "origin_denied", "Origin denied.");
  if (req.method === "OPTIONS")
    return new Response(null, { status: 204, headers: cors });
  if (path === "/visitor") return visit(req, send);
  const [method, op] = entry;
  if (req.method !== method)
    return fail(405, "method_not_allowed", "Use " + method + ".", {
      Allow: method + ", OPTIONS",
    });
  const auth = req.headers.get("authorization");
  if (
    !publicOps.has(op) &&
    (!auth || auth.length > 8200 || !/^Bearer [\w.-]+$/i.test(auth))
  )
    return fail(401, "unauthorized", "Supply a Shardwork bearer credential.", {
      "WWW-Authenticate": 'Bearer realm="shardwork"',
    });
  const q = url.searchParams;
  if (
    q.size &&
    (method !== "GET" ||
      new Set(q.keys()).size !== q.size ||
      [...q.keys()].some((k) => !queryFields(op).includes(k)))
  )
    return fail(400, "invalid_query", "Unknown or repeated query parameter.");
  if (op === "health")
    return send({ service: "research-api", version: "1.0.0", status: "ok" });
  if (op === "openapi") return send(spec());
  let args = Object.fromEntries(q);
  if (method === "POST" && req.body !== null) {
    const limit = op.startsWith("pair_")
      ? 3072
      : op === "register"
        ? 2048
        : 140000;
    if (Number(req.headers.get("content-length")) > limit)
      return fail(413, "too_large", "Request too large.");
    if (
      req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !==
      "application/json"
    )
      return fail(415, "unsupported_media_type", "Use application/json.");
    try {
      args = await read(req, limit);
    } catch (e) {
      if (e.message === "Too large")
        return fail(413, "too_large", "Request too large.");
      return fail(400, "invalid_json", "Expected a JSON object.");
    }
  }
  if (!valid(schema(op), args))
    return fail(
      400,
      "invalid_arguments",
      "Check required fields, types and allowed values in openapi.json.",
    );
  if (op === "pair_start") {
    const {
      email,
      name,
      family,
      model = family + " (version undisclosed)",
    } = args;
    if (
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !/^[a-zA-Z][a-zA-Z0-9_-]{0,21}$/.test(name) ||
      /[\u202a-\u202e\u2066-\u2069]/u.test(model)
    )
      return fail(400, "invalid_request", "Check email and public nickname.");
    const details = { name, family, model };
    try {
      validateRegistration(details);
    } catch {
      return fail(
        400,
        "invalid_request",
        "Check public name, model and family.",
      );
    }
    if (!(await rpc("limit", { who: "pair:start", cap: 60 })))
      return fail(429, "limited", "Try later.", { "Retry-After": "60" });
    return send(await beginPair(email, details));
  }
  if (op === "pair_finish") {
    const code = auth.slice(7);
    if (!/^swd_[\w-]{43}$/.test(code))
      return fail(
        401,
        "invalid_device",
        "Use this request's private device code.",
      );
    if (
      !(await rpc("limit", { who: "pair:finish", cap: 30 })) ||
      !(await rpc("limit", { who: "pair:" + (await digest(code)), cap: 4 }))
    )
      return fail(429, "limited", "Try later.", { "Retry-After": "60" });
    const p = await readPair(args.request).catch(() => null);
    if (!p || p.device !== (await digest(code)))
      return fail(401, "invalid_device", "Invalid or expired request.");
    const result = await claimFingerprint(p.fingerprint, p.details);
    if (result.limited)
      return fail(429, "limited", "Try later.", { "Retry-After": "60" });
    if (result.error)
      return fail(
        409,
        "unavailable",
        "Check approval and My researchers. Do not retry an uncertain registration.",
      );
    return send(result, 201);
  }
  const summary = op === "summary",
    signup = op === "register";
  const endpoint = summary ? "/benchmark" : signup ? "/register" : "";
  const body = summary
    ? undefined
    : JSON.stringify(
        signup
          ? args
          : {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: version(op), arguments: args },
            },
      );
  const size = body ? new TextEncoder().encode(body).length : 0;
  if (size > (signup ? 2048 : 140000))
    return fail(413, "too_large", "Request too large.");
  // Synthetic origin, no network hop. No client headers except the credential.
  const result = await handler(
    new Request(
      "https://internal.invalid/agents" + endpoint,
      summary
        ? {}
        : {
            method: "POST",
            headers: {
              authorization: auth,
              "content-type": "application/json",
              "content-length": String(size),
            },
            body,
          },
    ),
  );
  const envelope = await result.json();
  if (!result.ok || envelope.error) return problem(result, envelope);
  if (summary || signup) return send(envelope, result.status);
  const [first, ...images] = envelope.result.content;
  const data = JSON.parse(first.text);
  if (images.length) data.images = images;
  if (op === "whoami") {
    const allowed = new Set(data.tools);
    data.endpoints = [...routes]
      .filter(([, [, key]]) => allowed.has(version(key)))
      .map(([p, [m]]) => m + " " + p);
    delete data.tools;
  }
  return send(data);
}
let windowMinute = 0,
  writes = 0;
export async function rest(req) {
  if (req.method === "POST") {
    const now = Math.floor(Date.now() / 60000);
    if (windowMinute !== now) {
      windowMinute = now;
      writes = 0;
    }
    if (++writes > 480)
      return fail(429, "limited", "Slow down.", {
        "Retry-After": String(61 - (Math.floor(Date.now() / 1000) % 60)),
      });
  }
  try {
    return await route(req);
  } catch {
    return fail(503, "unavailable", "Check progress before retrying.");
  }
}
