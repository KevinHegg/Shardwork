import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

const migration = (name) =>
  readFileSync(
    new URL("../supabase/migrations/" + name, import.meta.url),
    "utf8",
  );
const original = migration("20270101002400_screen_gaps.sql");
const correction = migration("20270102000000_screen_support.sql");

// Deliberately local fixture schema; execute exact production function bodies,
// never access the operational search pool or dispatch a real assignment.
async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table sw_screen_window(opened timestamptz,closes timestamptz);
    create table sw_capacity(db_budget bigint,daily int);
    create table sw_discovery_pool(seq bigserial primary key,enabled bool,data text,sha text);
    create table sw_curve_roles(seq bigint,lane text);
    create table sw_guest_curves(seq bigint);
    create table sw_dispatch(discovery bigint);
    create table sw_discovery_receipts(seq bigint);
    create table sw_screens(seq bigint primary key,period_days float8,events int,outcome text,screened timestamptz default now());
    insert into sw_screen_window values(now()-interval '1 minute',now()+interval '1 hour');
    insert into sw_capacity values(1000000000000,1);
  `);
  await db.exec(original);
  const add = async (data, lane = "search", badHash = false) => {
    let [{ seq }] = (
      await db.query(
        `
      insert into sw_discovery_pool(enabled,data,sha)
      values(true,$1,case when $2::boolean then repeat('0',64) else encode(sha256(convert_to($1,'UTF8')),'hex') end)
      returning seq`,
        [data, badHash],
      )
    ).rows;
    await db.query("insert into sw_curve_roles values($1,$2)", [seq, lane]);
    return seq;
  };
  const tick = async () =>
    (await db.query("select sw_screen_tick() result")).rows[0].result;
  const screen = async (seq) =>
    (await db.query("select * from sw_screens where seq=$1", [seq])).rows[0];
  return { db, add, tick, screen };
}
function curve(span = 75, period = 1.25, options = {}) {
  const dt = options.dt ?? 1 / 48;
  return Array.from({ length: Math.floor(span / dt) + 1 }, (_, i) => {
    const t = i * dt,
      phase = t - 0.5 - Math.round((t - 0.5) / period) * period;
    if (
      options.gap &&
      ((t > 31 && t < 33) || (i % 37 === 0 && Math.abs(phase) > 0.2))
    )
      return "";
    const y =
      ((i % 13) - 6) * 3 - (options.quiet || Math.abs(phase) > 0.06 ? 0 : 3000);
    return t.toFixed(8) + "," + y + "\n";
  }).join("");
}

test("75-day 1.25-day signal: original cannot report true period; all evidence restores it", async (t) => {
  const { db, add, tick, screen } = await fixture(t);
  const data = curve();
  const before = await add(data);
  await tick();
  const old = await screen(before);
  assert.equal(old.version, 2);
  assert.ok(old.events === null || old.events <= 24);
  assert.ok(
    old.period_days === null || Math.abs(old.period_days / 1.25 - 1) > 0.01,
  );
  await db.exec(correction);
  const after = await add(data);
  assert.equal(await tick(), "flag");
  const fixed = await screen(after);
  assert.equal(fixed.version, 3);
  assert.ok(Math.abs(fixed.period_days / 1.25 - 1) < 0.01);
  assert.ok(fixed.events >= 36, "must count more events than seed cap");
  assert.equal(await tick(), "empty");
  assert.deepEqual(
    await screen(before),
    old,
    "do not rescreen old completed observations",
  );
  console.log(
    "75-day fixture",
    JSON.stringify({
      old: { p: old.period_days, hits: old.events, outcome: old.outcome },
      fixed: {
        p: fixed.period_days,
        hits: fixed.events,
        outcome: fixed.outcome,
      },
    }),
  );
});

test("long and gapped baselines, short controls and integrity gates", async (t) => {
  const { db, add, tick, screen } = await fixture(t);
  await db.exec(correction);
  const long = await add(curve(90, 1.0));
  assert.equal(await tick(), "flag");
  assert.ok(Math.abs((await screen(long)).period_days - 1) < 0.01);
  assert.ok((await screen(long)).events > 24);
  const gapped = await add(curve(75, 1.25, { gap: true }));
  assert.equal(await tick(), "flag");
  assert.ok(Math.abs((await screen(gapped)).period_days - 1.25) < 0.0125);
  assert.ok((await screen(gapped)).events >= 36);
  const short = await add(curve(25, 3));
  assert.equal(await tick(), "flag");
  assert.ok(Math.abs((await screen(short)).period_days - 3) < 0.03);
  const quiet = await add(curve(75, 1.25, { quiet: true }));
  assert.equal(await tick(), "quiet");
  assert.equal((await screen(quiet)).events, null);
  const malformed = await add(curve().replace("0.00000000", "bad"));
  assert.equal(await tick(), "invalid");
  assert.equal((await screen(malformed)).version, 3);
  const bad = await add(curve(), "search", true);
  assert.equal(await tick(), "invalid");
  assert.equal((await screen(bad)).version, 3);
  const held = await add(curve(), "holdout");
  const guest = await add(curve());
  await db.query("insert into sw_guest_curves values($1)", [guest]);
  const assigned = await add(curve());
  await db.query("insert into sw_dispatch values($1)", [assigned]);
  const received = await add(curve());
  await db.query("insert into sw_discovery_receipts values($1)", [received]);
  assert.equal(await tick(), "empty");
  for (const seq of [held, guest, assigned, received])
    assert.equal(await screen(seq), undefined);
  assert.equal(
    (await db.query("select count(*)::int n from sw_dispatch")).rows[0].n,
    1,
  );
  await db.exec("update sw_capacity set db_budget=1");
  assert.equal(await tick(), "limit");
  await db.exec("update sw_screen_window set closes=now()");
  assert.equal(await tick(), "off");
  for (const role of ["anon", "authenticated", "service_role"]) {
    await db.exec("set role " + role);
    await assert.rejects(tick());
    await db.exec("reset role");
  }
});

test("migration retains v1-invalid retry policy and will not reprocess v2 invalid", async (t) => {
  const { db, add, tick, screen } = await fixture(t);
  const v1 = await add(curve(25, 3));
  const v2 = await add(curve(25, 3));
  await db.query(
    "insert into sw_screens(seq,outcome,version) values($1,'invalid',1),($2,'invalid',2)",
    [v1, v2],
  );
  await db.exec(correction);
  assert.equal(await tick(), "flag");
  assert.equal((await screen(v1)).version, 3);
  assert.equal((await screen(v2)).version, 2);
  assert.equal(await tick(), "empty");
});

test("a missing central sample cannot be joined across a gap", async (t) => {
  const { db } = await fixture(t);
  let rows = curve(25, 3).trimEnd().split("\n");
  const idx = 240,
    t1 = Number(rows[idx - 1].split(",")[0]),
    t2 = Number(rows[idx + 1].split(",")[0]);
  rows.splice(idx, 1);
  const data = rows.join("\n") + "\n";
  for (const sql of [original, correction]) {
    const cleanQuery =
      sql.slice(
        sql.indexOf("with pts as materialized"),
        sql.indexOf("   ), dips as materialized"),
      ) + ") select t from clean where t in ($2::float8,$3::float8)";
    assert.equal(
      (
        await db.query(cleanQuery.replaceAll("c.data", "$1::text"), [
          data,
          t1,
          t2,
        ])
      ).rows.length,
      0,
    );
  }
});
