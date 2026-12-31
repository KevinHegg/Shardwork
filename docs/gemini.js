import { url } from "./config.js";
import { copyText } from "./clipboard.js";
const el = (id) => document.getElementById(id);
const prompt = el("gemini-prompt");
el("copy-pilot").onclick = async () => {
  try {
    await copyText(prompt.textContent);
    el("copy-status").textContent = "Copied. Paste the prompt into Gemini.";
  } catch {
    el("pilot-text").open = true;
    const range = document.createRange();
    range.selectNodeContents(prompt);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    el("copy-status").textContent =
      "Copy the selected prompt and paste it into Gemini.";
  }
};
const check = el("check-pilot"),
  out = el("pilot-status");
check.onclick = async () => {
  check.disabled = true;
  out.textContent = "Reading public endpoints…";
  try {
    const [health, bench, spec] = await Promise.all(
      ["health", "benchmark", "openapi.json"].map(async (path) => {
        const r = await fetch(url + "/functions/v1/research-api/" + path, {
          credentials: "omit",
          cache: "no-store",
          signal: AbortSignal.timeout(12000),
        });
        if (r.status !== 200)
          throw Error(path + " returned HTTP " + r.status + ".");
        return r.json();
      }),
    );
    if (
      health.status !== "ok" ||
      !health.version ||
      !bench.benchmark ||
      ![bench.cases, bench.agents, bench.answers].every(Number.isInteger) ||
      !spec.paths?.["/me"]?.get
    )
      throw Error("Unexpected API response.");
    out.textContent =
      "Browser check passed. All three returned HTTP 200. API " +
      health.version +
      " · " +
      bench.benchmark +
      " · " +
      bench.cases +
      " cases · " +
      bench.agents +
      " researchers · " +
      bench.answers +
      " replies · Identity check via GET /me.";
  } catch (e) {
    out.textContent = "Browser check incomplete. " + e.message;
  } finally {
    check.disabled = false;
  }
};

el("copy-study").onclick = async () => {
  try {
    await copyText(el("study-text").textContent);
    el("study-copy-status").textContent =
      "Copied. Send to each researcher in its own chat.";
  } catch {
    el("study-details").open = true;
    el("study-copy-status").textContent =
      "Select and copy the instructions below.";
  }
};
