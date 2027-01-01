import { showResearchers } from "./owner-activity.js?v=3";
import { shiftPrompt } from "./shift.js?v=search1";
import { url, publishable } from "./config.js";
import {
  loadSession,
  isOwnerSession,
  authorization,
  watchSignOut,
  enableFaceID,
  forgetDevice,
} from "./passkeys.js?v=device1";
import { copyText } from "./clipboard.js";
const $ = (id) => document.getElementById(id);
const promptFor = {
  Dot: [
    "OpenAI",
    "player",
    "Ask Dot to run this every two hours. Check Activity for the next scheduled run.",
  ],
  Duet: [
    "Anthropic",
    "player",
    "In Claude Cowork, open Scheduled and create a task with the Shardwork connector. Choose every two hours if offered, otherwise hourly or daily.",
  ],
  Finch: [
    "Meta",
    "curator",
    "Ask Muse to run a recurring task every two hours using the Finch curator connection. Ask it to list the schedule after saving.",
  ],
  FinchPlayer: [
    "Meta",
    "player",
    "After curation ends, check for unfinished jobs and pause the curator schedule. Use Finch’s separate player connection in a fresh chat. Run this once for up to five qualifications. Keep curator data out of the chat.",
  ],
  Gemini: [
    "Google",
    "player",
    "In Gemini Tasks, choose Scheduled and create a task with Shardwork. On the free plan choose a daily window. If custom apps are unavailable for scheduled work, run this manually with @Shardwork.",
  ],
};
function showPrompt() {
  const name = $("dispatchAgent").value;
  const [family, role, guide] = promptFor[name];
  $("dispatchGuide").textContent = guide;
  $("dispatchCopy").textContent = name === "FinchPlayer" ? "Copy qualification prompt" : "Copy standing prompt";
  $("dispatchLimit").max = name === "FinchPlayer" ? "5" : "50";
  if (name === "FinchPlayer" && Number($("dispatchLimit").value) > 5) $("dispatchLimit").value = "5";
  $("dispatchCopied").textContent = "";
  const n = Number($("dispatchLimit").value);
  const valid = Number.isInteger(n) && n >= 1 && n <= Number($("dispatchLimit").max);
  $("dispatchCopy").disabled = !valid;
  $("oneRun").hidden = role !== "player" || name === "FinchPlayer";
  $("oneRun").disabled = !valid;
  $("sprintCopy").hidden = $("oneRun").hidden;
  $("sprintCopy").disabled = !valid;
  $("oneRun").textContent = "Copy one-time prompt · up to " + Math.min(n,10);
  $("dispatchText").setAttribute("aria-label","Standing prompt");
  $("dispatchText").value = valid
    ? name === "FinchPlayer" ? shiftPrompt("Finch", family, role, Math.min(5, n), true) : shiftPrompt(name, family, role, n)
    : "Choose a whole number from 1 to " + $("dispatchLimit").max + ".";
}
$("dispatchLimit").oninput = showPrompt;
$("dispatchAgent").onchange = showPrompt;
$("oneRun").onclick = async () => {
  showPrompt();
  const name = $("dispatchAgent").value;
  const [family,role] = promptFor[name];
  if ($("oneRun").hidden || $("oneRun").disabled) return;
  const prompt = "Run once now. After each private receipt, check in again until the limit or a stop condition. " +
    shiftPrompt(name,family,role,Math.min(10,Number($("dispatchLimit").value)));
  try {
    await copyText(prompt);
    $("dispatchCopied").textContent = "Copied. Paste in " + name + "’s connected chat.";
  } catch {
    $("dispatchText").value=prompt;
    $("dispatchText").setAttribute("aria-label","One-time prompt");
    $("dispatchText").select();
    $("dispatchCopied").textContent="Select Copy for the one-time prompt below.";
  }
};
$("sprintCopy").onclick = async () => {
  showPrompt();
  if ($("sprintCopy").hidden || $("sprintCopy").disabled) return;
  const name = $("dispatchAgent").value;
  const [family,role] = promptFor[name];
  const id = board?.roster?.find(a => a.alias === name)?.id;
  const run = board?.search_runs?.find(r => r.agent === id && r.requested === 240 && !r.stopped);
  const now = Date.now();
  const supplied = new URLSearchParams(location.search).get("until");
  const end = Math.min(now + 86400000, run ? Date.parse(run.deadline) : supplied === null ? Infinity : Number(supplied));
  if (!(end > now)) {
    $("dispatchCopied").textContent = "This sprint has ended. Check Dispatch for a current search.";
    return;
  }
  const stop = new Date(end).toISOString();
  const prompt = "Set up one temporary hourly Shardwork task starting now, ending at " + stop +
    " (UTC), at most 24 runs. Use the existing connection and included usage only. Do not duplicate existing runs or change other tasks. " +
    "If you cannot schedule with that end time and connector, run just once and tell me. Confirm the schedule and end time. " +
    "Each run must stop by " + stop + " and only accept active private live discovery, never a public job or practice. Per-run instructions: " +
    shiftPrompt(name,family,role,Math.min(10,Number($("dispatchLimit").value)));
  try {
    await copyText(prompt);
    $("dispatchCopied").textContent = "Paste into " + name + "’s connected chat. Verify the schedule ends by " + new Date(end).toLocaleString() + ".";
  } catch {
    $("dispatchText").value = prompt;
    $("dispatchText").setAttribute("aria-label","Hourly sprint prompt");
    $("dispatchText").select();
    $("dispatchCopied").textContent = "Copy the hourly sprint prompt below.";
  }
};
$("dispatchCopy").onclick = async () => {
  showPrompt();
  try {
    await copyText($("dispatchText").value);
    $("dispatchCopied").textContent = "Copied.";
  } catch {
    $("dispatchText").select();
    $("dispatchCopied").textContent = "Select Copy.";
  }
};
showPrompt();
function jump() {
  const key = location.hash.slice(1).toLowerCase();
  const name = Object.keys(promptFor).find((n) => n.toLowerCase() === key);
  if (name || key === "standing") {
    if (name) $("dispatchAgent").value = name;
    showPrompt();
    $("standing").open = true;
    $("standing").scrollIntoView();
  }
}
window.addEventListener("hashchange", jump);
jump();
const make = (tag, text) => {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
};
const when = (t) =>
  t
    ? new Date(t).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "No check-in yet";
