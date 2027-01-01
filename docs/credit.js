import { captcha } from "./turnstile.js?v=2";
import { url, publishable } from "./config.js?v=beta1";
import { digest } from "./core.js";
export const storage = "sw-visitor-v1";
export const shardLabel = (r) =>
  "Shard " + (r.number ? String(r.number).padStart(3, "0") : r.id.slice(0, 8));
const $ = (id) => document.getElementById(id),
  pendingKey = "sw-pending-credit-v1";
let offered;
const recentKey = "sw-credit-receipts-v2";
const key = "sw-credit-device-v1",
  idleKey = "sw-visit-last",
  exitKey = "sw-visit-ended",
  idle = 1800000,
  rpc = "/rest/v1/rpc/sw_credit_device";
let current,
  retryAt = 0,
  ending = false,
  idleTimer,
  lastInput = Date.now(),
  channel;
const linkedReceipts = new Set();
// A verification link can open a second tab while a new reply is in progress.
// Adopt only the same visit, preserving the original tab's unsent text.
function resumeCredit(device, proof) {
  if (!device?.device || !proof || current || ending || proof !== identity() ||
      !Number.isFinite(device.until) || device.until <= Date.now()) return;
  if (device.remember) forget(sessionStorage);
  current = device;
  lastInput = Date.now();
  visitStore().setItem(key, JSON.stringify(current));
  visitStore().setItem(idleKey, String(lastInput));
  $("creditOffer").hidden = true;
  $("creditIdentity").textContent = "Checking research credit…";
  arm();
  refreshDevice();
}
function syncVerified(proof) {
  if (!("BroadcastChannel" in window) || !proof) return;
  channel?.close();
  channel = new BroadcastChannel("sw-visit-credit-" + proof);
  channel.onmessage = ({ data }) => {
    if (
      ending ||
      current ||
      proof !== identity() ||
      data?.remember ||
      !data?.device
    )
      return;
    resumeCredit(data, proof);
  };
}
// Remove obsolete saved plans without affecting verified credit or receipts.
for (const store of ["localStorage","sessionStorage"]) {
  try { window[store].removeItem("sw-pack-v1"); } catch {}
}
const visitKeys = [storage, recentKey, key, idleKey];
function read(store, k) {
  try {
    return JSON.parse(store.getItem(k));
  } catch {
    return null;
  }
}
export function visitStore() {
  return current?.remember ? localStorage : sessionStorage;
}
function forget(store) {
  for (const k of visitKeys) store.removeItem(k);
}
function migrate(src, dst) {
  for (const k of visitKeys) {
    const value = src.getItem(k);
    if (value !== null) dst.setItem(k, value);
    else dst.removeItem(k);
  }
  forget(src);
}
function randomProof() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
let fallback;
export function identity(create = false) {
  if (ending) throw Error("This visit ended. Reload before continuing.");
  let proof;
  try {
    proof = visitStore().getItem(storage);
  } catch {}
  if (!/^[0-9a-f]{64}$/.test(proof)) {
    if (!create) return fallback;
    proof = fallback || randomProof();
    try {
      visitStore().setItem(storage, proof);
      visitStore().setItem(idleKey, String(Date.now()));
    } catch {
      fallback = proof;
    }
  }
  $("endCredit").hidden = false;
  return proof;
}
function placeCredit(verified) {
  const grid = document.querySelector(".joinGrid");
  const group = [$("creditBar"), $("updatesLink"), $("creditHistory")];
  if (verified) grid.before(...group);
  else grid.after(...group);
}
function display(info) {
  if (!$("creditBar").classList.contains("verified")) placeCredit(true);
  $("creditBar").classList.add("verified");
  if ($("creditWarning")) $("creditWarning").hidden = true;

  $("creditDetail").textContent =
    info.masked +
    " · " +
    info.total +
    " contribution" +
    (info.total === 1 ? "" : "s");
  $("creditIdentity").textContent = info.remember
    ? "✓ Credit enabled · Remembered here"
    : "✓ Credit enabled · This visit";
  $("openMine").textContent = "My contributions";
  $("switchCredit").hidden = $("endCredit").hidden = false;
  $("endCredit").textContent = "Sign out";
}
function applied(info) {
  if (!Array.isArray(info.contributions) && !Array.isArray(info.credited))
    return;
  if (info.contributions) {
    linkedReceipts.clear();
    info.contributions.forEach((x) => linkedReceipts.add(x.receipt));
  }
  for (const id of info.credited || []) linkedReceipts.add(id);
  current.linked = info.contributions
    ? info.contributions.slice(0, 50).map((x) => x.receipt)
    : [...new Set([...(info.credited || []), ...(current.linked || [])])].slice(
        0,
        50,
      );
  visitStore().setItem(key, JSON.stringify(current));
  cache(recent().filter((r) => !linkedReceipts.has(r.receipt)));
}
function arm() {
  clearTimeout(idleTimer);
  if (!current) return;
  const end = current.remember ? current.until : Math.min(current.until, lastInput + idle);
  idleTimer = setTimeout(
    checkExpiry,
    Math.max(1, Math.min(end - Date.now(), 86400000)),
  );
}
function checkExpiry() {
  if (ending || !current) return;
  if (Date.now() >= current.until || (!current.remember && Date.now() >= lastInput + idle))
    return leave("expired");
  arm();
}
async function callDevice(action, extra = {}) {
  const c = current;
  if (!c || ending) throw Error("Please verify your email again.");
  const proof = identity();
  if (
    !proof ||
    (c.remember && read(localStorage, key)?.device !== c.device) ||
    Date.now() >= c.until
  ) {
    leave("expired");
    throw Error("Credit session ended.");
  }
  const data = await api(rpc, { action, proof, device: c.device, ...extra });
  if (ending || c !== current || read(visitStore(), key)?.device !== c.device)
    throw Error("Credit session changed.");
  if (data.expired) {
    leave("expired");
    throw Error("Credit session expired.");
  }
  c.until = Date.parse(data.expires);
  if (!Number.isFinite(c.until) || !data.masked)
    throw Error("Couldn’t confirm credit. Reopen My contributions.");
  visitStore().setItem(key, JSON.stringify(c));
  display(data);
  applied(data);
  return data;
}
async function refreshDevice() {
  if (!current) return;
  try {
    await callDevice("status");
  } catch {
    if (!current) return;
    $("creditIdentity").textContent = "Couldn’t verify this visit";
    $("creditDetail").textContent =
      "Retry in My contributions before submitting.";
  }
}
function onActivity(ev) {
  if (!ev.isTrusted || ending || current?.remember || $("participate").hidden)
    return;
  if (current && (Date.now() >= lastInput + idle || Date.now() >= current.until))
    return leave("expired");
  lastInput = Date.now();
  if (identity())
    try {
      sessionStorage.setItem(idleKey, String(lastInput));
    } catch {}
  arm();
  if (current && Date.now() > retryAt) {
    retryAt = Date.now() + 60000;
    callDevice("touch").catch(() => {
      retryAt = 0;
    });
  }
}
function install(data, proof) {
  if (data.remember) migrate(sessionStorage, localStorage);
  current = {
    device: data.device,
    remember: data.remember,
    until: Date.parse(data.expires),
  };
  visitStore().setItem(storage, proof);
  visitStore().setItem(key, JSON.stringify(current));
  lastInput = Date.now();
  visitStore().setItem(idleKey, String(lastInput));
  display(data);
  applied(data);
  arm();
}
function clearScreen(keepWork) {
  stopUpdates();
  $("creditHistory").hidden =
    $("creditOffer").hidden =
    $("saved").hidden =
      true;
  $("creditList").replaceChildren();
  $("creditForm").reset();
  $("creditCodeForm").reset();
  $("creditPrefs").reset();
  $("creditDetail").textContent = "";
  $("creditIdentity").textContent = "Ending visit…";
  $("creditSelection").replaceChildren();
  $("creditMessage").replaceChildren();
  $("creditStatus").replaceChildren();
  $("creditSaved").replaceChildren();
  $("creditTitle").textContent = "Your contributions";
  $("confirmCredit").onclick = null;
  $("confirmCredit").hidden = true;
  for (const id of keepWork ? ["creditEmail", "creditCode", "byline"] : ["reply", "prompt", "creditEmail", "creditCode", "byline"])
    $(id).value = "";
}
function leave(reason, remote = false) {
  if (ending) return;
  const c = current,
    proof = identity();
  if (!remote && reason !== "expired") {
    const n = recent().length;
    const unfinished =
      (!$("prompt").hidden && $("prompt").value.trim());
    if (
      (n || unfinished || $("reply").value.trim()) &&
      !confirm(
        (n
          ? n +
            " unlinked " +
            (n === 1 ? "reply" : "replies") +
            " may lose credit. "
          : "") +
          "This clears pending replies and prompts from this browser. Saved research and existing credit stay on file. Continue?",
      )
    )
      return;
  }
  ending = true;
  clearTimeout(idleTimer);
  clearScreen(reason === "expired");
  if (c && !remote && proof)
    api(rpc, { action: "logout", proof, device: c.device }, null, true).catch(
      () => {},
    );
  try {
    if (pending()?.proof === proof) localStorage.removeItem(pendingKey);
    if (c?.remember && read(localStorage, key)?.device === c.device)
      forget(localStorage);
    forget(sessionStorage);
    if (!remote && proof)
      localStorage.setItem(
        exitKey,
        JSON.stringify({ id: proof.slice(0, 16), at: Date.now() }),
      );
    if (reason !== "expired") sessionStorage.setItem("sw-credit-next", reason);
  } catch {}
  current = null;
  if (reason === "expired") {
    // Discard the verified identity and its receipts, never the work in progress.
    fallback = offered = undefined;
    channel?.close();
    linkedReceipts.clear();
    lastInput = Date.now();
    retryAt = 0;
    ending = false;
    placeCredit(false);
    $("creditBar").classList.remove("verified");
    $("creditIdentity").textContent = "Participating anonymously?";
    $("creditDetail").textContent = "Credit expired. Verify again to resume credit.";
    if ($("creditWarning")) $("creditWarning").hidden = false;
    $("openMine").textContent = "Enable attribution for your research";
    $("switchCredit").hidden = $("endCredit").hidden = true;
    $("endCredit").textContent = "Clear this device";
    return;
  }
  if (
    !$("participate").hidden ||
    location.hash === "#participate" ||
    !location.hash
  )
    location.reload();
  else addEventListener("hashchange", () => location.reload(), { once: true });
}
$("endCredit").onclick = () => leave("out");
$("switchCredit").onclick = () => leave("switch");
export async function submitCredited(proof, items) {
  if (ending) throw Error("Visit ended. Reload to continue.");
  if (!current) return null;
  if (!current.remember && Date.now() >= lastInput + idle) {
    leave("expired");
    throw Error("Credit expired. Please check attribution before submitting.");
  }
  if (proof !== identity())
    throw Error("Visit changed. Review the reply again.");
  const data = await callDevice("submit", { items });
  if (!Array.isArray(data.results) || !Array.isArray(data.credited))
    throw Error("Couldn’t confirm credit. Check your receipts.");

  return data.results;
}
function setupVisit() {
  try {
    const persistent = read(localStorage, key);
    if (persistent) forget(sessionStorage);
    else if (
      localStorage.getItem(storage) &&
      !sessionStorage.getItem(storage)
    ) {
      // Carry over existing anonymous work once, into this tab only.
      migrate(localStorage, sessionStorage);
    }
    current = persistent || read(sessionStorage, key);
    const prior = Number(visitStore().getItem(idleKey));
    const proof = identity();
    if (prior && proof) lastInput = prior;
    if (
      (current && (!proof || !current.until || Date.now() >= current.until)) ||
      (current && !current.remember && proof && Date.now() - lastInput >= idle)
    ) {
      leave("expired");
    }
    if (current) {
      for (const id of current.linked || []) linkedReceipts.add(id);
      $("creditIdentity").textContent = "Checking research credit…";
      $("openMine").textContent = "My contributions";
      $("switchCredit").hidden = $("endCredit").hidden = false;
      $("endCredit").textContent = "Sign out";
      refreshDevice();
    }
    const next = sessionStorage.getItem("sw-credit-next");
    sessionStorage.removeItem("sw-credit-next");
    if (next === "switch") setTimeout(() => $("openMine").click(), 0);
    if (next === "expired")
      $("creditDetail").textContent =
        "Visit ended. Verify again to resume credit.";
    if (next === "out")
      $("creditDetail").textContent = "Signed out. Previous credit is saved.";
    pending();
    if (!current) syncVerified(identity());
    addEventListener("storage", (ev) => {
      if (ending) return;
      if (
        ev.key === exitKey &&
        JSON.parse(ev.newValue || "null")?.id === identity()?.slice(0, 16)
      )
        leave("out", true);
      if (
        ev.key === key &&
        current?.remember &&
        read(localStorage, key)?.device !== current.device
      )
        leave("out", true);
      if (
        ev.key === key &&
        ev.newValue &&
        !current &&
        identity() === localStorage.getItem(storage)
      )
        resumeCredit(read(localStorage, key), identity());
    });
    addEventListener("pageshow", (e) => {
      if (!e.persisted) return;
      if (current && read(visitStore(), key)?.device !== current.device) return leave("expired", true);
      checkExpiry();
      if (current) refreshDevice();
    });
    for (const e of ["pointerdown", "keydown", "touchstart", "wheel"])
      addEventListener(e, onActivity, { passive: true });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) checkExpiry();
    });
    arm();
  } catch {
    $("creditDetail").textContent = "Enable browser storage to keep credit.";
  }
}

