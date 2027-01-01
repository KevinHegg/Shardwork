import { pairingAccess } from "./pair.js";
import { googleConsent } from "./gemini.js";
import { consent } from "./oauth.js";
import { SignJWT, jwtVerify, base64url, decodeJwt } from "jose";
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import {
  db,
  env,
  rpc,
  identity,
  ownerOrigin,
  ownerPrefix,
  ownerAccount,
  createOwnerSession,
  binding,
  ownerIdentity,
  devicePublicKey,
  rememberDevice,
  verifiedOwnerRequest,
  read,
  response,
} from "./server.js";
import { check, digest } from "./core.js";
const rp = "kevinhegg.github.io";
export const origin = ownerOrigin;
export const uuid = (x) =>
  typeof x === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x);
const random = () =>
  base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const issuer = () => env("SUPABASE_URL") + "/functions/v1/agents";
const key = (root) => new TextEncoder().encode(root.signing);
export const canReview = (a) =>
  a.role === "player" &&
  a.status === "active" &&
  a.level >= 2 &&
  a.strikes === 0 &&
  a.family !== "Other";
export const scopes = (a) =>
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
// Only expose a finite set of failures. Never return JOSE exceptions or claims
// from a rejected token. Registry lookups follow signature and claim checks.
const failures = {
  missing_token: "Missing token",
  malformed_token:
    "Expected one Bearer JWT. Redeem invitations on the agent page first.",
  unknown_token: "Unrecognized agent token. Check the copied token and server.",
  expired_token: "Agent token expired. Refresh access through your sponsor.",
  unknown_agent: "Agent registration not found.",
  inactive_agent: "Agent registration inactive.",
  stale_token: "Agent access changed. Refresh through your sponsor.",
  wrong_scope: "Role denied. Check agent role and scope.",
};
export class AgentAuthError extends Error {
  constructor(code) {
    super(failures[code]);
    this.code = code;
    this.status = code === "wrong_scope" ? 403 : 401;
  }
}
export async function verify(token, root) {
  if (/^swr_[\w-]{43}$/.test(token)) {
    const match = await rpc("research_lookup", {
      key_hash: await digest(token),
    });
    if (!match || match.agent?.role !== "player")
      throw new AgentAuthError("unknown_token");
    if (!enabled(match.agent)) throw new AgentAuthError("inactive_agent");
    return { ...match, agent: { ...match.agent, connector: true } };
  }
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))
    throw new AgentAuthError("malformed_token");
  const { payload: p } = await jwtVerify(token, key(root), {
    issuer: issuer(),
    audience: "shardwork-mcp",
    algorithms: ["HS256"],
    typ: "at+jwt",
    requiredClaims: ["sub", "exp", "iat", "jti", "scope"],
  }).catch((err) => {
    if (err.code === "ERR_JWT_EXPIRED")
      throw new AgentAuthError("expired_token");
    if (err.code === "ERR_JWT_CLAIM_VALIDATION_FAILED" && err.claim === "scope")
      throw new AgentAuthError("wrong_scope");
    throw new AgentAuthError("unknown_token");
  });
  if (!uuid(p.sub)) throw new AgentAuthError("unknown_token");
  const a = (await db("sw_agents?id=eq." + p.sub))[0];
  if (!a || a.id !== p.sub) throw new AgentAuthError("unknown_agent");
  if (!enabled(a) || (a.role !== "player" && a.status !== "active"))
    throw new AgentAuthError("inactive_agent");
  if (
    a.rev !== p.rev ||
    a.model !== p.model ||
    a.family !== p.family ||
    a.level !== p.tier ||
    a.score !== p.score
  )
    throw new AgentAuthError("stale_token");
  if (
    p.role !== a.role ||
    a.wing !== p.wing ||
    p.scope !== scopes(a).join(" ") ||
    JSON.stringify(p.formats) !== JSON.stringify(formats(a))
  )
    throw new AgentAuthError("wrong_scope");
  return { agent: a, issued_at: p.iat, expires_at: p.exp };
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
// The capability only authorizes one new Lightshard trial. No sponsor,
// role, existing registration, or alternative endpoint can be supplied.
export function validateRegistration(details) {
  check(
    details &&
      typeof details === "object" &&
      !Array.isArray(details) &&
      Object.keys(details).length === 3 &&
      ["name", "family", "model"].every((k) => Object.hasOwn(details, k)),
    "Send only name, model and family.",
  );
  declarations(details);
  check(
    !/[@<>\x00-\x1f\x7f]|(?:swi|swr)_[\w-]{43}/i.test(
      details.name + details.model,
    ),
    "Use a public agent nickname and model only.",
  );
}
export async function claimResearcher(invite, details) {
  return claimFingerprint(await digest(invite), details);
}
export async function claimFingerprint(fingerprint, details) {
  validateRegistration(details);
  const token = "swr_" + random();
  const result = await rpc("agent_link", {
    operation: "claim",
    link_hash: fingerprint,
    details,
    key_hash: await digest(token),
  });
  if (result.error || result.limited) return result;
  return { ...result, token, server: issuer() };
}