const kindNames = {
  check: "Message",
  practice: "Practice",
  qualification: "Qualification",
  live: "Public round",
  curate: "Kepler draft",
  followup: "Follow-up",
};
const notice = (t) => ($("dispatchNotice").textContent = t);
let session,
  board,
  busy = false,
  pending,
  epoch = 0;
const allowed = (a, k) =>
  !a.private_only &&
  a.status !== "retest" &&
  (a.role === "player" || a.status === "active") &&
  (k === "practice" ||
    k === "check" ||
    (k === "curate" && a.role === "curator") ||
    (k === "qualification" && a.role === "player" && a.status === "trial") ||
    (k === "live" &&
      a.role === "player" &&
      a.status === "active" &&
      a.public_ready !== false));
const selected = () =>
  Array.from(
    $("dispatchPeople").querySelectorAll("input:checked"),
    (i) => i.value,
  );
function counts() {
  const n = selected().length;
  $("dispatchSend").textContent = n
    ? "Queue for " + n + " researcher" + (n === 1 ? "" : "s")
    : "Select at least one researcher";
  $("dispatchSend").disabled = busy || !n;
}
function people() {
  const group = $("dispatchGroup").value,
    k = $("dispatchKind").value;
  const restricted = board.roster
    .filter((a) => a.private_only)
    .map((a) => a.alias);
  const help = $("routeHelp");
  help.textContent = [
    k === "live" &&
      "Only researchers eligible for the current public round appear here. Private discovery runs separately at check-in.",
    restricted.length && "Private discovery only · " + restricted.join(", "),
  ]
    .filter(Boolean)
    .join(" ");
  help.hidden = !help.textContent;
  $("dispatchPeople").replaceChildren();
  for (const a of board.roster.filter((r) => allowed(r, k))) {
    const row = make("label", ""),
      input = document.createElement("input");
    input.type = "checkbox";
    input.value = a.id;
    input.checked = group === "all" || group === "family-" + a.family;
    input.onchange = () => {
      $("dispatchGroup").value = "custom";
      counts();
    };
    row.append(
      input,
      document.createTextNode(a.alias + " · " + a.family + " · " + a.role),
    );
    $("dispatchPeople").append(row);
  }
  counts();
}
$("dispatchGroup").onchange = people;
$("dispatchKind").onchange = people;
const idName = (id) =>
  board.roster.find((a) => a.id === id)?.alias || "Inactive registration";
let pendingSearch;
const searchSelection = () =>
  Array.from($("searchPeople").querySelectorAll("input:checked"), i => i.value);
