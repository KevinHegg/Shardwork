import { notesFor, reviewBox } from "./review-notes.js?v=1";
import { digest } from "./core.js";
import { assetURL } from "./beta.js";
import { url, publishable } from "./config.js?v=beta1";
import { copyText } from "./clipboard.js";
import {
  offerCredit,
  shardLabel,
  identity,
  visitStore,
  submitCredited,
} from "./credit.js?v=credit4";
const $ = (id) => document.getElementById(id);
let stock,
  stockRequest = 0;
let current,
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
  "Optionally append PROVIDER, MODEL and EFFORT_OR_MODE on separate FIELD: value lines if you know them. Omit unknown details. Optionally add EVIDENCE and CAVEATS, one line each in the same block (up to 800 characters combined). Never guess or include personal information.";
const imageURL = (hash, strip) =>
  strip
    ? new URL("./cutouts/" + hash + ".png", location.href).href
    : assetURL(hash);
function promptFor(r) {
  if (r.kind === "plates")
    return `Help recheck public astronomical photographs. Compare the star nearest the center across all ${r.samples} images. ${r.strip ? "One Kepler PNG contains three panels A, B, C from left to right, each 172 by 172 pixels. Each original pixel is displayed 4 by 4. Brighter is lighter. The same nonlinear stretch was applied after subtracting the local sky. Compare relative changes against at least three nearby stars. Do not infer a period from three dates. The manifest uses ABC as the single label." : ""} Fetch ONLY the listed PNGs. If you cannot inspect them, request the labeled attachments before answering. Do not search for the object. Check each PNG against the SHA-256 in its filename if tools permit. Stop on a mismatch. The manifest is one line per cutout (letter, space, lowercase digest, LF). Identify the same star from surrounding stars. Account for negative plates, saturation, seeing, blends and exposure changes using nearby comparison stars. Report variable only if its relative brightness changes. Use uncertain when ambiguous or the target cannot be verified. Rank all letters brightest first with > and no ties, or use none if unclear. A variable or transient report requires a full ranking. Return six plain lines with one verdict. ${attribution}
SHARD_ID: ${r.id}
SHARD_HASH: ${r.hash}
VERDICT: variable / transient-outburst / no-change / artifact / uncertain
TARGET_VERIFIED: yes / no
RANKING_BRIGHT_TO_FAINT: all letters separated by > or none
CONFIDENCE: integer from 0 to 100

${r.photos.map(([letter, hash]) => letter + " " + imageURL(hash, r.strip)).join("\n")}`;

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
async function request(
  op,
  previous = null,
  raw,
  mode = kind,
  fingerprint,
  model_info,
  note,
) {
  const session = identity(true);
  if (op === "submit") {
    if (note) {
      const { results } = await pack("submit", [
        {
          id: previous,
          hash: fingerprint,
          report: raw,
          kind: mode,
          modelInfo: model_info,
          note,
        },
      ]);
      const item = results[0];
      if (!item || item.error) throw Error(itemError(item));
      return item;
    }
    const results = await submitCredited(session, [
      {
        id: previous,
        hash: fingerprint,
        report: raw,
        kind: mode,
        modelInfo: model_info,
      },
    ]);
    if (results) {
      const item = results[0];
      if (!item || item.error) throw Error(itemError(item));
      return item;
    }
  }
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
    await verifyTicket(r, mode);
  }
  return r;
}
async function verifyTicket(r, mode) {
  if (mode === "plates") {
    if (/^P1[0-9]{2}$/.test(r.number)) {
      const sha = (await (await fetch("./cutouts/index.json")).json())[
        r.number
      ];
      if (
        !/^[a-f0-9]{64}$/.test(sha) ||
        r.samples !== 3 ||
        (await digest("ABC " + sha + "\n")) !== r.hash
      )
        throw Error("Check the image fingerprint.");
      r.strip = true;
      r.photos = [["ABC", sha]];
      return;
    }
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
let blobs = [];
function photos(r) {
  const container = $("publicPhotos");
  container.replaceChildren();
  for (const src of blobs) URL.revokeObjectURL(src);
  blobs = [];
  $("plateStrip").hidden = !r.photos;
  $("trace").toggleAttribute("hidden", !!r.photos || !!plan);
  if (!r.photos) return;
  for (const [letter, h, strip = r.strip] of r.photos) {
    const slot = document.createElement("div");
    if (strip) slot.className = "triptych";
    slot.textContent = letter + " · Loading…";
    container.append(slot);
    (async () => {
      const res = await fetch(imageURL(h, strip), {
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
const packKey = "sw-pack-v1";
let plan,
  packing = false;
try {
  const p = JSON.parse(visitStore().getItem(packKey));
  if (
    p?.until > Date.now() &&
    Number.isInteger(p.goal) &&
    p.goal > 0 &&
    p.goal <= 50 &&
    ["mix", "curve", "plates"].includes(p.kind) &&
    Array.isArray(p.open)
  )
    plan = p;
} catch {}

function storeSet() {
  try {
    if (plan) visitStore().setItem(packKey, JSON.stringify(plan));
    else visitStore().removeItem(packKey);
  } catch {}
}
function setGoal(goal, mode) {
  plan =
    goal === 1 && mode !== "mix"
      ? null
      : {
          goal,
          kind: mode,
          issued: 0,
          open: [],
          saved: [],
          group: [],
          until: Date.now() + 86400000,
        };
  storeSet();
  setKind(mode);
  drawPlan();
  stockButtons();
  if (!plan) resume();
}
function groupPrompt(tickets) {
  if (tickets.length === 1) return promptFor(tickets[0]);
  return (
    "Analyze these " +
    tickets.length +
    " independent Shardwork sets separately. Return one short plain-text block per completed set starting with its own SHARD_ID and SHARD_HASH. Separate blocks with a blank line. Keep each verdict and optional model information in its own block. Omit unfinished sets. Never transfer a measurement between sets.\n\n" +
    tickets
      .map((t, i) => "--- Set " + (i + 1) + " ---\n" + promptFor(t))
      .join("\n\n")
  );
}
function drawPlan() {
  const goal = plan?.goal || 1;
  for (const b of $("goalPicker").querySelectorAll("button"))
    b.setAttribute("aria-pressed", String(+b.textContent === goal));
  $("batchInfo").hidden = !plan;
  $("resetBatch").hidden = !plan?.issued;
  $("pendingCopies").hidden = true;
  $("pendingButtons").replaceChildren();
  $("nextPack").hidden = true;
  $("another").hidden = !!plan;
  $("copyVisit").hidden = false;
  $("copyVisit").classList.remove("recopy");
  if (!plan) return;
  const active = plan.open.filter((x) => Date.parse(x.expires) > Date.now());
  const pending = active.filter((x) => plan.group.includes(x.id));
  const chunk = pending.length ? pending : active.slice(0, 5);
  $("pendingCopies").hidden = active.length < 2;
  for (const t of active) {
    const single = document.createElement("button");
    single.textContent = shardLabel(t);
    single.onclick = async () => {
      if (packing || saving) return;
      const prompt = promptFor(t);
      try {
        await copyText(prompt);
        $("copyStatus").textContent = "Copied " + shardLabel(t) + " alone.";
        single.textContent = "✓ " + shardLabel(t);
      } catch {
        $("prompt").value = prompt;
        $("previewVisit").open = true;
        $("prompt").select();
        $("copyStatus").textContent =
          "Copy the selected prompt for " + shardLabel(t) + ".";
      }
    };
    $("pendingButtons").append(single);
  }
  const left = Math.max(0, Math.min(goal - plan.issued, stock?.[kind] ?? 50));
  const size = Math.min(5, left);
  $("batchMeter").max = goal;
  $("batchMeter").value = plan.saved.length;
  $("batchCount").textContent =
    plan.saved.length +
    " of " +
    goal +
    " saved · " +
    active.length +
    " awaiting replies";
  $("batchHint").textContent =
    goal > 1
      ? "Copy up to five per chat. Each group is valid for 24 hours. Paste replies together or separately."
      : "We’ll choose an available observation for you.";
  $("issued").hidden = !chunk.length;
  $("info").textContent = chunk.map(shardLabel).join(" · ");
  $("prompt").value = chunk.length ? groupPrompt(chunk) : "";
  $("previewVisit").open = false;
  $("trace").replaceChildren();
  $("trace").setAttribute("hidden", "");
  const imageSets = chunk.filter((t) => t.photos);
  photos(
    imageSets.length
      ? {
          photos: imageSets.flatMap((t) =>
            t.photos.map(([label, h]) => [
              shardLabel(t) + " · " + label,
              h,
              t.strip,
            ]),
          ),
        }
      : {},
  );

  $("copyVisit").hidden = !chunk.length && !left;
  $("copyVisit").textContent = chunk.length
    ? "Copy again · " + chunk.length + " pending"
    : "Copy " + size + (size === 1 ? " prompt" : " shards");
  $("nextPack").hidden = !chunk.length || !left;
  $("copyVisit").classList.toggle("recopy", !!chunk.length && !!left);
  $("nextPack").textContent = "Copy next " + size + " →";
  if (!left && active.length)
    $("batchHint").textContent =
      "Return the pending replies below. Copy again gives you the same observations.";
  if (!left && !active.length)
    $("batchHint").textContent =
      plan.saved.length === goal
        ? "Set complete. Your contributions are saved."
        : "This set has ended. Saved replies still count.";
}
async function pack(op, items, token) {
  if (op === "submit") {
    const results = await submitCredited(identity(true), items);
    if (results) return { results };
  }
  const resp = await fetch(url + "/rest/v1/rpc/sw_pack", {
    method: "POST",
    credentials: "omit",
    signal: AbortSignal.timeout(25000),
    headers: { "Content-Type": "application/json", apikey: publishable },
    body: JSON.stringify({ session: identity(true), op, items, token }),
  });
  if (!resp.ok)
    throw Error(
      "Couldn’t verify this group. Review the same replies again to check receipts.",
    );
  const out = await resp.json();
  if (!Array.isArray(out.results))
    throw Error("Cannot verify this group. Check the reply format.");
  return out;
}
async function preparePack(next) {
  const pending = plan.open.filter((x) => Date.parse(x.expires) > Date.now());
  if (!next && pending.length) {
    const recent = pending.filter((x) => plan.group.includes(x.id));
    return recent.length ? recent : pending.slice(0, 5);
  }
  const n = Math.min(5, plan.goal - plan.issued, stock?.[kind] ?? 50);
  if (!n) throw Error("All requested prompts have been issued.");
  plan.token ??= crypto.randomUUID();
  storeSet();
  const { results, stop } = await pack(
    "start",
    Array(n).fill({ kind }),
    plan.token,
  );
  const ready = [];
  for (const t of results) {
    if (t.status !== "open") continue;
    await verifyTicket(t, t.kind || "curve");
    ready.push(t);
  }
  plan.token = null;
  spend(ready);
  plan.group = ready.map((x) => x.id);
  plan.issued += ready.length;
  plan.open.push(...ready);
  plan.until = Date.now() + 86400000;
  storeSet();
  drawPlan();
  if (!ready.length)
    throw Error(
      stop === "limit"
        ? "Limit reached. Keep your current prompts and try later."
        : "No more matching observations right now. Try another type or come back later.",
    );
  return ready;
}
async function copyGroup(next) {
  if (packing || saving) return;
  packing = true;
  issuing(true);
  $("copyStatus").textContent = "Preparing your group…";
  try {
    const ready = preparePack(next);
    const write =
      window.ClipboardItem && navigator.clipboard?.write
        ? navigator.clipboard
            .write([
              new ClipboardItem({
                "text/plain": ready.then(
                  (g) => new Blob([groupPrompt(g)], { type: "text/plain" }),
                ),
              }),
            ])
            .then(
              () => true,
              () => false,
            )
        : false;
    const group = await ready;
    const text = groupPrompt(group);
    $("prompt").value = text;
    if (!(await write)) {
      try {
        await copyText(text);
      } catch {
        $("previewVisit").open = true;
        $("prompt").select();
        $("copyStatus").textContent = "Copy the selected prompt manually.";
        return;
      }
    }
    $("copyStatus").textContent =
      "Copied " +
      group.length +
      " shard" +
      (group.length === 1 ? "" : "s") +
      ". Paste into a fresh AI chat. Return completed replies together." +
      (group.length < 5 && plan.issued < plan.goal
        ? " Only a partial group was available."
        : "");
  } catch (e) {
    $("copyStatus").textContent = e.message;
  } finally {
    packing = false;
    issuing(false);
  }
}
function track(results) {
  if (!plan) return;
  for (const r of results) {
    if (!r.receipt || !plan.open.some((x) => x.id === r.id)) continue;
    plan.open = plan.open.filter((x) => x.id !== r.id);
    if (!plan.saved.includes(r.id)) plan.saved.push(r.id);
  }
  storeSet();
  drawPlan();
}
for (const b of $("goalPicker").querySelectorAll("button"))
  b.onclick = () => {
    if (+b.textContent !== (plan?.goal || 1)) setGoal(+b.textContent, kind);
  };
$("resetBatch").onclick = () => setGoal(plan.goal, kind);
$("nextPack").onclick = () => copyGroup(true);
function itemError(r) {
  return (
    {
      mismatch: "Check the ID and hash",
      used: "Already saved in another browser",
      expired: "Expired prompt",
      span: "Timing doesn’t fit the observations",
      duplicate: "Already contributed",
      invalid: "Check the answer fields",
      limit: "Request limit reached",
      model: "Check model information",
      note: "Check research notes",
    }[r?.error || r?.status] || "Couldn’t verify this reply"
  );
}
function detailRow(parent, label, message) {
  const entry = document.createElement("details"),
    head = document.createElement("summary"),
    body = document.createElement("p");
  head.textContent = label;
  body.textContent = message;
  entry.append(head, body);
  parent.append(entry);
}
async function checkSet(blocks, parse, raw) {
  const notes = notesFor(raw, blocks.length);
  const inputs = new Map();
  const v = revision;
  const status = $("foundReply"),
    btn = $("saveVisit");
  status.textContent = "Checking each reply…";
  await new Promise((done) => setTimeout(done, 250));
  if (v !== revision) return;
  const parsed = [],
    seen = new Map(),
    conflict = new Set(),
    problems = [],
    ready = [],
    saved = [];
  blocks.forEach((b, i) => {
    try {
      const x = parse(b);
      if (!x.report)
        throw Error("Return practice and daily replies separately.");
      if (seen.has(x.id)) {
        if (seen.get(x.id) !== JSON.stringify(x)) conflict.add(x.id);
        throw Error(
          conflict.has(x.id)
            ? "Conflicting replies for one ID. Both excluded."
            : "Repeated ID. Included once.",
        );
      }
      seen.set(x.id, JSON.stringify(x));
      parsed.push(x);
    } catch (e) {
      problems.push("Reply " + (i + 1) + " · " + e.message);
    }
  });
  for (let i = parsed.length - 1; i >= 0; i--)
    if (conflict.has(parsed[i].id)) parsed.splice(i, 1);
  const outcomes = [];
  try {
    for (let i = 0; i < parsed.length; i += 10) {
      const group = parsed.slice(i, i + 10);
      const { results } = await pack(
        "match",
        group.map(({ id, hash, kind }) => ({ id, hash, kind })),
      );
      if (v !== revision) return;
      group.forEach((x, k) => {
        const r = results[k];
        try {
          if (r?.id !== x.id || !["open", "saved"].includes(r.status))
            throw Error(itemError(r));
          if (r.status === "saved" && r.receipt) {
            saved.push(r);
            return;
          }
          if (
            r.hash !== x.hash ||
            (r.kind || "curve") !== x.kind ||
            Date.parse(r.expires) <= Date.now()
          )
            throw Error("Check the original prompt.");
          const description = explain(r, x.report);
          ready.push(x);
          outcomes.push({ r, x, ...description });
        } catch (e) {
          problems.push(x.id.slice(0, 8) + " · " + e.message);
        }
      });
    }
  } catch (e) {
    if (v === revision) status.textContent = e.message;
    return;
  }
  if (v !== revision) return;
  status.textContent = [
    ready.length + " ready to submit",
    saved.length + " already saved",
    ...problems,
  ].join("\n");
  for (const o of outcomes) {
    const index = blocks.findIndex((b) =>
      b.trim().split("\n")[0].includes(o.x.id),
    );
    const title = shardLabel(o.r);
    inputs.set(o.x, reviewBox($("reviewNotes"), title, notes[index], o));
  }
  if (saved.length) track(saved);
  const showSaved = (newCount) => {
    if (!saved.length) return;
    $("saved").hidden = false;
    $("summary").textContent =
      newCount + " new · " + saved.length + " saved in this reply";
    const counts = {};
    $("batchOutcomes").replaceChildren();
    for (const r of saved) {
      const catalog = catalogMessage(r.catalog);
      const title =
        catalog?.title ||
        (r.kind === "plates" ? plateResults[r.verdict]?.title : null) ||
        {
          transit: "Possible dips to check",
          "no-transit": "No clear repeating dips",
          uncertain: "Uncertain",
        }[r.verdict] ||
        "Other";
      counts[title] = (counts[title] || 0) + 1;
      detailRow(
        $("batchOutcomes"),
        shardLabel(r) + " · " + title,
        (catalog?.body ||
          plateResults[r.verdict]?.meaning ||
          "This report helps researchers decide what to check next.") +
          " Receipt " +
          r.receipt,
      );
    }
    $("progress").textContent = Object.entries(counts)
      .map(([name, n]) => name + " · " + n)
      .join("\n");
    $("receipt").textContent =
      "Open a result for its receipt. These are observations for review.";
    offerCredit(saved, identity());
  };
  if (!ready.length) {
    showSaved(0);
    return;
  }
  btn.textContent = "Submit " + ready.length + " for review";
  btn.disabled = false;
  btn.onclick = async () => {
    if (saving || v !== revision || packing) return;
    try {
      for (const x of ready) {
        delete x.note;
        const note = inputs.get(x)();
        if (note) x.note = note;
      }
    } catch (e) {
      $("saveStatus").textContent = e.message;
      return;
    }
    saving =
      btn.disabled =
      $("reply").readOnly =
      $("clearReply").disabled =
        true;
    issuing(true);
    let count = 0;
    try {
      for (let i = 0; i < ready.length; i += 10) {
        const group = ready.slice(i, i + 10);
        const { results } = await pack("submit", group);
        group.forEach((x, k) => {
          const r = results[k];
          if (r?.id === x.id && r.status === "saved" && r.receipt) {
            saved.push(r);
            count++;
          } else problems.push(x.id.slice(0, 8) + " · " + itemError(r));
        });
      }
    } catch (e) {
      problems.push(
        "Some receipts could not be verified. Paste the same reply again to check each one.",
      );
    } finally {
      track(saved);
      showSaved(count);
      status.textContent = problems.join("\n");
      if (!problems.length) {
        $("reply").value = "";
        $("reviewNotes").replaceChildren();
      }
      btn.hidden = true;
      saving = $("reply").readOnly = $("clearReply").disabled = false;
      issuing(false);
      if (saved.length) $("saved").scrollIntoView({ block: "nearest" });
    }
  };
}

function setKind(mode) {
  kind = mode;
  try {
    localStorage.setItem("sw-public-kind", mode);
  } catch {}
  $("curves").setAttribute("aria-pressed", String(mode === "curve"));
  $("plates").setAttribute("aria-pressed", String(mode === "plates"));
  $("surprise").setAttribute("aria-pressed", String(mode === "mix"));
  $("kindHelp").textContent =
    mode === "mix"
      ? "We’ll pick from both types as available. Your AI may need to open photo links."
      : mode === "curve"
        ? "Search telescope measurements for repeating dips. Copy the prompt into a new AI chat."
        : "Compare photos for changes in a star’s brightness. A strip shows A, B and C from left to right. Your AI can open the image links or use the files below.";
  $("retryVisit").hidden = true;
  $("copyStatus").textContent = "";
  showTicket({ status: "new" });
  resumed = false;
}
for (const [id, mode] of [
  ["curves", "curve"],
  ["plates", "plates"],
  ["surprise", "mix"],
])
  $(id).onclick = () => {
    if (kind !== mode) {
      setGoal(
        Math.max(1, Math.min(plan?.goal || 1, stock?.[mode] ?? 50)),
        mode,
      );
    }
  };
setKind(plan?.kind || kind);
drawPlan();
function stockButtons() {
  const n = stock?.[kind];
  $("stock").textContent =
    n == null
      ? "Availability checked when you copy. Up to five per chat."
      : n +
        " new " +
        (n === 1 ? "shard" : "shards") +
        " available to you now. " +
        (n
          ? "Up to five per chat."
          : "Try another type or return pending replies.");
  const buttons = [...$("goalPicker").querySelectorAll("button")];
  buttons.forEach((b, i) => {
    const normal = [1, 5, 10, 25, 50][i];
    const limit = n == null ? 50 : Math.min(50, n + (plan?.issued || 0));
    const prev = [0, 1, 5, 10, 25][i];
    b.textContent = limit > prev && limit < normal ? limit : normal;
    b.disabled = +b.textContent > limit;
    b.setAttribute(
      "aria-pressed",
      String(+b.textContent === (plan?.goal || 1) && !b.disabled),
    );
  });
  $("another").disabled = n === 0;
  $("copyVisit").disabled =
    n === 0 && !(plan?.open.length || current?.status === "open");
}
function spend(tickets) {
  if (stock)
    for (const t of tickets) {
      const k = t.kind || "curve";
      stock[k] = Math.max(0, stock[k] - 1);
      stock.mix = Math.max(0, stock.mix - 1);
    }
  refreshStock();
}
async function refreshStock() {
  const rev = ++stockRequest;
  try {
    const res = await fetch(url + "/rest/v1/rpc/sw_visit_stock", {
      method: "POST",
      credentials: "omit",
      headers: { "Content-Type": "application/json", apikey: publishable },
      body: JSON.stringify({ proof: identity() || null }),
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return;
    const value = await res.json();
    if (
      rev !== stockRequest ||
      !["curve", "plates", "mix"].every(
        (k) => Number.isInteger(value?.[k]) && value[k] >= 0,
      )
    )
      return;
    stock = value;
    if (
      plan &&
      plan.goal > plan.issued + stock[kind] &&
      plan.issued + stock[kind] > 0
    ) {
      plan.goal = plan.issued + stock[kind];
      storeSet();
    }
    if (plan && !packing) drawPlan();
  } catch {
  } finally {
    if (!packing && !saving && !$("surprise").disabled) stockButtons();
  }
}
refreshStock();
window.addEventListener("pageshow", (e) => {
  if (e.persisted) refreshStock();
});
function showTicket(r) {
  $("trace").removeAttribute("hidden");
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
        ? " sky images · Return by "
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
  for (const el of document.querySelectorAll(
    "#goalPicker button,#surprise,#nextPack,#resetBatch",
  ))
    el.disabled = working;
  $("curves").disabled =
    $("plates").disabled =
    $("copyVisit").disabled =
    $("another").disabled =
      working;
  if (!working) stockButtons();
}
function resume() {
  if (plan || resumed || !identity()) return;
  resumed = true;
  const generation = revision;
  issuing(true);
  request("resume")
    .then((r) => {
      if (plan) return;
      showTicket(r);
      if (
        generation === revision &&
        !$("creditOffer").open &&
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
    if (ticket.id !== current?.id && ticket.status === "open") spend([ticket]);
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
$("copyVisit").onclick = () => (plan ? copyGroup(false) : copy(false));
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
  $("reviewNotes").replaceChildren();
  $("batchOutcomes").replaceChildren();
  $("saveVisit").textContent = "Submit for review";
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
    meaning:
      "Your AI suspects an outburst, a sudden increase in light. Astronomers call a temporary event a transient. More photos could show whether the star faded again.",
  },
  variable: {
    title: "Possible change in brightness",
    meaning:
      "Your AI thinks the star changed brightness relative to nearby stars. Other photos can help show whether the change repeats.",
  },
  artifact: {
    title: "Possible image defect",
    meaning:
      "Your AI suspects an artifact. A scratch or a blurry image can make a star appear brighter or fainter.",
  },
  "no-change": {
    title: "No clear change in brightness",
    meaning:
      "Your AI found no clear change compared with nearby stars. The star could still have changed between photos.",
  },
  uncertain: {
    title: "Hard to tell",
    meaning:
      "Your AI couldn’t tell whether the star really changed brightness. A clearer photo or a second look could help.",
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
      verified === "yes"
        ? meaning
        : "Your AI couldn’t identify the same star in every image, so it couldn’t compare brightness reliably.",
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
      ? {
          title: "Hard to tell",
          details: [
            "Your AI couldn’t tell whether the star dims regularly. More measurements could help.",
          ],
        }
      : {
          title: "No clear repeating dips",
          details: [
            "Your AI found no clear pattern in this stretch of data. A small planet or one with a long orbit can be easy to miss.",
          ],
        };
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
  const percent = Number((depth / 10000).toPrecision(5)).toLocaleString(
    "en-US",
    { maximumFractionDigits: 16 },
  );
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
  track([r]);
  $("reviewNotes").replaceChildren();
  if (
    !plan &&
    (current?.id === r.id || (!current?.id && kind === (r.kind || "curve")))
  ) {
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
        ? (plateResults[r.verdict]?.meaning ??
          "Researchers can now compare your report with other observations.")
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
  offerCredit(r, identity());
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
async function checkReply({ id, hash, report, kind: mode, modelInfo, raw }) {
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
    const readNote = reviewBox(
      $("reviewNotes"),
      shardLabel(r),
      notesFor(raw, 1)[0],
    );
    $("saveVisit").disabled = false;
    $("saveVisit").onclick = async () => {
      if (saving || generation !== revision) return;
      let info, note;
      try {
        info = modelData();
        note = readNote();
      } catch (e) {
        $("saveStatus").textContent = e.message;
        return;
      }
      for (const field of Object.values(fields)) $(field).readOnly = true;
      $("clearReply").disabled = true;
      saving = $("reply").readOnly = $("saveVisit").disabled = true;
      $("saveStatus").textContent = "Saving your reply…";
      try {
        const result = await request(
          "submit",
          id,
          report,
          mode,
          hash,
          info,
          note,
        );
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
  checkSet,
  clearReview,
  get saving() {
    return saving;
  },
};
