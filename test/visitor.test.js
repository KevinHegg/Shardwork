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
      "sw_ephemerides",
      "sw_curve_roles",
      "sw_special_supply",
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
  const visit = (token, op, ticket, raw, kind = "curve", info = {}) =>
    one(
      "select sw_community($1,$2,$3,$4,$5,$6,$7)",
      token,
      op,
      ticket?.id ?? null,
      raw ?? null,
      ticket?.hash ?? null,
      kind,
      info,
    );
  const issuer = "a".repeat(64),
    receiver = "b".repeat(64);
  await db.exec("reset role;set role anon");
  const plate = (op, t, data, token = issuer) =>
    visit(token, op, t, data, "plates");
  const img = await plate("start");
  assert.equal(img.status, "open");
  assert.deepEqual(await plate("resume"), img);
  assert.equal((await plate("match", img, null, receiver)).number, img.number);
  const rank = "ABCDEF".slice(0, img.samples).split("").join(">");
  const photo = [
    "SHARD_ID: " + img.id,
    "SHARD_HASH: " + img.hash,
    "VERDICT: variable",
    "TARGET_VERIFIED: yes",
    "RANKING_BRIGHT_TO_FAINT: " + rank,
    "CONFIDENCE: 82",
  ].join("\n");
  for (const invalid of [
    photo + "\nVERDICT: uncertain",
    photo.replace(rank, "A>B"),
    photo.replace("82\n", "120\n").replace("CONFIDENCE: 82", "CONFIDENCE: 110"),
    photo.replace("yes", "no"),
  ])
    assert.equal(
      (await plate("submit", img, invalid, receiver)).error,
      "invalid",
    );
  const savedPlate = await plate("submit", img, photo, receiver);
  assert.ok(savedPlate.receipt, JSON.stringify(savedPlate));
  assert.deepEqual(await plate("submit", img, photo, receiver), savedPlate);
  assert.equal((await plate("match", img)).error, "used");
  assert.equal((await plate("submit", img, photo)).error, "used");
  await assert.rejects(one("select count(*) from sw_plate_returns"));
  const old = await visit(issuer, "start");
  assert.equal(old.status, "open");
  assert.equal(
    (await visit(receiver, "match", { ...old, hash: "5".repeat(64) })).error,
    "mismatch",
  );
  await db.exec("reset role");
  const target = await one(
    "select p.target from sw_guest_tickets t join sw_discovery_pool p using(seq) where t.id=$1",
    old.id,
  );
  await db.query(
    "insert into sw_ephemerides values ('Kepler',$1,'Kepler EB','binary',4.1,101,current_date)",
    [target],
  );
  await db.exec("set role anon");
  const preview = await visit(receiver, "match", old);
  assert.ok(!preview.catalog && !old.catalog);
  assert.equal(preview.number, old.number);
  assert.ok(!preview.data && !preview.receipt);
  const signal = [
    "SHARD_ID: " + old.id,
    "SHARD_HASH: " + old.hash,
    "VERDICT: transit",
    "PERIOD_DAYS: 4.1",
    "EPOCH_DAY: 1",
    "DURATION_HOURS: 3",
    "DEPTH_PPM: 250",
    "EVENTS: 6",
  ].join("\n");
  for (const bad of [
    signal.replace("250\n", "0\n"),
    signal.replace("EVENTS: 6", "EVENTS: 2"),
    signal + "\nCONFIDENCE: 99",
    signal.replace("EPOCH_DAY", "OTHER"),
  ])
    assert.equal((await visit(receiver, "submit", old, bad)).error, "invalid");
  assert.equal(
    (await visit(receiver, "submit", old, signal.replace("4.1\n", "22\n")))
      .error,
    "span",
  );
  assert.deepEqual(await visit(issuer, "resume"), old);
  assert.equal(
    (
      await visit(receiver, "submit", old, signal, "curve", {
        email: "not allowed",
      })
    ).error,
    "model",
  );
  const modelInfo = { provider: "Anthropic", model: "Claude Opus 5.6" };
  const moved = await visit(
    receiver,
    "submit",
    old,
    signal,
    "curve",
    modelInfo,
  );
  assert.ok(moved.receipt, JSON.stringify(moved));
  assert.equal(moved.catalog.relation, "timing");
  assert.equal(moved.catalog.category, "binary");
  assert.ok(!moved.catalog.target && !moved.catalog.epoch);
  assert.equal((await visit(issuer, "match", old)).error, "used");
  assert.equal((await visit(issuer, "submit", old, signal)).error, "used");
  assert.deepEqual(await visit(receiver, "resume"), moved);
  assert.deepEqual(await visit(receiver, "submit", old, signal), moved);
  await db.exec("reset role;set role service_role");
  assert.deepEqual(
    await one("select model_info from sw_guest_tickets where id=$1", old.id),
    modelInfo,
  );
  await db.exec("reset role");
  const feedback = (period, epoch = 1) =>
    one(
      "select sw_catalog_feedback(seq,$2,30) from sw_discovery_pool where target=$1",
      target,
      { PERIOD_DAYS: period, EPOCH_DAY: epoch, DURATION_HOURS: 3 },
    );
  assert.equal((await feedback(4.1, 2)).relation, "period");
  assert.equal((await feedback(2.05)).relation, "alias");
  assert.equal((await feedback(8.2)).relation, "alias");
  assert.equal((await feedback(5)).relation, "other");
  assert.equal((await feedback(null, null)).relation, "context");
  assert.equal(await one("select sum(leads)::int from sw_guest_review"), 0);
  await db.query("delete from sw_ephemerides where target=$1", [target]);
  await db.exec("set role service_role");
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
  assert.equal(await one("select sum(leads)::int from sw_guest_review"), 2);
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
  await assert.rejects(attach(issuer, moved.receipt));
  assert.equal((await attach(receiver, moved.receipt)).contributions.length, 2);
  const mine = (key, ids, prefs = null) =>
    one("select sw_my_discoveries($1,$2::uuid[],$3)", key, ids, prefs);
  await assert.rejects(mine(issuer, [savedPlate.receipt]));
  await db.exec("reset role");
  assert.equal(await one("select sw_public_refill()"), 0);
  await db.exec("set role anon");
  assert.equal((await one("select sw_news()")).images, 1);
  await assert.rejects(one("select sw_news_tick(true)"));
  await db.exec("reset role; set role authenticated");
  const combined = await mine(receiver, [savedPlate.receipt, moved.receipt], {
    byline: "Nova",
    alerts: true,
  });
  assert.equal(combined.contributions.length, 3);
  assert.ok(combined.contributions.some((x) => x.kind === "plates"));
  assert.deepEqual(await one("select sw_public_credits()"), []);
  await assert.rejects(
    mine(receiver, [], { byline: "private@example.org", alerts: false }),
  );
  assert.equal(
    (await mine(session, [noTransit.receipt])).contributions.length,
    4,
  );
  await db.query("select set_config('test.uid',$1,false)", [second]);
  await assert.rejects(mine(receiver, [savedPlate.receipt]));
  assert.equal((await mine(null, [])).contributions.length, 0);
  await assert.rejects(attach(session, receipt.receipt));
  await db.exec("reset role;set role service_role");
  // A new public batch gets a blind recheck and a control per ten draws.
  await db.exec(`reset role; update sw_guest_curves set available=true,goal=50;
    insert into sw_special_supply values ('11',true,1),('12',true,2);
    insert into sw_ephemerides values ('Kepler','11','NASA KOI','rejected',2,101,current_date),
      ('Kepler','12','NASA KOI','planet',4,103,current_date);
    insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
    select 'Kepler',i::text,'Q5',lpad(i::text,64,'0'),100,'["Q6"]',v,encode(sha256(convert_to(v,'UTF8')),'hex'),true from generate_series(11,12)i cross join lateral (select string_agg((j::numeric/50)::text||','||(j+i)::text||chr(10),'' order by j) v from generate_series(0,1500)j) d;`);
  assert.equal(
    await one("select count(*) from sw_discovery_pool where enabled"),
    2,
  );
  const lanes = [];
  for (let i = 0; i < 10; i++) {
    const t = await one(
      "select sw_guest_visit($1,'start',null,null)",
      await digest("lane" + i),
    );
    assert.equal(t.status, "open");
    assert.ok(!t.catalog && !t.lane);
    lanes.push(
      await one(
        "select lane from sw_curve_roles join sw_guest_tickets using(seq) where id=$1",
        t.id,
      ),
    );
  }
  assert.equal(lanes.filter((x) => x === "control").length, 1);
  assert.equal(lanes.filter((x) => x === "recheck").length, 1);
  assert.equal(lanes.filter((x) => x === "search").length, 8);
  await db.exec("set role service_role");
  await db.exec("reset role; set role anon");
  const token = crypto.randomUUID();
  const pack = (op, b) =>
    one(
      "select sw_pack($1,$2,$3::jsonb,$4)",
      other(9),
      op,
      JSON.stringify(b),
      token,
    );
  const draw = Array(5).fill({ kind: "mix" });
  const first = (await pack("start", draw)).results;
  assert.equal(new Set(first.map((x) => x.id)).size, 5);
  assert.deepEqual(
    (await pack("start", draw)).results.map((x) => x.id),
    first.map((x) => x.id),
  );
  const deviceCall = (action, device = null, opts = {}, proof = other(9)) =>
    one(
      "select sw_credit_device($1,$2,$3,$4,$5::uuid[],$6::jsonb,$7::jsonb)",
      proof,
      action,
      device,
      opts.remember || false,
      opts.received || [],
      opts.prefs || null,
      opts.items || null,
    );
  await db.exec("reset role;set role authenticated");
  const connected = await deviceCall("connect");
  const secret = connected.device;
  assert.match(secret, /^[0-9a-f]{64}$/);
  assert.equal(connected.masked, "b•••@example.invalid");
  assert.equal(connected.total, 0);
  await db.exec("reset role;set role anon");
  await assert.rejects(one("select * from sw_credit_devices"));
  await assert.rejects(one("select sw_credit_for($1,null,'{}',null)", uid));
  assert.ok((await deviceCall("history", secret, {}, other(8))).expired);
  assert.ok((await deviceCall("history", "3".repeat(64))).expired);
  assert.ok(!(await deviceCall("status", secret)).device);
  const curves = first
    .filter((x) => x.kind !== "plates")
    .map((x) => ({
      id: x.id,
      hash: x.hash,
      kind: "curve",
      report: [
        "SHARD_ID: " + x.id,
        "SHARD_HASH: " + x.hash,
        "VERDICT: no-transit",
        "PERIOD_DAYS: none",
        "EPOCH_DAY: none",
        "DURATION_HOURS: none",
        "DEPTH_PPM: none",
        "EVENTS: none",
      ].join("\n"),
    }));
  curves[1].hash = "0".repeat(64);
  const photoItem = first.find((x) => x.kind === "plates");
  const imageReport = {
    id: photoItem.id,
    hash: photoItem.hash,
    kind: "plates",
    report: photo
      .replace(img.id, photoItem.id)
      .replace(img.hash, photoItem.hash)
      .replace(rank, "ABCDEF".slice(0, photoItem.samples).split("").join(">")),
  };
  imageReport.note = "Check comparison stars.";
  assert.equal(
    (await pack("submit", [{ ...imageReport, note: "test@example.com" }]))
      .results[0].error,
    "note",
  );
  assert.equal((await one("select sw_visit_stock($1)", other(9))).plates, 47);
  await assert.rejects(one("select * from sw_community_followup"));
  const credited = await deviceCall("submit", secret, {
    items: [...curves, imageReport],
  });
  const submitted = credited.results;
  await pack("submit", [{ ...imageReport, note: "Replay" }]);
  await db.exec("reset role");
  assert.equal(
    await one(
      "select science_note from sw_plate_returns where id=$1",
      photoItem.id,
    ),
    imageReport.note,
  );
  assert.ok(
    await one("select count(*)>0 from sw_community_followup where notes>0"),
  );
  await db.exec("set role anon");
  assert.ok(submitted.at(-1).receipt, JSON.stringify(submitted.at(-1)));
  assert.equal(credited.total, curves.length);
  assert.deepEqual(
    credited.credited.sort(),
    submitted
      .map((x) => x.receipt)
      .filter(Boolean)
      .sort(),
  );
  assert.equal(
    (await deviceCall("history", secret)).contributions.length,
    credited.total,
  );
  assert.deepEqual(
    (await deviceCall("submit", secret, { items: curves })).credited,
    [],
  );
  assert.equal(
    (
      await deviceCall("prefs", secret, {
        prefs: { byline: "Sky", alerts: false },
      })
    ).byline,
    "Sky",
  );
  assert.ok((await deviceCall("logout", secret)).expired);
  assert.ok((await deviceCall("history", secret)).expired);
  await db.exec("reset role;set role authenticated");
  const persistent = await deviceCall("connect", null, { remember: true });
  assert.ok(Date.parse(persistent.expires) > Date.now() + 29 * 86400000);
  await db.query("select set_config('test.uid',$1,false)", [uid]);
  await assert.rejects(deviceCall("connect"));
  await db.exec(
    "reset role;update sw_credit_devices set expires=now()-interval '1 minute';set role anon",
  );
  assert.ok(
    (await deviceCall("submit", persistent.device, { items: curves })).expired,
  );
  await db.exec("reset role;set role authenticated");
  await assert.rejects(
    deviceCall("connect", null, { received: [submitted[0].receipt] }),
  );
  await db.query("select set_config('test.uid',$1,false)", [second]);
  assert.equal((await mine(null, [])).contributions.length, credited.total);
  await db.exec("reset role;set role anon");
  assert.ok(submitted[0].receipt);
  assert.equal(submitted[1].error, "mismatch");
  assert.equal(
    (await pack("submit", curves)).results[0].receipt,
    submitted[0].receipt,
  );
  assert.equal(
    (await pack("start", Array(11).fill({ kind: "mix" }))).error,
    "invalid",
  );
  await assert.rejects(mine(null, []));
  await db.exec("reset role;set role service_role");
  // Exercise the full anonymous allowance on a fresh simulated IP.
  await db.exec(`reset role; set request.headers='{"x-forwarded-for":"192.0.2.22"}';
  insert into sw_discovery_pool(archive,target,segment,source_sha,origin,reserved,data,sha,enabled)
    select 'Kepler',i::text,'Q5',lpad(i::text,64,'0'),100,'["Q6"]',v,encode(sha256(convert_to(v,'UTF8')),'hex'),true from generate_series(20,180)i cross join lateral (select string_agg((j::numeric/50)::text||','||(j+i)::text||chr(10),'' order by j) v from generate_series(0,500)j) d;`);
  for (let i = 0; i < 5; i++) await one("select sw_public_refill()");
  assert.ok(
    await one("select count(*)>=100 from sw_discovery_pool where enabled"),
  );
  await db.exec("set role anon");
  const all = [];
  const batch = (op, items) =>
    one(
      "select sw_pack($1,$2,$3::jsonb,gen_random_uuid())",
      "c".repeat(64),
      op,
      JSON.stringify(items),
    );
  for (let i = 0; i < 5; i++) {
    const next = await batch("start", Array(10).fill({ kind: "curve" }));
    assert.equal(next.results.length, 10, JSON.stringify(next.stop));
    all.push(...next.results);
  }
  assert.equal(new Set(all.map((t) => t.hash)).size, 50);
  assert.equal((await batch("start", [{ kind: "curve" }])).stop, "limit");
  const saved = [];
  for (let i = 0; i < 50; i += 10) {
    const group = all.slice(i, i + 10).map((t) => ({
      kind: "curve",
      id: t.id,
      hash: t.hash,
      report: [
        "SHARD_ID: " + t.id,
        "SHARD_HASH: " + t.hash,
        "VERDICT: no-transit",
        "PERIOD_DAYS: none",
        "EPOCH_DAY: none",
        "DURATION_HOURS: none",
        "DEPTH_PPM: none",
        "EVENTS: none",
      ].join("\n"),
    }));
    assert.ok(
      (await batch("match", group)).results.every((x) => x.status === "open"),
    );
    saved.push(...(await batch("submit", group)).results.map((x) => x.receipt));
  }
  assert.ok(saved.every(Boolean));
  assert.equal(new Set(saved).size, 50);
  await db.exec("reset role;set role authenticated");
  assert.equal(
    (await mine("c".repeat(64), saved)).contributions.length,
    50 + credited.total,
  );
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
