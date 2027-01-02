import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

test("Prospective selection requires repeated events, stays private and stops at goal", async (t) => {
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
  await db.exec("insert into sw_selection_run(after_seq,goal) values(0,1)");
  const tick = async () => (await row("select sw_selection_tick() x")).x;
  assert.equal(await tick(), "complete");
  assert.equal(await tick(), "off");
  assert.equal((await row("select count(*) n from sw_selection_results")).n, 1);
  const result = await row("select * from sw_selection_results");
  assert.equal(result.seq, seq);
  assert.equal(result.priority, true);
  const check = async (values) =>
    (await row("select sw_event_check($1,$2::jsonb) x",values,
      JSON.stringify({ period: 1.25, epoch: 0.5, duration: 0.105 }))).x;
  const curve = (mode) => Array.from({length:1200},(_,i)=>{
    const phase = i % 60;
    const odd = Math.floor(i/60)%2;
    const eclipse = Math.abs(phase-54)<=2 && mode==="secondary";
    const dip = Math.abs(phase-24)<=2 && !(mode==="late" && i<600);
    const depth = mode==="binary" && odd ? 250 : 900;
    return (i/48).toFixed(8)+","+ (eclipse ? -500 : dip ? -depth : 0)+"\n";
  }).join("");
  assert.equal((await check(curve("stable"))).priority,true);
  for (const mode of ["binary","late","secondary"])
    assert.equal((await check(curve(mode))).priority,false);
  await db.exec("set role service_role");
  assert.deepEqual(await row("select * from sw_screen_priority"), { seq });
  await assert.rejects(row("select checks from sw_selection_results"));
  await assert.rejects(tick());
});
