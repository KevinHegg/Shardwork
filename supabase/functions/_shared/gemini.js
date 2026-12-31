import { base64url } from "jose";
import { db, env, ownerOrigin, read, response, rpc } from "./server.js";
import { check, digest } from "./core.js";

// Separate issuer, resource, client records, token prefixes and SQL checks.
// This is a Shardwork OAuth server. No Google account passwords or API keys.
const issuer = () => env("SUPABASE_URL") + "/functions/v1/agents/gemini";
const random = (prefix) =>
  prefix + base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const clientPattern = /^swg_[\w-]{43}$/;
const redirect = (s) =>
  typeof s === "string" &&
  s.length <= 1024 &&
  /^https:\/\/oauth-redirect(?:-sandbox|-test)?\.googleusercontent\.com\/[ar]\/[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/.test(
    s,
  ) &&
  new URL(s).href === s;
const validScope = (p) => !p.has("scope") || p.get("scope") === "research";
const problem = (error, status = 400) => response({ error }, status);
function metadata() {
  const base = issuer();
  return {
    issuer: base,
    authorization_endpoint: base + "/authorize",
    registration_endpoint: base + "/register",
    token_endpoint: base + "/token",
    revocation_endpoint: base + "/revoke",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    scopes_supported: ["research"],
    token_endpoint_auth_methods_supported: [
      "client_secret_basic",
      "client_secret_post",
      "none",
    ],
    code_challenge_methods_supported: ["S256"],
    authorization_response_iss_parameter_supported: true,
  };
}
export function googleChallenge(invalid = false) {
  const r = problem("Researcher authorization required", 401);
  r.headers.set(
    "WWW-Authenticate",
    'Bearer resource_metadata="' +
      issuer() +
      '/.well-known/oauth-protected-resource", scope="research"' +
      (invalid ? ', error="invalid_token"' : ""),
  );
  return r;
}
async function register(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers.get("content-type") || ""))
    return problem("invalid_client_metadata");
  const a = await read(req, 12288);
  const uris = a?.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length < 1 ||
    uris.length > 12 ||
    !uris.every(redirect) ||
    new Set(uris).size !== uris.length
  )
    return problem("invalid_redirect_uri");
  const methods = metadata().token_endpoint_auth_methods_supported;
  const method = a.token_endpoint_auth_method ?? "client_secret_basic";
  const grants = a.grant_types ?? ["authorization_code", "refresh_token"];
  if (
    !methods.includes(method) ||
    !Array.isArray(grants) ||
    !grants.includes("authorization_code") ||
    !grants.every((g) => metadata().grant_types_supported.includes(g)) ||
    (a.response_types !== undefined &&
      (!Array.isArray(a.response_types) ||
        a.response_types.length !== 1 ||
        a.response_types[0] !== "code")) ||
    (a.scope !== undefined && a.scope !== "research")
  )
    return problem("invalid_client_metadata");
  if (!(await rpc("limit", { who: "gemini:dcr", cap: 12 }))) {
    const r = problem("temporarily_unavailable", 429);
    r.headers.set("Retry-After", "60");
    return r;
  }
  const id = random("swg_"),
    secret = method === "none" ? null : random("swgs_");
  await db("sw_google_clients", {
    id,
    redirects: uris,
    method,
    can_refresh: grants.includes("refresh_token"),
    secret_fp: secret ? await digest(secret) : null,
  });
  return response(
    {
      client_id: id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      redirect_uris: uris,
      token_endpoint_auth_method: method,
      response_types: ["code"],
      grant_types: grants,
      scope: "research",
    },
    201,
  );
}
async function client(id) {
  check(clientPattern.test(id), "Unknown client");
  const [c] = await db(
    "sw_google_clients?id=eq." +
      id +
      "&select=method,secret_fp,redirects,can_refresh",
  );
  check(c, "Unknown client");
  return c;
}
function params(s) {
  check(typeof s === "string" && s.length <= 12288, "Invalid request");
  const p = new URLSearchParams(s);
  check(
    new Set(p.keys()).size === p.size &&
      validScope(p) &&
      (!p.has("resource") || p.get("resource") === issuer()) &&
      !p.has("request") &&
      !p.has("request_uri"),
    "Invalid request",
  );
  return p;
}
async function start(s) {
  const p = params(s),
    dest = p.get("redirect_uri");
  check(
    p.get("response_type") === "code" &&
      redirect(dest) &&
      p.get("code_challenge_method") === "S256" &&
      /^[\w-]{43}$/.test(p.get("code_challenge") || "") &&
      p.get("state"),
    "Invalid authorization",
  );
  const c = await client(p.get("client_id"));
  check(c.redirects.includes(dest), "Unregistered redirect");
  return p;
}
export async function googleConsent(a, uid) {
  const p = await start(a.request);
  const out = new URL(p.get("redirect_uri"));
  out.searchParams.set("state", p.get("state"));
  out.searchParams.set("iss", issuer());
  if (a.allow === false) out.searchParams.set("error", "access_denied");
  else {
    check(a.allow === true, "Confirm research access");
    const code = random("swgc_");
    const result = await rpc("google_consent", {
      uid,
      aid: a.id ?? null,
      details: { family: "Google", name: "Gemini", model: a.model },
      code_fp: await digest(code),
      pkce: p.get("code_challenge"),
      cid: p.get("client_id"),
      dest: out.origin + out.pathname,
    });
    check(result?.ok, result?.error || "Authorization failed");
    out.searchParams.set("code", code);
  }
  return { redirect: out.href };
}
export async function googleConnected(token) {
  if (!/^swga_[\w-]{43}$/.test(token)) return null;
  const m = await rpc("google_connected", { fp: await digest(token) });
  return m?.agent?.family === "Google" && m.agent.role === "player"
    ? { ...m, agent: { ...m.agent, connector: true } }
    : null;
}
async function credentials(p, header) {
  let id = p.get("client_id"),
    secret = p.get("client_secret"),
    method = secret === null ? "none" : "client_secret_post";
  if (header !== null) {
    check(
      /^Basic [a-zA-Z0-9+/=]{1,1024}$/i.test(header) && !p.has("client_secret"),
      "Invalid client",
    );
    const pair = atob(header.slice(6)).split(":");
    check(
      pair.length === 2 && (!p.has("client_id") || id === pair[0]),
      "Invalid client",
    );
    [id, secret] = pair;
    method = "client_secret_basic";
  }
  const c = await client(id);
  check(
    c.method === method &&
      (method === "none" || (secret && (await digest(secret)) === c.secret_fp)),
    "Invalid client",
  );
  return { id, method, canRefresh: c.can_refresh };
}
async function exchange(req, revoke) {
  check(
    /^application\/x-www-form-urlencoded(?:;|$)/i.test(
      req.headers.get("content-type") || "",
    ),
    "Invalid request",
  );
  const reader = req.body.getReader(),
    decoder = new TextDecoder();
  let body = "",
    size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.byteLength) > 12288) {
      await reader.cancel();
      return problem("invalid_request", 413);
    }
    body += decoder.decode(value, { stream: true });
  }
  const p = params(body + decoder.decode());
  const auth = await credentials(p, req.headers.get("authorization")).catch(
    () => null,
  );
  if (!auth) {
    const r = problem("invalid_client", 401);
    r.headers.set("WWW-Authenticate", 'Basic realm="Shardwork"');
    return r;
  }
  if (revoke) {
    const fp = await digest(p.get("token") || "");
    await db(
      "sw_connections?google_client=eq." +
        auth.id +
        "&or=(refresh_hash.eq." +
        fp +
        ",access_hash.eq." +
        fp +
        ")",
      undefined,
      "DELETE",
    );
    return response({});
  }
  const refresh = p.get("grant_type") === "refresh_token";
  if (refresh && !auth.canRefresh) return problem("unauthorized_client");
  if (!refresh && p.get("grant_type") !== "authorization_code")
    return problem("unsupported_grant_type");
  const value = p.get(refresh ? "refresh_token" : "code") || "",
    v = p.get("code_verifier") || "";
  if (
    !(refresh
      ? /^swgr_[\w-]{43}$/.test(value)
      : /^swgc_[\w-]{43}$/.test(value) &&
        redirect(p.get("redirect_uri")) &&
        /^[\w.~\-]{43,128}$/.test(v))
  )
    return problem("invalid_grant");
  const proof = refresh
    ? null
    : base64url.encode(
        new Uint8Array(
          await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)),
        ),
      );
  const access_token = random("swga_"),
    refresh_token = refresh && auth.method !== "none" ? value : random("swgr_");
  const expires_in = await rpc("google_exchange", {
    fp: await digest(value),
    proof,
    access_fp: await digest(access_token),
    refresh_fp: auth.canRefresh ? await digest(refresh_token) : null,
    cid: auth.id,
    dest: refresh ? null : p.get("redirect_uri"),
  });
  if (!expires_in) return problem("invalid_grant");
  return response({
    access_token,
    ...(auth.canRefresh ? { refresh_token } : {}),
    token_type: "Bearer",
    expires_in,
    scope: "research",
  });
}
export async function gemini(req, path) {
  try {
    if (req.method === "GET") {
      if (path === "/.well-known/oauth-protected-resource")
        return response({
          resource: issuer(),
          resource_name: "Shardwork",
          authorization_servers: [issuer()],
          scopes_supported: ["research"],
          bearer_methods_supported: ["header"],
        });
      if (
        [
          "/.well-known/oauth-authorization-server",
          "/.well-known/openid-configuration",
        ].includes(path)
      )
        return response(metadata());
      if (path === "/authorize") {
        const p = await start(new URL(req.url).search);
        return new Response(null, {
          status: 302,
          headers: {
            Location: ownerOrigin + "/Shardwork/connect.html#" + p.toString(),
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
          },
        });
      }
    }
    if (req.method === "POST") {
      if (path === "/register") return await register(req);
      if (["/token", "/revoke"].includes(path))
        return await exchange(req, path === "/revoke");
    }
    return problem("invalid_request", 404);
  } catch {
    return problem("invalid_request");
  }
}
