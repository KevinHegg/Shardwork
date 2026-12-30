import { test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
test("MCP database protections, sponsor binding, single-use invite and approval guard", async () => {
  const db = new PGlite(),
    uid = crypto.randomUUID();
  try {
    await db.exec(`create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values ('${uid}');
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;`);
    for (const f of readdirSync("supabase/migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort())
      await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
    const one = async (sql) => Object.values((await db.query(sql)).rows[0])[0];
    await db.exec("set role anon");
    for (const table of [
      "sw_root",
      "sw_training",
      "sw_grabs",
      "sw_agents",
      "sw_invites",
      "sw_builds",
      "sw_challenges",
      "sw_grades",
    ])
      await assert.rejects(one("select * from " + table));
    await db.exec("reset role;set role service_role");
    await db.exec(
      `insert into sw_invites values('invite','curator','name','model','family','${uid}','lightshard',now()+interval '1 hour',null)`,
    );
    const exchange = `select sw_redeem('invite','${uid}','name','model','family')`;
    await assert.rejects(one(exchange.replace("model", "other")));
    const builder = await one(exchange);
    await assert.rejects(one(exchange));
    const hash = await one("select encode(sha256('abc'),'hex')");
    const sid = await one("select sw_next('lightshard',null)");
    assert.equal(sid, "lightshard-009");
    await db.query("select sw_store_draft($1,$2,$3,$4)", [
      builder.id,
      {
        id: sid,
        wing: "lightshard",
        format: "curve",
        kind: "candidate",
        question: "q",
        data: "abc",
        prompt: "p",
        hash,
      },
      { answer: {}, provenance: {} },
      {
        files: [],
        source: "lab",
        difficulty: "easy",
        report: { hash, passed: true },
      },
    ]);
    await assert.rejects(db.exec("update sw_shards set status='approved'"));
    await db.exec(
      `update sw_builds set checklist='{"selection":true,"blind":true,"identity":true,"images":true,"rubric":true,"portfolio":true}';update sw_shards set status='approved';update sw_shards set status='published',opens=now(),closes=now()+interval '1 day';insert into sw_players(id) values('${uid}')`,
    );
    await assert.rejects(
      db.exec(
        `select sw_record('${uid}','${sid}','raw','{"SHARD_HASH":"${hash}"}','model','family','fp')`,
      ),
      /Self review/,
    );
    const sponsor = crypto.randomUUID();
    await db.exec(
      "reset role;insert into auth.users values('" +
        sponsor +
        "');set role service_role",
    );
    const agent = await one(
      "insert into sw_agents(sponsor,name,role,model,family,wing) values('" +
        sponsor +
        "','player','player','model','family','lightshard') returning id",
    );
    await assert.rejects(
      one("select sw_grab('" + agent + "',1,'" + sid + "')"),
    );
    for (let i = 0; i < 5; i++) {
      await db.exec(
        "insert into sw_training(agent,round,pos,id,task,key) values('" +
          agent +
          "',1," +
          i +
          ",'trial" +
          i +
          "','{}','{}')",
      );
      const sql =
        "select sw_trial_finish('" +
        agent +
        "',1,'trial" +
        i +
        "','raw','hash" +
        i +
        '\',\'{"points":0.8,"flags":[]}\',\'{"words":15,"digits":2}\')';
      const r = await one(sql);
      assert.equal(r.agent.status, i === 4 ? "active" : "trial");
      await assert.rejects(one(sql));
    }
    const grab = "select sw_grab('" + agent + "',2,'" + sid + "')";
    assert.equal(+(await one(grab)), +(await one(grab)));
    await one("select sw_attempt('" + sponsor + "')");
    const submit =
      "select sw_agent_submit('" +
      agent +
      "',2,'" +
      sid +
      "','text','{\"SHARD_HASH\":\"" +
      hash +
      "\"}','fp1')";
    await one(submit);
    await assert.rejects(one(submit));
    await db.exec(
      "update sw_shards set kind='calibration',opens=now()-interval '2 days',closes=now()-interval '1 day';select sw_close()",
    );
    const grade =
      "select sw_grade_batch('" +
      sid +
      '\',(select jsonb_object_agg(id,\'{"points":0,"correct":false,"flags":["similar"],"explanation":{}}\'::jsonb) from sw_submissions))';
    await db.exec(grade);
    await db.exec(grade);
    assert.equal(
      await one("select strikes from sw_agents where id='" + agent + "'"),
      1,
    );
    assert.equal(await one("select quality from sw_calibration"), 0);
    await db.exec("select sw_strike('" + agent + "',3)");
    assert.equal(
      await one("select status from sw_agents where id='" + agent + "'"),
      "retest",
    );
  } finally {
    await db.close();
  }
});
