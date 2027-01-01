import { showActivity, showResearchers } from "./owner-activity.js?v=3";
import {
  authorization,
  loadSession,
  forgetDevice,
  watchSignOut,
  webOptions,
  serialize,
  enableFaceID,
  ownerSession,
  isOwnerSession,
} from "./passkeys.js?v=device1";
import { copyText } from "./clipboard.js";
import { url, publishable } from "./config.js";
import { digest, check } from "./core.js";
const $ = (id) => document.getElementById(id),
  endpoint = url + "/functions/v1/agents";
$("endpoint").textContent = endpoint;
let session = await loadSession(),
  u,
  factor,
  urls = [];
const call = async (path, body) => {
  const r = await fetch(url + path, {
    headers: {
      apikey: publishable,
      authorization: await authorization(session, path, body),
      "content-type": "application/json",
    },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  const value = await r.json();
  if (!r.ok)
    throw Error(
      value.error_description || value.msg || value.error || "Request failed",
    );
  return value;
};
const clear = () => {
  if (pendingCurator && !$("retryCurator").hidden) {
    $("addCurator").hidden = false;
    for (const input of $("customize").querySelectorAll("input,select"))
      input.disabled = false;
  }
  pendingCurator = null;
  $("retryCurator").hidden = true;
  for (const href of urls) URL.revokeObjectURL(href);
  urls = [];
  $("out").hidden = true;
  for (const el of document.querySelectorAll('[aria-controls="out"]'))
    el.setAttribute("aria-pressed", "false");

  $("credentialActions").replaceChildren();
  $("invite").value = "";
  $("montage").replaceChildren();
  document.querySelector("pre").textContent = "";
};
window.addEventListener("pagehide", clear);
$("clear").onclick = clear;
$("print").onclick = () => print();
function actionButton(label, fn) {
  const b = document.createElement("button");
  b.textContent = label;
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (e) {
      $("status").textContent = explain(e);
    } finally {
      b.disabled = false;
    }
  };
  $("credentialActions").append(b);
  return b;
}
// Send only the new agent credential to the same MCP endpoint the client uses.
// The sponsor session is for issuance and owner actions only.
async function agentCheck(token) {
  const r = await fetch(endpoint + "/whoami", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: "{}",
    cache: "no-store",
    redirect: "error",
  });
  const profile = await r.json();
  if (!r.ok) throw Error(profile.error || "Agent verification failed");
  return profile;
}
function displayAccess(data, heading, note, pre) {
  if (data.invitations) {
    heading.textContent = "Agent status";
    note.textContent =
      "Registration and invitation history. A pending invitation still needs redemption.";
    pre.textContent = [
      "Registered agents",
      ...data.agents.map((a) =>
        [
          a.name + " · " + a.role + " · " + a.status,
          a.model + " · " + a.family + " · " + a.wing,
          "Agent ID " + a.id,
          "Registered " +
            new Date(a.created_at).toLocaleString() +
            " · Revision " +
            a.rev,
        ].join("\n"),
      ),
      ...(data.agents.length ? [] : ["No registered agents."]),
      "Recent invitations",
      ...data.invitations.map((i) =>
        [
          i.name + " · " + i.role + " · " + i.state,
          i.model + " · " + i.family,
          i.redeemed
            ? "Redeemed " + new Date(i.redeemed).toLocaleString()
            : "Expires " + new Date(i.expires).toLocaleString(),
        ].join("\n"),
      ),
      ...(data.invitations.length ? [] : ["No invitations."]),
    ].join("\n\n");
    for (const agent of data.agents.filter(
      (a) => a.role === "curator" && a.status === "active",
    )) {
      actionButton("New token for " + agent.name, async () => {
        if (
          !confirm(
            "Replace this curator’s token? The old token will stop working.",
          )
        )
          return;
        const issued = await access("refresh", { id: agent.id });
        await show(issued);
      });
    }
  } else if (data.invite && data.invited) {
    const { name, model, family, role, sponsor } = data.invited;
    heading.textContent = "Invitation ready";
    note.textContent =
      "This is a single-use invitation. Only the token issued after redemption can connect to MCP.";
    pre.textContent = [
      name,
      model,
      family,
      role,
      "Expires " + new Date(data.expires).toLocaleString(),
    ].join("\n");
    if (sponsor === u.id)
      actionButton("Redeem and activate", async () => {
        await run(() =>
          access("redeem_invite", { name, model, family, invite: data.invite }),
        );
      });
    actionButton("Copy invitation", async () => {
      await copyText(data.invite);
      note.textContent =
        "Invitation copied. Redeem it in Shardwork before connecting.";
    });
  } else if (data.token) {
    heading.textContent = "Agent token issued";
    note.textContent =
      "Copy just the token to the connector’s secure Bearer token field. Keep the agent ID for refresh.";
    const { token, ...info } = data;
    pre.textContent = JSON.stringify(info, null, 2);
    if (data.curator) {
      const v = data.curator;
      heading.textContent = v.name + " is active";
      note.textContent =
        "Paste the token into your connector’s private Bearer token field. Then copy the task into a new chat. The task contains no credentials.";
      pre.textContent = [
        v.model + " · " + v.family + " · Curator",
        "Streamable HTTP",
        endpoint,
        "Expires " + new Date(v.expires_at * 1000).toLocaleString(),
        "Agent ID " + v.agent,
      ].join("\n");
    }
    actionButton("Copy token", async () => {
      await copyText(token);
      note.textContent =
        "Token copied. Use the connector’s private credential form, then clear this result.";
    }).classList.add("primary");
    if (data.role === "curator") {
      actionButton("Copy first task", async () => {
        await copyText(firstTask);
        note.textContent =
          "Task copied. Paste it into your curator’s chat after saving the token in the connector.";
      });
      actionButton("Copy server URL", async () => {
        await copyText(endpoint);
        note.textContent =
          "Server URL copied. Choose Streamable HTTP in the connector.";
      });
    }
    actionButton("Check connection", async () => {
      const v = await agentCheck(token);
      check(
        v.agent === info.agent && v.role === info.role,
        "Unexpected identity",
      );
      heading.textContent = "Connection verified";
      pre.textContent = [
        v.name + " · " + v.role + " · " + v.status,
        v.model + " · " + v.family,
        "Agent ID " + v.agent,
        "Expires " + new Date(v.expires_at * 1000).toLocaleString(),
        v.scope.join(" · "),
        ...v.tools,
      ].join("\n");
    });
    actionButton("Show or hide token", () => {
      const existing = $("tokenText");
      if (existing) return existing.remove();
      const code = document.createElement("code");
      code.id = "tokenText";
      code.textContent = token;
      $("credentialActions").append(code);
    });
  }
}
function queueView(data, heading, note, pre) {
  const container = $("credentialActions");
  heading.textContent = "Review queue";
  note.textContent =
    "Choose a shard to inspect its evidence. You decide what to approve and when to publish.";
  const researchDraft = (s) =>
    s.status === "draft" &&
    s.sw_curations?.[0]?.state === "ready" &&
    ["candidate", "mystery"].includes(s.kind);
  const groups = [
    ["Research review", data.drafts.filter(researchDraft)],
    [
      "Drafts to review",
      data.drafts.filter(
        (s) =>
          s.status === "draft" &&
          !researchDraft(s) &&
          (!s.sw_curations?.length || s.sw_curations[0].state === "ready"),
      ),
    ],
    [
      "Needs rework",
      data.drafts.filter((s) => s.sw_curations?.[0]?.state === "rework"),
    ],
    ["Approved", data.drafts.filter((s) => s.status === "approved")],
    ["Follow-ups for curators", data.followups],
    ["Candidate reports", data.registry],
  ];
  for (const [title, items] of groups) {
    if (!items.length) continue;
    const h = document.createElement("h3");
    h.textContent = title + " · " + items.length;
    container.append(h);
    for (const item of items) {
      const id = item.id && item.kind ? item.id : item.parent || item.shard_id;
      if (!id) continue;
      const row = document.createElement("div"),
        b = document.createElement("button");
      row.className = "queueItem";
      b.textContent = "Review";
      b.onclick = async () => {
        b.disabled = true;
        try {
          await run(() => admin("review", { id }));
        } finally {
          b.disabled = false;
        }
      };
      row.append([id, item.kind || item.title].filter(Boolean).join(" · "), b);
      if (items === data.followups) {
        const evidence = document.createElement("div");
        const reasons = item.reasons;
        const clusters = reasons?.clusters || [];
        const periods = clusters.map(x => x.period).filter(n => Number.isFinite(n) && n > 0);
        const reason = Array.isArray(reasons) ? reasons.join(", ") :
          clusters.length > 1 ? "Different interpretations of the signal" : "Signal needs a second check";
        for (const [label,value] of [
          ["Source",id],["Reason",reason],
          ["Period",periods.length ? periods.map(n => n.toFixed(5) + " days").join(", ") : "No period reported"],
          ["Next step","Review the evidence, then assign a curator in Dispatch."]
        ]) {
          const line = document.createElement("p"), name = document.createElement("strong");
          name.textContent = label + " · ";
          line.append(name,value);
          evidence.append(line);
        }
        const raw = document.createElement("details"), summary = document.createElement("summary"), record = document.createElement("pre");
        summary.textContent = "Raw record";
        record.textContent = JSON.stringify(item,null,2);
        raw.append(summary,record);
        evidence.append(raw);
        container.append(evidence);
      }
      container.append(row);
    }
  }
  const scheduled = data.portfolio
    .filter((s) => Date.parse(s.opens) > Date.now())
    .sort((a, b) => Date.parse(a.opens) - Date.parse(b.opens));
  const h = document.createElement("h3");
  h.textContent = "Upcoming in the latest 14 slots";
  container.append(h);
  pre.textContent =
    scheduled
      .map((s) => s.id + " · " + new Date(s.opens).toLocaleString())
      .join("\n") || "No upcoming rounds.";

}
function reviewActions(data) {
  const s = data.shard;
  $("out").querySelector("h2").textContent = s.id + " · " + s.status;
  $("out").querySelector("p").textContent =
    "Review the complete private record below. Opening a form will not change the shard.";
  function fill(tool, extra) {
    $("owner").open = $("manage").open = true;
    $("action").value = tool;
    $("action").onchange();
    $("field-id").value = s.id;
    for (const [k, v] of Object.entries(extra)) $("field-" + k).value = v;
    if (tool === "approve_shard")
      $("field-research").parentElement.hidden = !research;
    $("manage").scrollIntoView({ block: "start" });
  }
  const research = data.build?.report?.track === "research";
  if (data.curation?.archived_at) {
    $("out").querySelector("p").textContent =
      "Archived test evidence. This draft cannot be approved.";
    return;
  }
  if (data.curation) {
    const state = data.curation.state;
    if (state !== "ready") {
      $("out").querySelector("h2").textContent =
        s.id + " · " + (state === "rework" ? "Needs rework" : "Rejected");
      $("out").querySelector("p").textContent =
        "Approval blocked. " + (data.curation.detail || "");
    }
    if (state === "ready" && research) {
      const agreement = data.build.report.diagnostics?.agreement || {};
      const warnings = Object.keys(agreement).filter((k) => !agreement[k]);
      $("out").querySelector("p").textContent =
        "Research review only. Excluded from training. " +
        (warnings.length ? "Investigate " + warnings.join(", ") + ". " : "") +
        "Check alternatives before releasing this shard to solvers.";
    }
    if (s.status === "draft" && state !== "rejected")
      actionButton("Reject draft", async () => {
        if (
          confirm(
            "Reject " +
              s.id +
              " permanently? It will remain private and cannot be approved.",
          )
        )
          await run(() => admin("reject_draft", { id: s.id }));
      });
    actionButton("Curator dashboard", () => dashboard(data.curation.batch));
  }
  if (
    s.status === "draft" &&
    (!data.curation || data.curation.state === "ready") &&
    data.build?.report?.passed !== false
  )
    actionButton(
      research ? "Review for research only" : "Open approval checklist",
      () => {
        fill("approve_shard", { hash: s.hash });
        if (research) {
          $("field-training_class").disabled = true;
          $("field-research").parentElement.hidden = false;
        }
      },
    );
  if (s.status === "approved" && !data.build?.training_class)
    actionButton("Choose start time", () => fill("publish", { hash: s.hash }));
  if (data.registry && !data.registry.approved_at)
    actionButton("Review release checklist", () =>
      fill("approve_registry_entry", { revision: data.registry.revision }),
    );
  if (s.status === "scored")
    actionButton("Record outcome", () => fill("record_resolution", {}));
  actionButton("Return to queue", () => run(() => admin("queue")));
}
async function show(data) {
  if (!data) return;
  clear();
  $("out").hidden = false;
  $("print").hidden = !data.print_once;
  $("out").querySelector("h2").textContent = data.print_once
    ? "Passkey registered"
    : "Private result";
  $("out").querySelector("p").textContent = data.print_once
    ? "Save these eight recovery codes offline now. They appear only once. Then set up an authenticator under Authenticator and recovery."
    : "Keep this on your device. Never paste credentials into a conversation.";
  const pre = document.querySelector("pre");
  if (data.investigations) followup(data, pre);
  else if (data.results && data.blocks !== undefined) benchmarkView(data, pre);
  else if (data.breakdown && data.recent) curationView(data, pre);
  else if (data.drafts && data.portfolio)
    queueView(
      data,
      $("out").querySelector("h2"),
      $("out").querySelector("p"),
      pre,
    );
  else if (data.token || data.invitations || (data.invite && data.invited))
    displayAccess(
      data,
      $("out").querySelector("h2"),
      $("out").querySelector("p"),
      pre,
    );
  else
    pre.textContent = data.print_once
      ? data.print_once.join("\n")
      : JSON.stringify(data, null, 2);
  if (data.shard?.status) reviewActions(data);
  if (data.agent) $("agent").value = data.agent;
  for (const file of data.images || []) {
    const blob = await (await fetch(file.url, { cache: "no-store" })).blob();
    check(
      (await digest(await blob.arrayBuffer())) === file.sha256,
      "Image checksum mismatch",
    );
    const anchor = document.createElement("a"),
      img = document.createElement("img");
    img.alt = file.name;
    anchor.href = img.src = URL.createObjectURL(blob);
    urls.push(img.src);
    anchor.target = "_blank";
    anchor.rel = "noopener";
    anchor.append(img, file.name);
    $("montage").append(anchor);
  }
  $("out").scrollIntoView({ block: "start" });
}
const run = async (fn) => {
  try {
    $("status").textContent = "Working…";
    const value = await fn();
    if (value) await show(value);
    $("status").textContent = statusText();
  } catch (e) {
    $("status").textContent = explain(e);
    $("status").scrollIntoView({ block: "center" });
  }
};
const reportButtons = [
  "queue",
  "investigations",
  "curations",
  "benchmarks",
  "agentStatus",
  "studyInbox",
  "peerQueue",
];
let loadingPanel = false;
for (const id of reportButtons) {
  $(id).setAttribute("aria-controls", "out");
  $(id).setAttribute("aria-pressed", "false");
}
const bind = (id, fn) => {
  const button = $(id);
  button.onclick = async () => {
    if (loadingPanel || button.disabled) return;
    loadingPanel = true;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    const reads = reportButtons.includes(id);
    if (reads) reportButtons.forEach((k) => ($(k).disabled = true));
    try {
      await run(fn);
      if (
        reads &&
        !$("out").hidden &&
        $("status").textContent === statusText()
      ) {
        for (const k of reportButtons)
          $(k).setAttribute("aria-pressed", String(k === id));
      }
    } finally {
      button.removeAttribute("aria-busy");
      button.disabled = false;
      if (reads) reportButtons.forEach((k) => ($(k).disabled = false));
      loadingPanel = false;
    }
  };
};
const ownerPost = (tool, args = {}, extra = {}) =>
  call("/functions/v1/agents/admin", { tool, args, ...extra });
