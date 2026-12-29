import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, existsSync } from "node:fs";
test("migration, roles, scoring, duplicate guard, pilot import", async () => {
  const db = new PGlite();
  try {
    const user = "00000000-0000-0000-0000-000000000001";
    await db.exec(`create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values ('${user}');
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;`);
    await db.exec(
      readFileSync("supabase/migrations/20261229000100_shardwork.sql", "utf8"),
    );
    if (existsSync("private/import.sql")) {
      await db.exec(readFileSync("private/import.sql", "utf8"));
      assert.equal((await db.query("select * from sw_shards")).rows.length, 7);
      assert.equal(
        (await db.query("select * from sw_pilot_runs")).rows.length,
        11,
      );
    }
    const one = async (sql) => Object.values((await db.query(sql)).rows[0])[0];
    await db.exec(
      `set role service_role;insert into sw_shards(id,wing,format,kind,data,hash,prompt,question,status,opens,closes) values ('test','lightshard','curve','calibration','abc',encode(sha256('abc'),'hex'),'a','q','published',now()-interval '1 day',now()+interval '1 day')`,
    );
    const home = () => one(`select sw_home('${user}')`);
    const s = (await home()).shard;
    assert.equal(s.id, "test");
    assert.equal(s.kind, undefined);
    for (let i = 1; i <= 9; i++)
      assert.equal(await one(`select sw_attempt('${user}')`), i <= 8);
    const record = `select sw_record('${user}','test','abc','{"SHARD_HASH":"${s.hash}"}','abc','family','abc')`;
    await db.exec(record);
    await assert.rejects(db.exec(record));
    await db.exec("reset role;set role authenticated");
    assert.equal(await one("select count(*) from sw_submissions"), 0);
    await db.exec(`set test.uid='${user}'`);
    assert.equal(await one("select count(*) from sw_submissions"), 1);
    for (const sql of [
      "select * from sw_sealed_keys",
      "select * from sw_pilot_runs",
      "select sw_home(null)",
      "delete from sw_submissions",
      "select * from sw_shards",
      "select * from sw_agent_log",
    ])
      await assert.rejects(db.exec(sql));
    await db.exec("reset role;set role service_role");
    await assert.rejects(db.exec("select sw_finish('test','{}')"));
    await db.exec(
      "update sw_shards set closes=now()-interval '1 minute' where id='test';select sw_close();select sw_scores('test',(select jsonb_object_agg(id,true) from sw_submissions));select sw_refresh();select sw_finish('test','{\"followup\":false,\"verdict\":\"transit\"}')",
    );
    assert.equal((await home()).shard, null);
    assert.equal((await home()).history[0].consensus.verdict, "transit");
    assert.equal(await one("select hits from sw_calibration"), 1);
    await assert.rejects(db.exec(record));
  } finally {
    await db.close();
  }
});
