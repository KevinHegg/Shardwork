// Run only for the owner-approved pilot. Never copy provenance or scoring data.
import { readFileSync, writeFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { check, prepare, blind, digest } from "../docs/core.js";
const db = new PGlite();
try {
  await db.exec(
    "create role authenticated;create role anon;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;",
  );
  await db.exec(
    readFileSync("supabase/migrations/20261229000100_shardwork.sql", "utf8"),
  );
  await db.exec(readFileSync("private/import.sql", "utf8"));
  const approved = ["000", "001", "002", "003", "004", "004b", "005"].map(
    (n) => "lightshard-" + n,
  );
  const { rows } = await db.query(
    "select id,wing,format,data,question,hash,prompt from sw_shards order by id",
  );
  check(rows.length === 7, "Check inventory");
  const beta = [];
  for (const [i, row] of rows.entries()) {
    const sh = await prepare(row);
    check(
      sh.id === approved[i] && sh.hash === row.hash && sh.prompt === row.prompt,
      "Check release",
    );
    blind(sh.prompt);
    if (sh.format === "plates")
      for (const r of sh.data.trim().split("\n")) {
        const hash = r.slice(2);
        check(
          (await digest(readFileSync("private/plates/" + hash + ".png"))) ===
            hash,
          "Check plate",
        );
      }
    beta.push({
      id: sh.id,
      wing: sh.wing,
      format: sh.format,
      question: sh.question,
      data: sh.data,
      hash: sh.hash,
    });
  }
  writeFileSync("docs/beta.json", JSON.stringify(beta, null, 2) + "\n");
  const release = `begin;
do $$
declare n int;
begin
with approved(id,hash,slot) as (values
${beta.map((s, i) => "('" + s.id + "','" + s.hash + "'," + i + ")").join(",\n")})
update public.sw_shards s set status='approved' from approved a where s.id=a.id and s.hash=a.hash and s.status='draft';
get diagnostics n=row_count;
if n<>7 then raise exception 'Expected seven matching drafts';end if;
with slots as (select id,row_number() over(order by id)-1 as slot from public.sw_shards where id in (${approved.map((id) => "'" + id + "'").join(",")}))
update public.sw_shards s set status='published',opens=now()+a.slot*interval '24 hours',closes=now()+(a.slot+1)*interval '24 hours' from slots a where s.id=a.id and s.status='approved';
insert into public.sw_agent_log(actor,tool,rationale,target,outcome) select 'owner','public_beta','Owner approved the seven pilot shards for practice and one daily research round each',id,'completed' from public.sw_shards where status='published' and opens>=now() and closes<=now()+interval '168 hours';
end $$;
commit;
select (select count(*) from public.sw_shards where status='published') as published,public.sw_home(null)->'shard'->>'id' as current_id,(select count(*) from public.sw_registry where approved_at is not null) as registry_entries;
`;
  await db.exec(release);
  const checkRows = await db.query(
    "select id,opens,closes from sw_shards order by opens",
  );
  for (const [i, r] of checkRows.rows.entries())
    check(
      r.id === approved[i] &&
        r.closes - r.opens === 86400000 &&
        (!i || +r.opens === +checkRows.rows[i - 1].closes),
      "Invalid daily slot",
    );
  writeFileSync("private/release.sql", release);
  console.log("Verified all seven approved shards and daily slots");
} finally {
  await db.close();
}
