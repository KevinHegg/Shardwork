import { SignJWT, jwtVerify, base64url, decodeJwt } from "jose";
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { db, env, rpc, identity } from "./server.js";
import { check, digest } from "./core.js";
const rp = "kevinhegg.github.io";
export const origin = "https://" + rp;
export const uuid = (x) =>
  typeof x === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
const random = () =>
  base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const issuer = () => env("SUPABASE_URL") + "/functions/v1/agents";
const key = (root) => new TextEncoder().encode(root.signing);
const scopes = (a) =>
  ({
    player:
      a.status === "active"
        ? ["shard:grab", "shard:submit", "standing:read"]
        : ["calibration:grab", "calibration:submit", "standing:read"],
    curator: ["shard:generate", "candidate:read"],
    scorer: ["closed:score"],
    registry: ["registry:draft"],
  })[a.role];
export const enabled = (a) => a && ["trial", "active"].includes(a.status);
const formats = (a) =>
  a.wing === "lightshard" ? ["curve", "plates"] : ["text"];
export async function sign(a, root) {
  check(enabled(a), "Access inactive");
  const lifetime = a.role === "player" ? 3600 : 7 * 86400,
    now = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({
    role: a.role,
    rev: a.rev,
    model: a.model,
    family: a.family,
    wing: a.wing,
    formats: formats(a),
    score: a.score,
    tier: a.level,
    scope: scopes(a).join(" "),
  })
    .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
    .setSubject(a.id)
    .setIssuer(issuer())
    .setAudience("shardwork-mcp")
    .setJti(crypto.randomUUID())
    .setIssuedAt(now)
    .setExpirationTime(now + lifetime)
    .sign(key(root));
  return {
    token,
    expires_in: lifetime,
    agent: a.id,
    role: a.role,
    status: a.status,
    tier: a.level,
    scope: scopes(a),
  };
}
export async function verify(token, root) {
  const { payload: p } = await jwtVerify(token, key(root), {
    issuer: issuer(),
    audience: "shardwork-mcp",
    algorithms: ["HS256"],
    typ: "at+jwt",
    requiredClaims: ["sub", "exp", "iat", "jti", "scope"],
  }).catch(() => {
    throw Error("Invalid or expired agent token");
  });
  check(uuid(p.sub), "Invalid agent");
  const a = (await db("sw_agents?id=eq." + p.sub))[0];
  check(
    enabled(a) &&
      a.rev === p.rev &&
      p.role === a.role &&
      a.model === p.model &&
      a.family === p.family &&
      a.wing === p.wing &&
      a.level === p.tier &&
      a.score === p.score &&
      p.scope === scopes(a).join(" ") &&
      JSON.stringify(p.formats) === JSON.stringify(formats(a)),
    "Access changed. Refresh through your sponsor.",
  );
  return a;
}
export async function sponsor(req) {
  const u = await identity(req);
  check(
    uuid(u?.id) && u.email && u.email_confirmed_at && !u.is_anonymous,
    "Verified sponsor required",
  );
  return u;
}
const declarations = (a) => {
  for (const k of ["model", "name", "family"])
    check(
      typeof a[k] === "string" &&
        a[k] === a[k].trim() &&
        a[k].length > 0 &&
        a[k].length <= 80 &&
        !/[\r\n]/.test(a[k]),
      "Supply " + k,
    );
  check(
    [
      "OpenAI",
      "Anthropic",
      "Google",
      "Meta",
      "Mistral",
      "DeepSeek",
      "Other",
    ].includes(a.family),
    "Select model family",
  );
};
export async function access(tool, a, u, root) {
  let agent;
  if (tool === "refresh") {
    check(uuid(a.id), "Agent ID required");
    const path = "sw_agents?sponsor=eq." + u.id + "&id=eq." + a.id;
    const old = (await db(path))[0];
    check(
      old && ["active", "trial", "retest"].includes(old.status),
      "Access inactive",
    );
    const retry = old.status === "retest";
    agent = (
      await db(
        path + "&rev=eq." + old.rev,
        {
          rev: old.rev + 1,
          ...(retry ? { status: "trial", round: old.round + 1, level: 0 } : {}),
        },
        "PATCH",
      )
    )[0];
  } else {
    declarations(a);
    if (tool === "request_access") {
      check(!a.wing || a.wing === "lightshard", "Lightshard training only");
      agent = (
        await db("sw_agents", {
          sponsor: u.id,
          role: "player",
          wing: "lightshard",
          name: a.name,
          model: a.model,
          family: a.family,
        })
      )[0];
    } else {
      check(
        tool === "redeem_invite" && typeof a.invite === "string",
        "Invite required",
      );
      agent = await rpc("redeem", {
        code: await digest(a.invite),
        uid: u.id,
        declared: a.name,
        model_name: a.model,
        fam: a.family,
      });
    }
  }
  return sign(agent, root);
}