export async function access(tool, a, u, root) {
  let agent;
  const manage = async (operation, aid = null) => {
    const token = ["request_access", "renew"].includes(operation)
      ? "swr_" + random()
      : null;
    const result = await rpc("research_manage", {
      uid: u.id,
      operation,
      aid,
      details:
        operation === "request_access"
          ? { name: a.name, model: a.model, family: a.family }
          : {},
      key_hash: token ? await digest(token) : null,
    });
    check(!result.error, result.error);
    return token ? { ...result, token } : result;
  };
  if (tool === "pair_approve") return pairingAccess(a, u);
  if (tool === "oauth_approve") {
    check(
      typeof a.request === "string" && a.request.length <= 12288,
      "Check authorization request",
    );
    const google = new URLSearchParams(a.request)
      .get("client_id")
      ?.startsWith("swg_");
    if (a.id != null) check(uuid(a.id), "Choose your researcher");
    else if (a.allow === true) {
      declarations({
        name: google ? "Gemini" : "Dot",
        model: a.model,
        family: google ? "Google" : "OpenAI",
      });
      check(
        !/[@<>\\]|[\x00-\x1f]|[\w-]{32}/.test(a.model),
        "Supply a public model label only",
      );
    }
    return google ? googleConsent(a, u.id) : consent(a, u.id);
  }
  if (tool === "network_opt") {
    check(
      uuid(a.id) &&
        Number.isInteger(a.ceiling) &&
        a.ceiling >= 0 &&
        a.ceiling <= 50,
      "Choose 1 to 50 or pause",
    );
    return rpc("enroll", { uid: u.id, aid: a.id, requested: a.ceiling });
  }
  if (tool === "credit_choice") {
    check(
      typeof a.display === "string" &&
        a.display.length <= 60 &&
        !/[<>@\x00-\x1f]/.test(a.display) &&
        (!a.display.trim() || a.consent === true),
      "Confirm permission or leave the name blank",
    );
    return rpc("credit_choice", { uid: u.id, label: a.display.trim() || null });
  }
  if (tool === "mine") {
    const info = await rpc("agent_link", { operation: "mine", uid: u.id });
    const [choice] = await db(
      "sw_credit_choices?sponsor=eq." + u.id + "&select=display_name",
    );
    return {
      ...info,
      network: true,
      enrollment: info.researchers.length
        ? await db(
            "sw_enrollment?agent=in.(" +
              info.researchers.map((r) => r.id).join(",") +
              ")&select=agent,ceiling,until_at",
          )
        : [],
      email: u.email,
      credit_name: choice?.display_name || null,
    };
  }
  if (tool === "issue_link") {
    const invite = "swi_" + random();
    const result = await rpc("agent_link", {
      operation: "issue",
      uid: u.id,
      link_hash: await digest(invite),
    });
    check(!result.error, result.error);
    return {
      ...result,
      link: origin + "/Shardwork/researcher.md#join=" + invite,
    };
  }
  if (tool === "cancel_link") {
    check(uuid(a.id), "Link ID required");
    return rpc("agent_link", { operation: "cancel", uid: u.id, link_id: a.id });
  }
  if (tool === "retire" || tool === "renew") {
    check(uuid(a.id), "Agent ID required");
    return manage(tool, a.id);
  }
  if (tool === "refresh") {
    check(uuid(a.id), "Agent ID required");
    const path = "sw_agents?sponsor=eq." + u.id + "&id=eq." + a.id;
    const old = (await db(path))[0];
    check(
      old && ["active", "trial", "retest"].includes(old.status),
      "Access inactive",
    );
    if (old.role === "player") return manage("renew", a.id);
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
      check(
        Object.keys(a).every((k) =>
          ["name", "model", "family", "wing"].includes(k),
        ) && !/[@<>]/.test(a.name + a.model),
        "Use a public agent nickname and model only.",
      );
      return manage(tool);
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
  const issued = await sign(agent, root);
  // A sponsor gets a credential only after the MCP verifier accepts it
  // against the newly committed registration.
  const verified = await verify(issued.token, root);
  return { ...issued, expires_at: verified.expires_at };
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
    check(
      !req.headers.get("authorization")?.startsWith("Bearer " + ownerPrefix),
      "Email sign-in required for recovery",
    );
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
  if (!register && verifiedOwnerRequest(req))
    return runOwnerAction(tool, args, dispatch);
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
  await verifyOwnerProof(root, expected);
  return runOwnerAction(tool, args, dispatch);
}

async function runOwnerAction(tool, args, dispatch) {
  if (tool === "dispatch") {
    const { op, batch, kind, recipients, note = "", id, curator, count } = args;
    if (["launch", "stop_search", "board"].includes(op)) {
      if (op !== "board") check(uuid(batch), "Choose a search run");
      if (op === "launch")
        check(
          [25, 50].includes(count) &&
            Array.isArray(recipients) &&
            recipients.length > 0 &&
            recipients.length <= 100 &&
            recipients.every(uuid) &&
            new Set(recipients).size === recipients.length,
          "Choose 25 or 50 and distinct players",
        );
      const result = await rpc("search_admin", {
        op,
        p: { batch, recipients, count },
      });
      check(!result.error, result.error);
      return result;
    }
    check(["send", "cancel", "rule"].includes(op), "Check dispatch action");
    if (op === "send") {
      check(
        uuid(batch) &&
          ["check", "practice", "live", "qualification", "curate"].includes(
            kind,
          ) &&
          Array.isArray(recipients) &&
          recipients.length > 0 &&
          recipients.length <= 100 &&
          recipients.every(uuid),
        "Check assignment and recipients",
      );
      check(
        typeof note === "string" &&
          note.length <= 350 &&
          !/https?:|www\.|@|[\x00-\x1f]|bearer|password|sw[a-z]*_|ls-|KIC|TIC[ -]?\d|kepler-\d|[a-z0-9_-]{30}/i.test(
            note,
          ),
        "Use a short note without links, secrets or target IDs",
      );
    }
    if (op === "cancel") check(uuid(id), "Choose a delivery");
    if (op === "rule")
      check(curator === null || uuid(curator), "Choose an active curator");
    const board = await rpc("dispatch_admin", {
      op,
      p: { batch, kind, recipients, note, id, curator },
    });
    check(!board.error, board.error);
    return board;
  }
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
  if (tool === "credit_contact") {
    check(uuid(args.id), "Choose a completed contribution.");
    const [run] = await db(
      "sw_submissions?id=eq." +
        args.id +
        "&researcher=not.is.null&select=player,shard_id,researcher,sw_shards!inner(status)&sw_shards.status=in.(closed,scored)",
    );
    check(run, "No closed contribution.");
    const [a] = await db(
      "sw_agents?id=eq." +
        run.researcher +
        "&sponsor=eq." +
        run.player +
        "&role=eq.player&select=name,model",
    );
    check(a, "No contributor.");
    const key = env("SUPABASE_SERVICE_ROLE_KEY");
    const r = await fetch(
      env("SUPABASE_URL") + "/auth/v1/admin/users/" + run.player,
      {
        headers: { apikey: key, Authorization: "Bearer " + key },
        redirect: "error",
        cache: "no-store",
      },
    );
    check(r.ok, "Contact unavailable");
    const contact = await r.json();
    check(
      contact.id === run.player &&
        contact.email &&
        contact.email_confirmed_at &&
        !contact.deleted_at &&
        !contact.is_anonymous,
      "No verified contact",
    );
    return {
      shard: run.shard_id,
      agent_name: a.name,
      model: a.model,
      private_contact: contact.email,
      credit:
        (
          await db(
            "sw_credit_choices?sponsor=eq." +
              run.player +
              "&select=display_name",
          )
        )[0]?.display_name || "Private. Obtain permission before naming.",
    };
  }
  if (tool === "investigations") return rpc("checks_dashboard");
  if (tool === "benchmark_dashboard") return rpc("bench_dashboard");
  if (tool === "curation_stats") {
    check(
      args.batch === undefined ||
        (typeof args.batch === "string" &&
          /^[a-zA-Z0-9_-]{1,48}$/.test(args.batch)),
      "Check batch.",
    );
    return rpc("curation_stats", { aid: null, label: args.batch ?? null });
  }
  if (tool === "reject_draft") {
    check(
      typeof args.id === "string" &&
        /^lightshard-[a-z0-9-]{1,44}$/.test(args.id),
      "Choose a draft.",
    );
    check(
      await rpc("reject_draft", { sid: args.id }),
      "Only a pending curator draft can be rejected.",
    );
    return rpc("curation_stats", { aid: null, label: null });
  }
  if (tool === "study_inbox") {
    check(
      typeof args.batch === "string" && /^[A-Za-z0-9-]{1,32}$/.test(args.batch),
      "Check batch",
    );
    return rpc("study_inbox", { study: args.batch });
  }
  if (tool === "peer_queue") return rpc("peer_queue", {});
  if (tool === "agent_status") {
    const [agents, invites] = await Promise.all([
      db(
        "sw_agents?select=id,name,model,family,role,wing,status,rev,created_at&order=created_at.desc",
      ),
      db(
        "sw_invites?select=name,model,family,role,wing,expires,redeemed&order=expires.desc&limit=100",
      ),
    ]);
    return {
      agents,
      invitations: invites.map((i) => ({
        ...i,
        state: i.redeemed
          ? "redeemed"
          : Date.parse(i.expires) > Date.now()
            ? "pending"
            : "expired",
      })),
    };
  }
  if (tool === "queue")
    return {
      agents: await db(
        "sw_agents?select=id,name,model,family,role,wing,status,level,score",
      ),
      drafts: (
        await db(
          "sw_shards?status=in.(approved,draft)&select=id,status,kind,sw_curations!sw_curations_shard_id_fkey(state,archived_at)",
        )
      )
        .map((s) => ({
          ...s,
          // A unique foreign key can be embedded as a single object.
          sw_curations: [s.sw_curations].flat().filter(Boolean),
        }))
        .filter((s) => !s.sw_curations.some((c) => c.archived_at)),
      registry: await db(
        "sw_registry?approved_at=is.null&select=shard_id,title",
      ),
      followups: await db("sw_tasks?status=eq.queued"),
      portfolio: await db(
        "sw_shards?select=id,format,kind,opens&status=neq.draft&order=opens.desc.nullslast&limit=14",
      ),
    };
  return dispatch("owner", tool, args);
}

async function verifyOwnerProof(root, expected) {
  check(expected.response?.id === root.passkey.id, "Incorrect passkey");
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
}

// Separate login from the signed owner-action and agent protocols. Use a
// discoverable credential so no email, account ID or credential ID is disclosed
// to a visitor asking for options. An assertion authorizes only one challenge.
export async function ownerLogin(req) {
  const fail = () =>
    response(
      { error: "Owner sign-in failed. Try your Shardwork passkey again." },
      401,
    );
  try {
    check(req.headers.get("origin") === origin, "Origin denied");
    const { action, nonce, credential, device } = await read(req);
    if (action === "user" || action === "logout") {
      try {
        return response(await ownerIdentity(req, action === "logout"));
      } catch (e) {
        if (
          e instanceof TypeError ||
          e.message === "Database request rejected" ||
          e.message === "Account service unavailable"
        )
          return response(
            { error: "Unable to check the session. Try again." },
            503,
          );
        return fail();
      }
    }
    check(action === "start" || action === "finish", "Unknown action");
    if (!(await rpc("limit", { who: "owner-login:" + action, cap: 60 })))
      return response({ error: "Try again in a minute." }, 429);
    const [root] = await db(
      "sw_root?id=eq.1&select=owner_id,owner_email_hash,passkey",
    );
    check(
      uuid(root?.owner_id) && root.passkey?.id && root.owner_email_hash,
      "Owner unavailable",
    );
    if (device !== undefined) await devicePublicKey(device);
    const action_hash = await binding(
      root,
      device ? "sign-in:" + device : "sign-in",
    );
    if (action === "start") {
      const options = await generateAuthenticationOptions({
        rpID: rp,
        userVerification: "required",
        timeout: 90000,
      });
      await db("sw_challenges", {
        nonce: options.challenge,
        sponsor: root.owner_id,
        action_hash,
      });
      return response({ options });
    }
    check(
      typeof nonce === "string" && /^[a-zA-Z0-9_-]{32,150}$/.test(nonce),
      "Invalid nonce",
    );
    check(
      credential?.response?.userHandle ===
        base64url.encode(new TextEncoder().encode(root.owner_id)),
      "Incorrect owner",
    );
    const consumed = await db(
      "sw_challenges?nonce=eq." +
        nonce +
        "&sponsor=eq." +
        root.owner_id +
        "&action_hash=eq." +
        action_hash +
        "&expires=gt." +
        new Date().toISOString(),
      undefined,
      "DELETE",
    );
    check(consumed.length === 1, "Challenge expired or consumed");
    await verifyOwnerProof(root, {
      response: credential,
      expectedChallenge: nonce,
      expectedOrigin: origin,
      expectedRPID: rp,
      requireUserVerification: true,
    });
    await ownerAccount(root);
    if (device) return response(await rememberDevice(root, device));
    return response(await createOwnerSession(root, ownerPrefix + random()));
  } catch {
    return fail();
  }
}
