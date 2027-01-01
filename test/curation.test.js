import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { normalize, sparse } from "../supabase/functions/_shared/archive.js";
import { sign } from "../supabase/functions/_shared/access.js";
import { simulatedFrames } from "../supabase/functions/_shared/images.js";
import { gzipSync } from "fflate";

function header(fields) {
  const entries = Object.entries(fields);
  return Buffer.from(
    entries.map(([k, v]) => (k.padEnd(8) + "= " + v).padEnd(80)).join("") +
      "END".padEnd(2880 - entries.length * 80),
  );
}
function fits(id, n = 3200) {
  const b = Buffer.alloc(n * 16);
  for (let i = 0; i < n; i++) {
    b.writeDoubleBE(i / 48, i * 16);
    b.writeFloatBE(
      1 +
        0.00008 * Math.sin((i + Number(id)) * 1.47) -
        (i % 192 < 10 ? 0.002 : 0),
      i * 16 + 8,
    );
  }
  return Buffer.concat([
    header({ KEPLERID: id }),
    header({
      XTENSION: "'BINTABLE'",
      TFIELDS: 3,
      NAXIS1: 16,
      NAXIS2: n,
      TTYPE1: "'TIME'",
      TFORM1: "'D'",
      TTYPE2: "'PDCSAP_FLUX'",
      TFORM2: "'E'",
      TTYPE3: "'SAP_QUALITY'",
      TFORM3: "'J'",
    }),
    b,
  ]);
}
test("Archive normalization enforces exact catalog and visual constraints", () => {
  assert.equal(normalize("candidate", 101).id, "101");
  assert.equal(normalize("candidate", "Kepler").source, "Kepler");
  assert.equal(normalize("candidate", "TIC 2345").source, "TESS");
  assert.equal(normalize("candidate", { id: "KIC-2345" }).id, "2345");
  assert.throws(
    () => normalize("candidate", "KIC 2345", "TESS"),
    /conflicting/,
  );
  assert.throws(() => normalize("candidate", "1234 or 5"), /numeric/);
  assert.throws(() => normalize("visual", "DASCH"), /public_query/);
  assert.throws(
    () => normalize("mystery", Number.MAX_SAFE_INTEGER + 1, "Gaia"),
    /digit string/,
  );
});
test("Real MCP, FITS, draft transactions and dashboard for a ten-call batch", async (t) => {
  const db = new PGlite(),
    real = globalThis.fetch,
    uid = crypto.randomUUID(),
    base = "https://project.supabase.co",
    wing = "lightshard";
  let handler;
  globalThis.Deno = {
    serve: (fn) => {
      handler = fn;
    },
    env: { get: (k) => (k === "SUPABASE_URL" ? base : "") },
  };
  t.after(async () => {
    globalThis.fetch = real;
    delete globalThis.Deno;
    await db.close();
  });
  await import(
    process.env.SW_TEST_BUNDLE || "../supabase/functions/agents/index.ts"
  );
  const rows = async (q, ...a) => (await db.query(q, a)).rows;
  const one = async (...a) => Object.values((await rows(...a))[0])[0];
  await db.exec(
    `create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);insert into auth.users values ('${uid}');create function auth.uid() returns uuid language sql as $$select null::uuid$$;`,
  );
  for (const file of readdirSync("supabase/migrations")
    .filter((f) => f.endsWith(".sql"))
    .sort())
    await db.exec(readFileSync("supabase/migrations/" + file, "utf8"));
  await db.exec("set role anon");
  await assert.rejects(rows("select sw_curation_stats()"));
  await assert.rejects(rows("select * from sw_curations"));
  await db.exec("reset role;set role service_role");
  const [root] = await rows("select * from sw_root"),
    [agent] = await rows(
      "insert into sw_agents(sponsor,name,model,family,role,status,wing) values($1,'Finch','Muse','Meta','curator','active','lightshard') returning *",
      uid,
    );
  const { token } = await sign(agent, root);
  const reply = (x) => Response.json(x);
  let sparseFiles = 0,
    weak = false,
    mismatch = false,
    limited = false;
  const { frames, controls } = simulatedFrames();
  const ordered = frames.sort(
    (a, b) => b.data[80 * 161 + 80] - a.data[80 * 161 + 80],
  );
  globalThis.fetch = async (url, opt) => {
    const u = new URL(url),
      p = u.pathname.split("/").at(-1);
    if (u.hostname === "exoplanetarchive.ipac.caltech.edu") {
      if (limited)
        return new Response("", {
          status: 429,
          headers: { "retry-after": "81" },
        });
      if (u.searchParams.get("query").includes("from toi"))
        return reply([
          {
            tid: 321,
            toi: "123.01",
            tfopwg_disp: "CP",
            pl_orbper: 4,
            pl_tranmid: 2457000.09375,
            pl_trandep: 2500,
            pl_trandurh: 5,
          },
        ]);
      return reply(
        Array.from({ length: 36 }, (_, i) => ({
          kepid: i + 101,
          koi_period: mismatch ? 7 : 4,
          koi_duration: 5,
          koi_time0bk: 0.09375,
          koi_depth: weak ? 1 : 2000,
          koi_model_snr: [25, 16, 8][i % 3],
          koi_fpflag_co: 0,
          koi_fpflag_ss: 0,
          koi_fpflag_ec: 0,
          koi_fpflag_nt: 0,
        })),
      );
    }
    if (u.hostname === "archive.stsci.edu") {
      if (!p.includes("2010174085026"))
        return new Response("", { status: 404 });
      return new Response(
        fits(
          Number(p.slice(4, 13)),
          sparseFiles > 0 && sparseFiles-- ? 120 : 3200,
        ),
      );
    }
    if (p === "invoke")
      return reply({
        data: JSON.parse(opt.body.get("request")).service.endsWith("Filtered")
          ? [{ obsid: 9 }]
          : [
              {
                productFilename:
                  "tess2018206045859-s0001-0000000000000321-0120-s_lc.fits",
              },
            ],
      });
    if (p === "file") return new Response(fits(321));
    if (p === "querycat") return reply(["refNumber,gscBinIndex", "123,4"]);
    if (p === "queryexps")
      return reply([
        "series,platenum,solnum,midpointDate",
        ...ordered.map((_, i) => "a," + i + ",1," + (1900 + i)),
      ]);
    if (p === "lightcurve")
      return reply([
        "series,plateNumber,magcalMagdep,limitingMagLocal,fwhmPix",
        ...ordered.map((_, i) => "a," + i + "," + (10 + i) + ",17,3"),
      ]);
    if (p === "cutout") {
      const { plate_id } = JSON.parse(opt.body);
      const bytes = Buffer.alloc(161 * 161 * 4);
      ordered[+plate_id.slice(1)].data.forEach((v, i) =>
        bytes.writeFloatBE(v, 4 * i),
      );
      return reply(
        Buffer.from(
          gzipSync(
            Buffer.concat([
              header({ BITPIX: -32, NAXIS1: 161, NAXIS2: 161 }),
              bytes,
            ]),
          ),
        ).toString("base64"),
      );
    }
    if (u.pathname.includes("/storage/")) return reply({});
    const a = opt.body && JSON.parse(opt.body);
    switch (p) {
      case "sw_root":
        return reply([root]);
      case "sw_agents":
        return reply([agent]);
      case "sw_limit":
        return reply(true);
      case "sw_agent_log":
      case "sw_builds":
      case "sw_tasks":
        return reply([]);
      case "sw_next":
        return reply(
          await one("select sw_next($1,$2)", a.wing_name, a.parent_id),
        );
      case "sw_used_targets":
        return reply(await one("select sw_used_targets($1)", a.objects));
      case "sw_curations":
        if (opt.method === "POST")
          return reply(
            await rows(
              "insert into sw_curations(builder,source,difficulty,kind,batch) values($1,$2,$3,$4,$5) returning *",
              a.builder,
              a.source,
              a.difficulty,
              a.kind,
              a.batch,
            ),
          );
        return reply(
          await rows(
            "update sw_curations set " +
              Object.keys(a)
                .map((k, i) => k + "=$" + (i + 2))
                .join(",") +
              " where id=$1 and state='running' returning *",
            u.searchParams.get("id").slice(3),
            ...Object.values(a),
          ),
        );
      case "sw_finish_curation":
        return reply(
          await one(
            "select sw_finish_curation($1,$2,$3,$4,$5)",
            a.attempt,
            a.builder_id,
            a.payload,
            a.secret_record,
            a.build,
          ),
        );
      case "sw_curation_stats":
        return reply(
          await one("select sw_curation_stats($1,$2)", a.aid, a.label),
        );
      default:
        throw Error("Unexpected path " + p);
    }
  };
  const call = async (name, args) => {
    const r = await handler(
      new Request(base + "/functions/v1/agents", {
        method: "POST",
        headers: { authorization: "Bearer " + token },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
    );
    const data = await r.json();
    assert.ok(data.result, JSON.stringify(data.error));
    return JSON.parse(data.result.content[0].text);
  };
  const make = (args) =>
    call("shard.generate.v1", {
      wing,
      difficulty: "easy",
      type: "calibration",
      batch: "test",
      ...args,
    });
  const saved = [],
    hashes = new Set();
  for (let i = 0; i < 10; i++) {
    mismatch = i === 9;
    const x = await make({
      difficulty: ["easy", "moderate", "hard"][i % 3],
      target_hint: i === 0 ? 101 : "Kepler",
    });
    assert.equal(
      x.status,
      mismatch ? "rework" : "draft",
      JSON.stringify(x).slice(0, 500),
    );
    assert.ok(x.id && x.attempt_id && x.saved);
    hashes.add(x.report.hash);
    saved.push(x.id);
    assert.equal(x.report.selection.checks.unassigned, null);
    assert.equal(x.report.gates.binning, true);
    if (mismatch) assert.ok(x.report.failed.includes("period"));
  }
  assert.equal(hashes.size, 10);
  assert.equal(
    await one("select count(distinct target) from sw_curations"),
    10,
  );
  assert.equal(
    await one("select target from sw_curations where shard_id=$1", saved[0]),
    "Kepler:101",
  );
  const dashboard = await call("curator_status.v1", { batch: "test" });
  assert.equal(dashboard.totals.attempted, 10);
  assert.equal(dashboard.totals.generated, 10);
  assert.equal(dashboard.totals.ready, 9);
  assert.equal(dashboard.totals.rework, 1);
  assert.equal(dashboard.breakdown.length, 3);
  assert.equal((await make({ target_hint: 101 })).duplicate_of, saved[0]);
  assert.equal((await make({ target_hint: 9999 })).status, "failed");
  assert.equal((await make({ type: "visual" })).status, "failed");
  assert.equal(
    (await make({ type: "calibration", target_hint: "TESS" })).status,
    "draft",
  );
  const plate = await make({
    type: "visual",
    target_hint: { public_query: true, ra: 123.45, dec: 11, controls },
  });
  assert.ok(plate.saved, JSON.stringify(plate));
  assert.equal(plate.source, "DASCH");
  assert.equal(
    (
      await make({
        type: "visual",
        target_hint: { public_query: true, ra: 123.45001, dec: 11, controls },
      })
    ).duplicate_of,
    plate.id,
  );
  assert.equal(
    await one(
      "select jsonb_array_length(files) from sw_builds where shard_id=$1",
      plate.id,
    ),
    7,
  );
  sparseFiles = 1;
  const exploratory = await make({ type: "candidate", batch: "research" });
  assert.ok(exploratory.screened_attempt);
  assert.equal(
    await one(
      "select state from sw_curations where id=$1",
      exploratory.screened_attempt,
    ),
    "screened",
  );
  assert.equal(exploratory.status, "draft");
  assert.equal(exploratory.report.track, "research");
  assert.equal(exploratory.report.diagnostics.agreement.period, false);
  assert.equal(exploratory.report.passed, true);
  assert.equal(
    (await call("curator_status.v1", { batch: "research" })).totals.research,
    1,
  );
  weak = true;
  const screened = await make({ batch: "weak" });
  assert.equal(screened.status, "screened");
  assert.equal(screened.saved, false);
  assert.equal(screened.id, undefined);
  const summary = await call("curator_status.v1", { batch: "weak" });
  assert.equal(summary.totals.screened, 1);
  assert.equal(summary.totals.generated, 0);
  weak = false;
  limited = true;
  assert.equal((await make({})).retry_after, 81);
  await rows("update sw_builds set checklist=$1", {
    selection: true,
    blind: true,
    identity: true,
    images: true,
    rubric: true,
    portfolio: true,
  });
  const approve = (id) =>
    rows("update sw_shards set status='approved' where id=$1", id);
  await assert.rejects(approve(exploratory.id), /Independent research/);
  await rows(
    "update sw_builds set checklist=checklist || '{\"research\":true}'::jsonb,training_class='transit' where shard_id=$1",
    exploratory.id,
  );
  await assert.rejects(approve(exploratory.id), /Independent research/);
  await rows(
    "update sw_builds set training_class=null where shard_id=$1",
    exploratory.id,
  );
  await approve(exploratory.id);
  await rows("update sw_curations set archived_at=now() where batch='test'");
  assert.equal(
    (await one("select sw_curation_stats(null,'test')")).totals.attempted,
    0,
  );
  assert.equal(
    (await one("select sw_curation_stats()")).batches.includes("test"),
    false,
  );
  await assert.rejects(approve(saved[0]), /blocked/);
  await rows("update sw_curations set archived_at=null where batch='test'");
  await assert.rejects(approve(saved[9]));
  assert.equal(await one("select sw_reject_draft($1)", saved[1]), true);
  await assert.rejects(approve(saved[1]));
  await approve(saved[0]);
  await rows(
    "update sw_shards set status='published', opens=now()-interval '1 hour',closes=now()+interval '1 hour' where id=$1",
    saved[0],
  );
  const stats = await call("curator_status.v1", { batch: "test" });
  assert.equal(stats.totals.published, 1);
  assert.equal(stats.totals.approved, 1);
  assert.equal(stats.totals.rejected, 1);
  assert.equal(stats.totals.duplicates, 2);
  assert.equal(
    (await one("select sw_curation_stats($1,null)", crypto.randomUUID())).totals
      .attempted,
    0,
  );
});
test("ZTF and Gaia keep full catalog IDs and use only matching, clean single-band epochs", async (t) => {
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  for (const source of ["Gaia", "ZTF"]) {
    const id = source === "Gaia" ? "1234567891234567890" : "123456789012345";
    globalThis.fetch = async (url) => {
      assert.equal(new URL(url).searchParams.get("ID"), id);
      const gaia = source === "Gaia";
      return new Response(
        [
          gaia
            ? "source_id,time,band,flux,rejected_by_photometry"
            : "oid,mjd,mag,magerr,catflags",
          ...Array.from({ length: 53 }, (_, i) =>
            [
              i === 0 ? "777" : id,
              i,
              gaia ? (i === 1 ? "BP" : "G") : "17",
              gaia ? 200 : 0.1,
              i === 2 || (!gaia && i === 1) ? 1 : 0,
            ].join(","),
          ),
        ].join("\n"),
      );
    };
    const r = await sparse({ source, id });
    assert.equal(r.count, 50);
    assert.ok(!r.data.includes(id));
  }
});
