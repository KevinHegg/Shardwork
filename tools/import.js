// One-time, offline preparation only. Do not put the source folder under docs/.
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digest, prepare, check } from "../supabase/functions/_shared/core.js";
const root = process.argv[2];
check(root, "Pass the extracted handoff directory");
const read = (p) =>
  readFileSync(join(root, p), "utf8").replaceAll("\r\n", "\n");
const quote = (x) => "'" + String(x).replaceAll("'", "''") + "'";
const json = (x) => quote(JSON.stringify(x));
const notes = read("HANDOFF.md");

const ids = ["000", "001", "002", "003", "004", "004b", "005"];
let sql = "begin;\nset local standard_conforming_strings=on;\n";
mkdirSync("private/plates", { recursive: true, mode: 0o700 });
function strip(buf) {
  const chunks = [buf.subarray(0, 8)];
  check(buf.toString("hex", 0, 8) === "89504e470d0a1a0a", "PNG expected");
  for (let i = 8; i < buf.length; ) {
    const type = buf.toString("ascii", i + 4, i + 8),
      end = i + 12 + buf.readUInt32BE(i);
    check(end <= buf.length, "Invalid chunk");
    if (["IHDR", "PLTE", "IDAT", "IEND", "tRNS"].includes(type))
      chunks.push(buf.subarray(i, end));
    i = end;
  }
  return Buffer.concat(chunks);
}
for (const [i, n] of ids.entries()) {
  const dir = "shard-" + n,
    id = "lightshard-" + n,
    files = readdirSync(join(root, dir)).sort();
  const imageNames = files.filter(
    (f) => f.startsWith("epoch-") && f.endsWith(".png"),
  );
  const format = imageNames.length ? "plates" : "curve";
  let data = "";
  if (format === "curve")
    data =
      read(dir + "/" + dir + "-data.csv")
        .trim()
        .split("\n")
        .slice(1)
        .join("\n") + "\n";
  else
    for (const f of imageNames) {
      const bytes = strip(readFileSync(join(root, dir, f))),
        hash = await digest(bytes);
      writeFileSync("private/plates/" + hash + ".png", bytes, { mode: 0o600 });
      data += f.split("-")[1] + " " + hash + "\n";
    }
  const s = await prepare({
    id,
    wing: "lightshard",
    format,
    data,
    question:
      format === "curve"
        ? "Is a planet crossing this star?"
        : "How did this star change?",
  });
  const old = read(dir + "/lightshard-" + dir + ".txt").match(
    /SHARD_HASH: ([a-f0-9]{16})/,
  )?.[1];
  if (old && format === "curve")
    check(s.hash.startsWith(old), "Legacy checksum differs");
  const provenance = {
    key: read(dir + "/README-sealed-key.md"),
    legacyHash: old,
    sourcePrompt: read(dir + "/lightshard-" + dir + ".txt"),
    meta:
      format === "curve"
        ? JSON.parse(read(dir + "/" + dir + "-meta.json"))
        : imageNames,
  };
  // Interpret the supplied control keys privately. Extract labels at import time.
  const entry = notes
    .split("\n")
    .find((l) => l.toLowerCase().startsWith("| " + n + " |"));
  check(entry, "Missing inventory entry");
  const label = entry.split("|")[2];
  const kind = /false.positive/i.test(label)
    ? "false-positive"
    : /calibration/i.test(label)
      ? "calibration"
      : /ambiguous/i.test(label)
        ? "candidate"
        : format === "plates"
          ? "visual"
          : "mystery";
  let answer = null;
  if (kind === "calibration") {
    if (format === "curve")
      answer = {
        verdict: "transit",
        period: Number(entry.match(/P ([\d.]+) d/)[1]),
      };
    else
      answer = {
        verdict: "transient-outburst",
        brightest: entry.match(/epoch ([A-Z]) saturated/)[1],
      };
  }
  if (kind === "false-positive") answer = { verdict: "eclipsing-binary" };
  sql +=
    "insert into public.sw_shards(id,wing,format,kind,question,data,prompt,hash,parent) values (" +
    [id, s.wing, format, kind, s.question, data, s.prompt, s.hash]
      .map(quote)
      .join(",") +
    "," +
    (n === "004b" ? quote("lightshard-004") : "null") +
    ");\n";
  sql +=
    "insert into public.sw_sealed_keys values (" +
    quote(id) +
    "," +
    (answer ? json(answer) : "null") +
    "," +
    json(provenance) +
    ");\n";
  console.log(id, format, data.trim().split("\n").length, s.hash.slice(0, 16));
}
const ledger = notes
  .split("## Verdict ledger")[1]
  .split("## Registry entry")[0];
const date = ledger.match(/\d{4}-\d\d-\d\d/)[0];
const runs = ledger.split("\n").filter((l) => l.startsWith("- **"));
for (const [i, l] of runs.entries()) {
  const n = l.match(/\/ (\d{3}B?):\*\*/)[1].toLowerCase();
  sql +=
    "insert into public.sw_pilot_runs values (" +
    [i + 1, quote("lightshard-" + n), quote(date), quote(l)].join(",") +
    ");\n";
}
const packet = notes
  .split("## Registry entry")[1]
  .split("## Answer template")[0]
  .trim();
sql +=
  "insert into public.sw_pilot_registry values (" +
  quote("lightshard-004b") +
  "," +
  quote(packet) +
  ");\ncommit;\n";
writeFileSync("private/import.sql", sql, { mode: 0o600 });
console.log(
  runs.length,
  "historical summaries, one private candidate packet. No live submissions.",
);
