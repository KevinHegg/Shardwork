import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { rest } from "../supabase/functions/research-api/rest.js";
import { digest } from "../supabase/functions/_shared/core.js";
import { shiftPrompt } from "../docs/shift.js";
test("Guest review is resumable, bound, single-use and isolated from blind work", async (t) => {
  const db = new PGlite(),
    before = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = before;
    delete globalThis.Deno;
    return db.close();
  });
  const one = async (q, ...p) =>
    Object.values((await db.query(q, p)).rows[0])[0];
  await db.exec(
    "create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,is_anonymous boolean);create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;",
  );
  for (const f of readdirSync("supabase/migrations")
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    if (f.endsWith("_visitor.sql"))
      await db.exec(`insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
 select 'Kepler',i::text,'Q5',lpad(i::text,64,'0'),100,'["Q6"]',v,encode(sha256(convert_to(v,'UTF8')),'hex'),true from generate_series(1,10)i cross join lateral (select string_agg((j::numeric/50)::text||','||(j+i)::text||chr(10),'' order by j) v from generate_series(0,1500)j) d;`);
    await db.exec(readFileSync("supabase/migrations/" + f, "utf8"));
  }
  assert.equal(
    await one("select count(*) from sw_discovery_pool where enabled"),
    2,
  );
  await assert.rejects(
    db.exec("update sw_discovery_pool set enabled=true where not enabled"),
  );
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    await assert.rejects(
      one("select sw_guest_visit(repeat('a',64),'start',null,null)"),
    );
    for (const table of [
      "sw_guest_tickets",
      "sw_guest_review",
      "sw_guest_curves",
    ])
      await assert.rejects(one("select count(*) from " + table));
    await db.exec("reset role");
  }
  await db.exec("set role service_role");
  let limit = true;
  globalThis.Deno = { env: { get: () => "https://example.org" } };
  globalThis.fetch = async (url, options) => {
    if (url.endsWith("sw_limit")) return Response.json(limit);
    assert.ok(url.endsWith("sw_guest_visit"));
    const a = JSON.parse(options.body);
    return Response.json(
      await one(
        "select sw_guest_visit($1,$2,$3,$4)",
        a.who,
        a.op,
        a.previous_id,
        a.answer,
      ),
    );
  };
  const session = "e".repeat(64),
    call = async (op, opts = {}) => {
      const r = await rest(
        new Request("https://example.org/functions/v1/research-api/visitor", {
          headers: {
            origin: "https://kevinhegg.github.io",
            "content-type": "application/json",
          },
          method: "POST",
          body: JSON.stringify({ op, session, ...opts }),
        }),
      );
      return { ...(await r.json()), http: r.status };
    };
  const s = await call("start");
  assert.equal(s.status, "open");
  assert.equal(s.hash, await digest(s.data));
  assert.ok(s.samples <= 721 && s.samples >= 300);
  assert.deepEqual(await call("start"), s);
  assert.deepEqual(await call("resume"), s);
  for (const k of [
    "seq",
    "origin",
    "target",
    "reserved",
    "source_sha",
    "session",
    "holder",
  ])
    assert.ok(!(k in s));
  const raw = [
    "SHARD_ID: " + s.id,
    "SHARD_HASH: " + s.hash,
    "VERDICT: transit",
    "PERIOD_DAYS: 4.1",
    "EPOCH_DAY: 1",
    "DURATION_HOURS: 3",
    "DEPTH_PPM: 250",
    "EVENTS: 6",
  ].join("\n");
  const opts = { previous: s.id, raw };
  for (const bad of [
    raw + "\nEVENTS: 3",
    raw.replace(s.hash, "1".repeat(64)),
    raw.replace("4.1\n", "20\n"),
    raw.replace(s.id, crypto.randomUUID()),
    raw.replace("EVENTS: 6", "EVENTS: 2"),
  ])
    assert.ok((await call("submit", { ...opts, raw: bad })).http >= 400);
  assert.equal(
    (await call("submit", { ...opts, session: "f".repeat(64) })).http,
    409,
  );
  const receipt = await call("submit", opts);
  assert.equal(receipt.status, "saved");
  assert.deepEqual(await call("submit", opts), receipt);
  assert.deepEqual(await call("resume"), receipt);
  assert.equal(
    (await call("submit", { ...opts, raw: raw.replace("250", "275") })).http,
    409,
  );
  assert.equal(await one("select sum(leads)::int from sw_guest_review"), 1);
  assert.equal(await one("select count(*) from sw_discovery_receipts"), 0);
  const next = await call("start", { previous: s.id });
  assert.notEqual(next.hash, s.hash);
  await db.exec(
    "update sw_guest_tickets set expires=now()-interval '1 hour' where saved_at is null",
  );
  assert.equal((await call("resume")).status, "expired");
  // All previous tickets expired except the saved one. Several open tickets
  // in one session can be returned in reverse order, without reissuing on refresh.
  const a = await call("start", { previous: next.id });
  const b = await call("start", { previous: a.id });
  assert.notEqual(a.number, b.number);
  assert.deepEqual(await call("resume", { previous: a.id }), a);
  const send = (ticket, owner = session) =>
    call("submit", {
      session: owner,
      previous: ticket.id,
      raw: raw.replace(s.id, ticket.id).replace(s.hash, ticket.hash),
    });
  const noTransit = await call("submit", {
    previous: b.id,
    raw: [
      "SHARD_ID: " + b.id,
      "SHARD_HASH: " + b.hash,
      "VERDICT: no-transit",
      "PERIOD_DAYS: none",
      "EPOCH_DAY: none",
      "DURATION_HOURS: none",
      "DEPTH_PPM: none",
      "EVENTS: none",
    ].join("\n"),
  });
  assert.equal(noTransit.status, "saved");
  assert.ok(noTransit.receipt);
  assert.equal((await send(a)).status, "saved");
  await db.exec("reset role");
  await db.query("update sw_guest_curves set available=(public_number=$1)", [
    a.number,
  ]);
  await db.exec("set role service_role");
  const other = (n) => String(n).repeat(64);
  const pending = await call("start", { session: other(4) });
  for (const n of [1, 2]) {
    const t = await call("start", { session: other(n) });
    assert.equal(t.number, a.number);
    const result = await send(t, other(n));
    assert.equal(result.received, n + 1);
    assert.equal(result.goal, 3);
  }
  assert.equal((await call("start", { session: other(3) })).http, 409);
  assert.equal((await send(pending, other(4))).received, 4);
  assert.equal(await one("select count(*) from sw_discovery_receipts"), 0);
  const uid = crypto.randomUUID(),
    second = crypto.randomUUID();
  await db.exec("reset role");
  await db.query(
    "insert into auth.users values ($1,'a@example.invalid',null,false),($2,'b@example.invalid',now(),false)",
    [uid, second],
  );
  await db.query("select set_config('test.uid',$1,false)", [uid]);
  const attach = (proof, code) =>
    one("select sw_guest_credit_claim($1,$2)", proof, code);
  await db.exec("set role anon");
  await assert.rejects(attach(session, receipt.receipt));
  await db.exec("set role authenticated");
  await assert.rejects(attach(session, receipt.receipt));
  await db.exec(
    "reset role;update auth.users set email_confirmed_at=now();set role authenticated",
  );
  await assert.rejects(attach(session, noTransit.receipt));
  await assert.rejects(attach(other(5), receipt.receipt));
  await assert.rejects(one("select count(*) from sw_guest_credit"));
  const linked = await attach(session, receipt.receipt);
  assert.equal(linked.linked, receipt.receipt);
  assert.equal(linked.contributions.length, 1);
  assert.deepEqual(await attach(session, receipt.receipt), linked);
  await db.query("select set_config('test.uid',$1,false)", [second]);
  await assert.rejects(attach(session, receipt.receipt));
  await db.exec("reset role;set role service_role");
  limit = false;
  assert.equal((await call("start")).http, 429);
  for (const [name, family] of [
    ["Dot", "OpenAI"],
    ["Duet", "Anthropic"],
  ])
    assert.doesNotMatch(
      shiftPrompt(name, family, "player", 50),
      /v1_benchmark_submit/,
    );
});
