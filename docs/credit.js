import { captcha } from "./turnstile.js?v=2";
import { url, publishable } from "./config.js?v=beta1";
import { digest } from "./core.js";
export const storage = "sw-visitor-v1";
export const shardLabel = (r) =>
  "Shard " + (r.number ? String(r.number).padStart(3, "0") : r.id.slice(0, 8));
const $ = (id) => document.getElementById(id),
  pendingKey = "sw-pending-credit-v1";
let verified, offered, access;
const recentKey = "sw-credit-receipts-v2";
async function api(path, data, bearer) {
  const headers = { apikey: publishable, "Content-Type": "application/json" };
  if (bearer) headers.Authorization = "Bearer " + bearer;
  const res = await fetch(url + path, {
    headers,
    method: data ? "POST" : "GET",
    body: data ? JSON.stringify(data) : undefined,
    credentials: "omit",
    signal: AbortSignal.timeout(18000),
  });
  if (!res.ok)
    throw Error(
      res.status === 429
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
  access = null;
  $("creditHistory").hidden = true;
  $("byline").value = "";
  $("newsOpt").checked = false;
  $("creditList").replaceChildren();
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
    pending()?.hash !== p.hash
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
  const linked = await api(
    "/rest/v1/rpc/sw_my_discoveries",
    { proof: ids.length ? proof : null, received: ids },
    auth.access_token,
  );
  if (
    !Array.isArray(linked.contributions) ||
    ids.some((x) => !linked.contributions.some((item) => item.receipt === x))
  )
    throw Error("Credit could not be confirmed. Keep your receipts.");
  access = auth.access_token;
  verified = p.receipt;
  if (pending()?.receipt === p.receipt) localStorage.removeItem(pendingKey);
  $("creditOffer").hidden = true;
  $("creditEmail").value = "";
  renderHistory(
    linked,
    ids.length === 1 ? "Email verified · " + shardLabel(p) : "My Discoveries",
    ids.length,
  );
  cache(
    recent().filter(
      (r) => !linked.contributions.some((t) => t.receipt === r.receipt),
    ),
  );
}
function recent() {
  try {
    return JSON.parse(localStorage.getItem(recentKey) || "[]").filter(
      (x) => x.until > Date.now(),
    );
  } catch {
    return [];
  }
}
function cache(items) {
  try {
    localStorage.setItem(recentKey, JSON.stringify(items.slice(0, 50)));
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
    const saved = await api(
      "/rest/v1/rpc/sw_my_discoveries",
      { prefs },
      access,
    );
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
  if (!p || !token) {
    show(
      "Open the original browser",
      "Use this link in the browser where you requested credit, or enter the email code in the original tab. If you were signing in, use the code there.",
    );
    return;
  }
  show(
    p.ids?.length === 0 ? "Open My Discoveries" : "Verify your contribution",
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
  const btn = $("confirmCredit");
  btn.hidden = false;
  btn.textContent =
    p.ids?.length === 0 ? "Open my history" : "Verify and link contributions";
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await verify(p, localStorage.getItem(storage), { token_hash: token });
      btn.onclick = null;
    } catch (e) {
      $("creditMessage").textContent = e.message;
    } finally {
      btn.disabled = false;
    }
  };
}
$("openMine").onclick = () => {
  if (!$("creditHistory").hidden) {
    $("creditHistory").scrollIntoView();
    return;
  }
  let proof;
  try {
    proof = localStorage.getItem(storage);
    if (!proof) {
      proof = Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      localStorage.setItem(storage, proof);
    }
  } catch {
    show("Storage unavailable", "Open this page with browser storage enabled.");
    return;
  }
  offerCredit([], proof);
  $("creditOffer").scrollIntoView({ block: "center" });
  $("creditEmail").focus({ preventScroll: true });
};
export function offerCredit(value, proof) {
  const records = Array.isArray(value) ? value : [value],
    r = records[0];
  const details = $("creditOffer"),
    selection = $("creditSelection");
  const fresh = records.filter((x) => x.receipt && x.receipt !== verified);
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
    ? "My Discoveries · Email verification"
    : records.length > 1
      ? "Get credit for these replies (optional)"
      : lead
        ? "Get credit for this lead (optional)"
        : "Get credit for this review (optional)";
  details.open = !r;
  $("creditForm").reset();
  $("creditCode").value = "";
  $("creditReason").textContent =
    (!r
      ? "Open your private history. You can also select recent contributions below. "
      : "Verify once to link selected replies, including results with no clear signal. ") +
    "We’ll create a private account if needed. Your email stays private. Skip this to remain anonymous.";
  selection.replaceChildren();
  const checks = [];
  if (all.length > 1 || !r) {
    const group = document.createElement("details"),
      summary = document.createElement("summary");
    if (all.length) {
      group.append(summary);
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
        check.checked = fresh.some((x) => x.receipt === item.receipt);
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
  email.oninput = () => {
    $("creditCodeForm").hidden = true;
    sent = null;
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
      if (localStorage.getItem(storage) !== proof)
        throw Error("Use the original browser with site storage enabled.");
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
        number: selected[0]?.number || "history",
        receipt: selected[0]?.receipt || "history",
        names: selected.map(shardLabel),
        ids: selected.map((x) => x.receipt),
        until: Date.now() + 3600000,
      };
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
  if (!history.alerts || !access) return;
  const token = access;
  const phase = (x) =>
    x.stage || ((x.received || 0) >= (x.goal || 3) ? "complete" : "pending");
  const known = new Map(
    history.contributions.map((item) => [item.receipt, phase(item)]),
  );
  poll = setInterval(async () => {
    if (
      document.hidden ||
      !access ||
      token !== access ||
      !$("updatesLink").hidden
    )
      return;
    try {
      const next = await api("/rest/v1/rpc/sw_my_discoveries", {}, token);
      if (token !== access) return;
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
        renderHistory(next, "My Discoveries", 0);
      };
    } catch {
      stopUpdates();
      $("prefStatus").textContent =
        "Updates paused. Verify your email again for the latest status.";
    }
  }, 300000);
}
