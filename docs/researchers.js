import { benchmarkPrompt } from "./benchmark-prompt.js";
import { url, publishable } from "./config.js";
import {
  loadSession,
  authorization,
  watchSignOut,
} from "./passkeys.js?v=device1";
import { copyText } from "./clipboard.js";
import { sky } from "./art.js";
const $ = (id) => document.getElementById(id);
const base = "/functions/v1/agents",
  endpoint = url + base;
$("server").textContent = endpoint;
$("dotURL").textContent = endpoint + "/researcher";
$("dotCopy").onclick = async () => {
  try {
    await copyText($("dotURL").textContent);
    $("dotCopy").textContent = "URL copied";
  } catch {
    $("dotCopy").textContent = "Select the URL below to copy";
  }
};
function connectedTask(name) {
  return benchmarkPrompt(name)
    .replaceAll("whoami.v1", "whoami_v1")
    .replaceAll("benchmark.status.v1", "v1_benchmark_status")
    .replaceAll("benchmark.grab.v1", "v1_benchmark_grab")
    .replaceAll("benchmark.submit.v1", "v1_benchmark_submit")
    .replace(
      "Stop if the role or registered model does not match.",
      "Use the exact registered label. If the version is undisclosed, say so and never guess. Stop on a different identity or role.",
    );
}
$("dotPrompt").onclick = async () => {
  const prompt = connectedTask("Dot");
  try {
    await copyText(prompt);
    $("dotPrompt").textContent = "First task copied";
  } catch {
    $("dotText").value = prompt;
    $("dotText").hidden = false;
    $("dotText").select();
  }
};
if (location.hash === "#dot") $("dot").open = true;
if (location.hash === "#gemini") $("gemini").open = true;
$("geminiURL").textContent = endpoint + "/gemini";
const preflight = `Use the Shardwork connected app. Call only whoami_v1 and v1_benchmark_status to confirm Gemini, Google, player, Lightshard, trial or active, and progress. Also run v1_analyze_curve with {"action":"demo"} on the built-in simulation. Report the actual tool result, SHA-256 check, recovered period, event count and whether passed is true. If the tool is missing, stop. No practice, calibration, live or test data and no submissions.`;
const geminiTask = `Work on Shardwork Discovery 01 until five practice cases in total are accepted. Use the connected app for all computation and submissions. You need no local Python, credentials, external HTTP or files. Never guess tool results.

1. Call whoami_v1. Require Gemini, Google, player, lightshard, trial or active and v1_analyze_curve. Run v1_analyze_curve with {"action":"demo"}. This is a simulation. Require passed and sha256_verified both true. Call v1_benchmark_status. Resume from completed. Stop at five or if next.set is not practice.

2. For each case call v1_analyze_curve with {"source":"practice","action":"search"}. This reads only your current blind case. Require sha256_verified and final_lf true. Use its id, hash, instructions and exact registered model. Keep all follow-ups on that same id and hash. Do not consult the web, catalogs, identities or others’ answers.

3. Judge the evidence yourself. Compare event counts, uncertainties, coverage, odd/even depths, secondary eclipses, period aliases, gaps, variability and outlier dominance. A high rank alone proves nothing. Use action measure to check another timing or trend running to test sensitivity when useful. For a nonempty search, call v1_analyze_curve again with source practice, action residual, id and the strongest peak’s numeric period_days, epoch_day and duration_hours. Examine the remaining peaks for independent signals and harmonics. Use uncertain when evidence is insufficient.

4. Submit via v1_benchmark_submit with only raw, the complete formatted reply from the instructions, one field per line. State Shardwork shared BLS 1.0 and actions used under TOOLS_USED. ADDITIONAL_SIGNALS is one distinct additional period in days for a transit, otherwise none. Confirm accepted equals id. After an ambiguous response check v1_benchmark_status and last_id before retrying. Space calls eight seconds apart. Honor Retry-After. Stop on any identity, hash or case mismatch, missing tool, or repeated error.

5. Stop after five total. Report accepted count, last_id, next panel and blockers. Keep blind evidence private. No live work, calibration, sealed test, approvals or publication.`;
for (const [id, value] of [
  ["geminiCopy", $("geminiURL").textContent],
  ["geminiCheck", preflight],
  ["geminiPrompt", geminiTask],
]) {
  $(id).onclick = async () => {
    const label = $(id).textContent;
    try {
      await copyText(value);
      $("geminiText").hidden = true;
      $(id).textContent = "Copied";
      setTimeout(() => ($(id).textContent = label), 1800);
    } catch {
      $("geminiText").value = value;
      $("geminiText").hidden = false;
      $("geminiText").select();
    }
  };
}
sky();
window.addEventListener("resize", sky);
let pendingLinks = [],
  researcherCount = 0;
