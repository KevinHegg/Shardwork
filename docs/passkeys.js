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

export const isOwnerSession = (session) =>
  session?.access_token?.startsWith("swowner_");
export async function ownerSession(action, session = null, extra = {}) {
  const r = await fetch(url + "/functions/v1/agents/owner-login", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(18000),
    headers: {
      "Content-Type": "application/json",
      apikey: publishable,
      ...(session ? { Authorization: "Bearer " + session.access_token } : {}),
    },
    body: JSON.stringify({ action, ...extra }),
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
      const { options } = await ownerSession("start");
      ready = {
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
    const { publicKey, nonce } = ready;
    ready = null;
    button.disabled = true;
    try {
      note.textContent =
        "Choose the Shardwork passkey for kevinhegg.github.io.";
      const c = await navigator.credentials.get({ publicKey });
      check(c, "No passkey selected.");
      const result = await ownerSession("finish", null, {
        nonce,
        credential: serialize(c),
      });
      check(
        isOwnerSession(result) && Number.isFinite(result.expires_at),
        "Unable to start the owner session.",
      );
      if (!button.isConnected || button.closest("dialog:not([open])")) return;
      done(result);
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
