import { url } from "./config.js?v=beta1";
import { copyText } from "./clipboard.js";
import { offerCredit, shardLabel, storage } from "./credit.js?v=1";
const $ = (id) => document.getElementById(id);
let session,
  current,
  resumed,
  revision = 0,
  saving = false;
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
function identity(create = false) {
  if (!session)
    try {
      session = localStorage.getItem(storage);
    } catch {}
  if (!/^[0-9a-f]{64}$/.test(session)) {
    if (!create) return null;
    session = Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("");
    try {
      localStorage.setItem(storage, session);
    } catch {
      $("copyStatus").after(
        Object.assign(document.createElement("p"), {
          textContent:
            "Keep this tab open. This browser can’t store your return key.",
        }),
      );
    }
  }
  return session;
}
async function request(op, previous = null, raw) {
  if (!identity(op === "start"))
    throw Error("Return in the browser where you copied this prompt.");
  const res = await fetch(url + "/functions/v1/research-api/visitor", {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session, op, previous, raw }),
    signal: AbortSignal.timeout(18000),
  });
  const r = await res.json();
  if (!res.ok)
    throw Error(
      (res.status < 500 && r.error) || "Service unavailable. Please try again.",
    );
  return r;
}
function showTicket(r) {
  current = r;
  const active = r.status === "open";
  $("issued").hidden = !active;
  $("copyVisit").textContent = active
    ? "Copy prompt · " + shardLabel(r)
    : r.id
      ? "Copy next prompt"
      : "Copy a real prompt";
  $("previewVisit").open = false;
  $("prompt").value = active ? promptFor(r) : "";
  $("trace").replaceChildren();
  if (active) {
    $("info").textContent =
      shardLabel(r) +
      " · " +
      r.samples +
      " measurements over " +
      Math.round(r.span) +
      " days. Return by " +
      new Date(r.expires).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }) +
      ".";
    plot(r.data);
  } else if (r.status === "expired")
    $("copyStatus").textContent =
      "Your last prompt expired. Copy a new one to continue.";
}
function issuing(working) {
  $("copyVisit").disabled = $("another").disabled = working;
}
function resume() {
  if (resumed || !identity()) return;
  resumed = true;
  issuing(true);
  request("resume")
    .then((r) => {
      showTicket(r);
      if (r.status === "saved" && !$("reply").value && !saving) receipt(r);
    })
    .catch(() => {
      $("copyStatus").textContent = "Couldn’t check the last prompt.";
      $("retryVisit").hidden = false;
      $("retryVisit").onclick = () => {
        resumed = false;
        $("retryVisit").hidden = true;
        $("copyStatus").textContent = "";
        resume();
      };
    })
    .finally(() => issuing(false));
}
async function copy(next) {
  resumed = true;
  issuing(true);
  $("retryVisit").hidden = true;
  $("copyStatus").textContent = "Preparing observations…";
  const ready =
    !next &&
    current?.status === "open" &&
    Date.parse(current.expires) > Date.now()
      ? Promise.resolve(current)
      : request("start", current?.id);
  try {
    // Safari needs the write call during the click, before the network returns.
    const write =
      window.ClipboardItem && navigator.clipboard?.write
        ? navigator.clipboard
            .write([
              new ClipboardItem({
                "text/plain": ready.then((r) => {
                  if (r.status !== "open") throw Error("No open prompt");
                  return new Blob([promptFor(r)], { type: "text/plain" });
                }),
              }),
            ])
            .then(
              () => true,
              () => false,
            )
        : false;
    const ticket = await ready;
    showTicket(ticket);
    if (ticket.status !== "open") {
      $("copyStatus").textContent =
        "This prompt is closed. Choose the next prompt.";
      return;
    }
    if (!(await write)) {
      try {
        await copyText($("prompt").value);
      } catch {
        $("previewVisit").open = true;
        $("prompt").select();
        $("copyStatus").textContent =
          "Select Copy on your device, then paste into your AI chat.";
        return;
      }
    }
    $("copyVisit").textContent = "✓ Copied · " + shardLabel(ticket);
    $("copyStatus").textContent =
      "Paste into your AI chat, then bring its reply back here.";
  } catch (e) {
    $("copyStatus").textContent = e.message;
  } finally {
    issuing(false);
  }
}
$("copyVisit").onclick = () => copy(false);
$("another").textContent = "Copy a different prompt →";
$("another").onclick = () => copy(true);
$("single").onclick = () => {
  $("hint").textContent =
    "One dip can have many causes. Look for dips separated by the same amount of time.";
};
$("repeat").onclick = () => {
  $("hint").textContent =
    "Exactly. Star B dims at regular intervals, like a planet crossing its star once each orbit. Copy a real prompt above to try it.";
};
function clearReview() {
  revision++;
  $("saveVisit").disabled = true;
  $("saveVisit").hidden = false;
  $("saveVisit").onclick = null;
  $("saved").hidden = true;
  $("saveStatus").replaceChildren();
  $("creditOffer").hidden = true;
}
function explain(r, report) {
  const [, , verdict, ...values] = report
    .toLowerCase()
    .split("\n")
    .map((line) => line.split(": ")[1]);
  if (verdict !== "transit") {
    if (values.some((v) => v !== "none"))
      throw Error(
        "Use none for all five measurements unless reporting a transit.",
      );
    return verdict === "uncertain" ? "Inconclusive" : "No repeating dips found";
  }
  const [period, epoch, hours, depth, events] = values.map(Number);
  if (
    values.some((v) => !/^\d{1,7}(?:\.\d{1,9})?$/.test(v)) ||
    period <= 0 ||
    period > 25 ||
    hours <= 0 ||
    hours >= 12 * period ||
    depth <= 0 ||
    depth > 1000000 ||
    !Number.isInteger(events) ||
    events < 3 ||
    events > r.samples ||
    epoch + (events - 1) * period > Number(r.span) + hours / 48
  )
    throw Error(
      "Check the five measurements. A possible transit needs at least three observed dips, a period up to 25 days and timing that fits this shard.",
    );
  return (
    events +
    " possible dips every " +
    period +
    " days · " +
    hours +
    " hours each · " +
    depth +
    " ppm"
  );
}
function receipt(r) {
  if (r.status !== "saved" || !r.receipt)
    throw Error("No saved receipt found.");
  if (current?.id === r.id) {
    showTicket(r);
    $("copyStatus").textContent = "";
  }
  $("saved").hidden = false;
  $("saveVisit").hidden = true;
  $("summary").textContent =
    shardLabel(r) +
    " · " +
    {
      transit: "Possible repeating dips",
      "no-transit": "No clear repeating dips",
      uncertain: "Inconclusive result",
    }[r.verdict];
  $("progress").textContent =
    {
      transit:
        "Your AI reported a pattern that could be a planet crossing the star. Starspots or two stars eclipsing each other can mimic it. Researchers need to check other observations and known objects before drawing conclusions. This is an unverified lead.",
      "no-transit":
        "This search found no clear pattern. Small planets or long orbits can be hard to see. Your reply helps us decide which stars need a closer look.",
      uncertain:
        "The measurements didn’t settle whether the star dims regularly. This helps us identify observations that may need another method or more data.",
    }[r.verdict] +
    (r.goal
      ? " " +
        r.received +
        (r.received === 1 ? " reply" : " replies") +
        " saved toward a goal of " +
        r.goal +
        "."
      : "");
  $("receipt").textContent = "Receipt " + r.receipt;
  offerCredit(r, session);
}
// Browsers can fire multiple input events during a multiline paste.
// Wait for the final edit and coalesce requests for the same old ticket.
const lookups = new Map();
function lookup(id) {
  if (!lookups.has(id))
    lookups.set(
      id,
      request("resume", id).finally(() => lookups.delete(id)),
    );
  return lookups.get(id);
}
async function checkReply({ id, hash, report }) {
  const generation = revision;
  $("foundReply").textContent = "Checking the original prompt…";
  try {
    if (current?.id !== id) {
      await new Promise((resolve) => setTimeout(resolve, 180));
      if (generation !== revision) return;
    }
    const r = current?.id === id ? current : await lookup(id);
    if (generation !== revision) return;
    if (r.id !== id)
      throw Error("Return to the browser where you copied the prompt.");
    if (!current && r.status === "open") showTicket(r);
    if (r.status === "saved") {
      $("foundReply").textContent =
        "This shard already has your reply. No changes made.";
      return receipt(r);
    }
    if (r.status !== "open" || Date.parse(r.expires) <= Date.now())
      throw Error("This prompt expired. Copy a new prompt to continue.");
    if (hash !== r.hash)
      throw Error(
        "The fingerprint doesn’t match. Check SHARD_HASH in the original prompt.",
      );
    $("foundReply").textContent =
      "✓ Matched " +
      shardLabel(r) +
      " · Community research\n" +
      explain(r, report);
    $("saveVisit").disabled = false;
    $("saveVisit").onclick = async () => {
      if (saving || generation !== revision) return;
      saving = $("reply").readOnly = $("saveVisit").disabled = true;
      $("saveStatus").textContent = "Saving your reply…";
      try {
        const result = await request("submit", id, report);
        if (result.id !== id || result.status !== "saved")
          throw Error("Check your receipt.");
        receipt(result);
        $("reply").value =
          $("foundReply").textContent =
          $("saveStatus").textContent =
            "";
        $("saved").scrollIntoView({ block: "nearest" });
      } catch (e) {
        $("saveStatus").textContent = "Save unconfirmed. " + e.message + " ";
        const retry = document.createElement("button");
        retry.textContent = "Check for receipt";
        retry.onclick = () => {
          $("reply").dispatchEvent(new Event("input"));
        };
        $("saveStatus").append(retry);
        if (current?.id === id) current = null;
      } finally {
        saving = $("reply").readOnly = false;
      }
    };
  } catch (e) {
    if (generation === revision) $("foundReply").textContent = e.message;
  }
}
export const visitor = {
  resume,
  checkReply,
  clearReview,
  get saving() {
    return saving;
  },
};
