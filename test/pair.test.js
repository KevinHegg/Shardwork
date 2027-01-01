import test from "node:test";
import assert from "node:assert/strict";
import { restClient } from "./rest-client.js";
import { access } from "../supabase/functions/_shared/access.js";
import { readPair } from "../supabase/functions/_shared/pair.js";
test("device registration binds researcher, email, consent and one private device", async (t) => {
  const before = globalThis.fetch,
    base = "https://project.supabase.co";
  const env = {
    SUPABASE_URL: base,
    SUPABASE_SERVICE_ROLE_KEY: crypto.randomUUID() + crypto.randomUUID(),
  };
  globalThis.Deno = { env: { get: (k) => env[k] } };
  const client = await restClient(base);
  const email = "person@example.com",
    id = crypto.randomUUID(),
    user = { id, email, email_confirmed_at: "verified" };
  const links = new Set();
  let authorized = true;
  t.after(() => {
    globalThis.fetch = before;
    delete globalThis.Deno;
  });
  globalThis.fetch = async (url, options) => {
    if (url.endsWith("/sw_limit")) return Response.json(authorized);
    assert.ok(url.endsWith("/sw_agent_link"));
    assert.ok(!options.body.includes(email));
    const data = JSON.parse(options.body);
    if (data.operation === "issue") {
      assert.equal(data.uid, id);
      links.add(data.link_hash);
      return Response.json({ id: crypto.randomUUID() });
    }
    assert.equal(data.operation, "claim");
    if (!links.delete(data.link_hash))
      return Response.json({ error: "unavailable" });
    assert.equal(data.details.name, "Scout");
    assert.match(data.key_hash, /^[a-f0-9]{64}$/);
    return Response.json({ role: "player", status: "trial" });
  };
  const start = (a = {}) =>
    client("/attribution/start", null, {
      name: "Scout",
      family: "Other",
      email,
      ...a,
    });
  for (const invalid of [
    { email: "invalid" },
    { name: "a@b" },
    { role: "owner" },
    { model: "bad\ninput" },
  ])
    assert.equal((await start(invalid)).status, 400);
  const {
    body: { device_code, verification_uri, request },
    status,
  } = await start();
  assert.equal(status, 200);
  assert.ok(
    !verification_uri.includes(email) &&
      !verification_uri.includes(device_code),
  );
  assert.ok(verification_uri.endsWith("#pair=" + request));
  const finish = (code = device_code, r = request) =>
    client("/attribution/finish", code, { request: r });
  const approve = (who = user, allow = true) =>
    access("pair_approve", { request, allow }, who, {});
  assert.equal((await finish()).status, 409);
  await assert.rejects(approve({ ...user, email: "other@example.com" }));
  await assert.rejects(approve({ ...user, email_confirmed_at: null }));
  assert.equal((await approve(user, false)).details.name, "Scout");
  assert.equal(links.size, 0);
  assert.equal((await approve()).approved, true);
  assert.equal((await finish((await start()).body.device_code)).status, 401);
  assert.equal(
    (await finish(device_code, request.slice(0, -6) + "XXXXXX")).status,
    401,
  );
  assert.ok((await readPair(request)).exp <= Date.now() / 1000 + 1800);
  const saved = await finish();
  assert.equal(saved.status, 201);
  assert.match(saved.body.token, /^swr_/);
  assert.equal(saved.body.status, "trial");
  assert.equal((await finish()).status, 409);
  authorized = false;
  assert.equal((await start()).status, 429);
});