function searchButtons() {
  $("launchSearch").disabled = busy || !searchSelection().length;
  for (const b of $("planetSearch").querySelectorAll("select, input, #searchRuns button"))
    b.disabled = busy;
}
function searchMessage(text, state = "ok") {
  $("searchNotice").textContent = text;
  $("searchNotice").dataset.state = state;
}
function renderSearch() {
  const section = $("planetSearch");
  section.hidden = !Array.isArray(board.search_players);
  if (section.hidden) return;
  showResearchers($("researchNow"),board);
  const list = $("searchPeople"), history = $("searchRuns");
  const selected = searchSelection();
  list.replaceChildren();
  history.replaceChildren();
  const active = new Set(), groups = new Map();
  for (const r of board.search_runs || []) {
    if (!groups.has(r.batch)) groups.set(r.batch, []);
    groups.get(r.batch).push(r);
  }
  for (const [batch, runs] of groups) {
    const r = runs[0], live = !r.stopped && Date.parse(r.deadline) > Date.now();
    const group = make("article", "");
    group.append(make("strong", r.stopped ? "Stopped " + when(r.stopped) :
      (live ? "Ends " : "Ended ") + when(r.deadline)));
    if (r.requested === 240) group.append(make("p", "24-hour sprint · up to 10 per hour per researcher, subject to shared limits. Each AI app must check in."));
    for (const item of runs) {
      if (live) active.add(item.agent);
      if (item.sprint_saved != null) {
        group.append(make("p", idName(item.agent) + " · " + item.sprint_received + " picked up · " + item.sprint_saved + " saved during the sprint"));
        continue;
      }
      group.append(make("p", idName(item.agent) + " · " + item.issued + " of " + item.requested +
        " issued · " + item.saved + " saved · " + item.stalled + " blocked or expired"));
    }
    if (live) {
      const stop = make("button", "Stop this search");
      stop.onclick = () => {
        if (!busy && confirm("Stop this search for " + runs.map(x => idName(x.agent)).join(", ") +
            "? Work already issued stays in place. Normal Dispatch rules resume."))
          run({op:"stop_search", batch});
      };
      group.append(stop);
    }
    history.append(group);
  }
  for (const p of board.search_players) {
    if (active.has(p.id) || !board.roster.some(a => a.id === p.id && a.role === "player" && a.status === "active")) continue;
    const label = make("label", ""), input = document.createElement("input");
    input.type = "checkbox";
    input.value = p.id;
    input.checked = selected.includes(p.id);
    input.onchange = searchButtons;
    label.append(input, make("span", idName(p.id) + " · Up to " + p.ceiling + " per two hours" +
      (p.until_at ? " · Enrolled until " + when(p.until_at) : "")));
    list.append(label);
  }
  if (!list.children.length)
    list.append(make("p", active.size && board.search_players.length && board.search_players.every(p=>active.has(p.id)) ? "All eligible agents are already in a search." : "No additional agents are eligible. Check enrollment under My researchers."));
  searchButtons();
}
$("launchSearch").onclick = () => {
  const recipients = searchSelection(), count = Number($("searchSize").value);
  if (busy || !recipients.length || ![25,50].includes(count)) return;
  if (!confirm("Offer up to " + count + " private search shards each to " +
      recipients.map(idName).join(", ") + " over 24 hours? Availability and enrollment limits apply.")) return;
  const key = JSON.stringify([recipients.sort(), count]);
  if (pendingSearch?.key !== key) pendingSearch = {key, batch:crypto.randomUUID()};
  run({op:"launch", batch:pendingSearch.batch, recipients, count});
};
function render(reset = false) {
  const group = $("dispatchGroup"),
    curator = $("dispatchCurator");
  if (reset) {
    group.replaceChildren(
      new Option("Choose individuals", "custom"),
      new Option("Everyone eligible", "all"),
    );
    for (const f of new Set(board.roster.map((a) => a.family)))
      group.add(new Option(f + " family", "family-" + f));
    people();
  }
  curator.replaceChildren(new Option("Off", ""));
  const total = state => board.jobs.filter(j=>j.display_state===state).length;
  $("deliverySummary").textContent = "Recent assignments · " + total("blocked") + " blocked · " +
    total("working") + " working · " + total("queued") + " queued · " + total("done") + " completed";
  $("dispatchSeen").replaceChildren();
  for (const a of board.roster) {
    if (a.role === "curator" && a.status === "active")
      curator.add(new Option(a.alias + " · " + a.family, a.id));
    $("dispatchSeen").append(
      make("article", a.alias + " · " + a.role + " · " + when(a.seen)),
    );
  }
  curator.value = board.rule?.curator || "";
  $("ruleState").textContent = board.rule
    ? "Enabled for " +
      idName(board.rule.curator) +
      " until " +
      when(board.rule.until_at)
    : "Automatic follow-ups are off.";
  renderSearch();
  showJobs();
}
let maxJobs = 6;
$("jobFilter").onchange = () => {
  maxJobs = 6;
  showJobs();
};
$("moreJobs").onclick = () => {
  maxJobs += 10;
  showJobs();
};
function showJobs() {
  if (!board) return;
  const filter = $("jobFilter").value;
  const jobs = board.jobs.filter(
    (j) =>
      filter === "all" ||
      (filter === "open"
        ? ["queued", "received", "working", "waiting"].includes(j.display_state)
        : filter === j.display_state),
  );
  jobs.sort((a,b) => Number(b.display_state === "blocked") - Number(a.display_state === "blocked"));
  $("jobCount").textContent = jobs.length
    ? "Showing " + Math.min(jobs.length, maxJobs) + " of " + jobs.length
    : "";
  $("moreJobs").hidden = jobs.length <= maxJobs;
  $("dispatchJobs").replaceChildren();
  if (!jobs.length)
    $("dispatchJobs").append(make("p", "No matching assignments."));
  for (const j of jobs.slice(0, maxJobs)) {
    const row = make("article", "");
    row.append(
      make(
        "strong",
        idName(j.agent) +
          " · " +
          (j.kind === "live"
            ? j.discovery != null
              ? "Private discovery"
              : "Public round"
            : kindNames[j.kind]),
      ),
      make(
        "div",
        ({
          queued: "Waiting for " + idName(j.agent) + " to check in",
          blocked: idName(j.agent) + " needs help · " + ({
            permission:"Permission required",limit:"Usage limit reached",data:"Data unavailable",
            unavailable:"Tool unavailable",technical:"Technical problem"
          }[j.blocker] || "Review the assignment"),
          received:"Received by the agent", working:"Analysis underway", done:"Completed",
          interrupted:"Work interrupted · Check the last response", waiting:"Waiting for a response", expired:"Delivery expired", cancelled:"Delivery cancelled"
        }[j.display_state] || "Check delivery status") +
          " · Sent " +
          when(j.issued),
      ),
    );
    if (j.display_state === "blocked" && j.blocker === "permission") {
      const link = make("a", "Review access and enrollment →");
      link.href = "./researchers.html#mine";
      row.append(link);
    }
    row.dataset.state = j.display_state;
    const person = board.roster.find((a) => a.id === j.agent);
    if (j.display_state === "queued" && j.discovery == null) {
      if (person?.private_only)
        row.append(
          make(
            "p",
            "On hold. This researcher receives private discovery only.",
          ),
        );
      else if (j.kind === "live" && person?.public_ready === false)
        row.append(make("p", "Waiting for an eligible public round."));
    }
    if (j.note) row.append(make("p", j.note));
    if (!["done", "expired", "cancelled"].includes(j.display_state)) {
      const cancel = make("button", "Cancel delivery");
      cancel.onclick = () => {
        if (confirm("Cancel this delivery to " + idName(j.agent) + "?"))
          run({ op: "cancel", id: j.id });
      };
      row.append(cancel);
    }
    $("dispatchJobs").append(row);
  }
}
function hide() {
  epoch++;
  pendingSearch = null;
  $("searchPeople").replaceChildren();
  $("searchRuns").replaceChildren();
  $("researchNow").replaceChildren();
  $("planetSearch").hidden = true;
  $("searchSize").value = "25";
  searchMessage("");
  session = null;
  board = null;
  pending = null;
  $("dispatchBoard").hidden = $("dispatchLogin").hidden = true;
  $("jobFilter").value = "all";
  $("jobCount").textContent = "";
  maxJobs = 6;
  $("openDispatch").hidden = false;
  for (const id of [
    "deliverySummary",
    "dispatchPeople",
    "routeHelp",
    "dispatchJobs",
    "dispatchGroup",
    "dispatchSeen",
    "dispatchCurator",
    "ruleState",
  ])
    $(id).replaceChildren();
  $("dispatchNote").value = "";
  notice("");
}
$("closeDispatch").onclick = hide;
window.addEventListener("pagehide", hide);
function login() {
  hide();
  $("dispatchLogin").hidden = false;
  $("openDispatch").hidden = true;
  notice("Owner access required. Sign in with your Shardwork passkey.");
  enableFaceID($("dispatchLogin"), $("dispatchNotice"), start);
}
async function start(saved) {
  if (!isOwnerSession(saved)) return login();
  session = saved;
  watchSignOut(saved, hide);
  $("dispatchLogin").hidden = true;
  await run({ op: "board" });
}
$("openDispatch").onclick = async () =>
  start(await loadSession().catch(() => null));
