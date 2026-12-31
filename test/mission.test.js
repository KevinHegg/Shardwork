import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
test("Mission Control exposes only completed practice panels, with matched exclusions and read-only public access", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const uid = crypto.randomUUID();
  await db.exec(
    `create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;insert into auth.users values ('${uid}');`,
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  await db.exec(`insert into sw_mission_coverage(counts) values(array_fill(1::smallint,array[1000]));insert into sw_agents(id,sponsor,role,name,model,family,wing) values('${uid}','${uid}','player','Dot','secret','OpenAI','lightshard');
 insert into sw_bench_cases select i,'ls-'||lpad(i::text,18,'0'),lpad(i::text,64,'0'),case when i<=25 then 'known' else 'noise' end,case when i<=25 then '{2}' else '{}' end::float8[],'{3}'::float8[] from generate_series(1,51) i;
 insert into sw_hosts select i,12345678,0,'[]','[]' from generate_series(1,51) i;
 insert into sw_bench_answers(agent,pos,raw,verdict,periods,recognized) select '${uid}',i,'secret','transit','{2.001}',i=1 from generate_series(1,49) i;
 insert into sw_checks(sid,pos,period,reason,state) values('secret',1,2,'unexpected','review'),('secret',51,3,'unexpected','review'),('secret',null,4,'live signal','review'),('secret',2,5,'missed control','review');
 select sw_refresh_mission();`);
  const read = async () =>
    (await db.query("select payload from sw_mission_public")).rows[0].payload;
  assert.equal((await read()).crew[0].scores, null);
  assert.equal((await read()).checks.repeated, 0);
  await db.exec(
    `insert into sw_bench_answers(agent,pos,raw,verdict,periods,recognized) select '${uid}',i,'secret','transit','{2}',false from generate_series(50,51) i;select sw_refresh_mission();`,
  );
  await db.exec(`insert into sw_agents(sponsor,role,name,model,family,wing,status) values
  ('${uid}','player','Gemini','private model','Google','lightshard','trial'),
  ('${uid}','curator','NewScout','hidden','Other','lightshard','active'),
  ('${uid}','player','gemini','hidden2','Other','lightshard','active'),
  ('${uid}','player','owner@example.invalid','hidden3','Other','lightshard','trial'),
  ('${uid}','player','Retired','hidden4','Other','lightshard','revoked'),
  ('${uid}','player','Pause','hidden5','Other','lightshard','suspended'),
  ('${uid}','player','OffWing','hidden6','Other','inkshard','trial'),
  ('${uid}','scorer','Internal','hidden7','Other','lightshard','active');
  select sw_refresh_mission();`);
  const waiting = await read();
  assert.equal(waiting.coverage.registered, 5);
  assert.equal(waiting.coverage.agents, 1);
  assert.ok(
    waiting.crew.some(
      (r) =>
        r.name === "NewScout" &&
        r.practice === 0 &&
        !r.last &&
        r.role === "curator",
    ),
  );
  assert.equal(new Set(waiting.crew.map((r) => r.name.toLowerCase())).size, 5);
  assert.ok(waiting.crew.some((r) => r.name === "Researcher #1"));
  assert.doesNotMatch(
    JSON.stringify(waiting),
    /example.invalid|hidden|private model|Retired|Pause|OffWing|Internal/,
  );
  await db.exec(`insert into sw_bench_answers(agent,pos,raw,verdict,periods,recognized)
  select id,1,'private reply','no-transit','{}',false from sw_agents where name='Gemini';
  select sw_refresh_mission();`);
  const first = await read();
  assert.equal(first.coverage.agents, 2);
  assert.ok(
    first.crew.some(
      (r) =>
        r.name.startsWith("Gemini") && r.practice === 1 && r.scores === null,
    ),
  );
  assert.doesNotMatch(JSON.stringify(first), /private reply/);
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    const data = await read();
    assert.equal(data.coverage.stars, 1);
    assert.equal(data.crew[0].practice, 51);
    assert.deepEqual(data.crew[0].scores.agent, {
      included: 49,
      truth: 24,
      recovered: 24,
      negatives: 25,
      alarms: 25,
    });
    assert.equal(data.crew[0].scores.detector.recovered, 0);
    assert.equal(data.checks.repeated, 1);
    assert.equal(data.checks.controls, 1);
    assert.doesNotMatch(
      JSON.stringify(data),
      new RegExp("secret|ls-000|12345678|" + uid),
    );
    for (const sql of [
      "select sw_refresh_mission()",
      "update sw_mission_public set payload='{}'",
      "select * from sw_bench_answers",
    ])
      await assert.rejects(db.query(sql));
    await db.exec("reset role");
  }
});
