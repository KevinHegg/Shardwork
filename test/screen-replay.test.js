import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

test("Gap-aware replay keeps originals private and immutable and exposes only priority", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const row = async (q, ...args) => (await db.query(q, args)).rows[0];
  await db.exec(
    "create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;",
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  const data = Array.from({ length: 1201 }, (_, i) => {
    if (i > 310 && i < 890) return "";
    const y = ((i % 13) - 6) * 3 - (Math.abs((i % 60) - 24) <= 2 ? 3000 : 0);
    return (i / 48).toFixed(8) + "," + y + "\n";
  }).join("");
  const { seq } = await row(
    `insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
    values('Kepler','41','Q5',repeat('a',64),0,'["Q6"]',$1,encode(sha256(convert_to($1,'UTF8')),'hex'),true) returning seq`,
    data,
  );
  await db.exec(
    "insert into sw_screen_window(opened,closes) values(now(),now()+interval '1 day')",
  );
  const initial = await row(
    "insert into sw_screens(seq,outcome,version) values($1,'quiet',2) returning *",
    seq,
  );
  const tick = async () =>
    (await row("select sw_screen_next(true) result")).result;
  await row("update sw_discovery_pool set enabled=false where seq=$1", seq);
  assert.equal(await tick(), "empty");
  await row("update sw_discovery_pool set enabled=true where seq=$1", seq);
  assert.equal(await tick(), "flag");
  assert.equal(await tick(), "empty");
  assert.deepEqual(
    await row("select * from sw_screens where seq=$1", seq),
    initial,
  );
  const { details } = await row(
    "select details from sw_screen_rechecks where seq=$1",
    seq,
  );
  assert.ok(Math.abs(details.dip.period - 1.25) < 0.01);
  assert.ok(
    details.dip.covered < 12 && details.dip.hits >= 0.6 * details.dip.covered,
  );
  assert.ok(details.dip.hits < 12);
  assert.ok(Math.abs(details.box.period - 1.25) < 0.02);
  assert.equal(
    (await row("select sw_blind_screen($1,'bad') x", data)).x.outcome,
    "invalid",
  );
  await db.exec("set role service_role");
  assert.deepEqual(await row("select * from sw_screen_priority"), { seq });
  await assert.rejects(row("select details from sw_screen_rechecks"));
  await assert.rejects(tick());
  await db.exec("reset role");
  assert.equal((await row("select count(*) n from sw_dispatch")).n, 0);
});