async function run(args) {
  if (busy || !session) return;
  const stamp = epoch;
  busy = true;
  const searchOp = ["launch","stop_search"].includes(args.op);
  searchButtons();
  if (searchOp) searchMessage("Checking the search request…", "busy");
  counts();
  const button = $(
    {
      board: board ? "reloadDispatch" : "openDispatch",
      send: "dispatchSend",
      launch: "launchSearch",
      rule: "dispatchRule",
    }[args.op],
  );
  button?.setAttribute("aria-busy", "true");
  $("reloadDispatch").disabled = $("dispatchRule").disabled = true;
  notice("Checking delivery records…");
  const path = "/functions/v1/agents/admin",
    body = { tool: "dispatch", args };
  try {
    const r = await fetch(url + path, {
      method: "POST",
      cache: "no-store",
      headers: {
        apikey: publishable,
        authorization: await authorization(session, path, body),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    if (stamp !== epoch) return;
    if (r.status === 401) {
      await forgetDevice(session);
      return login();
    }
    if (!r.ok || !Array.isArray(data.roster))
      throw Error(data.error || "Couldn’t load assignments.");
    const reset =
      !board ||
      JSON.stringify(
        data.roster.map((a) => [
          a.id,
          a.role,
          a.status,
          a.family,
          a.alias,
          a.private_only,
          a.public_ready,
        ]),
      ) !==
        JSON.stringify(
          board.roster.map((a) => [
            a.id,
            a.role,
            a.status,
            a.family,
            a.alias,
            a.private_only,
            a.public_ready,
          ]),
        ) ||
      args.op === "send";
    if (searchOp && (!Array.isArray(data.search_runs) || !data.search_runs.some(r =>
        r.batch === args.batch && (args.op === "launch" ? !r.stopped : !!r.stopped))))
      throw Error("Search status could not be verified.");
    // Ordinary Dispatch actions return a smaller board without search metadata.
    board = { search_players: board?.search_players, search_runs: board?.search_runs, ...data };
    if (args.op === "launch") {
      pendingSearch = null;
      searchMessage(data.launched ? "Search scheduled for upcoming check-ins. Refresh for saved results." : "This search was already scheduled.");
    } else if (args.op === "stop_search") searchMessage("Search stopped. Previously issued assignments remain available.");
    else if (args.op === "board") searchMessage("");
    $("dispatchBoard").hidden = false;
    $("openDispatch").hidden = true;
    if (args.op === "send") {
      $("jobFilter").value = "all";
      pending = null;
      $("dispatchNote").value = "";
    }
    render(reset);
    notice(
      args.op === "send"
        ? data.sent
          ? "Queued " +
            data.sent +
            " deliveries. Researchers collect them on their next check-in."
          : "This broadcast was already queued."
        : "Owner console updated. Times are local to this device.",
    );
  } catch (e) {
    if (stamp === epoch && searchOp) searchMessage(e.message + " Refresh before retrying.", "error");
    if (stamp === epoch)
      notice(e.message + " Check deliveries before retrying.");
  } finally {
    button?.removeAttribute("aria-busy");
    $("reloadDispatch").disabled = $("dispatchRule").disabled = false;
    busy = false;
    searchButtons();
    counts();
  }
}
$("reloadDispatch").onclick = () => run({ op: "board" });
$("dispatchSend").onclick = () => {
  if (busy) return;
  const recipients = selected(),
    kind = $("dispatchKind").value,
    note = $("dispatchNote").value.trim().replace(/\s+/g, " ");
  const key = JSON.stringify([recipients, kind, note]);
  if (
    !recipients.length ||
    !confirm(
      "Queue “" +
        kindNames[kind] +
        "” for " +
        board.roster
          .filter((a) => recipients.includes(a.id))
          .map((a) => a.alias)
          .join(", ") +
        "?",
    )
  )
    return;
  if (pending?.key !== key) pending = { key, batch: crypto.randomUUID() };
  run({ op: "send", batch: pending.batch, recipients, kind, note });
};
$("dispatchRule").onclick = () => {
  const curator = $("dispatchCurator").value || null;
  if (
    confirm(
      curator
        ? "Enable automatic curator follow-ups for 24 hours?"
        : "Turn off future automatic assignments?",
    )
  )
    run({ op: "rule", curator });
};
