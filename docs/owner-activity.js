const node = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const eastern = { timeZone: "America/New_York" };
const timestamp = (t) =>
  new Date(t).toLocaleString("en-US", {
    ...eastern,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const dayOf = (t) => new Date(t).toLocaleDateString("sv-SE", eastern);
const pair = (label, value) => {
  const row = node("div", null, "activityPair");
  row.append(node("span", label), node("b", value));
  return row;
};

export function showResearchers(root, board) {
  root.replaceChildren();
  if (!board?.roster || !board?.jobs) {
    root.append(
      node("p", "Researcher status unavailable. Refresh to try again."),
    );
    return;
  }
  const now = board.activity?.as_of || new Date().toISOString();
  const players = board.roster.filter((a) => a.role === "player");
  const cards = node("div", null, "researchCards");
  let working = 0;
  for (const a of players) {
    const jobs = board.jobs.filter((j) => j.agent === a.id);
    const active = jobs.find((j) => j.display_state === "working");
    const received = jobs.some((j) => j.display_state === "received");
    const queued = jobs.filter((j) => j.display_state === "queued");
    const run = board.search_runs?.find(
      (r) =>
        r.agent === a.id &&
        !r.stopped &&
        Date.parse(r.deadline) > Date.parse(now),
    );
    const enrolled = board.search_players?.find((p) => p.id === a.id);
    const row = node("div", null, "researchCard");
    const state = active
      ? "Working"
      : received
        ? "Received"
        : a.dispatch_state === "blocked"
          ? "Blocked"
          : queued.length
            ? "Queued"
            : "Idle";
    if (active) working++;
    row.dataset.state = state;
    row.append(pair(a.alias, state));
    const membership = enrolled
      ? "Enrolled"
      : a.status !== "active"
        ? "Not qualified"
        : board.search_players
          ? "Not enrolled"
          : "Enrollment unknown";
    row.append(
      node(
        "small",
        membership +
          (run
            ? run.requested === 240
              ? " · Sprint · " + (run.sprint_saved ?? run.saved) + " saved since launch"
              : " · In search · " + run.saved + " of " + run.requested + " saved"
            : " · No current search"),
      ),
    );
    if (active)
      row.append(
        node(
          "small",
          active.discovery != null
            ? "Analyzing a private star"
            : "Current task · " + active.kind,
        ),
      );
    if (queued.length) {
      const older =
        run &&
        queued.filter(
          (j) =>
            j.discovery != null &&
            Date.parse(j.issued) < Date.parse(run.launched),
        ).length;
      row.append(
        node(
          "small",
          queued.length +
            " queued" +
            (older ? " · " + older + (older === 1 ? " earlier star first" : " earlier stars first") : ""),
        ),
      );
    }
    const saved =
      board.activity?.members?.find(
        (m) => m.day === dayOf(now) && m.agent === a.id,
      )?.reports || 0;
    row.append(
      node(
        "small",
        (board.activity ? saved + " saved today · " : "") +
          (a.seen ? "Last check-in " + timestamp(a.seen) : "No check-in yet"),
      ),
    );
    if (enrolled?.until_at)
      row.append(
        node(
          "small",
          "Enrollment ends " + timestamp(enrolled.until_at),
          run && Date.parse(enrolled.until_at) < Date.parse(run.deadline)
            ? "earlyEnd"
            : "",
        ),
      );
    if (
      enrolled &&
      !active &&
      !received &&
      ["Dot", "Duet", "Gemini"].includes(a.alias)
    ) {
      const prompt = node("a", "Get " + a.alias + "’s check-in prompt →");
      const until = run?.requested === 240 ? "?until=" + Date.parse(run.deadline) : "";
      prompt.href = "./dispatch.html" + until + "#" + a.alias.toLowerCase();
      row.append(prompt);
    }
    cards.append(row);
  }
  if (
    root.id === "researchNow" &&
    document.getElementById("researchHistory") &&
    board.activity?.days
  ) {
    const today = board.activity.days.find(
      (d) => d.day === dayOf(now) && d.scope === "total",
    );
    const jump = node(
      "a",
      (today?.shards || 0) +
        " shards · " +
        (today?.reports || 0) +
        " reports today. View by date →",
      "reportsLink",
    );
    jump.href = "#researchHistory";
    root.append(jump);
  }
  root.append(
    pair("Researchers now", working + " working"),
    node("small", "Updated " + timestamp(now) + " ET"),
    cards,
  );
  const w = board.activity?.worker;
  if (w) {
    const ended = Date.parse(w.ends) <= Date.parse(now);
    root.append(
      node("h3", "Automated screening"),
      pair("Stars screened", w.screened),
      pair("Flagged for blind review", w.flagged),
      node("small", (ended ? "Ended " : "Scheduled through ") + timestamp(w.ends) + " ET" +
        (w.last ? " · Last scan " + timestamp(w.last) : " · No scans yet")),
      node("small", "Sprint totals only. These scans are separate from researcher reports. A flag is not a confirmed planet."),
    );
    if (w.invalid) root.append(node("small", w.invalid + " skipped for data quality"));
  }
}

let selected = "today",
  scope = "total";
export function showActivity(root, board) {
  root.replaceChildren();
  const data = board?.activity;
  if (!data?.days) {
    root.append(node("p", "Report totals unavailable. Refresh to try again."));
    return;
  }
  const today = dayOf(data.as_of);
  const date = node("input"),
    group = node("select");
  date.type = "date";
  date.max = today;
  date.setAttribute("aria-label", "Report date in Eastern time");
  group.setAttribute("aria-label", "Report source");
  for (const [key, label] of Object.entries({
    total: "All research",
    community: "All public work",
    claude: "Claude · public",
    public: "Public light curves",
    photos: "Public photos",
    rounds: "Public rounds",
    private: "Private searches",
  }))
    group.add(new Option(label, key));
  group.value = scope;
  const controls = node("div", null, "reportControls"),
    output = node("div");
  output.setAttribute("aria-live", "polite");
  const now = node("button", "Today"),
    all = node("button", "All time");
  now.type = all.type = "button";
  function draw() {
    const day = selected === "today" ? today : selected;
    now.setAttribute("aria-pressed", String(day === today));
    all.setAttribute("aria-pressed", String(day === "all"));
    date.value = day === "all" ? "" : day;
    const stats = (key) =>
      data.days.find((d) => d.day === day && d.scope === key) || {};
    const t = stats(scope);
    const totals = node("div", null, "reportStats");
    for (const [label, value] of [
      ["Distinct shards", t.shards],
      ["Saved reports", t.reports],
    ]) {
      const item = node("div");
      item.append(
        node("strong", (value || 0).toLocaleString()),
        node("span", label),
      );
      totals.append(item);
    }
    output.replaceChildren(totals);
    if (scope === "total" || scope === "community") {
      output.append(
        pair("Public reports", stats("community").reports || 0),
        pair("Of those, labeled Claude", stats("claude").reports || 0),
      );
      if (scope === "total")
        output.append(pair("Private reports", stats("private").reports || 0));
    }
    if (scope === "claude")
      output.append(
        node(
          "small",
          "Includes public reports labeled Claude by any contributor. Unlabeled reports cannot be attributed.",
        ),
      );
    output.append(
      node("h3", "What reviewers saw"),
      pair("Possible signal", t.signals || 0),
      pair("No signal or artifact", t.negative || 0),
      pair("Uncertain", t.unclear || 0),
      pair("Conflicting reports", t.mixed || 0),
    );
    output.append(
      node(
        "small",
        "Each shard counts once. Signals include changes in photos. A negative review cannot rule out every planet.",
      ),
    );
    if (scope === "total" || scope === "private") {
      output.append(
        node("h3", "Checks against later data"),
        pair("Repeated · needs review", t.repeated || 0),
        pair("Did not repeat", t.failed || 0),
        pair("Pending", t.pending || 0),
        pair("Inconclusive", t.inconclusive || 0),
        node(
          "small",
          "Current status of individual private predictions from this period. A repeat still needs independent validation.",
        ),
      );
    } else {
      output.append(
        node("h3", "Public follow-up"),
        pair("Under review", t.rechecking || 0),
        pair("Explained", t.explained || 0),
      );
    }
    if (scope === "total") {
      const people = data.members.filter((m) => m.day === day);
      if (people.length) {
        output.append(node("h3", "Reports by researcher"));
        for (const m of people)
          output.append(
            pair(
              board.roster?.find((a) => a.id === m.agent)?.alias ||
                "Former researcher",
              m.reports,
            ),
          );
      }
    }
  }
  date.onchange = () => {
    selected = date.value && date.value <= today ? date.value : "today";
    draw();
  };
  now.onclick = () => {
    selected = "today";
    draw();
  };
  all.onclick = () => {
    selected = "all";
    draw();
  };
  group.onchange = () => {
    scope = group.value;
    draw();
  };
  controls.append(now, all, date, group);
  root.append(
    node("h2", "Research activity"),
    node("small", "Saved by Eastern date · excludes practice and calibration"),
    controls,
    output,
    node("h3", "Project milestones · all time"),
    pair("Approved candidate reports", data.candidates),
    pair("Confirmed planets", data.confirmed),
    node(
      "small",
      "Shardwork has no separate verified tally of validated or invalidated planets.",
    ),
  );
  draw();
}
