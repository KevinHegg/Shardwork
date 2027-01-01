import { captcha } from "./turnstile.js?v=2";
import { url, publishable } from "./config.js?v=beta1";
import { digest } from "./core.js";
export const storage = "sw-visitor-v1";
export const shardLabel = (r) =>
  "Shard " + (r.number ? String(r.number).padStart(3, "0") : r.id.slice(0, 8));
const $ = (id) => document.getElementById(id),
  pendingKey = "sw-pending-credit-v1";
let verified, offered;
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
  $("creditTitle").textContent = title;
  $("creditMessage").textContent = text;
  $("creditList").replaceChildren();
  $("confirmCredit").hidden = true;
  $("creditHistory").focus();
}
$("closeCredit").onclick = () => {
  $("creditHistory").hidden = true;
  $("creditList").replaceChildren();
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
  const linked = await api(
    "/rest/v1/rpc/sw_guest_credit_claim",
    { proof, received: p.receipt },
    auth.access_token,
  );
  if (linked.linked !== p.receipt || !Array.isArray(linked.contributions))
    throw Error("Credit could not be confirmed. Keep your receipt.");
  verified = p.receipt;
  if (pending()?.receipt === p.receipt) localStorage.removeItem(pendingKey);
  if (offered === verified) $("creditOffer").hidden = true;
  show(
    "Email verified · " + shardLabel(p),
    "Your reply is linked. Your contributions include research checks. A receipt records participation and makes no discovery claim.",
  );
  for (const item of linked.contributions) {
    const li = document.createElement("li");
    li.textContent =
      shardLabel(item) +
      " · " +
      new Date(item.saved).toLocaleDateString() +
      " · Brightness review · Receipt " +
      item.receipt;
    $("creditList").append(li);
  }
}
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
    "Verify your contribution",
    "Link your email to " +
      shardLabel(p) +
      "? Check the receipt before continuing. " +
      p.receipt,
  );
  const btn = $("confirmCredit");
  btn.hidden = false;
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
export function offerCredit(r, proof) {
  const details = $("creditOffer");
  offered = r.receipt;
  details.hidden = r.verdict !== "transit" || verified === r.receipt;
  if (details.hidden) return;
  details.querySelector("summary").textContent = r.catalog
    ? "Get credit for this review (optional)"
    : "Get credit for this lead (optional)";
  details.open = false;
  $("creditForm").reset();
  $("creditReason").textContent =
    "Link only " +
    shardLabel(r) +
    " to a private Shardwork account to record your contribution. We’ll create an account if needed. Your email stays out of the scientific report. Skip this to remain anonymous.";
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
    const address = email.value.trim().toLowerCase();
    email.readOnly = $("sendCredit").disabled = true;
    $("creditStatus").textContent = "Requesting your link…";
    try {
      if (localStorage.getItem(storage) !== proof)
        throw Error("Use the original browser with site storage enabled.");
      const hash = await digest(address);
      const verification = await captcha($("creditForm"));
      if (r.receipt !== offered || details.hidden) return;
      await api(
        "/auth/v1/otp?redirect_to=" +
          encodeURIComponent(new URL("./", location.href).href),
        { email: address, create_user: true, ...verification },
      );
      sent = {
        hash,
        number: r.number,
        receipt: r.receipt,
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
