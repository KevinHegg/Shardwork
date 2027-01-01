import { loadTeam } from "./team.js";
import { benchmarkPrompt } from "./benchmark-prompt.js?v=3";
import { sky } from "./art.js";
import { copyText } from "./clipboard.js";
import { url } from "./config.js";
const $ = (id) => document.getElementById(id);
sky();
window.addEventListener("resize", sky);
const requested = new URLSearchParams(location.search).get("agent");
let agent = requested === "muse" ? "Muse" : "Claude";
if (requested === "muse" || requested === "claude") $("manual").open = true;
function render() {
  $("prompt").value = benchmarkPrompt(agent, Number($("stage").value));
  $("muse").classList.toggle("primary", agent === "Muse");
  $("claude").classList.toggle("primary", agent === "Claude");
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
  void loadTeam();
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
