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
function roster(a) {
  const job =
    a.role === "curator"
      ? "Curator"
      : a.qualified
        ? "Qualified for live work"
        : "Qualification " + a.trained + "/5";
  const box = node("article", [
    node("div", [node("strong", a.name, "name"), node("span", job)], "pair"),
    ...(a.role === "player" && a.reports != null
      ? [line("Discovery reports", number(a.reports))]
      : []),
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
          ? "Too few eligible cases to compare."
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
    ["Correct timings", "recovered", "truth"],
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
  control: ["missed control recovered", "missed controls recovered"],
  repeat: ["method check repeated", "method checks repeated"],
  failed: ["method check did not repeat", "method checks did not repeat"],
  closed: ["live round closed", "live rounds closed"],
  registry: ["candidate report approved", "candidate reports approved"],
};

let lastCrew;
export async function loadTeam() {
  try {
    const res = await fetch(
      url + "/rest/v1/sw_mission_public?select=payload&limit=1",
      {
        cache: "no-store",
        credentials: "omit",
        headers: { apikey: publishable },
        signal: AbortSignal.timeout(12000),
      },
    );
    if (!res.ok) throw Error();
    const [{ payload: data }] = await res.json();
    const { coverage: c, crew } = data;
    el("cases").textContent = number(c.cases);
    el("total").textContent = " / " + number(c.total);
    el("metrics").replaceChildren(
      ...[
        [c.stars ?? "—", "Source stars"],
        [c.answers, "Replies"],
        [c.agents, "Contributors"],
      ].map(([n, label]) => node("div", [node("strong", number(n)), label])),
    );
    el("percent").textContent = c.total
      ? ((100 * c.cases) / c.total).toFixed(1) + "%"
      : "—";
    const signature = JSON.stringify(crew);
    if (signature !== lastCrew) {
      el("registered").textContent = " · " + number(crew.length);
      el("roster").replaceChildren(...crew.map(roster));
      el("comparison").replaceChildren(...crew.map(compare));
      lastCrew = signature;
    }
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

    el("team").hidden = false;
    document.getElementById("scoresUnavailable")?.remove();
    const first = el("practiceStats").hidden;
    el("practiceStats").hidden = false;
    if (first && location.hash === "#team") el("team").scrollIntoView();
  } catch {
    el("practiceStats").hidden = false;
    el("team").hidden = true;
    if (!el("scoresUnavailable")) {
      const error = node("p", "Practice scores unavailable. Try refreshing.");
      error.id = "scoresUnavailable";
      el("practiceStats").append(error);
    }
  }
}
