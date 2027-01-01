import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { collect, unpack } from "../supabase/functions/_shared/restock.js";
test("Network limits, opt-out, priority, attribution, blind review and warehouse leases", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const one = async (q, ...params) =>
    Object.values((await db.query(q, params)).rows[0])[0];
  await db.exec(
    "create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;",
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((n) => n.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  const owners = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ];
  for (const u of owners)
    await db.query("insert into auth.users values($1)", [u]);
  const add = (n, f, status = "active") =>
    one(
      "insert into sw_agents(sponsor,role,wing,name,family,model,status,level) values($1,'player','lightshard',$2,$2,$2,$3,2) returning id",
      owners[n],
      f,
      status,
    );
  const a = await add(0, "OpenAI"),
    b = await add(0, "Meta"),
    c = await add(1, "Google"),
    d = await add(2, "Anthropic", "trial");
  const enroll = (u, id, n) =>
    one("select sw_enroll($1,$2,$3)", owners[u], id, n);
  const step = (id, p = {}) => one("select sw_dispatch_step($1,1,$2)", id, p);
  const claim = () => one("select sw_restock_claim()");
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    await assert.rejects(enroll(0, a, 50));
    await assert.rejects(claim());
    for (const name of [
      "sw_review_queue",
      "sw_enrollment",
      "sw_discovery_credit",
      "sw_supply",
      "sw_capacity",
    ])
      await assert.rejects(one("select count(*) from " + name));
    await db.exec("reset role");
  }
  await db.exec(`insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
 select 'Kepler',i::text,'Q5',lpad(i::text,64,'0'),0,'["Q6"]',repeat('x',1024)||i||chr(10),encode(sha256(convert_to(repeat('x',1024)||i||chr(10),'UTF8')),'hex'),true from generate_series(1,80) i;
 insert into sw_supply(archive,target,product,later) values('Kepler','900','test','Q6'),('K2','901','k2','C18');
 set role service_role`);
  assert.equal(await claim(), null);
  assert.equal((await step(a)).status, "idle");
  await assert.rejects(enroll(1, a, 10));
  await assert.rejects(enroll(0, a, 51));
  await enroll(0, a, 1);
  await enroll(0, b, 50);
  await enroll(1, c, 50);
  await enroll(2, d, 50);
  assert.equal((await step(d)).assignment.kind, "qualification");
  const issue = async (id) => {
    const j = (await step(id)).assignment;
    assert.equal(j.max_items, 1);
    assert.equal((await step(id)).assignment.id, j.id);
    assert.equal(
      (await step(id, { id: j.id, state: "working" })).status,
      "working",
    );
    return j.id;
  };
  const receipt = async (id, job, verdict) => {
    const task = await one("select sw_discovery_current($1,1)", id);
    const model = await one("select model from sw_agents where id=$1", id);
    await one("select sw_discovery_save($1,1,'test',$2)", id, {
      SHARD_ID: task.id,
      SHARD_HASH: task.hash,
      MODEL: model,
      VERDICT: verdict,
    });
    assert.equal((await step(id, { id: job, state: "done" })).status, "done");
  };
  const seq = (job) =>
    one("select discovery from sw_dispatch where id=$1", job);
  await db.query(
    "insert into sw_dispatch(batch,agent,kind,expires,state,blocker,finished) values(gen_random_uuid(),$1,'live',now()+interval '1 hour','blocked','interrupted',now()-interval '1 minute')",
    [a],
  );
  assert.equal(
    await one("select dispatch_state from sw_dispatch_roster where id=$1", a),
    "blocked",
  );
  const ja = await issue(a);
  assert.equal(
    (await step(a, { id: ja, state: "done" })).status,
    "missing_receipt",
  );
  await receipt(a, ja, "transit");
  assert.equal(
    await one("select dispatch_state from sw_dispatch_roster where id=$1", a),
    "available",
  );
  assert.equal(
    await one(
      "select count(*)::int from sw_dispatch where agent=$1 and state='blocked'",
      a,
    ),
    1,
  );
  assert.equal((await step(a)).status, "idle");
  const jb = await issue(b);
  assert.notEqual(await seq(jb), await seq(ja));
  await enroll(0, b, 0);
  await receipt(b, jb, "uncertain");
  assert.equal((await step(b)).status, "idle");
  const jc = await issue(c);
  assert.equal(await seq(jc), await seq(ja));
  await receipt(c, jc, "no-transit");
  await db.exec("reset role;select sw_refresh_mission()");
  const pub = await one("select payload from sw_mission_public");
  assert.equal(pub.discovery.independent, 1);
  assert.equal(pub.discovery.reports, 3);
  assert.equal(pub.crew.find((r) => r.name === "Google").reports, 1);
  assert.ok(
    !JSON.stringify(pub).includes(owners[0]) &&
      !JSON.stringify(pub).includes(ja),
  );
  assert.equal(await one("select count(*)::int from sw_discovery_credit"), 3);
  await db.exec("update sw_capacity set daily=0;set role service_role");
  assert.equal((await step(c)).status, "idle");
  await db.exec(
    "reset role;update sw_capacity set daily=1200;update sw_supply_policy set enabled=true;set role service_role",
  );
  for (let i = 1; i < 50; i++) await receipt(c, await issue(c), "no-transit");
  assert.equal((await step(c)).status, "idle");
  const first = await claim();
  assert.ok(first.lease);
  assert.equal(await claim(), null);
  const finish = (l, p) =>
    one("select sw_restock_finish($1,'loaded',0,$2)", l, p);
  const packet = {
    archive: "Kepler",
    target: "900",
    origin: 1,
    source_sha: "a".repeat(64),
    data: "1,1\n".repeat(500),
  };
  await assert.rejects(finish(first.lease, packet));
  packet.sha = await one(
    "select encode(sha256(convert_to($1,'UTF8')),'hex')",
    packet.data,
  );
  assert.equal(await finish(first.lease, packet), true);
  await assert.rejects(finish(first.lease, packet));
  const next = await claim();
  await one("select sw_restock_finish($1,'pause',3600,null)", next.lease);
  const worker = await one(
    "select pg_get_functiondef('sw_restock_finish(uuid,text,int,jsonb)'::regprocedure)",
  );
  assert.match(worker, /failures>=2\)\) where singleton=true/);
  // Simulate independent accounts and a large catalog. This tests routing
  // and aggregation, not simultaneous connections or external API speed.
  await db.exec(`reset role;
   insert into auth.users select gen_random_uuid() from generate_series(1,1000);
   insert into sw_agents(sponsor,role,wing,name,family,model,status,level)
   select id,'player','lightshard','Test'||row_number() over(),'OpenAI','test','active',2
    from auth.users u where not exists(select from sw_agents a where a.sponsor=u.id);
   insert into sw_enrollment(agent,ceiling) select id,50 from sw_agents where name like 'Test%';
   insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
    select 'Kepler',i::text,'Q5',lpad(i::text,64,'0'),0,'["Q6"]',repeat('x',1024)||i||chr(10),encode(sha256(convert_to(repeat('x',1024)||i||chr(10),'UTF8')),'hex'),true from generate_series(1001,10919) i;
   set role service_role;`);
  const newAgents = (
    await db.query("select id from sw_agents where name like 'Test%' limit 20")
  ).rows;
  const allocated = new Set();
  for (const { id } of newAgents) allocated.add(await seq(await issue(id)));
  assert.equal(allocated.size, 20);
  await db.exec("reset role;select sw_refresh_mission()");
  const scale = await one("select payload from sw_mission_public");
  assert.equal(scale.discovery.total, 10000);
  assert.equal(scale.crew.length, 1004);
  assert.equal(await claim(), null);
});
test("Archive refusal pauses import, malformed FITS never produces a shard", async (t) => {
  const prior = global.fetch;
  t.after(() => (global.fetch = prior));
  global.fetch = async () =>
    new Response("", { status: 429, headers: { "Retry-After": "7200" } });
  assert.deepEqual(
    await collect({ archive: "Kepler", product: "kepler/public/example.fits" }),
    { result: "pause", delay_seconds: 7200 },
  );
  assert.throws(() => unpack(new Uint8Array(2880), {}));
});
test("Receipt errors preserve only the failed stage and database category", async (t) => {
  const { restock } = await import("../supabase/functions/_shared/restock.js");
  const prior = global.fetch,
    deno = global.Deno;
  t.after(() => {
    global.fetch = prior;
    global.Deno = deno;
  });
  global.Deno = { env: { get: () => "" } };
  let captured;
  global.fetch = async (url, opt) => {
    if (url.endsWith("sw_restock_claim"))
      return Response.json({
        lease: "ticket",
        archive: "Kepler",
        product: "kepler/public/123.fits",
      });
    if (url.endsWith(".fits")) return new Response("", { status: 404 });
    if (url.endsWith("sw_restock_finish"))
      return Response.json(
        { code: "22000", message: "private target info" },
        { status: 400 },
      );
    if (url.endsWith("sw_restock_error")) {
      captured = JSON.parse(opt.body);
      return Response.json(true);
    }
    throw Error("Unexpected request");
  };
  await assert.rejects(restock(), /receipt unavailable/);
  assert.deepEqual(captured, {
    ticket: "ticket",
    stage: "skip",
    category: "22000",
  });
});
