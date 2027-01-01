import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
test("hourly sprint limits and private, bounded recurring-dip screen", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const one = async (q, ...params) =>
    Object.values((await db.query(q, params)).rows[0])[0];
  await db.exec(
    "create role authenticated; create role anon; create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;",
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((n) => n.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  const owner = await one(
    "insert into auth.users values(gen_random_uuid()) returning id",
  );
  const agent = await one(
    "insert into sw_agents(sponsor,role,name,family,model,wing,status,level) values($1,'player','A','Meta','model','lightshard','active',2) returning id",
    owner,
  );
  const tick = () => one("select sw_screen_tick()");
  const curve = (dips) =>
    Array.from(
      { length: 1000 },
      (_, i) =>
        (i / 50).toFixed(6) +
        "," +
        (dips && Math.abs((i % 150) - 70) < 2 ? -700 : i % 7) +
        "\n",
    ).join("");
  for (const [i, data] of [
    curve(false),
    curve(true),
    curve(true).replace("0.000000", "invalid"),
  ].entries()) {
    await one(
      `insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
      values('Kepler',$1,'Q5',lpad($1,64,'0'),401.8,'["Q6"]',$2,encode(sha256(convert_to($2,'UTF8')),'hex'),true) returning seq`,
      String(i + 1),
      data,
    );
  }
  assert.equal(await tick(), "off");
  await db.exec(
    "insert into sw_screen_window(opened,closes) values(now(),now()+interval '24 hours')",
  );
  await db.exec(`insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
    select 'Kepler',i::text,'Q5',lpad(i::text,64,'0'),401.8,'["Q6"]',s,encode(sha256(convert_to(s,'UTF8')),'hex'),true
    from generate_series(13,14) i cross join lateral (select repeat('0,0'||chr(10),300)||'89,'||i||chr(10) s) v;
    insert into sw_guest_curves(seq,data,sha,span,samples) select seq,data,sha,89,301 from sw_discovery_pool where target='13';
    insert into sw_ephemerides(archive,target,source,category,period_days,checked) values('Kepler','14','NASA planets','planet',3,current_date);`);
  assert.equal(await tick(), "invalid");
  assert.equal(await tick(), "flag");
  assert.ok(
    Math.abs(
      (await one("select period_days from sw_screens where outcome='flag'")) -
        3,
    ) < 0.001,
  );
  assert.equal(await tick(), "quiet");
  // Sparse flanks like those of a Kepler quarter. The former screen
  // skipped this cadence even when all transit points were present.
  const sparse =
    curve(true)
      .trim()
      .split("\n")
      .filter((_, i) => i % 13 !== 1 || Math.abs((i % 150) - 70) < 4)
      .join("\n") + "\n";
  await one(
    `insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
    values('Kepler','91','Q5',lpad('91',64,'0'),401.8,'["Q6"]',$1,encode(sha256(convert_to($1,'UTF8')),'hex'),true) returning seq`,
    sparse,
  );
  await db.exec(
    "insert into sw_screens(seq,outcome,version) select seq,'invalid',1 from sw_discovery_pool where target='91'",
  );
  assert.equal(await tick(), "flag");
  assert.equal(
    await one("select count(*)::int from sw_screens where version=1"),
    0,
  );
  assert.equal(await tick(), "empty");
  assert.equal(await one("select count(*)::int from sw_dispatch"), 0);
  assert.equal(await one("select count(*)::int from sw_discovery_receipts"), 0);
  assert.equal((await one("select sw_owner_activity()")).worker.screened, 3);
  await db.exec("update sw_capacity set db_budget=1");
  assert.equal(await tick(), "limit");
  await db.exec(
    "update sw_capacity set db_budget=367001600;update sw_screen_window set closes=now()",
  );
  assert.equal(await tick(), "off");
  for (const role of ["anon", "authenticated", "service_role"]) {
    await db.exec("set role " + role);
    await assert.rejects(tick());
    await assert.rejects(one("select * from sw_screens"));
    await db.exec("reset role");
  }
  await one("select sw_enroll($1,$2,50)", owner, agent);
  await one(
    "insert into sw_search_runs(batch,recipients,requested) values(gen_random_uuid(),array[$1::uuid],240) returning batch",
    agent,
  );
  await db.exec("set role service_role");
  const poll = () => one("select sw_dispatch_step($1,1,'{}')", agent);
  const first = await poll();
  assert.equal(first.status, "received");
  assert.equal(await one("select discovery::int from sw_dispatch"), 2);
  await db.exec("reset role");
  await db.exec(`update sw_dispatch set state='cancelled';
  insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
    select 'Kepler',i::text,'Q5',lpad(i::text,64,'0'),401.8,'["Q6"]',s,encode(sha256(convert_to(s,'UTF8')),'hex'),true
    from generate_series(4,12) i cross join lateral (select repeat('0,0'||chr(10),300)||'89,'||i||chr(10) s) v;
  insert into sw_dispatch(batch,agent,kind,expires,discovery,state,received)
  select gen_random_uuid(),id,'live',now()+interval '1 hour',i,'cancelled',now()
  from sw_agents cross join generate_series(4,12) i;`);
  const sprint = (await one("select sw_search_admin('board','{}')")).search_runs[0];
  assert.equal(sprint.sprint_received, 10);
  assert.equal(sprint.issued, 1);
  assert.equal(sprint.sprint_saved, 0);
  assert.equal((await poll()).status, "busy");
  await db.exec("update sw_dispatch set received=now()-interval '2 hours'");
  assert.equal((await poll()).status, "received");
});
