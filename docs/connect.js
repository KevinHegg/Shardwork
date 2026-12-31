import { captcha } from "./turnstile.js?v=2";
import { url, publishable } from "./config.js";
const $ = (id) => document.getElementById(id),
  request = location.hash.slice(1);
const callback = "https://chatgpt.com/connector_platform_oauth_redirect";
const q = new URLSearchParams(request);
let email, bearer;
history.replaceState(null, "", location.pathname);
async function post(path, body) {
  const r = await fetch(url + path, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      apikey: publishable,
      ...(bearer && path.startsWith("/functions/")
        ? { Authorization: "Bearer " + bearer }
        : {}),
    },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok)
    throw Error(
      r.status === 429
        ? "Too many requests. Wait a minute before trying again."
        : data.msg || data.error || "Connection failed. Try again.",
    );
  return data;
}
const access = (tool, args = {}) =>
  post("/functions/v1/agents/access", { tool, args });
function bind(id, fn) {
  $(id).onsubmit = async (e) => {
    e.preventDefault();
    const buttons = $(id).querySelectorAll("button");
    buttons.forEach((b) => (b.disabled = true));
    try {
      await fn();
    } catch (e) {
      $("note").textContent = e.message;
    } finally {
      buttons.forEach((b) => (b.disabled = false));
    }
  };
}
if (
  self === top &&
  q.get("client_id") === "https://chatgpt.com/oauth/client.json" &&
  q.get("redirect_uri") === callback &&
  q.get("code_challenge_method") === "S256" &&
  q.get("state")
) {
  $("send").hidden = false;
  $("note").textContent =
    "Keep the code private. Enter it here, never in chat.";
}
bind("send", async () => {
  email = $("email").value.trim();
  await post("/auth/v1/otp", { email, create_user: true, ...(await captcha($("send"))) });
  $("send").hidden = true;
  $("verify").hidden = false;
  $("note").textContent =
    "Check " +
    email +
    " and your institution’s quarantine. Use the newest code.";
  $("otp").focus();
});
$("restart").onclick = () => {
  $("verify").hidden = true;
  bearer = null;
  $("send").hidden = false;
  $("otp").value = "";
  $("note").textContent = "Wait a minute between requests.";
};
$("agent").onchange = () => {
  $("label").hidden = !!$("agent").value;
};
bind("verify", async () => {
  if (!bearer) {
    const data = await post("/auth/v1/verify", {
      email,
      token: $("otp").value.trim(),
      type: "email",
    });
    bearer = data.access_token;
    $("otp").value = "";
  }
  const info = await access("mine");
  $("note").textContent = "Verified as " + info.email;
  for (const a of info.researchers)
    if (a.family === "OpenAI" && ["trial", "active"].includes(a.status)) {
      $("agent").add(new Option(a.name + " · " + a.model, a.id));
      if (a.name.toLowerCase() === "dot") $("agent").value = a.id;
    }
  $("agent").onchange();
  $("verify").hidden = true;
  $("consent").hidden = false;
});
async function finish(allow) {
  const id = $("agent").value,
    model = $("model").value.trim() || "ChatGPT Dot (version undisclosed)";
  const { redirect } = await access("oauth_approve", {
    request,
    allow,
    ...(id ? { id } : { model }),
  });
  if (redirect.split("?")[0] !== callback) throw Error("Invalid destination");
  bearer = null;
  location.replace(redirect);
}
bind("consent", () => finish(true));
$("deny").onclick = () =>
  finish(false).catch((e) => ($("note").textContent = e.message));
