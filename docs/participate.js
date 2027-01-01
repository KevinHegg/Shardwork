import { notesFor, noteEditor } from "./review-notes.js?v=launch1";
import { digest } from "./core.js";
import { assetURL } from "./beta.js";
import { url, publishable } from "./config.js?v=beta1";
import { copyText } from "./clipboard.js";
import {
  offerCredit,
  shardLabel,
  identity,
  submitCredited,
} from "./credit.js?v=audit2";
const $ = (id) => document.getElementById(id);
let stock,
  stockRequest = 0;
let current,
  revision = 0,
  saving = false;
let kind = "curve";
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
  $("trace").toggleAttribute("hidden", !!r.photos || open.length !== 1);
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
// One prompt per copy. Ticket validity is independent of this page's lifetime.
let open = [],
  size = 1,
  token,
  packing = false;
// Pages can serve an older HTML document with updated modules during a rollout.
// Normalize its five visit-goal buttons before binding the prompt controls.
const picker = $("sizePicker") || $("goalPicker");
const sizes = [...picker.querySelectorAll("button")];
if (picker.id === "goalPicker") {
  picker.id = "sizePicker";
  picker.querySelector("legend").textContent = "Shards in one prompt";
  sizes.forEach((button, i) => (button.textContent = String(i + 1)));
}
function selectSize(n) {
  size = n;
  token = null;
  $("copyStatus").textContent = "";
  renderPrompt([]);
}
function groupPrompt(tickets) {
  if (tickets.length === 1) return promptFor(tickets[0]);
  // Reuse the single-set schema, keeping each observation and identifier exact.
  const guides = new Map();
  const blocks = tickets.map((t,i) => {
    const raw = promptFor(t);
    const type = t.kind === "plates" ? (t.strip ? "Photo strip" : "Photos (" + t.samples + ")") : "Brightness";
    const start = raw.indexOf("\nSHARD_ID:");
    const end = raw.indexOf("\n\n", start);
    const fields = raw.slice(start+1,end).split("\n");
    if (!guides.has(type)) guides.set(type, type + " instructions\n" + raw.slice(0,start) +
      "\nAfter the identifiers use these fields:\n" + fields.slice(2).join("\n"));
    return "--- Set " + (i+1) + " · " + type + " ---\n" + fields.slice(0,2).join("\n") + raw.slice(end);
  });
  return ["Analyze these " + tickets.length + " independent Shardwork sets separately. Return one plain-text block per completed set starting with its exact SHARD_ID and SHARD_HASH. Separate blocks with a blank line. Omit unfinished sets. Never transfer a measurement between sets.", ...guides.values(), ...blocks].join("\n\n");
}
function renderPrompt(active) {
  open = active;
  current = active.length === 1 ? active[0] : null;
  if (active.length) size = active.length;
  $("pendingCopies").hidden = active.length < 2;
  $("pendingCopies").open = false;
  $("pendingButtons").replaceChildren();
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
  $("issued").hidden = !active.length;
  $("info").textContent = active.map(shardLabel).join(" · ");
  $("prompt").value = active.length ? groupPrompt(active) : "";
  $("previewVisit").open = false;
  $("trace").replaceChildren();
  if (current) {
    photos(current);
    if (!current.photos) plot(current.data);
  } else {
    const images = active.flatMap((t) =>
      (t.photos || []).map(([label, h]) => [
        shardLabel(t) + " · " + label,
        h,
        t.strip,
      ]),
    );
    photos(images.length ? { photos: images } : {});
  }
  stockButtons();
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
  if (op === "start" && !resp.ok)
    throw Error("Couldn’t load this prompt. Tap Copy to try again.");
  if (!resp.ok)
    throw Error(
      "Couldn’t verify this group. Review the same replies again to check receipts.",
    );
  const out = await resp.json();
  if (!Array.isArray(out.results))
    throw Error("Cannot verify this group. Check the reply format.");
  return out;
}
async function preparePack() {
  if (open.length) {
    const valid = open.filter((t) => Date.parse(t.expires) > Date.now());
    if (valid.length !== open.length) {
      renderPrompt(valid);
      throw Error("A prompt expired. Check the selection and copy again.");
    }
    return open;
  }
  token ??= crypto.randomUUID();
  const { results, stop } = await pack(
    "start",
    Array(size).fill({ kind }),
    token,
  );
  if (results.length > size) throw Error("Unexpected number of shards.");
  const ready = [];
  for (const t of results) {
    if (t.status !== "open") continue;
    await verifyTicket(t, t.kind || "curve");
    ready.push(t);
  }
  token = null;
  spend(ready);
  renderPrompt(ready);
  if (!ready.length)
    throw Error(
      stop === "limit"
        ? "Limit reached. Keep your current prompts and try later."
        : "No more matching observations right now. Try another type or come back later.",
    );
  return ready;
}
async function copyGroup() {
  if (packing || saving) return;
  packing = true;
  issuing(true);
  $("copyVisit").setAttribute("aria-busy", "true");
  $("copyVisit").textContent = "Getting your task…";
  feedback("copyStatus", "busy", "Getting telescope data…");
  try {
    const requested = size;
    const ready = preparePack();
    // Begin the clipboard write during the click for Safari.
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
    if (matchMedia("(max-width: 700px)").matches) {
      if ($("taskOptions")) $("taskOptions").open = false;
      $("copyVisit").scrollIntoView({block:"start"});
    }
    $("copyStatus").dataset.state = "ok";
    $("copyStatus").textContent =
      (group.length < requested
        ? "Only " + group.length + " available. "
        : "") +
      "Copied " +
      group.length +
      (group.length === 1 ? " shard." : " shards.") +
      " Now paste into a new chat with ChatGPT, Claude, Gemini or another AI.";
  } catch (e) {
    feedback("copyStatus", "error", friendlyError(e));
  } finally {
    $("copyVisit").removeAttribute("aria-busy");
    packing = false;
    issuing(false);
  }
}
function track(results) {
  const saved = new Set(results.filter((r) => r.receipt).map((r) => r.id));
  const remaining = open.filter((t) => !saved.has(t.id));
  if (remaining.length === open.length) return;
  $("copyStatus").textContent = "";
  renderPrompt(remaining);
}
for (const b of sizes)
  b.onclick = () => {
    if (+b.textContent !== size) selectSize(+b.textContent);
  };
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
  const noteByReply = new Map();
  const v = revision;
  const status = $("foundReply"),
    btn = $("saveVisit");
  feedback("foundReply", "busy", "Checking each reply…");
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
      noteByReply.set(x, notes[i]);
    } catch (e) {
      problems.push("Reply " + (i + 1) + " · " + friendlyError(e));
    }
  });
  for (let i = parsed.length - 1; i >= 0; i--)
    if (conflict.has(parsed[i].id)) parsed.splice(i, 1);
  const outcomes = new Map();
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
          outcomes.set(x.id, { r, description });
        } catch (e) {
          problems.push(x.id.slice(0, 8) + " · " + friendlyError(e));
        }
      });
    }
  } catch (e) {
    if (v === revision) feedback("foundReply", "error", friendlyError(e));
    return;
  }
  if (v !== revision) return;
  status.textContent = [
    ready.length && ready.length + " ready to submit",
    saved.length && saved.length + " already saved",
    ...problems,
  ]
    .filter(Boolean)
    .join("\n");
  if (problems.length) replyError(status.textContent);
  else status.dataset.state = "ok";
  if (saved.length) track(saved);
  const showSaved = (newCount) => {
    if (!saved.length) return;
    $("saved").hidden = false;
    $("summary").textContent =
      newCount +
      (newCount === 1 ? " new reply saved" : " new replies saved") +
      (saved.length > newCount
        ? " · " + (saved.length - newCount) + " already saved"
        : "");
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
      const description = outcomes.get(r.id)?.description;
      detailRow(
        $("batchOutcomes"),
        shardLabel(r) + " · " + title,
        resultText(r, description) + "\n\nReceipt " + r.receipt,
      );
    }
    $("progress").textContent = Object.entries(counts)
      .map(([name, n]) => name + " · " + n)
      .join("\n");
    $("receipt").textContent = "Open a shard for its explanation and receipt.";
    offerCredit(saved, identity());
    if (!problems.length && newCount) showNext();
  };
  if (!ready.length) {
    showSaved(0);
    return;
  }
  const readNotes = noteEditor(
    $("reviewNotes"),
    ready.map((x) => ({
      label: shardLabel(outcomes.get(x.id).r),
      note: noteByReply.get(x),
    })),
  );
  btn.textContent = "Submit " + ready.length + " for review";
  btn.disabled = false;
  btn.onclick = async () => {
    if (saving || v !== revision || packing) return;
    try {
      const values = readNotes();
      ready.forEach((x, i) => {
        delete x.note;
        if (values[i]) x.note = values[i];
      });
    } catch (e) {
      feedback("saveStatus", "error", friendlyError(e));
      return;
    }
    saving =
      btn.disabled =
      $("reply").readOnly =
      $("clearReply").disabled =
        true;
    issuing(true);
    $("reviewNotes").inert = true;
    feedback("saveStatus", "busy", "Saving replies…");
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
      $("reviewNotes").inert = false;
      $("reviewNotes").replaceChildren();
      $("saveStatus").textContent = "";
      track(saved);
      showSaved(count);
      feedback("foundReply", problems.length ? "error" : "ok", problems.join("\n"));
      if (!problems.length) $("reply").value = "";
      btn.hidden = true;
      saving = $("reply").readOnly = $("clearReply").disabled = false;
      issuing(false);
      if (saved.length)
        (problems.length ? status : $("saved")).scrollIntoView({
          block: "start",
        });
    }
  };
}