async function api(path, data, bearer, keepalive = false) {
  const headers = { apikey: publishable, "Content-Type": "application/json" };
  if (bearer) headers.Authorization = "Bearer " + bearer;
  const res = await fetch(url + path, {
    headers,
    method: data ? "POST" : "GET",
    body: data ? JSON.stringify(data) : undefined,
    credentials: "omit",
    keepalive,
    signal: AbortSignal.timeout(18000),
  });
  if (!res.ok)
    throw Error(
      data?.action === "submit"
        ? "Check the receipt before trying again."
        : res.status === 429
          ? "Too many requests. Wait before trying again."
          : path.endsWith("/verify")
            ? "Invalid or expired verification. Request a fresh email."
            : "Couldn’t complete this step. Your research reply is still saved.",
    );
  return res.json();
}
function show(title, text) {
  $("creditHistory").hidden = false;
  $("creditPrefs").hidden = true;
  $("prefStatus").textContent = "";
  $("creditTitle").textContent = title;
  $("creditMessage").textContent = text;
  $("creditList").replaceChildren();
  $("confirmCredit").hidden = true;
  $("creditHistory").focus();
}
$("closeCredit").onclick = () => {
  stopUpdates();

  $("creditHistory").hidden = true;
  $("byline").value = "";
  $("newsOpt").checked = false;
  $("creditList").replaceChildren();
  if ($("creditOffer").previousElementSibling === $("creditHistory"))
    $("creditOffer").hidden = true;
  $("creditTitle").textContent = "Your contributions";
  $("creditMessage").textContent = "";
  $("confirmCredit").onclick = null;
};
function pending() {
  try {
    const p = JSON.parse(localStorage.getItem(pendingKey));
    if (p?.until > Date.now() && p.receipt && p.number) return p;
    localStorage.removeItem(pendingKey);
  } catch {}
}
async function verify(p, proof, body) {
  if (
    !proof ||
    !p ||
    JSON.stringify(pending()?.ids) !== JSON.stringify(p.ids) ||
    pending()?.receipt !== p.receipt ||
    pending()?.hash !== p.hash ||
    pending()?.proof !== proof ||
    current ||
    ending
  )
    throw Error(
      "Reopen the latest email in the browser that submitted this reply.",
    );
  // Keep the temporary verification session in memory and out of app sign-in.
  const auth = await api("/auth/v1/verify", { ...body, type: "email" });
  if (!auth.access_token)
    throw Error("Please request a fresh verification link.");
  const user = await api("/auth/v1/user", null, auth.access_token);
  if (
    !user.email_confirmed_at ||
    !user.email ||
    (await digest(user.email.trim().toLowerCase())) !== p.hash
  )
    throw Error("Email mismatch. Check the address and request another link.");
  const ids = p.ids ?? [p.receipt];
  if (ending || current || pending()?.proof !== proof)
    throw Error("Visit changed. Please verify again.");
  const linked = await api(
    rpc,
    { action: "connect", proof, received: ids, remember: !!p.remember },
    auth.access_token,
  );
  if (
    !linked.device ||
    !linked.masked ||
    !Array.isArray(linked.contributions) ||
    ids.some((x) => !linked.contributions.some((item) => item.receipt === x))
  )
    throw Error("Credit could not be confirmed. Keep your receipts.");
  if (ending || current || pending()?.proof !== proof) {
    api(
      rpc,
      { action: "logout", proof, device: linked.device },
      null,
      true,
    ).catch(() => {});
    return;
  }
  install(linked, proof);
  if (!linked.remember) {
    syncVerified(proof);
    channel?.postMessage(current);
  }
  $("creditCode").value = "";
  if (ids.length)
    $("creditSaved").textContent = "Credit linked to " + linked.masked + ".";
  if (pending()?.receipt === p.receipt) localStorage.removeItem(pendingKey);
  $("creditOffer").hidden = true;
  $("creditEmail").value = "";
  renderHistory(
    linked,
    ids.length === 1 ? "Email verified · " + shardLabel(p) : "My contributions",
    ids.length,
  );
}
function recent() {
  try {
    return JSON.parse(visitStore().getItem(recentKey) || "[]").filter(
      (x) => x.until > Date.now(),
    );
  } catch {
    return [];
  }
}
function cache(items) {
  try {
    visitStore().setItem(recentKey, JSON.stringify(items.slice(0, 50)));
  } catch {}
}
const labels = {
  transit: "Possible dips",
  "no-transit": "No clear dips",
  uncertain: "Inconclusive",
  variable: "Possible brightness change",
  "transient-outburst": "Possible outburst",
  "no-change": "No clear change",
  artifact: "Possible image defect",
};
function renderHistory(linked, title, n) {
  const list = linked.contributions;
  const alerts = list.filter((x) => x.news).length;
  show(
    title,
    (n ? n + " " + (n === 1 ? "reply linked. " : "replies linked. ") : "") +
      (alerts ? alerts + " new review updates. " : "") +
      (list.length
        ? "Your private contributions. A receipt records participation. Scientific recognition requires independent review."
        : "No contributions linked yet."),
  );
  for (const item of list) {
    const li = document.createElement("li"),
      line = document.createElement("strong");
    const state =
      {
        rechecking: "Under review",
        explained: "Review complete",
        candidate: "Published candidate",
        confirmed: "Confirmed",
      }[item.stage] ||
      (item.received >= item.goal ? "Reply goal reached" : "Gathering replies");
    line.textContent =
      (item.news ? "New · " : "") +
      shardLabel(item) +
      " · " +
      (labels[item.verdict] || "Brightness review");
    li.append(line, document.createElement("br"), state);
    if (item.catalog)
      li.append(
        " · Catalog comparison available (" +
          item.catalog.category +
          ", " +
          item.catalog.relation +
          ")",
      );
    if (item.title) {
      const a = document.createElement("a");
      a.href = "#candidates";
      a.textContent = item.title;
      li.append(" · ", a);
    }
    li.append(
      document.createElement("br"),
      new Date(item.saved).toLocaleDateString() + " · Receipt " + item.receipt,
    );
    $("creditList").append(li);
  }
  $("creditPrefs").hidden = false;
  $("byline").value = linked.byline || "";
  $("newsOpt").checked = !!linked.alerts;
  $("creditHistory").scrollIntoView({ block: "start" });
  watchUpdates(linked);
}
$("creditPrefs").onsubmit = async (e) => {
  e.preventDefault();
  const btn = $("creditPrefs").querySelector("button");
  btn.disabled = true;
  try {
    const prefs = {
      byline: $("byline").value.trim(),
      alerts: $("newsOpt").checked,
    };
    if (!/^[\p{L}\p{N} ._'-]{0,48}$/u.test(prefs.byline))
      throw Error("Use a name or nickname without contact details.");
    const saved = await callDevice("prefs", { prefs });
    if ((saved.byline || "") !== prefs.byline || saved.alerts !== prefs.alerts)
      throw Error("Could not verify preferences.");
    $("prefStatus").textContent = "Preferences saved.";
    watchUpdates(saved);
  } catch (err) {
    $("prefStatus").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
};
export function creditLink(token) {
  const p = pending();
  if (
    !p?.proof ||
    !token ||
    current ||
    (identity() && identity() !== p.proof)
  ) {
    show(
      "Open the original browser",
      "Use this link in the browser where you requested credit, or enter the email code in the original tab. If you were signing in, use the code there.",
    );
    return;
  }
  show(
    p.ids?.length === 0 ? "Open My contributions" : "Verify your contribution",
    p.ids?.length === 0
      ? "Confirm to view your private contribution history."
      : p.ids?.length > 1
        ? "Link " +
          p.ids.length +
          " selected replies to your account? " +
          p.names.join(", ")
        : "Link your email to " +
          shardLabel(p) +
          "? Check the receipt before continuing. " +
          p.receipt,
  );
  $("creditMessage").append(
    p.remember
      ? " This device will remember your credit for 30 days."
      : " Credit will apply to new replies during this visit.",
  );
  const btn = $("confirmCredit");
  btn.hidden = false;
  btn.textContent =
    p.ids?.length === 0 ? "Open my history" : "Verify and link contributions";
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await verify(p, p.proof, { token_hash: token });
      btn.onclick = null;
    } catch (e) {
      $("creditMessage").textContent = e.message;
    } finally {
      btn.disabled = false;
    }
  };
}
$("openMine").onclick = async () => {
  if (current) {
    try {
      const data = await callDevice("history");
      renderHistory(data, "My contributions", 0);
      if (recent().length) offerCredit([], identity());
      else $("creditOffer").hidden = true;
    } catch (e) {
      $("creditDetail").textContent = e.message;
    }
    return;
  }
  const proof = identity(true);
  if (fallback) {
    show(
      "Storage unavailable",
      "Enable browser storage to verify your contributions.",
    );
    return;
  }
  offerCredit([], proof);
  $("creditOffer").scrollIntoView({ block: "nearest" });
  $("creditEmail").focus({ preventScroll: true });
};
export function offerCredit(value, proof) {
  const records = Array.isArray(value) ? value : [value],
    r = records[0];
  const details = $("creditOffer"),
    selection = $("creditSelection");
  if (ending || proof !== identity()) return;
  const fresh = records.filter(
    (x) => x.receipt && !linkedReceipts.has(x.receipt),
  );
  if (r)
    $("creditSaved").textContent =
      current && records.length > fresh.length
        ? records.length -
          fresh.length +
          " credited · " +
          ($("creditDetail").textContent.split(" · ")[0] || "My contributions")
        : "";
  if (r) $("saved").after(details);
  else (current ? $("creditHistory") : $("creditBar")).after(details);
  const all = [
    ...new Map(
      [
        ...fresh.map((x) => ({
          number: x.number,
          receipt: x.receipt,
          kind: x.kind,
          verdict: x.verdict,
          until: Date.now() + 7 * 86400000,
        })),
        ...recent(),
      ].map((x) => [x.receipt, x]),
    ).values(),
  ].slice(0, 50);
  cache(all);
  const key = (offered = r?.receipt || "history");
  details.hidden = !!r && !fresh.length;
  if (details.hidden) return;
  const lead =
    r &&
    !r.catalog &&
    ["transit", "transient-outburst", "variable"].includes(r.verdict);
  details.querySelector("summary").textContent = !r
    ? "My contributions · Email verification"
    : records.length > 1
      ? "Get credit for these replies (optional)"
      : lead
        ? "Get credit for this lead (optional)"
        : "Get credit for this review (optional)";
  details.open = !r;
  $("creditForm").hidden = !!current;
  $("claimSelected").hidden = !current;
  $("creditForm").reset();
  $("creditCode").value = "";
  $("creditReason").textContent =
    (!r
      ? "Open your private history. You can also select recent contributions below. "
      : "Verify once to link selected replies, including results with no clear signal. ") +
    "After verification, new replies get credit automatically. Your email stays private. Skip this to remain anonymous.";
  selection.replaceChildren();
  const checks = [];
  if (current) {
    details.querySelector("summary").textContent = "Check earlier replies";
    $("creditReason").textContent =
      "Only select your own earlier replies. Previously linked credit stays with its verified contributor.";
  }
  if (all.length > 1 || !r || current) {
    const group = document.createElement("details"),
      summary = document.createElement("summary");
    if (all.length) {
      group.append(summary);
      group.open = !!current;
      const counter = () =>
        (summary.textContent =
          checks.filter((t) => t.check.checked).length +
          " of " +
          all.length +
          " selected · Choose replies");
      const selectAll = document.createElement("button");
      selectAll.type = "button";
      selectAll.textContent = "Select all";
      selectAll.onclick = () => {
        for (const x of checks) x.check.checked = true;
        counter();
      };
      group.append(selectAll);
      for (const item of all) {
        const label = document.createElement("label"),
          check = document.createElement("input");
        check.type = "checkbox";
        check.checked =
          !current && fresh.some((x) => x.receipt === item.receipt);
        check.onchange = counter;
        label.className = "checkRow";
        label.append(
          check,
          shardLabel(item) + " · " + (labels[item.verdict] || "Review"),
        );
        checks.push({ item, check });
        group.append(label);
      }
      counter();
      selection.append(group);
    }
  }
  $("creditStatus").textContent = "";
  $("creditCodeForm").hidden = true;
  const email = $("creditEmail");
  let sent;
  $("keepCredit").onchange = () => {
    if (sent) {
      sent.remember = $("keepCredit").checked;
      if (pending()?.proof === proof)
        localStorage.setItem(pendingKey, JSON.stringify(sent));
    }
  };
  email.oninput = () => {
    $("creditCodeForm").hidden = true;
    sent = null;
  };
  $("claimSelected").onclick = async () => {
    const ids = checks
      .filter((x) => x.check.checked)
      .map((x) => x.item.receipt);
    if (!ids.length) {
      $("creditStatus").textContent = "Choose your replies first.";
      return;
    }
    $("claimSelected").disabled = true;
    try {
      const data = await callDevice("claim", { received: ids });
      details.hidden = true;
      renderHistory(data, "My contributions", ids.length);
    } catch (e) {
      $("creditStatus").textContent =
        "Couldn’t link the selection. Check My contributions for existing credit.";
    } finally {
      $("claimSelected").disabled = false;
    }
  };
  $("creditForm").onsubmit = async (ev) => {
    ev.preventDefault();
    const selected = checks.length
      ? checks.filter((x) => x.check.checked).map((x) => x.item)
      : fresh;
    if (r && !selected.length) {
      $("creditStatus").textContent = "Choose at least one reply.";
      return;
    }
    const address = email.value.trim().toLowerCase();
    email.readOnly = $("sendCredit").disabled = true;
    $("creditStatus").textContent = "Requesting your link…";
    try {
      if (current || ending || identity() !== proof)
        throw Error("Use the original browser with site storage enabled.");
      const remember = $("keepCredit").checked;
      const hash = await digest(address);
      const verification = await captcha($("creditForm"));
      if (key !== offered || details.hidden) return;
      await api(
        "/auth/v1/otp?redirect_to=" +
          encodeURIComponent(new URL("./", location.href).href),
        { email: address, create_user: true, ...verification },
      );
      sent = {
        hash,
        proof,
        remember,
        number: selected[0]?.number || "history",
        receipt: selected[0]?.receipt || "history",
        names: selected.map(shardLabel),
        ids: selected.map((x) => x.receipt),
        until: Date.now() + idle,
      };
      if (ending || current || identity() !== proof) return;
      syncVerified(proof);
      localStorage.setItem(pendingKey, JSON.stringify(sent));
      $("creditCode").value = "";
      $("creditCodeForm").hidden = false;
      $("creditStatus").textContent =
        "Check your email. Open the link in this browser or enter the code here. Use only the latest message.";
    } catch (e) {
      $("creditStatus").textContent = e.message;
    } finally {
      email.readOnly = $("sendCredit").disabled = false;
    }
  };
  $("creditCodeForm").onsubmit = async (ev) => {
    ev.preventDefault();
    $("redeemCredit").disabled = true;
    $("creditStatus").textContent = "Checking your code…";
    try {
      await verify(sent, proof, {
        email: email.value.trim().toLowerCase(),
        token: $("creditCode").value.trim(),
      });
    } catch (e) {
      $("creditStatus").textContent = e.message;
    } finally {
      $("creditCode").value = "";
      $("redeemCredit").disabled = false;
    }
  };
}

let poll;
function stopUpdates() {
  clearInterval(poll);
  $("updatesLink").hidden = true;
  $("updatesLink").onclick = null;
}
function watchUpdates(history) {
  stopUpdates();
  if (!history.alerts || !current) return;
  const token = current;
  const phase = (x) =>
    x.stage || ((x.received || 0) >= (x.goal || 3) ? "complete" : "pending");
  const known = new Map(
    history.contributions.map((item) => [item.receipt, phase(item)]),
  );
  poll = setInterval(async () => {
    if (
      document.hidden ||
      !current ||
      token !== current ||
      !$("updatesLink").hidden
    )
      return;
    try {
      const next = await callDevice("history");
      if (token !== current) return;
      const changed = next.contributions.filter(
        (item) => item.news || known.get(item.receipt) !== phase(item),
      );
      if (!changed.length) return;
      changed.forEach((x) => (x.news = true));
      const open = $("updatesLink");
      open.hidden = false;
      open.textContent =
        "Research updates · " + changed.length + " · View changes →";
      open.onclick = (ev) => {
        ev.preventDefault();
        renderHistory(next, "My contributions", 0);
      };
    } catch {
      stopUpdates();
      $("prefStatus").textContent =
        "Updates paused. Verify your email again for the latest status.";
    }
  }, 300000);
}

// Refresh the anonymous copy on cached pages before applying signed-in state.
$("creditIdentity").textContent = "Participating anonymously?";
$("openMine").textContent = "Enable attribution for your research";
setupVisit();