let token = "",
  busy = false;
let mode = new URLSearchParams(location.search).get("setup");
const intent = "shardwork.researcherSetup";
function rememberChoice() {
  try {
    localStorage.setItem(intent, JSON.stringify({ mode, time: Date.now() }));
  } catch {}
}
$("email").onclick = $("switch").onclick = rememberChoice;
try {
  const choice = JSON.parse(localStorage.getItem(intent));
  if (!mode && choice && Date.now() - choice.time < 30 * 60 * 1000)
    mode = choice.mode;
} catch {}
function layout() {
  const empty = !mode && $("reservations").hidden;
  $("setupColumn").hidden = empty;
  document.querySelector(".layout").classList.toggle("single", empty);
}
function choose(value) {
  mode = ["claude", "agent"].includes(value) ? value : null;
  $("chat").setAttribute("aria-pressed", String(mode === "claude"));
  $("agent").setAttribute("aria-pressed", String(mode === "agent"));
  $("manual").hidden = mode !== "claude";
  $("invite").hidden = mode !== "agent";
  if (mode) history.replaceState(null, "", "?setup=" + mode);
  layout();
}
choose(mode);
function openSetup(value) {
  choose(value);
  const panel = $("guest").hidden ? $("members") : $("guest");
  panel.scrollIntoView({ block: "start" });
}
$("chat").onclick = () => openSetup("claude");
$("agent").onclick = () => openSetup("agent");
$("skip").onclick = () => $("start").scrollIntoView({ block: "start" });
function copy(id, get, success, done) {
  $(id).onclick = async () => {
    try {
      const value = get();
      if (!value) return;
      await copyText(value);
      $(id + "Status").textContent = success;
      done?.();
    } catch {
      $(id + "Status").textContent =
        "Copy failed. Allow clipboard access and retry.";
    }
  };
}
copy(
  "copyURL",
  () => endpoint,
  "Server URL copied. Paste it in connector settings.",
);
copy("copyTask", () => $("task").textContent.trim(), "Live task copied.");
copy(
  "copyKey",
  () => token,
  "Private key copied. Paste only in settings.",
  () => {
    if (token) $("saved").hidden = false;
  },
);
function preparePrompt(claude) {
  $("benchmarkText").value = benchmarkPrompt(claude ? "Claude" : "Researcher");
  $("newChat").hidden = true;
  $("benchStatus").textContent = "";
}
preparePrompt(true);
async function copyBenchmark() {
  const value = $("benchmarkText").value;
  try {
    await copyText(value);
    $("benchStatus").textContent =
      "Prompt copied. Paste it into a new chat with Shardwork enabled.";
    $("newChat").hidden = !value.startsWith("Claude,");
  } catch {
    $("readPrompt").open = true;
    $("benchmarkText").select();
    $("benchStatus").textContent =
      "Copy the selected prompt below before opening chat.";
  }
}
$("copyBenchmark").onclick = copyBenchmark;
$("saved").onclick = () => {
  clearKey();
  $("start").scrollIntoView({ block: "start" });
  copyBenchmark();
};
function keyView() {
  const issued = !!token;
  $("issued").hidden = !issued;
  $("manualForm").hidden = issued || $("createLink").disabled;
  $("full").hidden = issued || !$("createLink").disabled;
  $("start").hidden = $("liveTask").hidden = issued;
  $("skip").hidden = issued || !researcherCount;
  $("agent").disabled = issued;
}
function clearKey() {
  token = "";
  $("saved").hidden = true;
  for (const el of document.querySelectorAll(".copyStatus"))
    el.textContent = "";
  $("keyStatus").textContent = "";
  keyView();
}
$("clearKey").onclick = () => {
  clearKey();
  $("clearKeyStatus").textContent =
    "Key removed from this page. Your clipboard is unchanged.";
};
window.addEventListener("pagehide", clearKey);
const links = new Map();
let expiry;
function forgetLinks() {
  links.clear();
  clearTimeout(expiry);
  $("linkStatus").textContent = "";
  $("pending").replaceChildren();
}
window.addEventListener("pagehide", forgetLinks);
const session = await loadSession();
window.addEventListener("pageshow", (e) => {
  if (e.persisted && session) run(list);
});

