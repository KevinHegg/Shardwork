import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import {
  observe,
  reservedFile,
  summarize,
} from "../supabase/functions/_shared/replay.js";

test("bounded owner launch, active consent, private receipts and exact frozen clocks", async (t) => {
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
  const batch = crypto.randomUUID(),
    request = { batch, recipients: [agent], count: 25 };
  const admin = (op, p = request) =>
    one("select sw_search_admin($1,$2)", op, p);
  const poll = (p = {}) => one("select sw_dispatch_step($1,1,$2)", agent, p);
  const claim = () => one("select sw_replay_claim()");
  const finish = (ticket, outcome, part, stats = null) =>
    one("select sw_replay_finish($1,$2,$3,$4,0)", ticket, outcome, part, stats);
  await db.exec(`insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
 select 'Kepler',i::text,'Q5',lpad(i::text,64,'0'),401.8,'["Q6","Q7","Q8","Q9"]',s,encode(sha256(convert_to(s,'UTF8')),'hex'),true from generate_series(1,60) i cross join lateral (select repeat('0,0'||chr(10),300)||'89,'||i||chr(10) s) v;
 update sw_supply_policy set enabled=true;
 set role anon`);
  await assert.rejects(admin("launch"));
  await assert.rejects(claim());
  await assert.rejects(one("select count(*) from sw_frozen_search"));
  await db.exec("set role service_role");
  assert.ok((await admin("launch")).error);
  await one("select sw_enroll($1,$2,50)", owner, agent);
  assert.equal((await admin("launch")).launched, 1);
  assert.equal((await admin("launch")).launched, 0);
  assert.ok((await admin("launch", { ...request, count: 50 })).error);
  assert.ok(
    (await admin("launch", { ...request, batch: crypto.randomUUID() })).error,
  );
  assert.equal(await one("select count(*)::int from sw_dispatch"), 0);
  for (let i = 0; i < 25; i++) {
    const a = (await poll()).assignment;
    assert.ok(a.private_discovery);
    assert.equal(
      (await poll({ id: a.id, state: "working" })).status,
      "working",
    );
    const curve = await one("select sw_discovery_current($1,1)", agent);
    await one("select sw_discovery_save($1,1,'example',$2)", agent, {
      SHARD_ID: curve.id,
      SHARD_HASH: curve.hash,
      MODEL: "model",
      VERDICT: i ? "no-transit" : "transit",
      PERIOD_DAYS: 3.007,
      EPOCH_DAY: 1.109,
      DURATION_HOURS: 3,
      DEPTH_PPM: 100,
      EVENTS: 24,
    });
  }
  assert.equal((await poll()).status, "idle");
  const board = await admin("board");
  assert.equal(board.search_runs[0].saved, 25);
  const totals = board.activity.days.find(x => x.day === "all" && x.scope === "total");
  assert.equal(totals.reports, 25);
  assert.equal(totals.negative, 24);
  assert.equal(totals.signals, 1);
  await assert.rejects(one("select sw_owner_activity()"));
  await db.exec(`reset role;
    insert into sw_plate_returns(label,holder,issued,expires,saved_at,receipt,report,model_info)
    select 'P003',repeat(n::text,64),'2026-12-30 22:00+00','2026-12-31 18:00+00',
    '2026-12-31 03:00+00',gen_random_uuid(),jsonb_build_object('VERDICT',case when n=1 then 'variable' else 'no-change' end),
    '{"model":"Claude Opus","provider":"Anthropic"}' from generate_series(1,2) n;`);
  const claude = (await admin("board")).activity.days.find(x => x.day === "2026-12-30" && x.scope === "claude");
  assert.equal(claude.shards, 1);
  assert.equal(claude.reports, 2);
  assert.equal(claude.mixed, 1);
  await db.exec(
    "reset role;select sw_freeze_search();select sw_freeze_search();select sw_refresh_mission();",
  );
  assert.equal(await one("select count(*)::int from sw_frozen_search"), 1);
  assert.equal(await one("select ready from sw_supply_policy"), 1000);
  const payload = await one("select payload from sw_mission_public");
  assert.equal(payload.search_checks.pending, 1);
  assert.ok(!JSON.stringify(payload).includes("1.109"));
  await db.exec("update sw_supply_policy set daily=0;set role service_role");
  assert.equal(await claim(), null);
  await db.exec(
    "reset role;update sw_supply_policy set daily=120;set role service_role",
  );
  for (let i = 0; i < 4; i++) {
    const f = await claim();
    assert.equal(f.prediction.epoch, 1.109);
    assert.equal(f.prediction.period, 3.007);
    assert.equal(f.parts.length, i);
    assert.equal(await claim(), null);
    const part = { sha: String(i).repeat(64), depths: [101, 99] };
    if (!i)
      await assert.rejects(finish(f.ticket, "review", part, { events: 2 }));
    assert.equal(
      await finish(
        f.ticket,
        i < 3 ? "queued" : "review",
        part,
        i < 3 ? null : { segments: 4, events: 8 },
      ),
      true,
    );
    assert.equal(await finish(f.ticket, "queued", part), false);
  }
  assert.equal(await claim(), null);
  await db.exec("reset role;select sw_refresh_mission()");
  assert.equal(
    (await one("select payload from sw_mission_public")).search_checks.review,
    1,
  );
  assert.equal(
    await one("select count(*)::int from sw_supply_log where followup"),
    4,
  );
  assert.equal(await one("select count(*)::int from sw_checks"), 0);
  await admin("stop_search");
  assert.equal(
    (
      await admin("launch", {
        ...request,
        count: 50,
        batch: crypto.randomUUID(),
      })
    ).launched,
    1,
  );
  await one("select sw_enroll($1,$2,0)", owner, agent);
  assert.equal((await poll()).status, "idle");
});
test("holdout quality and mission constraints", async () => {
  const p = {
    archive: "Kepler",
    target: "123",
    reserved: ["Q6", "Q7", "Q8", "Q9"],
    period: 3,
    epoch: 2,
    hours: 3,
    origin: 0,
    end_day: "90",
  };
  assert.match(reservedFile(p, 0).product, /2010265121752/);
  assert.throws(() => reservedFile({ ...p, reserved: ["Q10"] }, 0));
  assert.throws(() =>
    reservedFile(
      {
        ...p,
        archive: "K2",
        reserved: ["k2/public/lightcurves/c18/1/1/ktwo123-c05_llc.fits"],
      },
      0,
    ),
  );
  const job = { prediction: p, parts: [] };
  assert.equal(
    (await observe(job, async () => ({ result: "pause", delay_seconds: 7200 })))
      .delay_seconds,
    7200,
  );
  assert.equal(
    (await observe(job, async () => ({ result: "skip" }))).outcome,
    "queued",
  );
  assert.equal(
    summarize([{ depths: [90, 98, 107, 100, 105, 98] }]).outcome,
    "insufficient",
  );
  assert.equal(
    summarize([{ depths: [90, 98, 107] }, { depths: [100, 105, 98] }]).outcome,
    "review",
  );
  assert.equal(
    summarize([{ depths: [1000, 0, 0] }, { depths: [0, 0, 0] }]).outcome,
    "not reproduced",
  );
});
