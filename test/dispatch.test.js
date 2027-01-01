import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
test("Dispatch isolation, receipts, stale work, retries, automated curator follow-ups and public privacy", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const uid = crypto.randomUUID(),
    second = crypto.randomUUID();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;insert into auth.users values ('${uid}'),('${second}');`,
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  const one = async (sql, ...params) =>
    Object.values((await db.query(sql, params)).rows[0])[0];
  const add = (name, role, status, sponsor) =>
    one(
      "insert into sw_agents(sponsor,role,name,model,family,wing,status) values($1,$2,$3,$3,'Other','lightshard',$4) returning id",
      sponsor,
      role,
      name,
      status,
    );
  const dot = await add("Dot", "player", "active", uid),
    gem = await add("Gemini", "player", "trial", second),
    finch = await add("Finch", "curator", "active", uid);
  const owner = (op, p = {}) => one("select sw_dispatch_admin($1,$2)", op, p);
  const step = (id, p = {}, rev = 1) =>
    one("select sw_dispatch_step($1,$2,$3)", id, rev, p);
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    for (const table of [
      "sw_dispatch",
      "sw_dispatch_roster",
      "sw_checkins",
      "sw_dispatch_rule",
      "sw_private_dispatch",
    ])
      await assert.rejects(one("select count(*) from " + table));
    await assert.rejects(owner("board"));
    await assert.rejects(step(dot));
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  const send = {
    batch: crypto.randomUUID(),
    recipients: [dot, gem],
    kind: "practice",
    note: "Private reminder",
  };
  assert.ok((await owner("send", { ...send, kind: "live" })).error);
  assert.equal((await owner("send", send)).sent, 2);
  assert.equal((await owner("send", send)).sent, 0);
  assert.ok((await owner("send", { ...send, recipients: [gem] })).error);
  assert.equal((await step(finch)).status, "idle");
  await assert.rejects(step(dot, {}, 9));
  const job = (await step(dot)).assignment;
  assert.equal(job.note, send.note);
  assert.equal((await step(dot)).assignment.id, job.id);
  assert.equal(
    (await step(gem, { id: job.id, state: "working" })).status,
    "stop",
  );
  const update = (state) => step(dot, { id: job.id, state });
  assert.equal((await update("done")).status, "stop");
  assert.equal((await update("working")).status, "working");
  assert.equal((await update("working")).status, "stop");
  assert.equal((await step(dot)).status, "busy");
  assert.equal((await update("done")).status, "missing_receipt");
  await db.exec("reset role;select sw_refresh_mission()");
  const pub = await one("select payload from sw_mission_public");
  assert.equal(pub.crew.find((r) => r.name === "Dot").dispatch, "working");
  assert.equal(pub.crew.find((r) => r.name === "Finch").dispatch, "available");
  assert.doesNotMatch(
    JSON.stringify(pub),
    new RegExp([send.note, job.id, gem, dot, finch, send.batch].join("|")),
  );
  await db.exec(`insert into sw_bench_cases values(1,'ls-000000000000000001',repeat('0',64),'noise','{}','{}');
 insert into sw_bench_answers(agent,pos,raw,verdict,periods,recognized) values('${dot}',1,'private','no-transit','{}',false);`);
  assert.equal((await update("done")).status, "done");
  const other = (await step(gem)).assignment;
  await owner("cancel", { id: other.id });
  assert.equal(
    (await step(gem, { id: other.id, state: "working" })).status,
    "stop",
  );
  const broadcast = (kind) =>
    owner("send", {
      ...send,
      kind,
      batch: crypto.randomUUID(),
      recipients: [dot],
    });
  await broadcast("live");
  await db.exec(
    "update sw_dispatch set available_at=now()+interval '1 hour' where kind='live'",
  );
  assert.equal((await step(dot)).status, "idle");
  await broadcast("practice");
  const held = (await step(dot)).assignment;
  assert.equal(held.kind, "practice");
  await db.exec("update sw_dispatch set available_at=now() where kind='live'");
  assert.equal((await step(dot)).assignment.id, held.id);
  await owner("cancel", { id: held.id });
  assert.equal((await step(dot)).status, "idle");
  await db.exec(
    `insert into sw_shards(id,wing,format,kind,data,hash,prompt,question,status,opens,closes) values('lightshard-110','lightshard','curve','calibration','xyz',encode(sha256('xyz'),'hex'),'a','q','published',now()-interval '1 hour',now()+interval '1 hour');`,
  );
  await broadcast("practice");
  assert.equal((await step(dot)).assignment.kind, "live");
  await db.exec(
    "update sw_dispatch set state='cancelled' where state in ('received','queued')",
  );
  await broadcast("check");
  assert.equal(
    (await step(dot, { id: (await step(dot)).assignment.id, state: "done" }))
      .status,
    "done",
  );
  await broadcast("live");
  await step(dot, { id: (await step(dot)).assignment.id, state: "working" });
  await db.exec(
    "update sw_dispatch set started=now()-interval '50 minutes' where state='working'",
  );
  assert.equal((await step(dot)).status, "idle");
  assert.ok(
    (await owner("board")).jobs.some((x) => x.blocker === "interrupted"),
  );
  await broadcast("practice");
  await db.exec(
    "update sw_dispatch set expires=now()-interval '1 hour' where state='queued'",
  );
  assert.equal((await step(dot)).status, "idle");
  await db.exec(`insert into sw_shards(id,wing,format,kind,data,hash,prompt,question,status,opens,closes) values('lightshard-111','lightshard','curve','calibration','abc',encode(sha256('abc'),'hex'),'a','q','scored',now()-interval '1 day',now()-interval '1 hour');
 insert into sw_tasks(parent,reasons) values('lightshard-111','[]');`);
  assert.equal((await step(finch)).status, "idle");
  assert.ok((await owner("rule", { curator: dot })).error);
  assert.equal((await owner("rule", { curator: finch })).rule.curator, finch);
  assert.equal((await step(gem)).status, "idle");
  const auto = (await step(finch)).assignment;
  assert.equal(auto.parent_shard_id, "lightshard-111");
  assert.equal(
    (await step(finch, { id: auto.id, state: "blocked", blocker: "data" }))
      .status,
    "blocked",
  );
  assert.equal((await step(finch)).status, "idle");
  assert.equal((await owner("rule", { curator: null })).rule, null);

  // Immediate public jobs used to bypass eligibility. Simulate a previously
  // answered round and prove that a later private allocation wins instead.
  await broadcast("live");
  await db.exec(`insert into sw_players(id) values('${uid}') on conflict do nothing;
    insert into sw_submissions(player,shard_id,raw,parsed,model,family,fingerprint)
      values('${uid}','lightshard-110','test','{}','test','Other','test');`);
  assert.equal(await one("select sw_public_ready($1)", dot), false);
  assert.equal((await step(dot)).status, "idle");
  await db.exec(`update sw_shards set status='closed' where id='lightshard-110';
   insert into sw_shards(id,wing,format,kind,data,hash,prompt,question,status,opens,closes)
   values('lightshard-112','lightshard','curve','calibration','next',encode(sha256('next'),'hex'),'a','q','published',now()-interval '1 hour',now()+interval '1 hour');
   insert into sw_private_dispatch(agent) values('${dot}');
   insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
   values ('Kepler','101','Q5',repeat('0',64),0,'["Q6"]',repeat('a',1024)||chr(10),encode(sha256(convert_to(repeat('a',1024)||chr(10),'UTF8')),'hex'),true);
   set role service_role`);
  assert.equal(await one("select sw_public_ready($1)", dot), true);
  assert.equal((await step(dot)).status, "idle");
  assert.equal(
    (await owner("board")).roster.find((r) => r.id === dot).private_only,
    true,
  );
  assert.ok(
    (
      await owner("send", {
        ...send,
        recipients: [dot],
        batch: crypto.randomUUID(),
      })
    ).error,
  );
  assert.equal((await step(gem)).status, "idle");
  await one("select sw_enroll($1,$2,5)", uid, dot);
  const found = (await step(dot)).assignment;
  assert.equal(found.private_discovery, true);
  assert.equal(found.kind, "live");
  assert.equal((await step(dot)).assignment.id, found.id);
  assert.equal(
    (await step(dot, { id: found.id, state: "working" })).status,
    "working",
  );
  assert.equal(
    (await step(dot, { id: found.id, state: "done" })).status,
    "missing_receipt",
  );
  assert.equal(
    await one(
      "select count(*)::int from sw_dispatch where agent=$1 and discovery is null and state='queued' and expires>now()",
      dot,
    ),
    1,
  );
  await db.exec("reset role");
  assert.equal(await one("select count(*)::int from sw_submissions"), 1);
});
