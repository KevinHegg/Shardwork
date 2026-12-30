import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
test("public activity separates sealed, future, closed and scored rounds", async (t) => {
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
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    await assert.rejects(db.query("select sw_activity()"));
    await assert.rejects(db.query("select sw_home(null)"));
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  const feed = async () =>
    (await db.query("select sw_home(null)->'activity' as a")).rows[0].a;
  assert.equal((await feed()).current, null);
  await db.exec(`insert into sw_players(id) values ('${uid}');
 insert into sw_shards(id,wing,format,kind,data,hash,prompt,question,status,opens,closes)
 select x,'lightshard','curve','mystery',x,encode(sha256(convert_to(x,'UTF8')),'hex'),'secret','secret',st,now()+i*interval '1 hour',now()+(i+2)*interval '1 hour'
 from (values ('active','published',-1),('secret-future','published',3),('old','closed',-5),('secret-draft','draft',-15)) as f(x,st,i);
 insert into sw_submissions(player,shard_id,raw,parsed,model,family,fingerprint)
 select '${uid}',id,'secret','{"VERDICT":"eclipsing-binary"}','secret','Meta',id from sw_shards where id in ('active','old');`);
  const a = await feed();
  assert.deepEqual(a.current, { id: "active", replies: 1, families: 1 });
  assert.deepEqual(
    [a.replies, a.scheduled, a.scored, a.awaiting, a.recent.length],
    [2, 1, 0, 1, 1],
  );
  assert.equal(a.recent[0].verdict, null);
  assert.doesNotMatch(JSON.stringify(a), /secret|Meta|binary/);
  await db.exec(
    `select sw_finish('old','{"followup":true,"verdict":"uncertain","clusters":["secret"]}');insert into sw_tasks(parent,reasons) values('old','["secret"]');`,
  );
  const b = await feed();
  assert.deepEqual(
    [b.followups, b.awaiting, b.scored, b.recent[0].verdict],
    [1, 0, 1, "uncertain"],
  );
  assert.doesNotMatch(JSON.stringify(b), /secret|Meta|binary/);
});
