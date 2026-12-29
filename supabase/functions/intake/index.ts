import { digest, parse, check } from "../_shared/core.js";
import { read, response, user, rpc } from "../_shared/server.js";
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return response({});
  if (req.method !== "POST") return response({}, 405);
  try {
    const { action, id, raw, model, family } = await read(req);
    const uid = await user(req);
    if (action === "home") return response(await rpc("home", { uid }));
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
    return response(await rpc("home", { uid }));
  } catch (e) {
    return response(
      { error: e instanceof Error ? e.message : "Invalid request" },
      400,
    );
  }
});
