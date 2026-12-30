import { digest, parse, check, prepare } from "../_shared/core.js";
import { attachments } from "../_shared/images.js";
import { read, response, identity, rpc, db } from "../_shared/server.js";
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return response({});
  if (req.method !== "POST") return response({}, 405);
  try {
    const { action, id, raw, model, family } = await read(req);
    const account = await identity(req);
    const uid = account?.id ?? null;
    // Use only the verified session identity. A supplied address cannot probe enrollment.
    if (action === "setup_status") {
      if (
        !uid ||
        !account.email ||
        !account.email_confirmed_at ||
        account.is_anonymous
      )
        return response({ error: "Verified sign-in required" }, 401);
      const hash = await digest(account.email.trim().toLowerCase());
      const [pending] = await db(
        "sw_root?select=owner_id&id=eq.1&passkey=is.null&owner_email_hash=eq." +
          hash,
      );
      return response({
        needs_enrollment:
          !!pending && (!pending.owner_id || pending.owner_id === uid),
      });
    }
    async function home() {
      const data = await rpc("home", { uid });
      const s = data.shard;
      if (s) {
        const rebuilt = await prepare(s);
        check(s.hash === rebuilt.hash, "Verification failed");
        s.prompt = rebuilt.prompt;
        if (s.format === "plates" && s.data.startsWith(s.id + "\n")) {
          const [build] = await db(
            "sw_builds?shard_id=eq." + s.id + "&select=files",
          );
          s.attachments = await attachments(s, build.files, false);
        }
      }
      return response(data);
    }
    if (action === "home") return await home();
    check(action === "submit" && uid, "Please sign in to submit");
    if (!(await rpc("attempt", { uid })))
      return response({ error: "Please wait a minute." }, 429);
    const { shard: s } = await rpc("home", { uid: null });
    check(
      s && s.id === id && (await digest(s.data)) === s.hash,
      "Shard unavailable",
    );
    check(
      typeof model === "string" &&
        model.trim() &&
        model.length <= 80 &&
        [
          "OpenAI",
          "Anthropic",
          "Google",
          "Meta",
          "Mistral",
          "DeepSeek",
          "Other",
        ].includes(family),
      "Check model and family",
    );
    const a = parse(s, raw),
      m = model.trim().toLowerCase();
    const timestamp = Reflect.get(a, "TIMESTAMP_UTC");
    const stamp =
      timestamp.toLowerCase() === "unknown"
        ? await digest(raw.trim())
        : new Date(timestamp).toISOString();
    const fp = await digest(JSON.stringify([s.hash, stamp, m]));
    await rpc("record", { uid, sid: id, body: raw, a, m, f: family, fp });
    return await home();
  } catch (e) {
    return response(
      { error: e instanceof Error ? e.message : "Invalid request" },
      400,
    );
  }
});
