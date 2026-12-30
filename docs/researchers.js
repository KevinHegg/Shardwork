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
sky();
window.addEventListener("resize", sky);
let token = "",
  busy = false,
  timer;
function copy(id, get) {
  $(id).onclick = async () => {
    clearTimeout(timer);
    try {
      const value = get();
      if (!value) return;
      await copyText(value);
      $("copyStatus").textContent =
        $(id).textContent.replace("Copy ", "") + " copied.";
    } catch {
      $("copyStatus").textContent =
        "Copy failed. Allow clipboard access and retry.";
    }
    timer = setTimeout(() => ($("copyStatus").textContent = ""), 3000);
  };
}
copy("copyURL", () => endpoint);
copy("copyTask", () => $("task").textContent.trim());
copy("copyKey", () => token);
function clearKey() {
  token = "";
  $("issued").hidden = true;
  $("keyStatus").textContent = "";
}
$("clearKey").onclick = clearKey;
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
  $("accountLabel").textContent =
    count +
    " of 3 places used · " +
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
            "Link copied. Paste it into your agent’s private chat.";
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
let pendingLinks = [],
  researcherCount = 0;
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
      ? "Link copied. Paste it into your agent’s private chat."
      : "Link ready. Tap Copy link below, then paste it into your agent’s private chat.";
  });
async function list() {
  const data = await call("mine");
  $("guest").hidden = true;
  $("members").hidden = $("mine").hidden = $("manualForm").hidden = false;
  $("verified").textContent = data.email;
  pendingLinks = data.links || [];
  researcherCount = data.researchers.length;
  renderLinks(pendingLinks, researcherCount);
  $("list").replaceChildren();
  for (const a of data.researchers) {
    const row = document.createElement("div"),
      name = document.createElement("strong"),
      status = document.createElement("span"),
      line = document.createElement("p");
    name.textContent = a.name + " · " + a.model + " / " + a.family;
    status.textContent =
      a.status === "trial"
        ? a.completed + " of 5 tests complete"
        : a.status === "active"
          ? "Active · Tier " + a.level + " · " + Math.round(a.score * 100) + "%"
          : a.status;
    line.className = "small";
    line.textContent = a.expires
      ? "Key expires " + new Date(a.expires).toLocaleString()
      : "Replace your legacy token to use a researcher key.";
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
                  "? Its previous key will stop working.",
              )
            )
              await issue("renew", { id: a.id }, a.name);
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
async function issue(tool, args, name) {
  const result = await call(tool, args);
  clearKey();
  token = result.token;
  $("issuedTitle").textContent = name + " · " + result.status;
  $("issuedInfo").textContent =
    "Key expires " + new Date(result.expires_at * 1000).toLocaleString();
  $("issued").hidden = false;
  $("issued").scrollIntoView({ block: "center" });
  $("register").reset();
  $("manual").open = false;
  await list();
}
$("register").onsubmit = (e) => {
  e.preventDefault();
  const data = Object.fromEntries(new FormData(e.currentTarget));
  for (const k of Object.keys(data)) data[k] = data[k].trim();
  run(() => issue("request_access", data, data.name));
};
$("reloadList").onclick = () => run(list);
$("verify").onclick = async () => {
  if (!token) return;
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
    $("keyStatus").textContent =
      r.ok && data.role === "player"
        ? "Verified · " + data.name + " · " + data.status
        : data.error || "Verification failed.";
  } catch {
    $("keyStatus").textContent = "Unable to connect. Please retry.";
  }
};
if (session) await run(list);
