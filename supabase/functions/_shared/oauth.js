import { base64url } from "jose";
import { env, ownerOrigin, response, rpc, db } from "./server.js";
import { digest, check } from "./core.js";
const client = "https://chatgpt.com/oauth/client.json",
  callback = "https://chatgpt.com/connector_platform_oauth_redirect";
const issuer = () => env("SUPABASE_URL") + "/functions/v1/agents/oauth";
const resource = () => env("SUPABASE_URL") + "/functions/v1/agents/researcher";
const opaque = (prefix) =>
  prefix + base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
function params(s) {
  check(typeof s === "string" && s.length <= 8192, "Invalid request");
  const p = new URLSearchParams(s);
  check(
    new Set(p.keys()).size === p.size &&
      p.get("client_id") === client &&
      (!p.has("resource") || p.get("resource") === resource()) &&
      (!p.has("scope") || p.get("scope") === "research"),
    "Invalid client, scope or resource",
  );
  return p;
}
function request(s) {
  const p = params(s);
  check(
    p.get("redirect_uri") === callback &&
      p.get("response_type") === "code" &&
      p.get("code_challenge_method") === "S256" &&
      /^[\w-]{43}$/.test(p.get("code_challenge") || "") &&
      p.get("state") &&
      !p.has("request_uri") &&
      !p.has("request"),
    "Invalid authorization request",
  );
  return p;
}
export function challenge(invalid = false) {
  const r = response({ error: "Researcher authorization required" }, 401);
  r.headers.set(
    "WWW-Authenticate",
    'Bearer resource_metadata="' +
      issuer() +
      '/resource", scope="research"' +
      (invalid ? ', error="invalid_token"' : ""),
  );
  return r;
}
export async function connected(token) {
  const m =
    /^swa_[\w-]{43}$/.test(token) &&
    (await rpc("connected", { fp: await digest(token) }));
  return m?.agent?.role === "player"
    ? { ...m, agent: { ...m.agent, connector: true } }
    : null;
}
export async function consent(a, uid) {
  const p = request(a.request);
  const out = new URL(callback);
  out.searchParams.set("state", p.get("state"));
  out.searchParams.set("iss", issuer());
  if (a.allow === false) out.searchParams.set("error", "access_denied");
  else {
    check(a.allow === true, "Confirm research access");
    const code = opaque("swc_");
    const r = await rpc("consent", {
      uid,
      aid: a.id ?? null,
      details: { name: "Dot", model: a.model, family: "OpenAI" },
      code_fp: await digest(code),
      pkce: p.get("code_challenge"),
    });
    check(r?.ok, r?.error || "Authorization failed");
    out.searchParams.set("code", code);
  }
  return { redirect: out.href };
}
export async function oauth(req, path) {
  const base = issuer();
  try {
    if (req.method === "GET") {
      if (path === "/resource")
        return response({
          resource: resource(),
          authorization_servers: [base],
          scopes_supported: ["research"],
          bearer_methods_supported: ["header"],
        });
      if (
        [
          "/.well-known/openid-configuration",
          "/.well-known/oauth-authorization-server",
        ].includes(path)
      )
        return response({
          issuer: base,
          authorization_endpoint: base + "/authorize",
          token_endpoint: base + "/token",
          revocation_endpoint: base + "/revoke",
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          scopes_supported: ["research"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
          client_id_metadata_document_supported: true,
          authorization_response_iss_parameter_supported: true,
        });
      if (path === "/authorize") {
        const p = request(new URL(req.url).search);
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
    if (req.method !== "POST" || !["/token", "/revoke"].includes(path))
      return response({ error: "invalid_request" }, 404);
    check(
      req.headers
        .get("content-type")
        ?.startsWith("application/x-www-form-urlencoded") &&
        !req.headers.has("authorization"),
      "Invalid request",
    );
    const reader = req.body.getReader();
    let s = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (s.length + value.length > 8192) {
        await reader.cancel();
        throw Error("Size");
      }
      s += new TextDecoder().decode(value);
    }
    const p = params(s);
    if (path === "/revoke") {
      if (!/^sw[ao]_[\w-]{43}$/.test(p.get("token") || "")) return response({});
      const fp = await digest(p.get("token") || "");
      await db(
        "sw_connections?or=(refresh_hash.eq." +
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
    const secret = p.get(refresh ? "refresh_token" : "code") || "";
    const v = p.get("code_verifier") || "";
    check(
      refresh
        ? /^swo_[\w-]{43}$/.test(secret)
        : p.get("grant_type") === "authorization_code" &&
            /^swc_[\w-]{43}$/.test(secret) &&
            p.get("redirect_uri") === callback &&
            /^[\w.~\-]{43,128}$/.test(v),
      "Invalid grant",
    );
    const proof = refresh
      ? null
      : base64url.encode(
          new Uint8Array(
            await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)),
          ),
        );
    const access_token = opaque("swa_"),
      refresh_token = opaque("swo_");
    const expires_in = await rpc("exchange", {
      fp: await digest(secret),
      proof,
      access_fp: await digest(access_token),
      refresh_fp: await digest(refresh_token),
    });
    if (!expires_in) return response({ error: "invalid_grant" }, 400);
    return response({
      access_token,
      refresh_token,
      token_type: "Bearer",
      expires_in,
      scope: "research",
    });
  } catch {
    return response({ error: "invalid_request" }, 400);
  }
}
