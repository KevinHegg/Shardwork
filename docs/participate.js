import { digest } from "./core.js";
import { assetURL } from "./beta.js";
import { url, publishable } from "./config.js?v=beta1";
import { copyText } from "./clipboard.js";
import { offerCredit, shardLabel, storage } from "./credit.js?v=catalog1";
const $ = (id) => document.getElementById(id);
let session,
  current,
  resumed,
  revision = 0,
  saving = false;
let kind = "curve";
try {
  if (localStorage.getItem("sw-public-kind") === "plates") kind = "plates";
} catch {}
const fields = {
  provider: "visitProvider",
  model: "visitModel",
  effort: "visitEffort",
};
const attribution =
  "Optionally append PROVIDER, MODEL and EFFORT_OR_MODE on separate FIELD: value lines if you know them. Omit unknown details. Never guess or include personal information.";
function promptFor(r) {
  if (r.kind === "plates")
    return `Help recheck public astronomical photographs. Compare the star nearest the center across all ${r.samples} images. Fetch ONLY the listed PNGs. If you cannot inspect them, request the labeled attachments before answering. Do not search for the object. Check each PNG against the SHA-256 in its filename if tools permit. Stop on a mismatch. The manifest is one line per cutout (letter, space, lowercase digest, LF). Identify the same star from surrounding stars. Account for negative plates, saturation, seeing, blends and exposure changes using nearby comparison stars. Report variable only if its relative brightness changes. Use uncertain when ambiguous or the target cannot be verified. Rank all letters brightest first with > and no ties, or use none if unclear. A variable or transient report requires a full ranking. Return six plain lines with one verdict. ${attribution}
SHARD_ID: ${r.id}
SHARD_HASH: ${r.hash}
VERDICT: variable / transient-outburst / no-change / artifact / uncertain
TARGET_VERIFIED: yes / no
RANKING_BRIGHT_TO_FAINT: all letters separated by > or none
CONFIDENCE: integer from 0 to 100

${r.photos.map(([letter, hash]) => letter + " " + assetURL(hash)).join("\n")}`;

  return `Please help with Shardwork community research. These are real, anonymized telescope measurements, averaged in time bins. Search for periodic dips with periods up to 25 days. Use numerical tools if available. Do not look up the target, assume a planet, fill gaps or invent measurements. Check coverage, similar depths, odd/even events, secondary eclipses, alternative periods and stellar variability. Transit means a possible pattern with at least three measured dips. Use no-transit only after a meaningful search. If unable to analyze reliably, use uncertain.
Return the eight required lines below. ${attribution} Copy the first two identifiers unchanged. Choose a single verdict. For transit give plain positive decimal numbers without units, EPOCH_DAY is the first observed mid-dip in relative days (zero allowed), EVENTS is a count. For any other verdict put none for all five measurements.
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
            "Storage unavailable. You can still return this reply on another device.",
        }),
      );
    }
  }
  return session;
}
async function request(
  op,
  previous = null,
  raw,
  mode = kind,
  fingerprint,
  model_info,
) {
  identity(true);
  const res = await fetch(url + "/rest/v1/rpc/sw_community", {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json", apikey: publishable },
    body: JSON.stringify({
      session,
      op,
      previous,
      raw,
      kind: mode,
      fingerprint,
      model_info,
    }),
    signal: AbortSignal.timeout(18000),
  });
  const r = await res.json();
  if (!res.ok)
    throw Error(
      "The review service is unavailable. Keep your reply and try again.",
    );
  if (r.error)
    throw Error(
      {
        used: "This prompt already has a saved reply. Only the submitting browser can retrieve its receipt.",
        duplicate: "You’ve already returned a reply for this shard.",
        invalid: "Check the required fields and numbers in this reply.",
        mismatch:
          "The ID and fingerprint don’t match an open public prompt. Check both lines.",
        expired: "This prompt has expired. Copy a new one to continue.",
        empty:
          mode === "plates"
            ? "No more image sets are open for you. Try star brightness."
            : "No more stars are open for you. Try sky images.",
        limit: "The request limit was reached. Please try again later.",
        model:
          "Use short model labels without personal or account information.",
        span: "The events don’t fit the observation window. Ask your AI to check its measurements.",
      }[r.error] || "Check the prompt and try again.",
    );
  if (r.status === "open" && (op === "start" || op === "resume")) {
    if (mode === "plates") {
      const manifest = (await (await fetch("./beta.json")).json()).find(
        (x) => x.format === "plates" && x.hash === r.hash,
      );
      if (!manifest || (await digest(manifest.data)) !== r.hash)
        throw Error("Image manifest failed verification.");
      r.photos = manifest.data
        .trim()
        .split("\n")
        .map((line) => line.split(" "));
      if (
        r.photos.length !== r.samples ||
        r.photos.some(
          ([label, h], i) =>
            label !== String.fromCharCode(65 + i) || !/^[a-f0-9]{64}$/.test(h),
        )
      )
        throw Error("Invalid image set.");
    } else if (!r.data || (await digest(r.data)) !== r.hash)
      throw Error("This data failed verification. Please reload.");
  }
  return r;
}
let blobs = [];
function photos(r) {
  const container = $("publicPhotos");
  container.replaceChildren();
  for (const src of blobs) URL.revokeObjectURL(src);
  blobs = [];
  $("plateStrip").hidden = !r.photos;
  $("trace").hidden = !!r.photos;
  if (!r.photos) return;
  for (const [letter, h] of r.photos) {
    const slot = document.createElement("div");
    slot.textContent = letter + " · Loading…";
    container.append(slot);
    (async () => {
      const res = await fetch(assetURL(h), {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(25000),
      });
      if (!res.ok) throw Error();
      const bytes = await res.arrayBuffer();
      if ((await digest(bytes)) !== h) throw Error();
      if (!slot.isConnected) return;
      const src = URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
      blobs.push(src);
      const img = new Image();
      img.alt = "Sky cutout " + letter;
      img.src = src;
      const open = document.createElement("a"),
        save = document.createElement("a");
      open.href = save.href = src;
      open.target = "_blank";
      open.rel = "noopener";
      open.append(img, "Open " + letter + " ↗");
      save.download = letter + ".png";
      save.textContent = "Save " + letter + " ↓";
      slot.replaceChildren(open, save);
    })().catch(() => {
      slot.textContent =
        letter + " · Couldn’t verify this image. Reload before using it.";
    });
  }
}
function setKind(mode) {
  kind = mode;
  try {
    localStorage.setItem("sw-public-kind", mode);
  } catch {}
  $("curves").setAttribute("aria-pressed", String(mode === "curve"));
  $("plates").setAttribute("aria-pressed", String(mode === "plates"));
  $("kindHelp").textContent =
    mode === "curve"
      ? "Search telescope measurements for repeating dips. Copy the prompt into a new AI chat."
      : "Compare historic sky cutouts for changes in a star’s brightness. Your AI can open the image links or use the files below.";
  $("retryVisit").hidden = true;
  $("copyStatus").textContent = "";
  showTicket({ status: "new" });
  resumed = false;
}
for (const [id, mode] of [
  ["curves", "curve"],
  ["plates", "plates"],
])
  $(id).onclick = () => {
    if (kind !== mode) {
      setKind(mode);
      resume();
    }
  };
setKind(kind);
function showTicket(r) {
  current = r;
  const active = r.status === "open";
  $("issued").hidden = !active;
  $("copyVisit").textContent = active
    ? "Copy prompt · " + shardLabel(r)
    : r.id
      ? "Copy next prompt"
      : kind === "plates"
        ? "Copy image prompt"
        : "Copy a real prompt";
  $("previewVisit").open = false;
  $("prompt").value = active ? promptFor(r) : "";
  $("trace").replaceChildren();
  photos(r);
  if (active) {
    $("info").textContent =
      shardLabel(r) +
      " · " +
      r.samples +
      (r.photos
        ? " sky cutouts · Public recheck. Return by "
        : " measurements over " + Math.round(r.span) + " days. Return by ") +
      new Date(r.expires).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }) +
      ".";
    if (!r.photos) plot(r.data);
  } else if (r.status === "expired")
    $("copyStatus").textContent =
      "Your last prompt expired. Copy a new one to continue.";
}
function issuing(working) {
  $("curves").disabled =
    $("plates").disabled =
    $("copyVisit").disabled =
    $("another").disabled =
      working;
}
function resume() {
  if (resumed || !identity()) return;
  resumed = true;
  const generation = revision;
  issuing(true);
  request("resume")
    .then((r) => {
      showTicket(r);
      if (
        generation === revision &&
        r.status === "saved" &&
        !$("reply").value &&
        !saving
      )
        receipt(r);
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
  $("modelInfo").hidden = true;
}
const plateResults = {
  "transient-outburst": {
    title: "Possible temporary brightening",
    meaning: "Your AI suspects an outburst, a sudden increase in light. Astronomers call a temporary event a transient. More photos could show whether the star faded again.",
  },
  variable: {
    title: "Possible change in brightness",
    meaning: "Your AI thinks the star changed brightness relative to nearby stars. Other photos can help show whether the change repeats.",
  },
  artifact: {
    title: "Possible image defect",
    meaning: "Your AI suspects an artifact. A scratch or a blurry image can make a star appear brighter or fainter.",
  },
  "no-change": {
    title: "No clear change in brightness",
    meaning: "Your AI found no clear change compared with nearby stars. The star could still have changed between photos.",
  },
  uncertain: {
    title: "Hard to tell",
    meaning: "Your AI couldn’t tell whether the star really changed brightness. A clearer photo or a second look could help.",
  },
};

function explain(r, report) {
  if (r.kind === "plates") {
    const [, , v, verified, rank, c] = report
      .split("\n")
      .map((x) => x.split(": ")[1].toLowerCase());
    if (
      !Object.hasOwn(plateResults, v) ||
      !["yes", "no"].includes(verified) ||
      !/^(100|[1-9]?[0-9])$/.test(c) ||
      (verified === "no" && (v !== "uncertain" || rank !== "none"))
    )
      throw Error(
        "Check verdict, target verification and confidence. An unverified target requires uncertain and no ranking.",
      );
    if (
      rank === "none"
        ? ["variable", "transient-outburst"].includes(v)
        : rank.split(">").sort().join(">") !==
          "abcdefghijkl".slice(0, r.samples).split("").join(">")
    )
      throw Error(
        "Rank each image exactly once, brightest first. Use none only if there is no reliable ranking or brightness change.",
      );
    const { title, meaning } = plateResults[v];
    const details = [
      verified === "yes" ? meaning : "Your AI couldn’t identify the same star in every image, so it couldn’t compare brightness reliably.",
    ];
    if (rank !== "none") {
      const order = rank.toUpperCase().split(">");
      details.push(["Brightest to faintest in the photos", order.join(" → ")]);
    }
    details.push([
      `Confidence · ${c} out of 100`,
      "This is the AI’s own rating of its interpretation. It doesn’t tell us the odds of a discovery.",
    ]);
    return { title, details };
  }

  const [, , verdict, ...values] = report
    .toLowerCase()
    .split("\n")
    .map((line) => line.split(": ")[1]);
  if (verdict !== "transit") {
    if (values.some((v) => v !== "none"))
      throw Error(
        "Use none for all five measurements unless reporting a transit.",
      );
    return verdict === "uncertain"
      ? { title: "Hard to tell", details: ["Your AI couldn’t tell whether the star dims regularly. More measurements could help."] }
      : { title: "No clear repeating dips", details: ["Your AI found no clear pattern in this stretch of data. A small planet or one with a long orbit can be easy to miss."] };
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
  const percent = Number((depth / 10000).toPrecision(5)).toLocaleString("en-US", { maximumFractionDigits: 16 });
  return {
    title: "Possible repeating dips",
    details: [
      `Your AI counted ${events} dips about ${period} ${period === 1 ? "day" : "days"} apart. Each lasted about ${hours} ${hours === 1 ? "hour" : "hours"}. The star dimmed by about ${percent}% (${depth} ppm).`,
      "A planet crossing in front of a star can cause a dip called a transit. Another star can cause similar dips.",
    ],
  };
}
function showExplanation(r, { title, details }) {
  const box = $("foundReply");
  box.textContent = "✓ Matched " + shardLabel(r);
  const heading = document.createElement("h3");
  heading.textContent = title;
  box.append(heading);
  for (const line of details) {
    const paragraph = document.createElement("p");
    if (Array.isArray(line)) {
      const [name, value] = line;
      const label = document.createElement("strong");
      label.textContent = name;
      paragraph.append(label, document.createElement("br"), value);
    } else paragraph.textContent = line;
    box.append(paragraph);
  }
}
function setModel(info) {
  $("modelInfo").hidden = false;
  $("modelInfo").open = false;
  for (const [key, id] of Object.entries(fields)) {
    $(id).value = info[key] || "";
    $(id).oninput = modelSummary;
  }
  modelSummary();
}
function modelSummary() {
  const names = Object.values(fields)
    .map((id) => $(id).value.trim())
    .filter(Boolean);
  $("modelSummary").textContent = names.length
    ? "AI details · " + names.join(" · ")
    : "Add AI model details (optional)";
}
function modelData() {
  const out = {};
  for (const [key, id] of Object.entries(fields)) {
    const v = $(id).value.trim();
    if (!v || /^(unknown|none|undisclosed|n\/a)$/i.test(v)) continue;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9 ._()+/-]{0,79}$/.test(v)) {
      $("modelInfo").open = true;
      $(id).focus();
      throw Error("Use a short plain model label, or leave the field blank.");
    }
    out[key] = v;
  }
  return out;
}
function catalogMessage(c) {
  if (!c) return null;
  const name = {
    binary: "Known eclipsing binary",
    planet: "Known transiting planet",
    candidate: "Previously reported candidate",
    rejected: "Previously rejected signal",
  }[c.category];
  if (!name || !(c.days > 0) || (c.relation !== "context" && !(c.reported > 0)))
    return null;
  const intro = {
    binary:
      "Two stars pass in front of each other. They can cause two different dips per orbit.",
    planet: "Astronomers have already confirmed a planet crossing this star.",
    candidate:
      "Astronomers have flagged a possible planet here. Confirmation is still needed.",
    rejected:
      "Astronomers previously classified this signal as a false positive. We’re checking whether the earlier explanation holds up.",
  }[c.category];
  if (c.relation === "context")
    return {
      title: name + " · No period reported",
      body:
        intro +
        " " +
        c.source +
        " lists a period of " +
        Number(Number(c.days).toPrecision(7)) +
        " days. Your AI didn’t report a repeating signal in this window. Gaps and faint dips can make a pattern hard to see.",
    };
  const comparison = {
    timing:
      "Your period and predicted dip times agree with the catalog within our screening tolerance.",
    period:
      "Your period is close. The predicted dip times haven’t been matched to the reference event.",
    alias:
      "Your period is close to half or twice the listed period. Counting alternate dips can cause this.",
    other:
      "Your period differs from the listed one. The known signal may not explain your result.",
  }[c.relation];
  if (!comparison) return null;
  const fmt = (n) => Number(Number(n).toPrecision(7));
  return {
    title:
      c.relation === "other" ? "Different period on a cataloged star" : name,
    body:
      (c.relation === "other" ? name + ". " : "") +
      intro +
      " " +
      c.source +
      " lists " +
      fmt(c.days) +
      " days. Your AI reported " +
      fmt(c.reported) +
      " days. " +
      comparison +
      " This review doesn’t establish a new planet.",
  };
}
function receipt(r) {
  if (r.status !== "saved" || !r.receipt)
    throw Error("No saved receipt found.");
  if (current?.id === r.id || (!current?.id && kind === (r.kind || "curve"))) {
    showTicket(r);
    $("copyStatus").textContent = "";
  }
  $("modelInfo").hidden = true;
  $("saved").hidden = false;
  $("clearReply").disabled = false;
  $("saveVisit").hidden = true;
  const known = catalogMessage(r.catalog);
  $("summary").textContent =
    shardLabel(r) +
    " · " +
    (known?.title ??
      (r.kind === "plates" ? plateResults[r.verdict]?.title : null) ??
      {
        transit: "Possible repeating dips",
        "no-transit": "No clear repeating dips",
        uncertain: "Inconclusive result",
      }[r.verdict]);
  $("progress").textContent =
    (known
      ? known.body
      : r.kind === "plates"
        ? (plateResults[r.verdict]?.meaning ?? "Researchers can now compare your report with other observations.")
        : {
            transit:
              "Your AI found repeating dips. We have no matching catalog entry on file for this result. Our coverage is incomplete. This is an unverified lead until researchers check later observations and rule out other causes.",
            "no-transit":
              "This search found no clear pattern. Small planets or long orbits can be hard to see. Your reply helps us decide which stars need a closer look.",
            uncertain:
              "The measurements didn’t settle whether the star dims regularly. This helps us identify observations that may need another method or more data.",
          }[r.verdict]) +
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
function lookup(id, hash, mode) {
  const token = [id, hash, mode].join(":");
  if (!lookups.has(token))
    lookups.set(
      token,
      request("match", id, undefined, mode, hash).finally(() =>
        lookups.delete(token),
      ),
    );
  return lookups.get(token);
}
async function checkReply({ id, hash, report, kind: mode, modelInfo }) {
  const generation = revision;
  $("foundReply").textContent = "Checking the original prompt…";
  try {
    if (current?.id !== id) {
      await new Promise((resolve) => setTimeout(resolve, 180));
      if (generation !== revision) return;
    }
    const r = current?.id === id ? current : await lookup(id, hash, mode);
    if (generation !== revision) return;
    if (r.id !== id) throw Error("Check the ID in this reply.");
    if (r.status === "expired")
      throw Error("This prompt expired. Copy a new prompt to continue.");
    if ((r.kind || "curve") !== mode)
      throw Error("Use the answer format from the original prompt.");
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
    showExplanation(r, explain(r, report));
    setModel(modelInfo);
    $("saveVisit").disabled = false;
    $("saveVisit").onclick = async () => {
      if (saving || generation !== revision) return;
      let info;
      try {
        info = modelData();
      } catch (e) {
        $("saveStatus").textContent = e.message;
        return;
      }
      for (const field of Object.values(fields)) $(field).readOnly = true;
      $("clearReply").disabled = true;
      saving = $("reply").readOnly = $("saveVisit").disabled = true;
      $("saveStatus").textContent = "Saving your reply…";
      try {
        const result = await request("submit", id, report, mode, hash, info);
        if (result.id !== id || result.status !== "saved")
          throw Error("Check your receipt.");
        receipt(result);
        if (Object.keys(info).length)
          $("receipt").textContent +=
            " · Reported AI · " + Object.values(info).join(" · ");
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
        for (const field of Object.values(fields)) $(field).readOnly = false;
        saving = $("reply").readOnly = false;
        $("clearReply").disabled = false;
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
