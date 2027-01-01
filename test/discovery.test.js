import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { practice, example } from "../docs/practice.js";
import { play } from "../supabase/functions/_shared/player.js";
import { toolbox } from "../supabase/functions/_shared/toolbox.js";
test("Private discovery delivery, review, receipt, replenishment and expiry", async (t) => {
  const db = new PGlite();
  const old = global.fetch,
    deno = global.Deno;
  t.after(async () => {
    global.fetch = old;
    global.Deno = deno;
    await db.close();
  });
  await db.exec(
    "create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;",
  );
  for (let n of readdirSync("supabase/migrations")
    .filter((n) => n.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + n, "utf8"));
  const one = async (q, ...params) =>
    Object.values((await db.query(q, params)).rows[0])[0];
  const uid = crypto.randomUUID();
  await db.exec(`insert into auth.users values('${uid}')`);
  const add = async (family, status = "active") =>
    one(
      "insert into sw_agents(sponsor,name,family,model,role,wing,status) values($1,$2,$2,case when $2='OpenAI' then 'Practice example' else $2 end,'player','lightshard',$3) returning id",
      uid,
      family,
      status,
    );
  const a = await add("OpenAI"),
    b = await add("Google"),
    trial = await add("Other", "trial");
  const agent = {
    role: "player",
    wing: "lightshard",
    status: "active",
    id: a,
    model: "Practice example",
    rev: 1,
    family: "OpenAI",
  };
  const fake = await practice();
  for (const [n, data] of [fake.data, fake.data + "46,0\n"].entries())
    await db.query(
      "insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled) values('Kepler',$1,'Q5',repeat($1,64),0,'[\"Q6\"]',$2,encode(sha256(convert_to($2,'UTF8')),'hex'),true)",
      [String(n + 1), data],
    );
  await db.exec(
    "insert into sw_discovery_shift select id,now()+interval '3 hours',4,'shift' from sw_agents",
  );
  const step = (id, p = {}) => one("select sw_dispatch_step($1,1,$2)", id, p);
  const current = (id) => one("select sw_discovery_current($1,1)", id);
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    await assert.rejects(current(a));
    await assert.rejects(one("select count(*) from sw_discovery_pool"));
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  assert.equal((await step(trial)).assignment.kind, "qualification");
  const job = (await step(a)).assignment;
  assert.ok(job.private_discovery);
  assert.equal((await step(a)).assignment.id, job.id);
  assert.equal(await current(a), null);
  assert.equal(
    (await step(a, { id: job.id, state: "working" })).status,
    "working",
  );
  assert.equal(await current(b), null);
  const done = () => step(a, { id: job.id, state: "done" });
  assert.equal((await done()).status, "missing_receipt");
  global.Deno = {
    env: {
      get: (k) => (k === "SUPABASE_URL" ? "https://example.invalid" : ""),
    },
  };
  global.fetch = async (url, opts) => {
    const p = JSON.parse(opts.body);
    assert.equal(p.aid, a);
    if (url.endsWith("sw_discovery_current"))
      return Response.json(await current(a));
    assert.ok(url.endsWith("sw_discovery_save"));
    return Response.json(
      await one(
        "select sw_discovery_save($1,$2,$3,$4)",
        p.aid,
        p.revision,
        p.body,
        p.answer,
      ),
    );
  };
  const grab = await play(agent, "grab_shard", { wing: "lightshard" });
  assert.ok(grab.private_discovery && grab.prompt.includes("EPOCH_DAY"));
  assert.ok(!grab.prompt.includes(fake.data));
  const full = await play(agent, "grab_shard", {
    wing: "lightshard",
    prefer_type: "curve",
  });
  assert.ok(full.prompt.endsWith(fake.data));
  const analysis = await toolbox(agent, {
    source: "assigned",
    action: "review",
    id: grab.shard_id,
  });
  assert.equal(analysis.hash, fake.hash);
  const raw = example(await current(a))
    .replace(/^MODEL:.*\n/m, "")
    .replace(/EPOCH_DAY:.*/, "EPOCH_DAY: 1.6")
    .replace(/EVENTS:.*/, "EVENTS: 8");
  const submit = (raw) => play(agent, "execute_shard", { raw, verdict: {} });
  await assert.rejects(submit(raw.replace("1.6", "999")), /EPOCH_DAY/);
  assert.equal((await submit(raw)).accepted, true);
  const status = () =>
    one(
      "select d.state='done' and d.finished=r.received_at and d.blocker is null from sw_dispatch d join sw_discovery_receipts r on d.id=r.job where d.id=$1",
      job.id,
    );
  assert.equal(await status(), true);
  assert.equal((await step(b, { id: job.id, state: "done" })).status, "stop");
  await assert.rejects(
    one("select sw_dispatch_step($1,2,$2)", a, { id: job.id, state: "done" }),
  );
  assert.equal((await done()).id, job.id);
  await assert.rejects(submit(raw));
  assert.equal((await done()).status, "done");
  assert.equal(await current(a), null);
  assert.equal(
    await one(
      "select count(*)::int from sw_dispatch where agent=$1 and state='queued'",
      a,
    ),
    1,
  );
  const next = (await step(a)).assignment;
  assert.notEqual(next.id, job.id);
  await step(a, { id: next.id, state: "working" });
  assert.notEqual((await current(a)).hash, fake.hash);
  await assert.rejects(submit(raw));
  assert.equal((await done()).status, "done");
  assert.ok(await current(a));
  await db.exec("reset role;select sw_refresh_mission()");
  const reconcile = readFileSync(
    "supabase/migrations/20270101001700_receipt_completion.sql",
    "utf8",
  );
  for (const state of ["working", "blocked", "cancelled"]) {
    await db.query(
      "update sw_dispatch set state=$1, finished=now(),blocker='interrupted' where id=$2",
      [state, job.id],
    );
    await db.exec(reconcile);
    assert.equal(await status(), state !== "cancelled");
    assert.ok(await current(a));
  }
  const pub = await one("select payload from sw_mission_public");
  assert.equal(pub.discovery.reviewed, 1);
  assert.equal(pub.discovery.reports, 1);
  assert.equal(pub.discovery.paired, 0);
  assert.ok(!JSON.stringify(pub).includes(fake.hash));
  await db.exec("update sw_discovery_shift set until_at=now()");
  assert.equal((await step(b)).status, "idle");
});