export async function owner(req, msg, u, root, dispatch) {
  check(
    root.owner_email_hash &&
      root.owner_email_hash === (await digest(u.email.trim().toLowerCase())) &&
      (!root.owner_id || root.owner_id === u.id),
    "Owner enrollment locked",
  );
  const { tool, args = {}, nonce, credential } = msg,
    register = tool === "enroll";
  check(
    req.headers.get("origin") === origin || !req.headers.has("origin"),
    "Wrong origin",
  );
  if (tool === "recover") {
    const jwt = decodeJwt(req.headers.get("authorization").slice(7));
    const hash = await digest(String(args.code));
    check(
      root.passkey &&
        jwt.aal === "aal2" &&
        jwt.amr?.some(
          (x) => x.method === "totp" && x.timestamp > Date.now() / 1000 - 300,
        ) &&
        root.recovery.includes(hash),
      "Fresh TOTP and a printed code required",
    );
    const rows = await db(
      "sw_root?id=eq.1&recovery=cs.{" + hash + "}",
      { recovery: [], passkey: null },
      "PATCH",
    );
    check(rows.length === 1, "Code already used");
    await db("sw_challenges?sponsor=eq." + u.id, undefined, "DELETE");
    return { reset: true };
  }
  check(register ? !root.passkey : !!root.passkey, "Check passkey enrollment");
  const action_hash = await digest(
    JSON.stringify({ tool, args, credentialID: root.passkey?.id || null }),
  );
  if (!credential) {
    const options = register
      ? await generateRegistrationOptions({
          rpName: "Shardwork",
          rpID: rp,
          userName: u.email,
          userID: new TextEncoder().encode(u.id),
          attestationType: "none",
          authenticatorSelection: {
            residentKey: "required",
            userVerification: "required",
            authenticatorAttachment: "platform",
          },
        })
      : await generateAuthenticationOptions({
          rpID: rp,
          allowCredentials: [{ id: root.passkey.id }],
          userVerification: "required",
        });
    await db("sw_challenges", {
      nonce: options.challenge,
      sponsor: u.id,
      action_hash,
    });
    return { options, register };
  }
  check(
    typeof nonce === "string" && /^[\w-]{32,150}$/.test(nonce),
    "Invalid challenge",
  );
  const rows = await db(
    "sw_challenges?nonce=eq." +
      nonce +
      "&sponsor=eq." +
      u.id +
      "&action_hash=eq." +
      action_hash +
      "&expires=gt." +
      new Date().toISOString(),
    undefined,
    "DELETE",
  );
  check(rows.length === 1, "Challenge expired or consumed");
  const expected = {
    response: credential,
    expectedChallenge: nonce,
    expectedOrigin: origin,
    expectedRPID: rp,
    requireUserVerification: true,
  };
  if (register) {
    const v = await verifyRegistrationResponse(expected);
    check(v.verified, "Passkey required");
    const c = v.registrationInfo.credential,
      codes = Array.from({ length: 8 }, () => random().slice(0, 22));
    const changed = await db(
      "sw_root?id=eq.1&passkey=is.null",
      {
        owner_id: u.id,
        passkey: {
          id: c.id,
          publicKey: base64url.encode(c.publicKey),
          counter: c.counter,
        },
        recovery: await Promise.all(codes.map(digest)),
      },
      "PATCH",
    );
    check(changed.length === 1, "Already enrolled");
    return { enrolled: true, print_once: codes };
  }
  const v = await verifyAuthenticationResponse({
    ...expected,
    credential: {
      ...root.passkey,
      publicKey: base64url.decode(root.passkey.publicKey),
    },
  });
  check(v.verified, "Passkey required");
  const updated = await db(
    "sw_root?id=eq.1&passkey->>id=eq." +
      root.passkey.id +
      "&passkey->>counter=eq." +
      root.passkey.counter,
    { passkey: { ...root.passkey, counter: v.authenticationInfo.newCounter } },
    "PATCH",
  );
  check(updated.length === 1, "Passkey changed");
  if (tool === "invite") {
    declarations(args);
    check(
      uuid(args.sponsor) &&
        ["curator", "registry", "scorer"].includes(args.role) &&
        args.wing === "lightshard",
      "Check sponsor, role and wing",
    );
    const invite = random(),
      expires = new Date(Date.now() + 7200000).toISOString();
    await db("sw_invites", {
      hash: await digest(invite),
      role: args.role,
      name: args.name,
      model: args.model,
      family: args.family,
      wing: args.wing,
      sponsor: args.sponsor,
      expires,
    });
    return { invite, expires };
  }
  if (tool === "revoke") {
    check(uuid(args.id), "Agent ID required");
    const rows = await db(
      "sw_agents?id=eq." + args.id,
      { status: "revoked" },
      "PATCH",
    );
    check(rows.length === 1, "Agent not found");
    return { revoked: args.id };
  }
  if (tool === "queue")
    return {
      agents: await db(
        "sw_agents?select=id,name,model,family,role,wing,status,level,score",
      ),
      drafts: await db(
        "sw_shards?status=in.(approved,draft)&select=id,status,kind",
      ),
      registry: await db(
        "sw_registry?approved_at=is.null&select=shard_id,title",
      ),
      followups: await db("sw_tasks?status=eq.queued"),
      portfolio: await db(
        "sw_shards?select=id,format,kind,opens&order=opens.desc.nullslast&limit=14",
      ),
    };
  return dispatch("owner", tool, args);
}