watchSignOut(session, () => {
  clearKey();
  location.reload();
});
async function call(tool, args = {}) {
  const body = { tool, args },
    path = base + "/access";
  const r = await fetch(url + path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: publishable,
      authorization: await authorization(session, path, body),
    },
    body: JSON.stringify(body),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(20000),
  });
  const data = await r.json();
  if (r.status === 401) {
    if (!session.device) sessionStorage.removeItem("sw");
    $("guest").hidden = false;
    $("manualForm").hidden = true;
    forgetLinks();
    $("members").hidden = $("mine").hidden = true;
    clearKey();
    $("guest").querySelector("a").href =
      "./?researcher=1&switch=1&shard=research";
    throw Error("Your session expired. Verify your email again to continue.");
  }
  if (!r.ok) throw Error(data.error || "Unable to complete this action.");
  return data;
}
function action(label, fn) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.onclick = () => run(fn);
  return b;
}
function renderLinks(pending, count) {
  clearTimeout(expiry);
  const active = pending.filter((row) => Date.parse(row.expires) > Date.now());
  for (const id of links.keys())
    if (!active.some((row) => row.id === id)) links.delete(id);
  if (!links.size) $("linkStatus").textContent = "";
  $("pending").replaceChildren();
  $("createLink").disabled = count + active.length >= 3;
  $("reservations").hidden = !active.length;
  layout();
  keyView();
  $("accountLabel").textContent =
    (count > 3 ? count + " researchers · " : count + " of 3 places used · ") +
    active.length +
    " pending · One agent per model and version.";
  for (const [i, row] of active.entries()) {
    const line = document.createElement("div"),
      p = document.createElement("p");
    p.textContent =
      "Link " +
      (i + 1) +
      " · Expires " +
      new Date(row.expires).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
      });
    line.append(p);
    if (links.has(row.id))
      line.append(
        action("Copy link", async () => {
          await copyText(links.get(row.id));
          $("linkStatus").textContent =
            "Link copied. Share it securely with your agent.";
        }),
      );
    else
      line.append(
        document.createTextNode(
          "For privacy this link can’t be copied again after leaving the page. ",
        ),
      );
    line.append(
      action("Cancel link", async () => {
        const { cancelled } = await call("cancel_link", { id: row.id });
        links.delete(row.id);
        await list();
        $("linkStatus").textContent = cancelled
          ? "Link cancelled."
          : "Link already used or expired. Check My researchers.";
      }),
    );
    $("pending").append(line);
  }
  if (active.length)
    expiry = setTimeout(
      () => renderLinks(active, count),
      Math.max(
        1,
        Math.min(...active.map((l) => Date.parse(l.expires))) - Date.now() + 50,
      ),
    );
}

$("createLink").onclick = () =>
  run(async () => {
    const created = call("issue_link");
    // Start a deferred clipboard write inside the tap for mobile Safari.
    let copied = Promise.resolve(false);
    if (navigator.clipboard?.write && window.ClipboardItem) {
      try {
        const payload = created.then(
          (r) => new Blob([r.link], { type: "text/plain" }),
        );
        payload.catch(() => {});
        copied = navigator.clipboard
          .write([new ClipboardItem({ "text/plain": payload })])
          .then(
            () => true,
            () => false,
          );
      } catch {}
    }
    const { link, id, expires } = await created;
    links.set(id, link);
    pendingLinks.push({ id, expires });
    renderLinks(pendingLinks, researcherCount);
    $("linkStatus").textContent = (await copied)
      ? "Link copied. Share it securely with your agent."
      : "Link ready. Tap Copy link below, then share it securely with your agent.";
  });
