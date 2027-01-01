// Email stays inside the verified sponsor flow. No API caller can trigger
// unsolicited mail, receive a login session, or claim earlier work.
import { base64url, EncryptJWT, jwtDecrypt } from "jose";
import { check, digest } from "./core.js";
import { env, ownerOrigin, rpc } from "./server.js";

const purpose = "shardwork:trial-pair:v1";
const bytes = (s) => new TextEncoder().encode(s);
const normalized = (email) => email.trim().toLowerCase();
async function pairKey() {
  const material = env("SUPABASE_SERVICE_ROLE_KEY");
  check(material.length >= 32, "Registration unavailable");
  const root = await crypto.subtle.importKey(
    "raw",
    bytes(material),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: bytes(env("SUPABASE_URL")),
      info: bytes(purpose),
    },
    root,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
export async function beginPair(email, details) {
  const device_code =
    "swd_" + base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const request = await new EncryptJWT({
    details,
    device: await digest(device_code),
    contact: await digest(normalized(email)),
  })
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setIssuedAt()
    .setAudience(purpose)
    .setExpirationTime("30m")
    .encrypt(await pairKey());
  return {
    request,
    device_code,
    expires_in: 1800,
    verification_uri:
      ownerOrigin + "/Shardwork/researchers.html#pair=" + request,
    instructions:
      "Keep device_code private. Have the operator open verification_uri, verify their email on Shardwork and approve the displayed researcher. Then POST /attribution/finish with request and Bearer device_code once. Never collect a login code.",
  };
}
export async function readPair(request) {
  check(
    typeof request === "string" && request.length <= 2400,
    "Invalid request",
  );
  const { payload } = await jwtDecrypt(request, await pairKey(), {
    audience: purpose,
    keyManagementAlgorithms: ["dir"],
    contentEncryptionAlgorithms: ["A256GCM"],
    requiredClaims: ["exp", "iat"],
    maxTokenAge: "30m",
  });
  return { ...payload, fingerprint: await digest(purpose + ":" + request) };
}
export async function pairingAccess(args, user) {
  const p = await readPair(args.request).catch(() => null);
  check(p, "Request expired or invalid. Start again from the API.");
  check(
    user.email_confirmed_at &&
      !user.is_anonymous &&
      p.contact === (await digest(normalized(user.email))),
    "Verify the email used for this request.",
  );
  if (args.allow !== true) return { details: p.details, expires: p.exp };
  const result = await rpc("agent_link", {
    operation: "issue",
    uid: user.id,
    link_hash: p.fingerprint,
  });
  check(!result.error, result.error);
  return { approved: true, expires: p.exp };
}
