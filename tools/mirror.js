// Export only human-approved entries using the anonymous public interface.
import { publishable, url } from "../docs/config.js";
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
if (!url || !publishable) throw Error("Configure the public endpoint first");
const res = await fetch(
  url + "/rest/v1/sw_registry?approved_at=not.is.null&order=approved_at.asc",
  { headers: { apikey: publishable } },
);
if (!res.ok) throw Error("Registry request failed");
mkdirSync("registry", { recursive: true });
for (const entry of await res.json()) {
  if (!entry.approved_at || !/^[a-z][a-z0-9-]+$/.test(entry.shard_id))
    throw Error("Invalid release");
  const path = "registry/" + entry.shard_id + ".json";
  if (
    existsSync(path) &&
    readFileSync(path, "utf8").trim() === JSON.stringify(entry, null, 2)
  )
    continue;
  writeFileSync(
    "registry/" + entry.shard_id + ".json",
    JSON.stringify(entry, null, 2) + "\n",
    { flag: "wx" },
  );
}