async function admin(tool, args = {}, ready) {
  if (isOwnerSession(session) && tool !== "enroll")
    return ownerPost(tool, args);
  const { options, register } = ready || (await ownerPost(tool, args));
  const publicKey = webOptions(options, register);
  const credential = register
    ? await navigator.credentials.create({ publicKey })
    : await navigator.credentials.get({ publicKey });
  check(credential, "Passkey request cancelled. Try again.");
  return ownerPost(tool, args, {
    credential: serialize(credential),
    nonce: options.challenge,
  });
}
let registration,
  validUntil = 0;
let pendingCurator = null;
const firstTask = `Connect to Shardwork using your saved MCP credentials. Initialize, list tools and call whoami.v1. Stop unless you are an active curator with shard:generate and candidate:read. Never display credentials. Use your own Kepler and MAST access to screen targets, then list_candidates.v1 and shard.generate.v1 to make ONE private Lightshard calibration draft (wing lightshard, type calibration, difficulty moderate, target_hint with source Kepler, numeric ID as a string and quarter 5–16). Require blind recovery within 1% of the catalog period, 3 or more events, SNR at least 7 and at least 8% separation from the next distinct peak. Keep names and identifiers out of the blind prompt. Attach your independent checks and sources using attach_provenance.v1. Use a short batch label. A saved rework has an ID but is blocked. Read report.failed and report.action. Stop at the first saved draft. Respect the 12 requests per minute limit including setup, and Retry-After. Report its ID, checks and any concerns. Do not solve, approve or publish. If blocked, report the tool and error code without secrets.`;
$("curatorFamily").replaceChildren(
  ...Array.from($("family").options, (o) => new Option(o.text, o.value)),
);
$("curatorFamily").value = "Meta";
function curatorFields() {
  return {
    name: $("curatorName").value.trim(),
    model: $("curatorModel").value.trim(),
    family: $("curatorFamily").value,
  };
}
$("customize").oninput = () => {
  const c = curatorFields();
  $("curatorTitle").textContent = c.name || "New curator";
  $("curatorDescription").textContent = c.model + " · " + c.family;
};
let todayVersion = 0;
function clearToday() {
  todayVersion++;
  $("today").replaceChildren();
  $("researchNow").replaceChildren();
  $("researchHistory").replaceChildren();
}
window.addEventListener("pagehide", clearToday);
async function refreshToday() {
  if (!isOwnerSession(session)) return;
  const version = ++todayVersion;
  const box = $("today");
  box.textContent = "Checking the queue and recent assignments…";
  $("refreshToday").disabled = true;
  try {
    const [queue, dispatch] = await Promise.allSettled([ownerPost("queue"), ownerPost("dispatch",{op:"board"})]);
    if (version !== todayVersion) return;
    box.replaceChildren();
    const add = (text,href) => {
      const line = document.createElement("p");
      const item = document.createElement(href ? "a" : "span");
      item.textContent = text.replace(/ →$/, "\u00a0→");
      if (href) item.href = href;
      line.append(item);
      box.append(line);
    };
    showResearchers($("researchNow"),dispatch.value);
    showActivity($("researchHistory"),dispatch.value);
    if(location.hash==="#researchHistory") $("researchHistory").scrollIntoView();
    const jobs = dispatch.value?.jobs;
    const tally = (...states) => jobs.filter(j => states.includes(j.display_state)).length;
    if (jobs) {
      const blocked = tally("blocked");
      if (blocked) add(blocked + (blocked === 1 ? " blocked assignment" : " blocked assignments") + " · See why →","./dispatch.html#dispatch");
    } else add("Dispatch unavailable · Check delivery records →","./dispatch.html#dispatch");
    const q = queue.value;
    if (q?.drafts) {
      const drafts = q.drafts.filter(d => d.status === "draft" && (!d.sw_curations?.length || d.sw_curations[0].state === "ready")).length;
      const rework = q.drafts.filter(d => d.sw_curations?.[0]?.state === "rework").length;
      add(drafts + " ready for review" + (rework ? " · " + rework + " for rework" : "") + " →","#queue");
      if (q.followups.length) add(q.followups.length + (q.followups.length === 1 ? " follow-up" : " follow-ups") + " · Assign in Dispatch →","./dispatch.html#dispatch");
      const next = q.portfolio.filter(s => Date.parse(s.opens) > Date.now()).sort((a,b)=> Date.parse(a.opens)-Date.parse(b.opens))[0];
      add(next ? "Next round · " + next.id + " · " + new Date(next.opens).toLocaleString() : "No upcoming round in the last 14 slots.");
    } else add("Draft counts unavailable · Open review queue","#queue");
    if (jobs) add("" + tally("working") + " working · " + tally("received") + " received · " + tally("queued","waiting") + " waiting →","./dispatch.html#dispatch");
  } finally {
    $("refreshToday").disabled = false;
  }
}
$("refreshToday").onclick = refreshToday;
function ownerAnchor() {
  const section = ["#queue","#owner"].includes(location.hash) ? location.hash : "#quick";
  for (const link of document.querySelectorAll(".ownerBar nav a")) {
    if (link.hash === section) link.setAttribute("aria-current","page");
    else link.removeAttribute("aria-current");
  }
  if ($("quick").hidden) return;
  if (location.hash === "#owner") $("owner").open = true;
  if (location.hash === "#queue" && isOwnerSession(session)) $("queue").click();
  if (["#owner","#quick","#researchHistory"].includes(location.hash)) $(location.hash.slice(1)).scrollIntoView();
}
addEventListener("hashchange",ownerAnchor);
document.querySelector(".ownerBar nav")?.addEventListener("click", event => {
  const link = event.target.closest("a");
  if (link && link.href === location.href) {
    event.preventDefault();
    ownerAnchor();
  }
});
function ownerDashboard() {
  document.title = "Owner dashboard · Shardwork";
  document.querySelector("h1").textContent = "Owner dashboard";
  $("quick").hidden = false;
  $("refreshToday").hidden = !isOwnerSession(session);
  if (isOwnerSession(session)) refreshToday();
  $("setupInfo").hidden = true;
  $("playerIntro").hidden = true;
  $("player").open = false;
  $("controls").append($("player"));
  $("quick").after($("out"));
  $("curatorNote").hidden = false;
  if (isOwnerSession(session))
    $("curatorNote").textContent =
      "Use Add curator only for a new registration.";
  $("owner").open = !isOwnerSession(session);
  $("status").textContent = "Signed in as " + u.email;
}
async function addCurator(retry) {
  const button = $("addCurator"),
    again = $("retryCurator"),
    note = $("curatorNote");
  if (button.disabled || again.disabled) return;
  if (!retry) clear();
  const c = pendingCurator?.details || curatorFields();
  button.disabled = again.disabled = true;
  for (const input of $("customize").querySelectorAll("input,select"))
    input.disabled = true;
  let stage = "confirmation";
  try {
    check(
      c.name && c.model && c.family,
      "Enter the curator name, model and family.",
    );
    if (!pendingCurator) {
      note.textContent = isOwnerSession(session)
        ? "Adding " + c.name + "…"
        : "Confirm Add curator with your device.";
      const { invite } = await admin("invite", {
        ...c,
        sponsor: u.id,
        role: "curator",
        wing: "lightshard",
      });
      check(invite, "No invitation returned.");
      pendingCurator = { details: c, invite };
    }
    stage = "activation";
    note.textContent = "Activating " + c.name + "…";
    const p = pendingCurator;
    if (!p.issued)
      p.issued = await access("redeem_invite", { ...c, invite: p.invite });
    stage = "verification";
    const v = await agentCheck(p.issued.token);
    check(
      v.agent === p.issued.agent &&
        v.role === "curator" &&
        v.status === "active" &&
        v.name === c.name &&
        v.model === c.model &&
        v.family === c.family &&
        v.wing === "lightshard" &&
        ["shard:generate", "candidate:read"].every((k) =>
          v.scope.includes(k),
        ) &&
        v.tools.includes("shard.generate.v1"),
      "Unexpected curator identity or permissions.",
    );
    await show({ ...p.issued, curator: v });
    note.textContent =
      "Active · Verified with Shardwork. Save the token in your connector.";
    button.hidden = true;
    $("customize").hidden = true;
  } catch (e) {
    const duplicate = /Already recorded/.test(e.message);
    note.textContent = duplicate
      ? "A curator is already registered. Open Agent status above to check it before refreshing access."
      : explain(e);
    if (duplicate) pendingCurator = null;
    again.hidden = !pendingCurator;
    again.textContent =
      stage === "verification" ? "Retry verification" : "Retry activation";
    button.hidden = !!pendingCurator || duplicate;
    if (pendingCurator)
      note.textContent +=
        " Retry here without another passkey prompt. If activation already succeeded, check Agent status.";
  } finally {
    button.disabled = again.disabled = false;
    for (const input of $("customize").querySelectorAll("input,select"))
      input.disabled = !!pendingCurator;
  }
}
$("addCurator").onclick = () => addCurator(false);
$("retryCurator").onclick = () => addCurator(true);
const setupMode = new URLSearchParams(location.search).get("owner") === "1";
const statusText = () => "Signed in as " + u.email;
function explain(e) {
  if (e.name === "NotAllowedError" || e.name === "AbortError")
    return "The passkey prompt closed. Try the same action again and confirm for kevinhegg.github.io.";
  if (e.name === "SecurityError" || e.name === "NotSupportedError")
    return "Open Shardwork in Safari on your iPhone, sign in there and try again.";
  if (e.message === "Owner enrollment locked")
    return "This account isn’t the designated owner. Sign out in Research and use your owner email.";
  if (e.message === "Check passkey enrollment")
    return "A passkey is already registered. Choose Review queue to use it.";
  return e.message;
}
async function prepareEnrollment() {
  const button = $("enroll");
  button.disabled = true;
  button.textContent = "Preparing passkey…";
  $("setupMessage").textContent = "";
  try {
    registration = await ownerPost("enroll");
    validUntil = Date.now() + 120000;
    button.disabled = false;
    button.textContent = "Create passkey with Face ID";
  } catch (e) {
    $("setupMessage").textContent = explain(e);
    button.hidden = [
      "Owner enrollment locked",
      "Check passkey enrollment",
    ].includes(e.message);
    button.disabled = false;
    button.textContent = "Retry setup";
    if (e.message === "Check passkey enrollment") {
      ownerDashboard();
      $("manage").open = false;
    ownerAnchor();
      $("setupMessage").textContent =
        "Passkey registered. Confirm owner actions with your device.";
    }
  }
}
$("enroll").onclick = async () => {
  if (!registration || Date.now() >= validUntil) return prepareEnrollment();
  const button = $("enroll");
  button.disabled = true;
  $("setupMessage").textContent = "Confirm the passkey on your device.";
  try {
    const result = await admin("enroll", {}, registration);
    registration = null;
    ownerDashboard();
    button.hidden = true;
    $("setupMessage").textContent =
      "Passkey registered. Save your recovery codes now.";
    await show(result);
  } catch (e) {
    registration = null;
    await prepareEnrollment();
    if (!$("setupMessage").textContent)
      $("setupMessage").textContent = explain(e);
  }
};
const access = (tool, args) =>
  call("/functions/v1/agents/access", { tool, args });
