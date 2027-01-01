import { restClient } from "./rest-client.js";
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
  await assert.rejects(query("select * from sw_agent_links"));
  await assert.rejects(query("select sw_agent_link('issue',$1)", uid));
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
    if (p === "sw_agent_link")
      return Response.json(
        await one(
          "select sw_agent_link($1,$2,$3,$4,$5,$6)",
          a.operation,
          a.uid ?? null,
          a.link_id ?? null,
          a.link_hash ?? null,
          a.details ?? null,
          a.key_hash ?? null,
        ),
      );
    if (p === "sw_enrollment") return Response.json([]);
    if (p === "sw_enroll")
      return Response.json(
        await one("select sw_enroll($1,$2,$3)", a.uid, a.aid, a.requested),
      );
    if (p === "sw_credit_choices") return Response.json([]);
    if (p === "sw_builds") return Response.json([]);
    if (p === "sw_training") {
      if (!a && !u.searchParams.has("round")) return Response.json([]);
      if (!a)
        return Response.json(
          await query(
            "select * from sw_training where agent=$1 and round=$2 order by pos",
            u.searchParams.get("agent").slice(3),
            u.searchParams.get("round").slice(3),
          ),
        );
      return Response.json(
        await query(
          "insert into sw_training(agent,round,pos,id,task,key) values($1,$2,$3,$4,$5,$6) returning *",
          a.agent,
          a.round,
          a.pos,
          a.id,
          a.task,
          a.key,
        ),
      );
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
  const issue = () => post("/access", { tool: "issue_link" });
  assert.equal((await issue()).status, 401);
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
  const details = { name: "A", model: "A 1", family: "Anthropic" };
  const invite = (await issue()).body;
  const secret = ({ link }) => new URL(link).hash.slice(6);
  const cap = secret(invite);
  assert.match(cap, /^swi_[\w-]{43}$/);
  assert.equal(
    invite.link.split("#")[0],
    "https://kevinhegg.github.io/Shardwork/researcher.md",
  );
  assert.equal((await handler(new Request(edge + "/register"))).status, 405);
  assert.equal((await post("/register", details)).status, 401);
  assert.equal((await post("/whoami", {}, cap)).status, 401);
  assert.equal(
    (await post("/access", { tool: "issue_link" }, cap)).status,
    401,
  );
  for (const field of ["role", "sponsor", "wing", "id"])
    assert.equal(
      (await post("/register", { ...details, [field]: "other" }, cap)).status,
      400,
    );
  const pending = (await post("/access", { tool: "mine" })).body;
  assert.equal(pending.links.length, 1);
  assert.doesNotMatch(JSON.stringify(pending), /swi_|fingerprint/);
  assert.equal(
    (await one("select sw_agent_link('cancel',$1,$2)", others[0], invite.id))
      .cancelled,
    false,
  );
  const old = (await issue()).body,
    cancelled = (await issue()).body;
  assert.equal((await issue()).status, 400);
  assert.ok(
    (await post("/access", { tool: "cancel_link", args: { id: cancelled.id } }))
      .body.cancelled,
  );
  assert.equal(
    (await post("/register", details, secret(cancelled))).status,
    409,
  );
  await query("update sw_agent_links set expires=now() where id=$1", old.id);
  assert.equal((await post("/register", details, secret(old))).status, 409);
  deny = "claims:total";
  assert.equal((await post("/register", details, cap)).status, 429);
  deny = "";
  const rest = await restClient(new URL(edge).origin);
  const claims = await Promise.all([
    rest("/researchers", cap, details),
    post("/register", details, cap),
  ]);
  assert.deepEqual(claims.map((c) => c.status).sort(), [201, 409]);
  const first = claims.find((c) => c.status === 201).body;
  assert.equal(first.server, edge);
  assert.doesNotMatch(JSON.stringify(first), /swi_|sponsor|email/);
  assert.equal(
    await one("select sponsor from sw_agents where id=$1", first.agent),
    uid,
  );
  assert.equal((await post("/register", details, cap)).status, 409);
  assert.equal((await post("/access", { tool: "mine" })).body.links.length, 0);
  assert.equal((await post("/register", details, first.token)).status, 401);
  await query(
    "update sw_agents set ordering=ARRAY['transit','flat','binary','ambiguous','visual'] where id=$1",
    first.agent,
  );
  const mcp = async (method, params = {}) =>
    (await post("", { jsonrpc: "2.0", id: 1, method, params }, first.token))
      .body.result;
  assert.ok((await mcp("initialize")).protocolVersion);
  assert.ok(
    (await mcp("tools/list")).tools.some((t) => t.name === "shard.grab.v1"),
  );
  const run = async (name, args = {}) =>
    JSON.parse(
      (await mcp("tools/call", { name, arguments: args })).content[0].text,
    );
  assert.equal((await run("whoami.v1")).model, details.model);
  const firstTask = await run("shard.grab.v1", { wing: "lightshard" });
  assert.match(firstTask.prompt, /SHARD_ID/);
  assert.equal((await rest("/me", first.token)).body.agent, first.agent);
  const again = await rest("/assignments", first.token, { wing: "lightshard" });
  assert.equal(again.status, 200, again.body.error);
  assert.equal(again.body.prompt, firstTask.prompt);
  assert.equal(
    await one("select count(*) from sw_training where agent=$1", first.agent),
    1,
  );
  assert.doesNotMatch(JSON.stringify(firstTask), /swi_|swr_|sponsor|email/);
  assert.ok(
    !JSON.stringify(log).includes(cap) &&
      !JSON.stringify(log).includes(first.token),
  );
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
  assert.equal(mine.network, true);
  assert.equal(
    (
      await post("/access", {
        tool: "network_opt",
        args: { id: first.agent, ceiling: 50 },
      })
    ).body.ceiling,
    50,
  );
  assert.equal(
    (
      await post("/access", {
        tool: "network_opt",
        args: { id: first.agent, ceiling: 51 },
      })
    ).status,
    400,
  );
  assert.equal(mine.email, "person@example.invalid");
  assert.doesNotMatch(
    JSON.stringify(mine.researchers),
    /fingerprint|swr_|sponsor|email/,
  );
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