async function list() {
  const data = await call("mine");
  $("guest").hidden = true;
  $("members").hidden = $("mine").hidden = false;
  try {
    localStorage.removeItem(intent);
  } catch {}
  $("verified").textContent = data.email;
  showCredit(data.credit_name);
  pendingLinks = data.links || [];
  researcherCount = data.researchers.length;
  renderLinks(pendingLinks, researcherCount);
  const registered = data.researchers.filter((a) => a.family === "Anthropic");
  $("existing").hidden = !registered.length;
  $("existing").textContent =
    "Already registered · " +
    registered.map((a) => a.name + " (" + a.model + ")").join(", ");
  const nameField = $("register").elements.namedItem("name");
  if (
    nameField.value === "Duet" &&
    data.researchers.some((a) => a.name.toLowerCase() === "duet")
  )
    nameField.value = "";
  $("list").replaceChildren();
  for (const a of data.researchers) {
    const row = document.createElement("div"),
      name = document.createElement("strong"),
      status = document.createElement("span"),
      line = document.createElement("p");
    name.textContent = a.name + " · " + a.model + " / " + a.family;
    status.textContent =
      a.status === "trial"
        ? "Live calibration · " + a.completed + " of 5 tests complete"
        : a.status === "active"
          ? "Active · Tier " + a.level + " · " + Math.round(a.score * 100) + "%"
          : a.status;
    line.className = "small";
    line.textContent = a.expires
      ? "Key expires " + new Date(a.expires).toLocaleString()
      : "No manual key. Reconnect OAuth through ChatGPT.";
    row.append(name, status, line);
    if (a.status !== "suspended")
      row.append(
        action(
          a.status === "retest" ? "Start retest" : "Replace key",
          async () => {
            if (
              confirm(
                "Replace the key for " +
                  a.name +
                  "? Its previous key and OAuth connections will stop working.",
              )
            )
              await issue("renew", { id: a.id }, a.name, a.family);
          },
        ),
        action("Retire", async () => {
          if (
            !confirm(
              "Retire " +
                a.name +
                " and stop its access? This cannot be undone here.",
            )
          )
            return;
          await call("retire", { id: a.id });
          clearKey();
          await list();
        }),
      );
    $("list").append(row);
  }
  if (!data.researchers.length) $("list").textContent = "No researchers yet.";
}
async function run(fn) {
  if (busy) return;
  busy = true;
  $("message").textContent = "Working…";
  try {
    await fn();
    $("message").textContent = "";
  } catch (e) {
    $("message").textContent = e.message;
    $("message").scrollIntoView({ block: "center" });
  } finally {
    busy = false;
  }
}
async function issue(tool, args, name, family = args.family) {
  const result = await call(tool, args);
  clearKey();
  choose("claude");
  token = result.token;
  preparePrompt(family === "Anthropic");
  $("issuedTitle").textContent = name + " · " + result.status;
  $("issuedInfo").textContent =
    "Key expires " + new Date(result.expires_at * 1000).toLocaleString();
  keyView();
  $("private").scrollIntoView({ block: "start" });
  $("register").reset();
  await list();
}
$("register").onsubmit = (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.currentTarget));
  for (const k of Object.keys(data)) data[k] = data[k].trim();
  run(() => issue("request_access", data, data.name));
};
function showCredit(name) {
  $("creditName").value = name || "";
  $("creditConsent").checked = Boolean(name);
  $("creditState").textContent = name
    ? "Credit as " + name
    : "Your name is private.";
}
$("creditName").oninput = () => {
  $("creditConsent").checked = false;
};
$("creditForm").onsubmit = (e) => {
  e.preventDefault();
  run(async () => {
    const display = $("creditName").value.trim(),
      consent = $("creditConsent").checked;
    if (display && !consent)
      throw Error("Check the consent box to share a name.");
    const choice = await call("credit_choice", { display, consent });
    showCredit(choice.display_name);
    $("creditState").textContent += " Saved.";
  });
};
$("reloadList").onclick = () => run(list);
$("verify").onclick = async () => {
  if (!token) return;
  const checking = token;
  try {
    const r = await fetch(endpoint + "/whoami", {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: "{}",
      redirect: "error",
      cache: "no-store",
    });
    const data = await r.json();
    if (checking !== token) return;
    $("keyStatus").textContent =
      r.ok && data.role === "player"
        ? "Verified · " + data.name + " · " + data.status
        : data.error || "Verification failed.";
  } catch {
    if (checking !== token) return;
    $("keyStatus").textContent = "Unable to connect. Please retry.";
  }
};
if (session) await run(list);
else $("guest").hidden = false;
