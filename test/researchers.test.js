import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { digest } from "../supabase/functions/_shared/core.js";
test("Verified researcher registration, shared limits, credential rotation and two independent closed-round reviews", async (t) => {
  const db = new PGlite(),
    realFetch = globalThis.fetch;
  const uid = crypto.randomUUID(),
    others = Array.from({ length: 6 }, () => crypto.randomUUID());
  const base = "https://project.supabase.co",
    edge = base + "/functions/v1/agents";
  let handler,
    deny = "",
    verified = false;
  const log = [];
  t.after(async () => {
    globalThis.fetch = realFetch;
    delete globalThis.Deno;
    await db.close();
  });
  globalThis.Deno = {
    env: { get: (k) => (k === "SUPABASE_URL" ? base : "") },
    serve: (f) => (handler = f),
  };
  await import(
    process.env.SW_TEST_BUNDLE || "../supabase/functions/agents/index.ts"
  );
  const query = async (sql, ...args) => (await db.query(sql, args)).rows;
  const one = async (sql, ...args) =>
    Object.values((await query(sql, ...args))[0])[0];
  await db.exec(
    "create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;",
  );
  for (const id of [uid, ...others])
    await query("insert into auth.users values($1)", id);
  for (const f of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  await db.exec("set role authenticated");
  await assert.rejects(query("select * from sw_research_keys"));
  await assert.rejects(query("select sw_peer_queue()"));
  await assert.rejects(
    query("select sw_research_manage($1,'mine',null,'{}',null)", uid),
  );
  await db.exec("reset role;set role service_role");
  const root = (await query("select * from sw_root"))[0];
  globalThis.fetch = async (path, opt) => {
    const u = new URL(path),
      p = u.pathname.split("/").pop(),
      a = opt.body && JSON.parse(opt.body);
    if (p === "user")
      return Response.json({
        id: uid,
        email: "person@example.invalid",
        email_confirmed_at:
          verified && opt.headers.authorization === "Bearer person"
            ? "ok"
            : null,
      });
    if (p === "sw_root") return Response.json([root]);
    if (p === "sw_limit") return Response.json(a.who !== deny);
    if (p === "sw_agent_log") {
      log.push(a);
      return Response.json([]);
    }
    if (p === "sw_research_manage")
      return Response.json(
        await one(
          "select sw_research_manage($1,$2,$3,$4,$5)",
          a.uid,
          a.operation,
          a.aid,
          a.details,
          a.key_hash,
        ),
      );
    if (p === "sw_research_lookup")
      return Response.json(
        await one("select sw_research_lookup($1)", a.key_hash),
      );
    throw Error("Unexpected path " + p);
  };
  const post = async (path, body, key = "person") => {
    const result = await handler(
      new Request(edge + path, {
        method: "POST",
        body: JSON.stringify(body),
        headers: { authorization: "Bearer " + key },
      }),
    );
    return {
      status: result.status,
      retry: result.headers.get("Retry-After"),
      body: await result.json(),
    };
  };
  const add = (name) =>
    post("/access", {
      tool: "request_access",
      args: { name, model: name + " 1", family: "Anthropic" },
    });
  assert.equal((await add("A")).status, 401);
  verified = true;
  assert.equal(
    (
      await post("/access", {
        tool: "request_access",
        args: { name: "A", model: "a", family: "Meta", role: "curator" },
      })
    ).status,
    400,
  );
  const first = (await add("A")).body;
  assert.equal(first.status, "trial", JSON.stringify(Object.keys(first)));
  assert.equal(first.role, "player");
  assert.ok(first.token.startsWith("swr_"));
  assert.equal(
    (await post("/whoami", {}, first.token)).body.tools.includes(
      "peer.grab.v1",
    ),
    false,
  );
  assert.equal(
    (await post("/access", { tool: "mine" }, first.token)).status,
    401,
  );
  assert.equal((await add("A")).status, 400);
  const second = (await add("B")).body;
  assert.equal((await add("C")).status, 200);
  assert.match((await add("D")).body.error, /three/);
  const mine = (await post("/access", { tool: "mine" })).body;
  assert.equal(mine.researchers.length, 3);
  assert.doesNotMatch(JSON.stringify(mine), /fingerprint|swr_|sponsor|email/);
  assert.equal(
    (
      await one(
        "select sw_research_manage($1,'retire',$2,'{}',null)",
        others[0],
        first.agent,
      )
    ).error,
    "Researcher unavailable.",
  );
  const fresh = (
    await post("/access", { tool: "renew", args: { id: first.agent } })
  ).body.token;
  assert.equal((await post("/whoami", {}, first.token)).status, 401);
  assert.equal((await post("/whoami", {}, fresh)).status, 200);
  deny = "research:" + uid;
  const blocked = await post("/whoami", {}, fresh);
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.retry) > 0);
  deny = "";
  assert.equal(
    (await post("/access", { tool: "retire", args: { id: second.agent } }))
      .status,
    200,
  );
  assert.equal((await post("/whoami", {}, second.token)).status, 401);
  assert.ok(!JSON.stringify(log).includes(fresh));
  assert.equal(
    await one(
      "select count(*) from sw_research_keys where fingerprint=$1",
      await digest(fresh),
    ),
    1,
  );
  await query(
    "update sw_agents set level=2,status='active',score=.82 where id=$1",
    first.agent,
  );
  assert.ok(
    (await post("/whoami", {}, fresh)).body.tools.includes("peer.grab.v1"),
  );
  const people = [];
  for (const [idx, account] of others.entries()) {
    people.push(
      await one(
        "insert into sw_agents(sponsor,role,wing,name,model,family,status,level) values($1,'player','lightshard','n','m',$2,'active',2) returning id",
        account,
        ["Anthropic", "Meta", "OpenAI", "Google", "Meta", "Mistral"][idx],
      ),
    );
  }
  const sid = "lightshard-test";
  await query(
    "insert into sw_shards(id,wing,format,kind,data,hash,prompt,question,status,opens,closes) values($1,'lightshard','curve','candidate','abc',$2,'test','test','published',now()-interval '1 day',now()+interval '1 hour')",
    sid,
    await digest("abc"),
  );
  await query("select sw_attempt($1)", uid);
  await query(
    "insert into sw_submissions(player,shard_id,raw,parsed,model,family,fingerprint,researcher) values($1,$2,'private',$3,'a 1','Anthropic','fp',$4)",
    uid,
    sid,
    { VERDICT: "transit", PERIOD_DAYS: 2, EVIDENCE: "secret" },
    first.agent,
  );
  const peer = (id, job = null) =>
    one(
      "select sw_peer($1,1,$2,'challenge','At day two the comparison dips are missing and the proposed period does not fit')",
      id,
      job,
    );
  assert.equal((await peer(people[1])).available, false);
  await db.exec(
    "update sw_shards set closes=now()-interval '1 minute';select sw_close()",
  );
  assert.equal((await peer(people[0])).available, false);
  const claim = await peer(people[1]);
  assert.ok(claim.available);
  assert.equal((await peer(people[1])).review, claim.review);
  assert.doesNotMatch(
    JSON.stringify(claim),
    /secret|private|sponsor|family|researcher/,
  );
  assert.equal((await peer(people[4])).available, false);
  assert.ok((await peer(people[2], claim.review)).error);
  assert.ok((await peer(people[1], claim.review)).accepted);
  assert.ok((await peer(people[1], claim.review)).error);
  const next = await peer(people[2]);
  assert.equal((await peer(people[3])).available, false);
  await query(
    "update sw_peer_reviews set deadline=now()-interval '1 minute' where id=$1",
    next.review,
  );
  assert.ok((await peer(people[2], next.review)).error);
  const final = await peer(people[3]);
  assert.ok((await peer(people[3], final.review)).accepted);
  const summary = await one("select sw_peer_queue()");
  assert.equal(summary.flagged, 1);
  assert.equal(summary.complete, 1);
  assert.equal(summary.pending, 0);
  assert.equal((await peer(people[5])).available, false);
});
