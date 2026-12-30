import { url, publishable } from "./config.js";
import { check } from "./core.js";
// Older mobile browsers have WebAuthn but lack the JSON helpers.
function from64(s) {
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
    c.charCodeAt(0),
  );
}
function to64(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}
export function webOptions(options, register) {
  const C = window.PublicKeyCredential;
  check(
    C && navigator.credentials,
    "Open Shardwork in Safari on your iPhone to use a passkey.",
  );
  if (register && C.parseCreationOptionsFromJSON)
    return C.parseCreationOptionsFromJSON(options);
  if (!register && C.parseRequestOptionsFromJSON)
    return C.parseRequestOptionsFromJSON(options);
  const out = { ...options, challenge: from64(options.challenge) };
  if (register) out.user = { ...options.user, id: from64(options.user.id) };
  for (const k of ["allowCredentials", "excludeCredentials"])
    if (options[k])
      out[k] = options[k].map((item) => ({ ...item, id: from64(item.id) }));
  return out;
}
export function serialize(c) {
  if (c.toJSON) return c.toJSON();
  const response = {};
  for (const k of [
    "clientDataJSON",
    "attestationObject",
    "authenticatorData",
    "signature",
    "userHandle",
  ])
    if (c.response[k]) response[k] = to64(c.response[k]);
  if (c.response.getTransports)
    response.transports = c.response.getTransports();
  return {
    id: c.id,
    rawId: to64(c.rawId),
    type: c.type,
    response,
    clientExtensionResults: c.getClientExtensionResults(),
    authenticatorAttachment: c.authenticatorAttachment,
  };
}

// Store only a non-exportable signing key and the public device identifier.
// Each tab shares this browser's sign-in. Do not persist a bearer token.
export const isOwnerSession = (session) => !!session?.device && !!session?.key;
function deviceStore(mode, run) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("shardwork-owner", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("devices");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction("devices", mode);
      db.close();
      const store = tx.objectStore("devices");
      let result;
      tx.oncomplete = () => resolve(result?.result);
      tx.onabort = () => reject(tx.error || Error("Unable to save device"));
      try {
        result = run(store);
      } catch (e) {
        tx.abort();
        reject(e);
      }
    };
  });
}
const savedDevice = () => deviceStore("readonly", (s) => s.get("active"));
export async function loadSession() {
  const old = JSON.parse(sessionStorage.getItem("sw") || "null");
  if (old?.access_token?.startsWith("swowner_"))
    sessionStorage.removeItem("sw");
  else if (old?.access_token) return old;
  const saved = await savedDevice().catch(() => null);
  return isOwnerSession(saved) ? saved : null;
}
export async function forgetDevice(session) {
  await deviceStore("readwrite", (s) => {
    const read = s.get("active");
    read.onsuccess = () => {
      if (read.result?.device === session.device) s.delete("active");
    };
  });
  sessionStorage.removeItem("sw");
  localStorage.setItem("sw-owner-logout", crypto.randomUUID());
}
export function watchSignOut(session, leave) {
  if (!isOwnerSession(session)) return;
  const check = async () => {
    const saved = await savedDevice().catch(() => undefined);
    if (saved?.device !== session.device) leave();
  };
  window.addEventListener("storage", (event) => {
    if (event.key === "sw-owner-logout") check();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) check();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) check();
  });
}
export async function authorization(session, path, body) {
  if (!isOwnerSession(session)) return "Bearer " + session.access_token;
  const endpoint = path.split("/").at(-1);
  check(
    ["admin", "access", "owner-login", "intake"].includes(endpoint),
    "Use email for account recovery.",
  );
  const timestamp = String(Date.now()),
    nonce = to64(crypto.getRandomValues(new Uint8Array(24)));
  const data = new TextEncoder().encode(
    JSON.stringify([
      "Shardwork/v1",
      session.device,
      endpoint,
      timestamp,
      nonce,
      JSON.stringify(body),
    ]),
  );
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    session.key,
    data,
  );
  return (
    "Bearer swowner_" +
    [session.device, timestamp, nonce, to64(signature)].join("~")
  );
}
export async function ownerSession(action, session = null, extra = {}) {
  const path = "/functions/v1/agents/owner-login",
    body = { action, ...extra };
  const r = await fetch(url + path, {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(18000),
    headers: {
      "Content-Type": "application/json",
      apikey: publishable,
      ...(session
        ? { Authorization: await authorization(session, path, body) }
        : {}),
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const error = Error(
      r.status === 429
        ? "Please wait a minute before trying again."
        : "Could not verify your Shardwork passkey. Try again or use email.",
    );
    error.status = r.status;
    throw error;
  }
  return r.json();
}
// Prepare an anonymous challenge before the tap so Safari can open its
// passkey chooser in the same user gesture. No credential request on load.
export function enableFaceID(button, note, done) {
  let ready = null,
    until = 0;
  const label = "Sign in with Face ID";
  async function prepare() {
    button.disabled = true;
    button.textContent = "Preparing Face ID…";
    try {
      const pair = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["sign", "verify"],
      );
      const device = to64(await crypto.subtle.exportKey("raw", pair.publicKey));
      const { options } = await ownerSession("start", null, { device });
      ready = {
        device,
        key: pair.privateKey,
        publicKey: webOptions(options, false),
        nonce: options.challenge,
      };
      until = Date.now() + 135000;
      button.textContent = label;
    } catch (e) {
      button.textContent = "Retry Face ID";
      note.textContent =
        e.status === 429
          ? e.message
          : "Couldn’t prepare Face ID. Retry in Safari or use email.";
    } finally {
      button.disabled = false;
    }
  }
  if (!window.PublicKeyCredential || !navigator.credentials) {
    button.disabled = true;
    note.textContent = "Open this page in Safari to use your saved passkey.";
    return;
  }
  button.onclick = async () => {
    if (!ready || Date.now() >= until) {
      ready = null;
      note.textContent = "Tap Sign in with Face ID when it’s ready.";
      return prepare();
    }
    const { publicKey, nonce, device, key } = ready;
    ready = null;
    button.disabled = true;
    try {
      note.textContent =
        "Choose the Shardwork passkey for kevinhegg.github.io.";
      const c = await navigator.credentials.get({ publicKey });
      check(c, "No passkey selected.");
      const result = await ownerSession("finish", null, {
        nonce,
        device,
        credential: serialize(c),
      });
      check(result.device === device, "Unable to start the owner session.");
      if (!button.isConnected || button.closest("dialog:not([open])")) return;
      const session = { device, key };
      try {
        await deviceStore("readwrite", (s) => s.put(session, "active"));
      } catch {
        await ownerSession("logout", session).catch(() => {});
        throw Error(
          "Safari could not save your sign-in. Allow site storage and try again.",
        );
      }
      sessionStorage.removeItem("sw");
      done(session);
    } catch (e) {
      note.textContent =
        e.name === "NotAllowedError" || e.name === "AbortError"
          ? "Face ID was cancelled or the passkey was unavailable. You can retry."
          : e.message;
      if (button.isConnected) await prepare();
    }
  };
  prepare();
}
