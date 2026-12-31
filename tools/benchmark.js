// Build the private release from the two unzipped kits. Never publish the output.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { digest, blind } from "../supabase/functions/_shared/core.js";
const [owner, solver, output] = process.argv.slice(2);
if (!output)
  throw Error(
    "Supply owner directory, solver directory and private output directory.",
  );
const read = (...parts) => readFileSync(join(...parts), "utf8");
const key = JSON.parse(read(owner, "key.json"));
const lookup = new Map(key.map((x) => [x.id, x]));
const stars = new Map(),
  panels = new Set(),
  hashes = new Set(),
  blocks = [],
  rows = [];
assert.equal(lookup.size, 1000);
mkdirSync(output, { recursive: true });
for (const split of ["dev", "test"])
  for (const panel of "ABCD") {
    const base = split + "-" + panel;
    const data = read(solver, "blind", base + ".jsonl")
      .trimEnd()
      .split("\n")
      .map((r) => JSON.parse(r));
    const ref = new Map(
      JSON.parse(read(owner, "wide", base + ".json")).map((a) => [a.id, a]),
    );
    assert.equal(data.length, split === "dev" ? 50 : 200);
    for (let i = 0; i < data.length; i += 50) {
      const prompts = [];
      for (const r of data.slice(i, i + 50)) {
        const k = lookup.get(r.id),
          b = ref.get(r.id);
        assert(k && b && k.hash === r.hash && b.hash === r.hash);
        assert(
          k.panel === panel &&
            r.panel === panel &&
            k.split === split &&
            r.split === split,
        );
        assert(!hashes.has(r.hash) && !panels.has(panel + k.kic));
        assert(!stars.has(k.kic) || stars.get(k.kic) === split);
        stars.set(k.kic, split);
        panels.add(panel + k.kic);
        hashes.add(r.hash);
        blind(r.prompt);
        assert(
          r.prompt.includes(
            "SHARD_ID: " + r.id + "\nSHARD_HASH: " + r.hash + "\n",
          ),
        );
        assert.equal(
          await digest(r.prompt.split("including final line break):\n")[1]),
          r.hash,
        );
        prompts.push(r.prompt);
        rows.push([
          rows.length + 1,
          r.id,
          r.hash,
          k.category,
          k.targets.map((t) => t.period),
          [b.first, b.second].filter((p) => p?.pass).map((p) => p.period),
        ]);
      }
      const blob = gzipSync(JSON.stringify(prompts));
      const sha = await digest(blob);
      writeFileSync(join(output, "discovery01-" + sha + ".bin"), blob, {
        mode: 0o600,
      });
      blocks.push([blocks.length + 1, sha, blob.length]);
    }
  }
assert.equal(stars.size, 300);
assert.equal(rows.length, 1000);
const seed = `begin;
insert into public.sw_bench_blocks
select (x->>0)::int,x->>1,(x->>2)::int from jsonb_array_elements('${JSON.stringify(blocks)}'::jsonb) x;
insert into public.sw_bench_cases
select (x->>0)::int,x->>1,x->>2,x->>3,array(select jsonb_array_elements_text(x->4)::float8),array(select jsonb_array_elements_text(x->5)::float8) from jsonb_array_elements('${JSON.stringify(rows)}'::jsonb) x;
commit;
select count(*) cases,count(distinct hash) hashes,count(*) filter(where pos<=200) practice,count(*) filter(where pos>200) test from public.sw_bench_cases;`;
writeFileSync(join(output, "private-seed.sql"), seed, { mode: 0o600 });
console.log(
  "Verified",
  rows.length,
  "cases from",
  stars.size,
  "stars in",
  blocks.length,
  "blocks",
);
