import { check, digest } from "./core.js";
export const env = (k) => Deno.env.get(k) || "";
export const headers = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization,apikey,content-type,mcp-protocol-version,mcp-method,mcp-name",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
};
export function response(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers });
}
const requestBodies = new WeakMap();
export async function read(req, limit = 140000) {
  const reader = req.body?.getReader();
  check(reader, "Missing body");
  const decoder = new TextDecoder();
  let text = "",
    n = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > limit) {
      await reader.cancel();
      throw Error("Too large");
    }
    text += decoder.decode(value, { stream: true });
  }
  text += decoder.decode();
  requestBodies.set(req, text);
  return JSON.parse(text);
}
export async function db(path, body, method = body ? "POST" : "GET") {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(env("SUPABASE_URL") + "/rest/v1/" + path, {
    method,
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      Prefer: "return=representation",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    const cause = await r.json().catch(() => ({}));
    if (path === "rpc/sw_restock_finish") {
      const err = new Error("Warehouse receipt unavailable");
      err.category =
        cause.message === "Invalid supply"
          ? "integrity"
          : /^[A-Z0-9]{5,10}$/.test(cause.code || "")
            ? cause.code
            : "HTTP" + r.status;
      throw err;
    }
    throw Error(
      cause.code === "23505"
        ? "Already recorded. Check your logbook."
        : "Database request rejected",
    );
  }
  return r.status === 204 ? null : r.json();
}
// Sign-in binds the enrolled passkey to a browser public key. Each request
// proves possession without sending a reusable credential. Recovery clears
// all bindings. Keep existing one-hour sessions separate until they expire.
export const ownerOrigin = "https://kevinhegg.github.io";
export const ownerPrefix = "swowner_";
const sessionKey = async (token) => "login:" + (await digest(token));
export const binding = (root, kind) =>
  digest(
    JSON.stringify([
      "shardwork",
      kind,
      root.owner_id,
      root.owner_email_hash,
      root.passkey.id,
    ]),
  );
export async function ownerAccount(root) {
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(
    env("SUPABASE_URL") + "/auth/v1/admin/users/" + root.owner_id,
    {
      headers: { apikey: key, Authorization: "Bearer " + key },
      redirect: "error",
      cache: "no-store",
    },
  );
  check(
    r.ok,
    r.status === 404 ? "Owner unavailable" : "Account service unavailable",
  );
  const u = await r.json();
  check(
    u.id === root.owner_id &&
      u.email_confirmed_at &&
      !u.is_anonymous &&
      !u.deleted_at &&
      (!u.banned_until || Date.parse(u.banned_until) <= Date.now()) &&
      u.email &&
      (await digest(u.email.trim().toLowerCase())) === root.owner_email_hash,
    "Owner unavailable",
  );
  return { id: u.id, email: u.email, email_confirmed_at: u.email_confirmed_at };
}
export async function createOwnerSession(root, token) {
  const expires_at = Math.floor(Date.now() / 1000) + 3600;
  await db("sw_challenges", {
    nonce: await sessionKey(token),
    sponsor: root.owner_id,
    action_hash: await binding(root, "session"),
    expires: new Date(expires_at * 1000).toISOString(),
  });
  return { access_token: token, expires_at };
}
const authorizedRequests = new WeakSet();
export const verifiedOwnerRequest = (req) => authorizedRequests.has(req);
const deviceKey = async (device) => "device:" + (await digest(device));
function decode(value) {
  return Uint8Array.from(
    atob(value.replace(/-/g, "+").replace(/_/g, "/")),
    (c) => c.charCodeAt(0),
  );
}
export function devicePublicKey(device) {
  check(
    typeof device === "string" && /^[\w-]{87}$/.test(device),
    "Invalid device",
  );
  return crypto.subtle.importKey(
    "raw",
    decode(device),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
}
export async function rememberDevice(root, device) {
  await devicePublicKey(device);
  await db("sw_challenges", {
    nonce: await deviceKey(device),
    sponsor: root.owner_id,
    action_hash: await binding(root, "device:" + device),
    expires: "infinity",
  });
  return { device };
}
async function deviceIdentity(req, proof, logout) {
  const denied = "Sign in again to continue";
  const [, device, timestamp, nonce, signature] = proof;
  const body = requestBodies.get(req);
  const endpoint = new URL(req.url).pathname.split("/").at(-1);
  check(
    req.method === "POST" &&
      body &&
      Math.abs(Date.now() - Number(timestamp)) < 120000,
    denied,
  );
  const data = new TextEncoder().encode(
    JSON.stringify(["Shardwork/v1", device, endpoint, timestamp, nonce, body]),
  );
  check(
    await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      await devicePublicKey(device),
      decode(signature),
      data,
    ),
    denied,
  );
  const where =
    "sw_challenges?nonce=eq." +
    encodeURIComponent(await deviceKey(device)) +
    "&expires=gt." +
    encodeURIComponent(new Date().toISOString()) +
    "&select=sponsor,action_hash";
  if (logout) {
    await db(where, undefined, "DELETE");
    return { signed_out: true };
  }
  const [row] = await db(where);
  check(row, denied);
  const [root] = await db(
    "sw_root?id=eq.1&select=owner_id,owner_email_hash,passkey",
  );
  check(
    root?.passkey &&
      row.sponsor === root.owner_id &&
      row.action_hash === (await binding(root, "device:" + device)),
    denied,
  );
  const account = await ownerAccount(root);
  // A unique insert consumes a signed request exactly once, including races.
  // Keep the replay guard beyond the full clock-skew window.
  await db("sw_challenges", {
    nonce: "used:" + nonce,
    sponsor: root.owner_id,
    action_hash: row.action_hash,
    expires: new Date(Date.now() + 300000).toISOString(),
  });
  authorizedRequests.add(req);
  return account;
}
export async function ownerIdentity(req, logout = false) {
  check(req.headers.get("origin") === ownerOrigin, "Wrong origin");
  const proof = req.headers
    .get("authorization")
    ?.match(/^Bearer swowner_([\w-]{87})~(\d{13})~([\w-]{32})~([\w-]{86})$/);
  if (proof) return deviceIdentity(req, proof, logout);
  const token = req.headers
    .get("authorization")
    ?.match(/^Bearer (swowner_[a-zA-Z0-9_-]{43})$/)?.[1];
  const denied = "Sign in again to continue";
  check(token && req.headers.get("origin") === ownerOrigin, denied);
  const where =
    "sw_challenges?nonce=eq." +
    encodeURIComponent(await sessionKey(token)) +
    "&expires=gt." +
    encodeURIComponent(new Date().toISOString()) +
    "&select=sponsor,action_hash";
  if (logout) {
    await db(where, undefined, "DELETE");
    return { signed_out: true };
  }
  const [row] = await db(where);
  check(row, denied);
  const [root] = await db(
    "sw_root?id=eq.1&select=owner_id,owner_email_hash,passkey",
  );
  check(
    root?.passkey &&
      row.sponsor === root.owner_id &&
      row.action_hash === (await binding(root, "session")),
    denied,
  );
  return ownerAccount(root);
}
export async function identity(req) {
  const auth = req.headers.get("authorization");
  if (!auth) return null;
  if (auth.startsWith("Bearer " + ownerPrefix)) return ownerIdentity(req);
  const r = await fetch(env("SUPABASE_URL") + "/auth/v1/user", {
    headers: { apikey: env("SUPABASE_ANON_KEY"), authorization: auth },
  });
  check(r.ok, "Sign in again to continue");
  const u = await r.json();
  check(u.id, "Missing user");
  return u;
}
export const user = async (req) => (await identity(req))?.id ?? null;
export const rpc = (name, params = {}) => db("rpc/sw_" + name, params);
