import { url } from "./config.js";
import { copyText } from "./clipboard.js";
import { sky } from "./art.js";

const $ = (id) => document.getElementById(id);
const storage = "sw-visitor-v1";
let session,
  current,
  busy = false;
function panel(name, step) {
  for (const id of ["warm", "workshop", "saved"]) $(id).hidden = id !== name;
  [...$("steps").children].forEach((li, i) => {
    li.removeAttribute("aria-current");
    if (i === step) li.setAttribute("aria-current", "step");
  });
}
function promptFor(r) {
  return `Please help with Shardwork community research. These are real, anonymized telescope measurements, averaged in time bins. Search for periodic dips with periods up to 25 days. Use numerical tools if available. Do not look up the target, assume a planet, fill gaps or invent measurements. Check coverage, similar depths, odd/even events, secondary eclipses, alternative periods and stellar variability. Transit means a possible pattern with at least three measured dips. Use no-transit only after a meaningful search. If unable to analyze reliably, use uncertain.
Reply with exactly eight plain lines. Copy the first two identifiers unchanged. Choose a single verdict. For transit give plain positive decimal numbers without units, EPOCH_DAY is the first observed mid-dip in relative days (zero allowed), EVENTS is a count. For any other verdict put none for all five measurements.
SHARD_ID: ${r.id}
SHARD_HASH: ${r.hash}
VERDICT: transit / no-transit / uncertain
PERIOD_DAYS: number or none
EPOCH_DAY: number or none
DURATION_HOURS: number or none
DEPTH_PPM: number or none
EVENTS: integer or none

DATA (relative day,brightness in parts per million from median, negative is dimmer)
${r.data}`;
}
function plot(data) {
  const rows = data
    .trim()
    .split("\n")
    .map((line) => line.split(",").map(Number));
  const values = rows.map((r) => r[1]);
  const lo = Math.min(...values),
    range = Math.max(1, Math.max(...values) - lo);
  const dots = rows.map(([x, y]) => {
    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    c.setAttribute("cx", 3 + (634 * x) / rows.at(-1)[0]);
    c.setAttribute("cy", 91 - (87 * (y - lo)) / range);
    c.setAttribute("r", "1.7");
    return c;
  });
  $("trace").replaceChildren(...dots);
}
function render(r) {
  const reset = current?.id !== r.id;
  current = r;
  $("notice").textContent = "";
  $("retryVisit").hidden = true;
  if (r.status === "new") {
    panel("warm", 0);
    return;
  }
  if (r.status === "expired") {
    panel("", 1);
    $("notice").textContent =
      "This shard has closed. Please use a fresh prompt for the next star.";
    $("retryVisit").hidden = false;
    $("retryVisit").textContent = "Get a new star";
    $("retryVisit").onclick = () => request("start");
    return;
  }
  if (r.status === "saved") {
    panel("saved", 2);
    $("summary").textContent = {
      "no-transit": "No clear repeating dip reported",
      transit: "Possible repeating dip reported",
      uncertain: "Inconclusive result recorded",
    }[r.verdict];
    $("receipt").textContent =
      "Receipt " + r.receipt + " · Shard " + r.id.slice(0, 8);
    $("reply").value = "";
    $("prompt").value = "";
    $("trace").replaceChildren();
  } else if (r.status === "open") {
    panel("workshop", 1);
    $("info").textContent =
      "Real observations · " +
      r.samples +
      " points over " +
      Math.round(r.span) +
      " days";
    $("due").textContent =
      "Return to this browser by " +
      new Date(r.expires).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }) +
      ". Shard " +
      r.id.slice(0, 8) +
      ".";
    $("prompt").value = promptFor(r);
    if (reset) {
      $("reply").value = "";
      $("copyVisit").textContent = "Copy prompt";
      $("previewVisit").open = false;
    }
    plot(r.data);
  } else throw Error("Unexpected response. Reload to check your receipt.");
}
function validate() {
  if (current?.status !== "open") return;
  const lines = $("reply").value.trim().replace(/[*`]/g, "").toLowerCase();
  const ids = Array.from(lines.matchAll(/^\s*shard_(id|hash)\s*:\s*(\S+)/gm));
  const match =
    ids.length === 2 &&
    ["id", "hash"].every((k) =>
      ids.some(([, field, value]) => field === k && value === current[k]),
    );
  $("match").textContent = !lines
    ? ""
    : match
      ? "✓ Reply matches this shard."
      : "Check the reply. Both ID and fingerprint must match this prompt.";
  $("match").classList.toggle("bad", !match);
  $("saveVisit").disabled = busy || !match;
}
async function request(op) {
  if (busy) return;
  busy = true;
  $("notice").textContent =
    op === "submit" ? "Checking your reply…" : "Loading your shard…";
  $("error").textContent = "";
  for (const b of document.querySelectorAll("main button")) b.disabled = true;
  $("reply").readOnly = true;
  try {
    const res = await fetch(url + "/functions/v1/research-api/visitor", {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session,
        op,
        previous: current?.id ?? null,
        raw: op === "submit" ? $("reply").value : undefined,
      }),
      signal: AbortSignal.timeout(18000),
    });
    const r = await res.json();
    if (res.status >= 500) throw Error("Check saved progress.");
    if (!res.ok) {
      $("error").textContent =
        r.error || "Could not complete this request. Please try again.";
      if (!current && op === "resume") retry(op);
      return;
    }
    render(r);
    if (op !== "resume" || r.status === "saved")
      $("steps").scrollIntoView({ block: "start" });
  } catch {
    $("error").textContent =
      op === "submit"
        ? "Receipt unknown. Check whether it was saved before trying again."
        : "Connection interrupted. Please try again.";
    retry(op === "submit" ? "resume" : op);
  } finally {
    busy = false;
    if (current?.status !== "expired") $("notice").textContent = "";
    for (const b of document.querySelectorAll("main button"))
      b.disabled = false;
    $("reply").readOnly = false;
    validate();
  }
}
function retry(op) {
  $("retryVisit").hidden = false;
  $("retryVisit").textContent =
    op === "resume" ? "Check saved progress" : "Try again";
  $("retryVisit").onclick = () => request(op);
}
$("single").onclick = () => {
  $("hint").textContent =
    "One dip is worth noticing. Look for the star that dims again and again, with the same gap between dips.";
};
$("repeat").onclick = () => {
  if (!session) {
    session = Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("");
    try {
      localStorage.setItem(storage, session);
    } catch {
      $("due").after(
        Object.assign(document.createElement("p"), {
          textContent:
            "Storage unavailable. Keep this tab open to submit your reply.",
        }),
      );
    }
  }
  request("start");
};
$("another").onclick = () => request("start");
$("reply").oninput = validate;
$("copyVisit").onclick = async () => {
  try {
    await copyText($("prompt").value);
    $("copyVisit").textContent = "✓ Copied · Copy again";
  } catch {
    $("previewVisit").open = true;
    $("prompt").select();
    $("copyVisit").textContent = "Select Copy on your device";
  }
};
$("saveVisit").onclick = () => request("submit");
try {
  session = localStorage.getItem(storage);
} catch {}
if (/^[a-f0-9]{64}$/.test(session)) request("resume");
else {
  session = null;
  panel("warm", 0);
}
sky();
window.addEventListener("resize", sky);