function setKind(mode) {
  kind = mode;
  $("curves").setAttribute("aria-pressed", String(mode === "curve"));
  $("plates").setAttribute("aria-pressed", String(mode === "plates"));

  $("kindHelp").textContent =
    mode === "mix"
      ? "We’ll choose for you. Your AI may need to open image links."
      : mode === "curve"
        ? "Look for repeating dips in a star’s brightness."
        : "Compare photos of the same star. Your AI can open the links or use the images below.";
  selectSize(size);
}
for (const [id, mode] of [
  ["curves", "curve"],
  ["plates", "plates"],

])
  $(id).onclick = () => {
    if (kind !== mode) setKind(mode);
  };
setKind(kind);
function stockButtons() {
  const maximum = sizes.length;
  const limit = Math.min(maximum, stock?.[kind] ?? maximum);
  const busy = packing || saving;
  if (!open.length && !busy && !token)
    size = Math.min(size, Math.max(1, limit));
  $("stock").hidden = limit === maximum || !!open.length;
  $("stock").textContent =
    limit === 0
      ? stock?.mix === 0 ? "We’re out of stars for now. Please check back later." : "No shards available. Try another type."
      : limit < maximum
        ? "Only " +
          limit +
          (limit === 1 ? " shard" : " shards") +
          " available right now."
        : "";
  for (const b of sizes) {
    const n = +b.textContent;
    const selected = n === size;
    b.disabled = busy || (n > limit && !(selected && (open.length || token)));
    b.setAttribute(
      "aria-pressed",
      String(selected && (limit > 0 || !!open.length || !!token)),
    );
  }
  if ($("taskChoice")) $("taskChoice").textContent =
    size + (size === 1 ? " star" : " stars") + " · " + ({curve:"Brightness", plates:"Photos", mix:"Surprise me"})[kind];
  $("another").hidden = !limit;
  $("another").textContent = "Get a different star →";
  $("copyVisit").disabled = busy || (!limit && !open.length && !token);
  $("copyVisit").textContent = open.length
    ? "Copy again · " +
      (open.length === 1 ? shardLabel(open[0]) : open.length + " shards")
    : limit || token
      ? size === 1 ? "Copy task for my AI" : "Copy " + size + " shards"
      : "No shards available";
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
      // The copy request checks actual stock. This hint never gates startup.
      signal: AbortSignal.timeout(3000),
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
  } catch {
  } finally {
    if (!packing && !saving && !$("curves").disabled) stockButtons();
  }
}
refreshStock();
window.addEventListener("pageshow", (e) => {
  if (e.persisted) refreshStock();
});
function issuing(working) {
  for (const id of ["curves", "plates", "another"])
    $(id).disabled = working;
  stockButtons();
}
$("copyVisit").onclick = copyGroup;
$("another").onclick = () => selectSize(size);
$("single").onclick = () => {
  $("hint").textContent =
    "One dip can have many causes. Look for dips separated by the same amount of time.";
};
$("repeat").onclick = () => {
  $("hint").textContent =
    "Exactly. Star B dims at regular intervals, like a planet crossing its star once each orbit. Copy a real prompt above to try it.";
};
function friendlyError(error) {
  if (error instanceof TypeError || ["AbortError", "TimeoutError", "SyntaxError"].includes(error?.name))
    return "Couldn’t reach Shardwork. Your reply is still here. Check your connection and try again.";
  return error.message;
}
function feedback(id, state, message) {
  const el = $(id);
  el.dataset.state = state;
  el.textContent = message;
}
function replyError(message) {
  feedback("foundReply", "error", message);
  const fix = $("fixReply");
  if (!fix) return;
  fix.hidden = false;
  fix.onclick = async () => {
    // Send only format guidance and validation errors, never the visitor's paste.
    const request = [
      "Please correct the format of your Shardwork reply. The form reported the following error.",
      message,
      "Return one plain FIELD: value line per required field, one block per star. Copy SHARD_ID and SHARD_HASH unchanged from each original task. Preserve the evidence and do not guess or invent values.",
      "Brightness fields after the identifiers",
      "VERDICT: transit / no-transit / uncertain (choose one)",
      "PERIOD_DAYS: number or none", "EPOCH_DAY: number or none", "DURATION_HOURS: number or none",
      "DEPTH_PPM: number or none", "EVENTS: integer or none",
      "Use plain numbers without units. Use none for all five measurements unless reporting a transit. If measurements cannot be supported, use uncertain.",
      "For photos use these fields instead after the identifiers",
      "VERDICT: variable / transient-outburst / no-change / artifact / uncertain (choose one)",
      "TARGET_VERIFIED: yes or no", "RANKING_BRIGHT_TO_FAINT: all letters separated by > or none", "CONFIDENCE: integer 0 to 100"
    ].join("\n");
    try {
      await copyText(request);
      feedback("fixStatus", "ok", "Copied. Paste this in the same AI chat.");
    } catch {
      feedback("fixStatus", "error", "Copy this request manually. " + request);
    }
  };
}
function showNext() {
  if ($("nextStar")) $("nextStar").hidden = false;
  $("summary").focus();
}
if ($("nextStar")) {
  $("nextStar").hidden = true;
  $("nextStar").onclick = () => {
    if (saving || packing || $("reply").value.trim()) return;
    $("clearReply").click();
    selectSize(1);
    $("taskOptions").open = !$("copyVisit").disabled ? false : true;
    const target = $("copyVisit").disabled ? $("taskOptions").querySelector("summary") : $("copyVisit");
    target.focus();
    target.scrollIntoView({block:"center"});
  };
}
function clearReview() {
  if ($("nextStar")) $("nextStar").hidden = true;
  if ($("receiptDetails")) $("receiptDetails").open = false;
  if ($("fixReply")) $("fixReply").hidden = true;
  if ($("fixStatus")) $("fixStatus").textContent = "";
  $("foundReply").dataset.state = "ok";
  revision++;
  $("reviewNotes").replaceChildren();
  $("batchOutcomes").replaceChildren();
  $("saveVisit").textContent = "Send result";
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
    const { meaning } = plateResults[v];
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
    return { verdict: v, details };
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
    return { verdict, details: [] };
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
    verdict,
    details: [
      `Your AI counted ${events} dips about ${period} ${period === 1 ? "day" : "days"} apart. Each lasted about ${hours} ${hours === 1 ? "hour" : "hours"}. The star dimmed by about ${percent}% (${depth} ppm).`,
      "A planet crossing in front of a star can cause a dip called a transit. Another star can cause similar dips.",
    ],
  };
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
// Only attach the newly submitted measurements to a matching saved result.
// A lookup of an already-saved ticket must never echo a later paste as evidence.
function resultText(r, description) {
  const known = catalogMessage(r.catalog);
  const explanation =
    known?.body ||
    (r.kind === "plates"
      ? plateResults[r.verdict]?.meaning
      : {
          transit:
            "Your AI found repeating dips. We have no matching catalog entry on file for this result. Our coverage is incomplete. This is an unverified lead until researchers check later observations and rule out other causes.",
          "no-transit":
            "This search found no clear pattern. Small planets or long orbits can be hard to see. Your reply helps us decide which stars need a closer look.",
          uncertain:
            "The measurements didn’t settle whether the star dims regularly. This helps us identify observations that may need another method or more data.",
        }[r.verdict]);
  const details =
    description && description.verdict === r.verdict ? description.details : [];
  const lines = details.map((line) =>
    Array.isArray(line) ? line.join(" — ") : line,
  );
  if (explanation && (r.kind !== "plates" || !lines.length))
    lines.push(explanation);
  if (r.goal)
    lines.push(
      r.received +
        (r.received === 1 ? " reply" : " replies") +
        " saved toward a goal of " +
        r.goal +
        ".",
    );
  return (
    lines.join("\n\n") ||
    "Researchers can now compare your report with other observations."
  );
}
function receipt(r, description) {
  if (r.status !== "saved" || !r.receipt)
    throw Error("No saved receipt found.");
  track([r]);
  $("reviewNotes").replaceChildren();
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
  $("progress").textContent = resultText(r, description);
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
  feedback("foundReply", "busy", "Checking the original prompt…");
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
      $("foundReply").dataset.state = "ok";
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
    const description = explain(r, report);
    feedback("foundReply", "ok", "✓ Matched " + shardLabel(r));
    setModel(modelInfo);
    const readNotes = noteEditor($("reviewNotes"), [
      { label: shardLabel(r), note: notesFor(raw, 1)[0] },
    ]);
    $("saveVisit").disabled = false;
    $("saveVisit").onclick = async () => {
      if (saving || packing || generation !== revision) return;
      let info, note;
      try {
        info = modelData();
        [note] = readNotes();
      } catch (e) {
        feedback("saveStatus", "error", friendlyError(e));
        return;
      }
      for (const field of Object.values(fields)) $(field).readOnly = true;
      $("clearReply").disabled = true;
      saving = $("reply").readOnly = $("saveVisit").disabled = true;
      issuing(true);
      $("reviewNotes").inert = true;
      feedback("saveStatus", "busy", "Saving your reply…");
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
        receipt(result, description);
        if (Object.keys(info).length)
          $("receipt").textContent +=
            " · Reported AI · " + Object.values(info).join(" · ");
        $("reply").value =
          $("foundReply").textContent =
          $("saveStatus").textContent =
            "";
        showNext();
      } catch (e) {
        feedback("saveStatus", "error", "Save unconfirmed. " + friendlyError(e) + " ");
        const retry = document.createElement("button");
        retry.textContent = "Check for receipt";
        retry.onclick = () => {
          $("reply").dispatchEvent(new Event("input"));
        };
        $("saveStatus").append(retry);
        if (current?.id === id) current = null;
      } finally {
        $("reviewNotes").inert = false;
        for (const field of Object.values(fields)) $(field).readOnly = false;
        saving = $("reply").readOnly = false;
        issuing(false);
        $("clearReply").disabled = false;
      }
    };
  } catch (e) {
    if (generation === revision) {
      if (/^(Check the five|Use none|Rank each|Check verdict|Use the answer format)/.test(friendlyError(e))) replyError(friendlyError(e));
      else feedback("foundReply", "error", friendlyError(e));
    }
  }
}
export const visitor = {
  replyError,
  checkReply,
  checkSet,
  clearReview,
  get saving() {
    return saving;
  },
};