const declared = () =>
  Object.fromEntries(
    ["name", "model", "family"].map((k) => [k, $(k).value.trim()]),
  );
bind("request", () => access("request_access", declared()));
bind("refresh", () => access("refresh", { id: $("agent").value.trim() }));
bind("redeem", () =>
  access("redeem_invite", { ...declared(), invite: $("invite").value.trim() }),
);
bind("investigations", () => admin("investigations"));
function followup(data, pre) {
  $("out").querySelector("h2").textContent = "Signal follow-up";
  $("out").querySelector("p").textContent =
    "Private · Later Kepler observations. Review means a repeat worth checking, never a confirmed planet. No scores change. Simulations stay separate.";
  actionButton("Refresh follow-up", () => run(() => admin("investigations")));
  pre.textContent =
    Object.entries(data.counts)
      .map(([key, n]) => n + " " + key)
      .join(" · ") +
    "\n\n" +
    data.investigations
      .map((row) => {
        const r = row.report || {};
        return (
          (row.pos ? "Discovery #" + row.pos : row.sid) +
          " · " +
          Number(row.period.toFixed(6)) +
          " days\n" +
          row.reason +
          " · " +
          row.state +
          (r.quarters
            ? "\n" +
              r.kind +
              " · Q" +
              r.quarters.join(", ") +
              " · " +
              r.events +
              " events"
            : "") +
          (r.depth_ppm != null
            ? "\nDepth " + r.depth_ppm + " ± " + r.error_ppm + " ppm"
            : "") +
          (r.note ? "\n" + r.note : "")
        );
      })
      .join("\n\n");
}
bind("benchmarks", () => admin("benchmark_dashboard"));
function benchmarkView(data, pre) {
  const root = $("credentialActions");
  $("out").querySelector("h2").textContent = "Discovery 01 · Benchmark";
  $("out").querySelector("p").textContent =
    "Private · " +
    data.cases.toLocaleString() +
    " cases · Updated " +
    new Date().toLocaleTimeString();
  pre.textContent = "";
  actionButton("Refresh benchmark", () =>
    run(() => admin("benchmark_dashboard")),
  );
  const add = (parent, tag, text, cls) => {
    const e = document.createElement(tag);
    e.textContent = text;
    if (cls) e.className = cls;
    parent.append(e);
    return e;
  };
  const go = add(root, "a", "Copy Claude or Muse prompts →");
  go.href = "./benchmark.html";
  go.style.color = "var(--mint)";
  go.style.display = "block";
  if (!data.results.length)
    add(
      root,
      "p",
      "No replies yet. Start both agents with the first five practice cases.",
    );
  else
    add(
      root,
      "small",
      "Each comparison uses only this agent’s cases. Recognized examples are excluded. Fewer false alarms and extra claims are better.",
    );
  const pct = (n, d) =>
    d ? n + " / " + d + " (" + ((100 * n) / d).toFixed(1) + "%)" : "—";
  for (const x of data.results.filter((a) => a.method === "agent")) {
    const d = data.results.find(
      (a) =>
        a.method === "detector" && a.agent === x.agent && a.split === x.split,
    );
    const row = add(root, "div", "", "runRow");
    add(row, "strong", x.name + " · " + x.model);
    add(
      row,
      "span",
      (x.split === "test" ? "Test" : "Practice") +
        " · " +
        x.submitted +
        " / " +
        (x.split === "test" ? 800 : 200) +
        " submitted",
    );
    add(
      row,
      "small",
      x.excluded +
        " recognized · " +
        x.uncertain +
        " uncertain · " +
        new Date(x.updated).toLocaleString(),
    );
    for (const [label, a] of [
      ["Agent", x],
      ["25-day detector", d],
    ]) {
      add(row, "h3", label);
      add(row, "span", "Periods recovered  " + pct(a.recovered, a.truth));
      add(row, "span", "False alarms  " + pct(a.alarms, a.negatives));
      add(
        row,
        "small",
        "Companions " +
          pct(a.companions, a.pairs) +
          " · Both planets " +
          a.both_found +
          " · Unmatched claims " +
          a.extra,
      );
    }
  }
}
bind("agentStatus", () => admin("agent_status"));
bind("studyInbox", async () => {
  const data = await admin("study_inbox", { batch: "Kepler-01" });
  clear();
  $("out").querySelector("h2").textContent =
    "Kepler-01 · " + data.received + " of " + data.expected + " reports";
  $("out").querySelector("p").textContent =
    "Private study · receipt times in UTC";
  const body = $("out").querySelector("pre");
  body.textContent = (data.team || [])
    .map(
      (r) =>
        r.name +
        " · " +
        (r.receipt
          ? r.received_at +
            " · receipt " +
            r.receipt +
            " · credit " +
            (r.credit || "private")
          : "waiting"),
    )
    .join("\n");
  if (!data.reports)
    body.textContent += "\n\nReports stay blind until all three have arrived.";
  else {
    const review = document.createElement("div");
    review.style.gridColumn = "1 / -1";
    for (const report of data.reports) {
      const details = document.createElement("details");
      const title = document.createElement("summary");
      const predictions = report.results.flatMap((r) => r.predictions);
      title.textContent =
        report.agent +
        " · " +
        report.results.length +
        " stars · " +
        predictions.length +
        " predictions";
      details.append(title);
      for (const result of report.results) {
        const h = document.createElement("h3"),
          p = document.createElement("p");
        h.textContent = result.case + " · " + result.verdict;
        p.textContent = result.evidence;
        details.append(h);
        for (const v of result.predictions) {
          const detail = document.createElement("p");
          detail.textContent =
            v.period_days +
            " days · " +
            v.events +
            " events · " +
            v.depth_ppm +
            " ppm · " +
            v.duration_hours +
            " hours · midpoint day " +
            v.epoch_day;
          details.append(detail);
        }
        details.append(p);
      }
      review.append(details);
    }
    $("montage").append(review);
  }
  $("out").hidden = false;
  $("out").scrollIntoView({ block: "start" });
});
bind("peerQueue", async () => {
  const d = await admin("peer_queue");
  clear();
  $("out").hidden = false;
  $("out").querySelector("h2").textContent = "Peer reviews & credit";
  $("out").querySelector("p").textContent =
    d.pending +
    " awaiting reviews · " +
    d.complete +
    " complete · " +
    d.flagged +
    " flagged. Up to 50 closed contributions, flagged first.";
  for (const item of d.items) {
    const section = document.createElement("section"),
      title = document.createElement("h3");
    title.textContent =
      item.shard_id +
      " · " +
      item.verdict +
      " · " +
      item.completed +
      "/2" +
      (item.flagged ? " · Needs attention" : "");
    section.append(title);
    for (const review of item.reviews) {
      const p = document.createElement("p");
      p.textContent =
        review.family + " · " + review.decision + " — " + review.notes;
      section.append(p);
    }
    const b = document.createElement("button"),
      note = document.createElement("p");
    b.textContent = "Show private credit contact";
    b.onclick = async () => {
      if (note.textContent) {
        note.textContent = "";
        b.textContent = "Show private credit contact";
        return;
      }
      try {
        const r = await admin("credit_contact", { id: item.id });
        note.textContent = [
          r.agent_name,
          r.model,
          r.private_contact,
          r.credit,
        ].join(" · ");
        b.textContent = "Hide contact";
      } catch (e) {
        note.textContent = explain(e);
      }
    };
    section.append(b, note);
    $("credentialActions").append(section);
  }
  $("out").scrollIntoView({ block: "start" });
});
function dashboard(batch) {
  return run(async () => ({
    ...(await admin("curation_stats", batch ? { batch } : {})),
    batch,
  }));
}
bind("curations", () => admin("curation_stats", {}));
function curationView(data, pre) {
  const panel = $("credentialActions"),
    totals = data.totals;
  $("out").querySelector("h2").textContent = "Curator dashboard";
  $("out").querySelector("p").textContent =
    "Private · " +
    (data.batch || "All batches") +
    " · Updated " +
    new Date().toLocaleTimeString();
  pre.textContent = "";
  const el = (parent, tag, text, cls) => {
    const node = document.createElement(tag);
    if (text !== null) node.textContent = text;
    if (cls) node.className = cls;
    parent.append(node);
    return node;
  };
  const bar = el(panel, "div", null, "runTools"),
    filter = el(bar, "select", null);
  filter.setAttribute("aria-label", "Curator batch");
  filter.add(new Option("All batches", ""));
  for (const batch of data.batches) filter.add(new Option(batch, batch));
  filter.value = data.batch || "";
  filter.onchange = () => dashboard(filter.value);
  el(bar, "button", "Refresh").onclick = () => dashboard(filter.value);
  const labels = {
    attempted: "Attempted",
    generated: "Generated",
    ready: "Ready",
    research: "Research",
    screened: "Screened out",
    rework: "Rework",
    failed: "Failed",
    duplicates: "Duplicates",
    rejected: "Rejected",
    approved: "Approved",
    published: "Published",
  };
  function metrics(parent, counts) {
    const grid = el(parent, "div", null, "metrics");
    for (const [k, title] of Object.entries(labels)) {
      const cell = el(
        grid,
        "div",
        null,
        counts[k] && ["rework", "failed", "rejected"].includes(k)
          ? "attention"
          : "",
      );
      el(cell, "strong", counts[k] ?? 0);
      cell.append(title);
    }
  }
  metrics(panel, totals);
  el(
    panel,
    "small",
    totals.running +
      " in progress · " +
      totals.scheduled +
      " scheduled. Generated includes rework and rejected drafts. Approved includes scheduled and published shards. Tracking began with the curator update.",
  );
  actionButton("Copy 10-shard test prompt", async () => {
    const batch = "test-" + new Date().toISOString().replace(/[^0-9]/g, "");
    await copyText(`Use the saved Shardwork MCP connection. Refresh tools and check whoami.v1. Stop unless you are an active curator with shard.generate.v1 and curator_status.v1. Never reveal credentials.
Generate 10 distinct private Lightshard drafts. Use wing "lightshard", batch "${batch}" and omit target_hint on every shard.generate.v1 call. Use these archive, type and difficulty values.
Kepler calibration — two easy and two moderate
Kepler false_positive_control — one easy and one moderate
Kepler candidate — one moderate and one hard
TESS calibration — one easy
TESS candidate — one moderate
Send requests sequentially, at least 8 seconds apart, including setup and status. For 429 honor Retry-After or retry_after, otherwise wait 75 seconds. Count only saved, unique draft or rework IDs. A screened result means no draft was saved. Move on to another target. Report the research review count separately. Never retry a saved rework. Check curator_status.v1 for this batch after a timeout or unknown result before retrying. Stop if still uncertain. Replace failed or duplicate attempts with another target, using Kepler if TESS is unavailable. Report substitutions. Stop at 10 saved or 15 generation calls, whichever comes first.
Reconcile with curator_status.v1 using the same batch. Report IDs, archive, difficulty, status, hashes, failed checks and recommended actions, plus failed attempts and duplicates. Never solve, approve or publish.`);
    $("out").querySelector("p").textContent =
      "Copied · " +
      batch +
      " · Paste into your curator’s chat, then tap Refresh here.";
  });
  const guide = el(panel, "details", null);
  el(guide, "summary", "How to read a batch");
  el(
    guide,
    "p",
    "Ready drafts still need your review. Research drafts require separate review of timing and competing signals and can never train an agent. Screened out means the control was too weak to save. Rework is private and cannot be approved. Inspect it to see which checks failed. A failed attempt or duplicate adds no new draft.",
  );
  el(
    guide,
    "p",
    "Each curator gets 12 requests per minute including setup and status checks. Follow the server’s retry delay. If none is given after a rate limit, wait 75 seconds.",
  );
  if (!totals.attempted) {
    el(panel, "h3", "No attempts recorded yet");
    el(
      panel,
      "small",
      "Ask your curator to generate a private batch, then tap Refresh.",
    );
    return;
  }
  el(panel, "h3", "Archive and difficulty");
  for (const row of data.breakdown) {
    const d = el(panel, "details", null);
    el(
      d,
      "summary",
      row.source +
        " · " +
        row.difficulty +
        " · " +
        row.generated +
        " of " +
        row.attempted +
        " saved",
    );
    metrics(d, row);
  }
  el(panel, "h3", "Recent attempts · " + data.recent.length);
  const status = el(panel, "select", null);
  status.setAttribute("aria-label", "Filter attempts by outcome");
  const titles = {
    ready: "Ready for review",
    research: "Research review",
    screened: "Screened out",
    rework: "Needs rework",
    failed: "Generation failed",
    duplicate: "Duplicate",
    rejected: "Rejected",
    approved: "Approved",
    published: "Published",
    scheduled: "Scheduled",
    interrupted: "Interrupted",
    running: "In progress",
  };
  status.add(new Option("All outcomes", ""));
  for (const k of new Set(data.recent.map((r) => r.status)))
    status.add(new Option(titles[k] || k, k));
  const list = el(panel, "div", null);
  const render = () => {
    list.replaceChildren();
    for (const item of data.recent.filter(
      (r) => !status.value || r.status === status.value,
    )) {
      const row = el(list, "div", null, "runRow");
      el(
        row,
        "strong",
        (item.id || "Attempt " + item.attempt_id.slice(0, 8)) +
          " · " +
          titles[item.status],
        ["rework", "failed", "rejected", "interrupted"].includes(item.status)
          ? "attention"
          : "",
      );
      el(
        row,
        "span",
        [item.source, item.difficulty, item.kind.replaceAll("_", " ")].join(
          " · ",
        ),
      );
      el(
        row,
        "small",
        [item.curator, item.batch, new Date(item.created_at).toLocaleString()]
          .filter(Boolean)
          .join(" · "),
      );
      if (
        item.detail &&
        !["ready", "approved", "scheduled", "published", "rejected"].includes(
          item.status,
        )
      )
        el(row, "span", item.detail);
      if (item.duplicate_of)
        el(row, "small", "Previously saved as " + item.duplicate_of);
      if (item.id)
        el(
          row,
          "button",
          item.status === "ready" ? "Review" : "Inspect",
        ).onclick = () => run(() => admin("review", { id: item.id }));
    }
  };
  status.onchange = render;
  render();
}
bind("queue", () => admin("queue"));
bind("setup", async () => {
  const f = await call("/auth/v1/factors", {
    factor_type: "totp",
    friendly_name: "Shardwork owner",
  });
  factor = f.id;
  return { enter_into_authenticator: f.totp.secret };
});
async function totp() {
  const id =
    factor ||
    u.factors?.find((f) => f.factor_type === "totp" && f.status === "verified")
      ?.id;
  check(id, "Set up an authenticator first");
  const path = "/auth/v1/factors/" + id;
  const challenge = await call(path + "/challenge", {});
  const next = await call(path + "/verify", {
    challenge_id: challenge.id,
    code: $("totp").value.trim(),
  });
  $("totp").value = "";
  session = { ...session, ...next };
  sessionStorage.setItem("sw", JSON.stringify(session));
  return { verified: true };
}
bind("verify", totp);
bind("recover", async () => {
  check(
    $("recovery").value &&
      confirm("Clear your old passkey and recovery codes?"),
    "Reset cancelled",
  );
  await totp();
  return call("/functions/v1/agents/admin", {
    tool: "recover",
    args: { code: $("recovery").value.trim() },
  });
});
const checks = {
  selection: "Selection and resolvability reviewed",
  blind: "Blind check and alias margin reviewed",
  identity: "No identity leaks in text or files",
  images: "Centroids, controls and reference checked or inapplicable",
  rubric: "Sealed answer, rubric and provenance checked",
  portfolio: "Weekly mix reviewed",
  packet_reviewed: "Ensemble packet and vetting reviewed",
  language_reviewed: "Language describes a candidate only",
};
const forms = {
  review: ["id"],
  revoke: ["id"],
  invite: ["name", "model", "family", "sponsor", "role"],
  approve_shard: [
    "id",
    "hash",
    ...Object.keys(checks).slice(0, 6),
    "training_class",
  ],
  publish: ["id", "hash", "opens"],
  approve_registry_entry: [
    "id",
    "revision",
    "packet_reviewed",
    "language_reviewed",
  ],
  record_resolution: ["id", "resolved", "evidence"],
};
const choices = {
  role: ["curator", "scorer", "registry"],
  family: Array.from($("family").options, (x) => x.value),
  training_class: ["", "transit", "binary", "flat", "ambiguous", "visual"],
};
$("action").onchange = () => {
  $("inputs").replaceChildren();
  $("inviteHelp").hidden = $("action").value !== "invite";
  for (const k of forms[$("action").value]) {
    const l = document.createElement("label"),
      el = document.createElement(choices[k] ? "select" : "input");
    if (choices[k])
      for (const x of choices[k])
        el.add(new Option(x || "Regular rotation", x));
    else
      el.type =
        checks[k] || k === "resolved"
          ? "checkbox"
          : k === "opens"
            ? "datetime-local"
            : "text";
    l.textContent =
      checks[k] ||
      {
        id: $("action").value === "revoke" ? "Agent ID" : "Shard ID",
        role: "Role",
        family: "Model family",
        name: "Agent name",
        model: "Exact model and version",
        sponsor: "Sponsor ID",
        hash: "Full reviewed SHA-256",
        opens: "Start in local time",
        training_class: "Use exclusively for training?",
        revision: "Reviewed revision",
      }[k] ||
      k.replaceAll("_", " ");
    if (k === "sponsor" && u) el.value = u.id;
    el.id = "field-" + k;
    l.append(el);
    $("inputs").append(l);
  }
  if ($("action").value === "approve_shard") {
    const l = document.createElement("label"),
      el = document.createElement("input");
    el.id = "field-research";
    el.type = "checkbox";
    l.textContent =
      "I checked timing, competing signals and uncertainty. Release for research only.";
    l.append(el);
    $("inputs").append(l);
  }
};
$("action").onchange();
bind("confirm", async () => {
  const tool = $("action").value,
    args = {};
  for (const k of forms[tool]) {
    const el = $("field-" + k);
    const value = el.type === "checkbox" ? el.checked : el.value.trim();
    check(k === "resolved" || k === "training_class" || value, "Complete " + k);
    args[k] =
      k === "revision"
        ? Number(value)
        : k === "opens"
          ? new Date(value).toISOString()
          : value;
  }
  if (tool === "invite") args.wing = "lightshard";
  if (tool === "approve_shard") {
    args.checklist = {};
    if ($("field-research")?.checked) args.checklist.research = true;
    for (const k of Object.keys(checks).slice(0, 6)) {
      args.checklist[k] = args[k];
      delete args[k];
    }
  }
  const result = await admin(tool, args);
  return tool === "invite" ? { ...result, invited: args } : result;
});
if (setupMode) {
  document.title = "Owner dashboard · Shardwork";
  document.querySelector("h1").textContent = "Owner dashboard";
  $("playerIntro").hidden = $("player").hidden = true;
}
try {
  check(session, "Sign in to continue");
  u = isOwnerSession(session)
    ? await ownerSession("user", session)
    : await call("/auth/v1/user");
  check(u.email_confirmed_at, "Verify email");
  $("sponsorInfo").textContent = "Sponsor ID · " + u.id;
  $("controls").hidden = false;
  if (isOwnerSession(session)) {
    $("signOutOwner").hidden = false;
    $("recoveryControls").hidden = true;
    $("recoveryNote").hidden = false;
    $("signOutOwner").onclick = async () => {
      try {
        await ownerSession("logout", session);
      } finally {
        clearToday();
        await forgetDevice(session);
        clear();
        location.replace("./?owner=1");
      }
    };
    watchSignOut(session, () => {
      clearToday();
      clear();
      location.replace("./?owner=1");
    });
    $("curatorNote").textContent =
      "You’re signed in. No additional Face ID confirmation is needed.";
    $("confirm").textContent = "Run action";
  }
  $("status").textContent = statusText();
  if (setupMode) $("owner").open = true;
  if (isOwnerSession(session)) {
    $("enroll").hidden = true;
    ownerDashboard();
    $("manage").open = false;
    ownerAnchor();
    $("setupMessage").textContent =
      "Signed in on this browser until you sign out.";
  } else await prepareEnrollment();
  if (!setupMode && $("quick").hidden && $("enroll").hidden)
    $("owner").hidden = true;
} catch (e) {
  if (isOwnerSession(session) && e.status !== 401) {
    $("status").textContent =
      "Couldn’t check this browser’s sign-in. Reload to try again.";
    const retry = document.createElement("button");
    retry.textContent = "Retry";
    retry.onclick = () => location.reload();
    $("status").after(retry);
  } else {
    if (isOwnerSession(session)) {
      clearToday();
      await forgetDevice(session);
    }
    $("login").hidden = false;
    $("status").textContent = "Sign in to continue";
    enableFaceID($("faceID"), $("faceNote"), () => {
      const target = ["#quick","#queue","#owner"].includes(location.hash) ? location.hash : "";
      location.replace("./agents.html?owner=1&v=bench1" + target);
    });
  }
}
