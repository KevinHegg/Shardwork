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
const session = await loadSession();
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
    $("members").hidden = $("mine").hidden = true;
    clearKey();
    throw Error("Request a new email link to continue.");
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
async function list() {
  const data = await call("mine");
  $("guest").hidden = true;
  $("members").hidden = $("mine").hidden = false;
  $("accountLabel").textContent =
    data.researchers.length +
    " of 3 places used · One agent per model and version.";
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
