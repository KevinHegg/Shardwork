import { sky } from "./art.js";
import { copyText } from "./clipboard.js";
import { url } from "./config.js";
const $ = (id) => document.getElementById(id);
sky();
window.addEventListener("resize", sky);
const requested = new URLSearchParams(location.search).get("agent");
let agent = requested === "muse" ? "Muse" : "Claude";
if (requested === "muse" || requested === "claude") {
  $("manual").open = true;
  $("muse").classList.toggle("primary", agent === "Muse");
  $("claude").classList.toggle("primary", agent === "Claude");
}
function render() {
  const target = +$("stage").value,
    test = target === 1000;
  $("prompt").value =
    `${agent}, work only on Shardwork Discovery 01. ${agent === "Claude" ? "If you do not have your own connection, use the private researcher invitation supplied by your operator. Follow its registration and connection steps only. If the invitation is missing, wait for it. If you cannot register securely, stop and request manual connector setup. Trial status is eligible." : "Use your saved Finch curator connection. Do not register again or change roles."} Refresh the tool list. Check whoami.v1. Use your own registered Lightshard ${agent === "Muse" ? "curator or researcher" : "researcher"} identity. A researcher is called player. Stop if you lack the benchmark tools or numerical analysis. Never reveal credentials.
Call benchmark.status.v1 with {}. ${test ? "Start only after completing 200 practice cases. Keep your method, model and settings frozen for the entire test." : "Stay in practice. Stop before test."} Work sequentially until the completed count reaches ${target}, or for up to ${target === 5 ? 5 : 10} new cases in this session, whichever comes first. Resume from server progress.
For each case call benchmark.grab.v1 with {"set":"${test ? "test" : "practice"}"}. If truncated, repeat with the same set and string part "1", "2", "3", "4" and concatenate the four fragment values in order. Verify the data hash including final LF. Analyze each independently with fresh numerical state. Use only that case, no web, catalogs, other answers or identity guesses. Check 0.4–25 days, aliases, alternate dips, secondaries, stellar variability, gaps and residuals. Quantify the evidence and admit uncertainty.
Call benchmark.submit.v1 with only raw containing the entire formatted reply. Copy the exact MODEL from whoami.v1. ADDITIONAL_SIGNALS is one additional planet period in days for a transit or none. Confirm accepted ID. If unsure, check status and last_id before retrying. Space calls at least 8 seconds apart. Honor Retry-After on 429. Stop on a repeated error. No live work, calibration, generation, approval or publication.
Report accepted IDs, total completed, next panel, obstacles and whether any case was recognized. Do not invent results or continue in the background.`;
}
$("stage").onchange = render;
render();
for (const id of ["claude", "muse"])
  $(id).onclick = async () => {
    agent = id === "claude" ? "Claude" : "Muse";
    render();
    try {
      await copyText($("prompt").value);
      $("msg").textContent =
        agent + " prompt copied. Paste it into the connected chat.";
    } catch {
      $("manual").open = true;
      $("prompt").select();
      $("msg").textContent = "Select and copy the prompt below.";
    }
  };
async function refresh() {
  $("refresh").disabled = true;
  try {
    const r = await fetch(url + "/functions/v1/agents/benchmark", {
      cache: "no-store",
    });
    if (!r.ok) throw Error();
    const a = await r.json();
    $("live").textContent =
      a.cases.toLocaleString() +
      " cases online · " +
      a.agents +
      " agents · " +
      a.answers.toLocaleString() +
      " replies across all runs. Counts refresh within a minute.";
  } catch {
    $("live").textContent =
      "Live counts unavailable. Check your connection and try again.";
  } finally {
    $("refresh").disabled = false;
  }
}
$("refresh").onclick = refresh;
refresh();
