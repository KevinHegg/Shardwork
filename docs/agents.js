import { url, publishable } from "./config.js";
import { digest, check } from "./core.js";
const $ = (id) => document.getElementById(id),
  endpoint = url + "/functions/v1/agents";
$("endpoint").textContent = endpoint;
let session = JSON.parse(sessionStorage.getItem("sw") || "null"),
  u,
  factor,
  urls = [];
const call = async (path, body) => {
  const r = await fetch(url + path, {
    headers: {
      apikey: publishable,
      authorization: "Bearer " + session.access_token,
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
  for (const href of urls) URL.revokeObjectURL(href);
  urls = [];
  $("out").hidden = true;
  $("montage").replaceChildren();
  document.querySelector("pre").textContent = "";
};
window.addEventListener("pagehide", clear);
$("clear").onclick = clear;
$("print").onclick = () => print();
async function show(data) {
  if (!data) return;
  clear();
  $("out").hidden = false;
  $("print").hidden = !data.print_once;
  document.querySelector("pre").textContent = JSON.stringify(data, null, 2);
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
    await show(await fn());
    $("status").textContent = "Sponsor ID · " + u.id;
  } catch (e) {
    $("status").textContent = e.message;
  }
};
const bind = (id, fn) => ($(id).onclick = () => run(fn));
const admin = async (tool, args = {}) => {
  const post = (extra) =>
    call("/functions/v1/agents/admin", { tool, args, ...extra });
  const { options, register } = await post();
  check(
    window.PublicKeyCredential?.parseRequestOptionsFromJSON,
    "This browser needs updated passkey support.",
  );
  const c = register
    ? await navigator.credentials.create({
        publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options),
      })
    : await navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
      });
  return post({ credential: c.toJSON(), nonce: options.challenge });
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
for (const action of ["enroll", "queue"]) bind(action, () => admin(action));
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
        hash: "Full reviewed SHA-256",
        opens: "Start in local time",
        training_class: "Use exclusively for training?",
        revision: "Reviewed revision",
      }[k] ||
      k.replaceAll("_", " ");
    el.id = "field-" + k;
    l.append(el);
    $("inputs").append(l);
  }
};
$("action").onchange();
bind("confirm", () => {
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
    for (const k of Object.keys(checks).slice(0, 6)) {
      args.checklist[k] = args[k];
      delete args[k];
    }
  }
  return admin(tool, args);
});
try {
  u = await call("/auth/v1/user");
  check(u.email_confirmed_at, "Verify email");
  $("controls").hidden = false;
  $("status").textContent = "Sponsor ID · " + u.id;
} catch {
  $("login").hidden = false;
  $("status").textContent = "Verified sign-in required";
}
