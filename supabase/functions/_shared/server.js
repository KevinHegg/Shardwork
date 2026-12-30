import { check } from "./core.js";
export const env = (k) => Deno.env.get(k) || "";
export const headers = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization,apikey,content-type,mcp-protocol-version",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
};
export function response(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers });
}
export async function read(req) {
  const reader = req.body?.getReader();
  check(reader, "Missing body");
  const decoder = new TextDecoder();
  let text = "",
    n = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > 140000) {
      await reader.cancel();
      throw Error("Too large");
    }
    text += decoder.decode(value, { stream: true });
  }
  return JSON.parse(text + decoder.decode());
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
    throw Error(
      cause.code === "23505"
        ? "Already recorded. Check your logbook."
        : "Database request rejected",
    );
  }
  return r.status === 204 ? null : r.json();
}
export async function identity(req) {
  const auth = req.headers.get("authorization");
  if (!auth) return null;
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
