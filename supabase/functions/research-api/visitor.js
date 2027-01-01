import { digest } from "../_shared/core.js";
import { rpc, read, ownerOrigin } from "../_shared/server.js";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const keys = [
  "SHARD_ID",
  "SHARD_HASH",
  "VERDICT",
  "PERIOD_DAYS",
  "EPOCH_DAY",
  "DURATION_HOURS",
  "DEPTH_PPM",
  "EVENTS",
];
export function guestReport(raw) {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  const out = {};
  for (const line of raw.trim().split(/\r?\n/)) {
    const clean = line.replace(/[*`]/g, "").trim();
    if (!clean || /^\x60{3}(text|plaintext)?$/i.test(line.trim())) continue;
    const pair = clean.match(/^([a-z_]+)\s*:\s*(\S+)$/i);
    if (!pair) return null;
    const k = pair[1].toUpperCase(),
      v = pair[2].toLowerCase();
    if (!keys.includes(k) || Object.hasOwn(out, k)) return null;
    out[k] = v;
  }
  if (
    Object.keys(out).length !== 8 ||
    !uuid.test(out.SHARD_ID) ||
    !/^[a-f0-9]{64}$/.test(out.SHARD_HASH) ||
    !["transit", "no-transit", "uncertain"].includes(out.VERDICT)
  )
    return null;
  for (const k of keys.slice(3)) {
    const v = out[k];
    if (out.VERDICT !== "transit") {
      if (v !== "none") return null;
      out[k] = null;
    } else {
      if (!/^\d{1,7}(?:\.\d{1,9})?$/.test(v)) return null;
      out[k] = Number(v);
    }
  }
  if (
    out.VERDICT === "transit" &&
    (!(out.PERIOD_DAYS > 0 && out.PERIOD_DAYS <= 25) ||
      !(out.DURATION_HOURS > 0 && out.DURATION_HOURS < 24 * out.PERIOD_DAYS) ||
      !(out.DEPTH_PPM > 0 && out.DEPTH_PPM <= 1000000) ||
      !Number.isInteger(out.EVENTS) ||
      out.EVENTS < 3)
  )
    return null;
  return out;
}
const errors = {
  mismatch:
    "This reply does not match the open prompt or was already saved with a different answer.",
  span: "The reported events do not fit this observation window. Ask your AI to check its timing.",
  empty:
    "You’ve finished the available stars. Try again after the next release.",
  limit: "Today’s visitor limit has been reached. Please come back tomorrow.",
};
export async function visit(req, send) {
  if (
    req.method !== "POST" ||
    req.headers.get("origin") !== ownerOrigin ||
    !/^application\/json\b/i.test(req.headers.get("content-type") || "")
  )
    return send({ error: "Use the Shardwork visitor page." }, 403);
  const input = await read(req, 4096).catch(() => null);
  const { session, op, previous = null, raw } = input ?? {};
  if (
    typeof session !== "string" ||
    !/^[a-f0-9]{64}$/.test(session) ||
    !["start", "resume", "submit"].includes(op) ||
    (previous !== null &&
      (typeof previous !== "string" || !uuid.test(previous)))
  )
    return send({ error: "Invalid visit." }, 400);
  const answer = op === "submit" ? guestReport(raw) : null;
  if (op === "submit" && !answer)
    return send(
      {
        error:
          "Paste only the eight response lines. Ask your AI to check the units and use none for all five measurements unless reporting a transit.",
      },
      422,
    );
  if (answer && answer.SHARD_ID !== previous)
    return send({ error: errors.mismatch }, 409);
  const ip =
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for")?.split(",")[0] ||
    "unknown";
  if (
    !(await rpc("limit", { who: "guest:" + op, cap: 120 })) ||
    !(await rpc("limit", {
      who:
        "visitor:" +
        (await digest(ip + ":" + Math.floor(Date.now() / 86400000))),
      cap: 30,
    }))
  )
    return send({ error: "Too many requests. Please wait a minute." }, 429, {
      "Retry-After": "60",
    });
  const result = await rpc("guest_visit", {
    who: await digest("visitor:" + session),
    op,
    previous_id: previous,
    answer,
  });
  if (result.error)
    return send(
      { error: errors[result.error] || "Check your current prompt." },
      result.error === "limit" ? 429 : 409,
    );
  if (result.status === "open" && (await digest(result.data)) !== result.hash)
    throw Error("Integrity check failed");
  return send(result);
}
