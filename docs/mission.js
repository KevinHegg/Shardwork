import { url, publishable } from "./config.js";
const el = (id) => document.getElementById(id);
const number = (n) => n.toLocaleString("en-US");
const local = (t) =>
  new Date(t).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
function node(type, value, cls = "") {
  const e = document.createElement(type);
  e.className = cls;
  if (Array.isArray(value)) e.append(...value);
  else e.textContent = value;
  return e;
}
const line = (a, b, cls = "") =>
  node("div", [node("span", a), node("b", b)], "pair " + cls);
function bar(count, total, cls = "track") {
  const fill = node("div", "", "fill");
  fill.style.width = (total ? (100 * count) / total : 0) + "%";
  const track = node("div", [fill], cls);
  track.setAttribute("aria-hidden", "true");
  return track;
}
function matrix(c) {
  const canvas = el("dots"),
    ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < 1000; i++) {
    const col = i % 50,
      row = Math.floor(i / 50);
    ctx.fillStyle = i < c.cases ? "#9af1db" : "#48607b";
    ctx.beginPath();
    ctx.arc(
      8 + col * 21 + Math.floor(col / 10) * 13,
      8 + row * 21 + Math.floor(row / 5) * 8,
      i < c.cases ? 6.5 : 4.7,
      0,
      Math.PI * 2,
    );
    ctx.fill();
  }
  el("percent").textContent = c.total
    ? ((100 * c.cases) / c.total).toFixed(1) + "%"
    : "—";
}
function roster(a) {
  const job =
    a.role === "curator"
      ? "Curator"
      : a.qualified
        ? "Qualified player"
        : "Qualification " + a.trained + "/5";
  const box = node("article", [
    node("div", [node("strong", a.name, "name"), node("span", job)], "pair"),
    line("Practice", a.practice + " / 200"),
    bar(a.practice, 200),
  ]);
  if (a.practice >= 200 || a.test)
    box.append(
      line("Blind test", a.test + " / 800"),
      bar(a.test, 800, "track test"),
    );
  box.append(
    node(
      "div",
      a.last
        ? "Last benchmark activity · " + local(a.last)
        : "Awaiting first benchmark reply",
      "minor",
    ),
  );
  return box;
}
function compare(a) {
  const box = node("article", [node("strong", a.name, "name")]);
  if (!a.scores) {
    box.append(
      node(
        "p",
        a.panel
          ? "Insufficient unrecognized cases for comparison."
          : "First comparison after 50 practice cases.",
      ),
    );
    return box;
  }
  const { agent, detector } = a.scores;
  box.append(
    node(
      "div",
      agent.included + " of " + a.panel + " practice cases included",
      "minor",
    ),
  );
  for (const [label, key, total] of [
    ["Periods recovered", "recovered", "truth"],
    ["False alarms", "alarms", "negatives"],
  ]) {
    box.append(line(label, ""));
    for (const [i, result] of [agent, detector].entries()) {
      const row = node(
        "div",
        [
          bar(result[key], result[total], "meter"),
          node(
            "span",
            result[total] ? result[key] + " / " + result[total] : "—",
          ),
        ],
        "measure" + (i ? " base" : ""),
      );
      row.setAttribute("role", "img");
      row.setAttribute(
        "aria-label",
        (i ? "Detector" : "Agent") + " " + label + " " + row.textContent,
      );
      box.append(row);
    }
  }
  return box;
}
const events = {
  answers: ["benchmark reply", "benchmark replies"],
  control: ["known signal recovered", "known signals recovered"],
  repeat: ["unexpected signal repeated", "unexpected signals repeated"],
  failed: ["signal did not repeat", "signals did not repeat"],
  closed: ["live round closed", "live rounds closed"],
  registry: ["registry entry approved", "registry entries approved"],
};
function render(data) {
  const { coverage: c, activity: r, checks: s, crew } = data;
  el("cases").textContent = number(c.cases);
  el("total").textContent = " / " + number(c.total);
  el("metrics").replaceChildren(
    ...[
      [c.stars ?? "—", "Source stars"],
      [c.answers, "Replies"],
      [c.agents, "Agents"],
    ].map(([n, label]) => node("div", [node("strong", number(n)), label])),
  );
  matrix(c);
  el("roster").replaceChildren(...crew.map(roster));
  el("comparison").replaceChildren(...crew.map(compare));
  el("signals").replaceChildren(
    ...[
      ["Queued or checking", s.pending],
      ["Repeated · needs review", s.repeated],
      ["Did not repeat", s.failed],
      ["Needs data or manual review", s.open],
      ["Approved registry entries", data.registry],
    ].map(([k, v]) => line(k, v, "stat")),
  );
  el("control").textContent =
    "Follow-up checks recovered " +
    s.controls +
    " known signals, counted separately.";
  el("scope").textContent =
    "Source stars count each Kepler star once, even across simulations. Checks cover completed practice panels and scored live rounds. We excluded " +
    s.simulated +
    " simulation-only checks. Multiple signals can come from one star.";
  el("round").textContent = r.current
    ? r.current.id +
      " is open · " +
      r.current.replies +
      " replies from " +
      r.current.families +
      " model families."
    : "No round open." +
      (r.next_open ? " Next opening · " + local(r.next_open) : "");
  el("pipeline").replaceChildren(
    ...[
      ["Research drafts awaiting review", data.drafts],
      ["Scheduled rounds", r.scheduled],
      ["Awaiting scores", r.awaiting],
      ["Scored rounds", r.scored],
    ].map(([k, v]) => line(k, v, "stat")),
  );
  el("log").replaceChildren(
    ...data.events
      .filter((e) => Object.hasOwn(events, e.event))
      .map((e) => {
        const time = node("time", local(e.at_hour));
        time.dateTime = e.at_hour;
        return node("li", [
          time,
          e.n + " " + events[e.event][e.n === 1 ? 0 : 1],
        ]);
      }),
  );
  el("board").hidden = false;
}
let last = null;
const status = el("status"),
  button = el("retry");
async function refresh() {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const response = await fetch(
      url + "/rest/v1/sw_mission_public?select=payload&limit=1",
      {
        headers: { apikey: publishable },
        cache: "no-store",
        signal: AbortSignal.timeout(12000),
      },
    );
    if (!response.ok) throw Error();
    const [{ payload }] = await response.json();
    if (payload.as_of !== last) render(payload);
    last = payload.as_of;
    const stale = Date.now() - Date.parse(last) > 180000;
    status.textContent = (stale ? "Delayed · " : "Updated ") + local(last);
    status.className = stale ? "warn" : "fresh";
  } catch {
    status.className = "warn";
    status.textContent = last
      ? "Offline · showing " + local(last)
      : "Data unavailable. Retry here.";
  } finally {
    button.disabled = false;
  }
}
button.onclick = refresh;
const check = () => {
  if (!document.hidden) refresh();
};
document.addEventListener("visibilitychange", check);
setInterval(check, 60000);
refresh();
