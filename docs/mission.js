import { outcomeLabel } from "./labels.js";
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
const count = (n, singular, plural = singular + "s") =>
  number(n) + " " + (n === 1 ? singular : plural);
let selected = "strong";
function findings(data) {
  // The older checks mix benchmark and scored rounds. Never use them as
  // fallback counts for private discovery, even during a snapshot rollout.
  const { search_checks: search, discovery: d, registry } = data;
  el("conclusion").textContent = registry
    ? count(registry, "published candidate report") +
      " across Shardwork. Candidates still need independent confirmation."
    : "No published candidates yet.";
  const progress = el("reviewProgress");
  const message = search
    ? "We record the predicted timing before checking later observations. Several predictions can refer to the same star."
    : "Follow-up counts for this search are unavailable in this snapshot.";
  const overview = el("overview");
  overview.replaceChildren();
  if (d?.total)
    overview.append(
      node(
        "strong",
        count(d.reviewed, "star") + " reviewed out of " + number(d.total),
      ),
      bar(d.reviewed, d.total),
      ...(d.paired == null
        ? []
        : [
            node(
              "p",
              number(d.paired) + " checked by at least two AI families.",
            ),
          ]),
    );
  const link = node("a", "See search details →");
  link.href = "#shards";
  progress.hidden = false;
  progress.replaceChildren(message + " ", link);
  const cards = [
    [
      "strong",
      search?.review,
      "Repeated dips",
      "Predictions that need review",
      "These predictions passed a repeat check. A known planet, an eclipsing pair of stars or an instrument effect can still explain a dip.",
    ],
    [
      "again",
      search?.pending,
      "Awaiting checks",
      "Predictions queued or in progress",
      "We check later telescope data at the times the AI predicted. Archive limits can delay a check.",
    ],
    [
      "failed",
      search?.failed,
      "Didn’t repeat",
      "Predictions that failed the check",
      "The later observations did not support the predicted pattern. Other planets could still orbit that star.",
    ],
    [
      "unclear",
      search?.inconclusive,
      "Inconclusive",
      "More data or review needed",
      "Some predictions need a manual check. Others lack enough usable observations from separate visits.",
    ],
  ];
  const buttons = el("tiles");
  for (const [id, n, title, caption, explanation] of cards) {
    let b = el("tile-" + id);
    if (!b) {
      b = node("button", [
        node("strong", ""),
        node("span", title),
        node("small", caption),
      ]);
      b.id = "tile-" + id;
      b.setAttribute("aria-controls", "explainer");
      b.onclick = () => {
        selected = id;
        findings(current);
      };
      buttons.append(b);
    }
    b.firstChild.textContent = n == null ? "—" : number(n);
    b.querySelector("small").textContent = caption;
    b.setAttribute("aria-pressed", selected === id);
    if (selected === id && el("explainer").textContent !== explanation)
      el("explainer").textContent = explanation;
  }
}
function roundRow(id, headline, detail, kind) {
  const label = /^lightshard-\d+$/i.test(id) ? "Shard " + id.split("-")[1] : id;
  return node(
    "article",
    [
      node("strong", label),
      node("div", [node("b", headline), node("p", detail)]),
    ],
    "round " + kind,
  );
}
function drawRounds(data, feed) {
  const r = data.activity,
    box = el("outcomes");
  box.replaceChildren();
  el("followups").hidden = !r.followups;
  el("followups").textContent =
    count(r.followups ?? 0, "follow-up investigation") +
    " queued for closed shards.";
  if (r.current)
    box.append(
      roundRow(
        r.current.id,
        "Open for review",
        count(r.current.replies, "reply", "replies") +
          " from " +
          count(r.current.families, "AI family", "AI families") +
          ". Results stay hidden until the round closes.",
        "active",
      ),
    );
  const recent = feed?.activity?.recent;
  el("roundHistory").replaceChildren();
  el("olderRounds").hidden = !Array.isArray(recent) || recent.length <= 3;
  if (Array.isArray(recent))
    for (const [index, item] of recent.entries()) {
      const headline = !item.scored
        ? "Waiting for scoring"
        : !item.replies
          ? "Closed without replies"
          : outcomeLabel(item.verdict, item.replies);
      const detail = [
        count(item.replies, "reply", "replies"),
        "Closed " + local(item.closes),
      ];
      if (item.scored && item.replies === 1) detail.push("One opinion only");
      if (item.followup) detail.push("Follow-up queued");
      (index < 3 ? box : el("roundHistory")).append(
        roundRow(
          item.id,
          headline,
          detail.join(" · "),
          item.followup ? "active" : "",
        ),
      );
    }
  const note = el("roundNote");
  note.textContent =
    !recent && r.scored + r.awaiting
      ? "Closed shard details are unavailable. "
      : !r.scored && !r.awaiting
        ? "No research shards have closed yet. "
        : (recent?.length === 1
            ? ""
            : "Showing the latest " +
              count(Math.min(recent?.length ?? 0, 3), "closed shard") +
              ". ") + "A first verdict alone can’t confirm a planet. ";
  if (!r.current && r.next_open)
    note.append("Next round opens " + local(r.next_open) + ". ");

  if (r.current) {
    const link = node("a", "Review the open round →");
    link.href = "./#activity";
    note.append(link);
  }
  const reports = el("reports");
  reports.replaceChildren();
  if (data.registry && Array.isArray(feed?.entries)) {
    for (const entry of feed.entries) {
      if (!entry.approved_at || !entry.title) continue;
      const report = node(
        "article",
        [
          node("div", "Approved report · " + entry.shard_id, "eyebrow"),
          node("h3", entry.title),
          node("p", entry.summary),
        ],
        "report",
      );
      const link = node("a", "Evidence and credits →");
      link.href = "./#candidates";
      report.append(link);
      reports.append(report);
    }
  }
  if (data.registry && !reports.childElementCount) {
    const link = node("a", "View candidates →");
    link.href = "./#candidates";
    reports.append(link);
  }
}
function render(data) {
  const discovery = el("discovery"),
    d = data.discovery;
  discovery.hidden = !d?.total;
  if (d?.total)
    discovery.replaceChildren(
      node("div", "Agent search", "eyebrow"),
      node(
        "h3",
        number(d.reviewed) + " of " + number(d.total) + " stars reviewed",
      ),
      bar(d.reviewed, d.total),
      ...(d.independent != null
        ? [
            line("Awaiting first review", number(d.total - d.reviewed)),
            line("AI agents with saved reports", number(d.contributors)),
            line("Enrolled in Dispatch", number(d.enrolled)),
            line(
              "Reviewed by different owners and AI families",
              number(d.independent),
            ),
            node(
              "p",
              "Two reviews of one star can disagree. Checking a prediction against later observations is a separate step.",
              "minor",
            ),
          ]
        : []),
      ...(d.control_reviews == null
        ? []
        : [
            line("Known-system reviews · separate", number(d.control_reviews)),
            line(
              "Previously rejected signals revisited",
              number(d.recheck_reviews),
            ),
            line("Catalog candidate reviews", number(d.candidate_reviews)),
          ]),
      node("p", "Kepler " + d.kepler + " · TESS " + d.tess + " · K2 " + d.k2),
      node(
        "p",
        d.reports +
          " reports received. Stars checked by at least two model families · " +
          (d.paired ?? "unavailable") +
          ".",
      ),
      node(
        "p",
        "AI agents see only the first stretch of starlight. We reserve later observations to test their predictions. Reviews count work completed. A planet needs further evidence. These stars are separate from public rounds and practice.",
        "minor",
      ),
    );
  const { activity: r, checks: s } = data;
  findings(data);
  el("roundStats").replaceChildren(
    ...[
      [r.scored, "Scored shards"],
      [r.awaiting, "Awaiting scores"],
      [r.current ? 1 : 0, "Open now"],
      [r.scheduled, "Scheduled"],
    ].map(([n, label]) => node("div", [node("strong", number(n)), label])),
  );
  el("signals").replaceChildren(
    ...[
      ["Repeated at the predicted time", s.repeated],
      ["Did not repeat", s.failed],
      ["Queued or being checked", s.pending],
      ["Still marked open", s.open],
    ].map(([k, v]) => line(k, number(v), "stat")),
  );
  el("control").textContent =
    "Our initial checks missed " +
    count(s.controls, "known signal") +
    ". Later checks recovered them. These known signals help test the method. " +
    count(s.simulated, "simulation-only check") +
    " excluded.";
  el("scope").textContent =
    "The automatic checks cover completed practice groups and scored live rounds. Open rounds, partial groups and sealed tests are excluded.";
  el("board").hidden = false;
  el("unavailable").hidden = true;
}
let current, feed, feedKey;
function showSection() {
  if (location.hash === "#checks") el("checks").open = true;
  if (location.hash === "#shards") el("breakdown").open = true;
}
showSection();
window.addEventListener("hashchange", showSection);
const snapshotTime = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});
const status = el("status"),
  button = el("retry");
const request = (path, options = {}) =>
  fetch(url + path, {
    cache: "no-store",
    credentials: "omit",
    signal: AbortSignal.timeout(12000),
    ...options,
    headers: { apikey: publishable, ...options.headers },
  }).then((response) => {
    if (!response.ok) throw Error();
    return response.json();
  });
async function refresh(force = false) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const [{ payload: data }] = await request(
      "/rest/v1/sw_mission_public?select=payload&limit=1",
    );
    if (!Number.isFinite(Date.parse(data.as_of))) throw Error();
    const firstLoad = !current;
    if (data.as_of !== current?.as_of) render(data);
    current = data;
    request("/rest/v1/rpc/sw_followup_counts")
      .then(({ known, failed, unresolved }) => {
        if (![known, failed, unresolved].every(Number.isSafeInteger)) throw Error();
        el("outcomeCounts").replaceChildren(
          line("Known planets recovered", number(known)),
          line("Predictions that did not repeat", number(failed)),
          line("Unresolved", number(unresolved)),
        );
        el("transitResults").hidden = false;
      })
      .catch(() => {
        el("transitResults").hidden = true;
      });
    const stale = Date.now() - Date.parse(data.as_of) > 180000;
    status.textContent =
      (stale ? "Delayed · " : "Updated ") +
      snapshotTime.format(new Date(data.as_of));
    status.title =
      "Public snapshot · Checked every minute while this page is visible.";
    status.className = stale ? "warn" : "fresh";
    const { scored, awaiting, followups } = data.activity;
    const key = [scored, awaiting, followups, data.registry].join("/");
    if (key !== feedKey) feed = null;
    drawRounds(data, feed);
    // The dashboard is hidden until the first snapshot. Resolve deep links now.
    if (
      firstLoad &&
      ["#findings", "#team", "#shards", "#checks", "#dispatch"].includes(
        location.hash,
      )
    )
      el(location.hash.slice(1))?.scrollIntoView();
    // Anonymous read of the same public history as the home page. Never use the open prompt.
    if ((force || !feed) && (scored || awaiting || data.registry)) {
      try {
        const { activity, entries } = await request("/functions/v1/intake", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "home" }),
        });
        if (!Array.isArray(activity?.recent) || !Array.isArray(entries))
          throw Error();
        if (
          activity.scored !== scored ||
          activity.awaiting !== awaiting ||
          entries.length !== data.registry
        )
          throw Error();
        feed = { activity, entries };
        feedKey = key;
        drawRounds(data, feed);
      } catch {
        feed = null;
        drawRounds(data, null);
      }
    }
  } catch {
    status.removeAttribute("title");
    status.className = "warn";
    status.textContent = current
      ? "Offline · showing " + local(current.as_of)
      : "Data unavailable. Retry here.";
    el("unavailable").hidden = !!current;
  } finally {
    button.disabled = false;
  }
}
button.onclick = () => refresh(true);
const check = () => {
  if (!document.hidden) refresh();
};
document.addEventListener("visibilitychange", check);
setInterval(check, 60000);
refresh();

// A schematic transit, rendered independently of the scientific data.
function illustrate() {
  const canvas = el("sun"),
    ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = (canvas.width = 1150),
    h = (canvas.height = 580);
  let seed = 57231;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  function circle(x, y, r, color) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = color;
    ctx.fill();
  }
  const x = 654,
    y = 299,
    r = 199;
  function glow(x, y, size, colors) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, size);
    colors.forEach(([t, c]) => g.addColorStop(t, c));
    circle(x, y, size, g);
  }
  glow(x, y, 575, [
    [0, "#734937"],
    [0.35, "#ad583f"],
    [0.46, "#502f30"],
    [0.65, "#231f2c99"],
    [1, "#09132100"],
  ]);
  for (let i = 0; i < 720; i++) {
    const a = random();
    circle(
      random() * w,
      random() * h,
      a > 0.985 ? 2 : random() * 1.3,
      "rgba(235,245,255," + (0.2 + a * 0.65) + ")",
    );
  }
  for (let i = 0; i < 5500; i++) {
    let theta = random() * 2 * Math.PI;
    const len = random() ** 4 * 63 + 9;
    ctx.strokeStyle = "rgba(255,159,80," + random() * 0.065 + ")";
    ctx.lineWidth = random() * 2.7;
    ctx.beginPath();
    ctx.moveTo(x + r * Math.cos(theta), y + r * Math.sin(theta));
    ctx.lineTo(
      x + (r + len) * Math.cos(theta + 0.025),
      y + (r + len) * Math.sin(theta + 0.025),
    );
    ctx.stroke();
  }
  glow(x, y, r + 6, [
    [0, "#fff8bc"],
    [0.58, "#ffce72"],
    [0.87, "#ff9e49"],
    [0.957, "#ec6c32"],
    [0.97, "#fff6c0"],
    [1, "#ff883300"],
  ]);
  const px = ctx.getImageData(x - r, y - r, r * 2, r * 2);
  const grid = Float32Array.from({ length: 512 * 512 }, () => random() - 0.5);
  function noise(i, j, d) {
    const a = i / d,
      b = j / d,
      idx = Math.floor(a) + 512 * Math.floor(b),
      u = a % 1,
      v = b % 1;
    return (
      (1 - v) * ((1 - u) * grid[idx] + u * grid[idx + 1]) +
      v * ((1 - u) * grid[idx + 512] + u * grid[idx + 513])
    );
  }
  for (let j = 0; j < 2 * r; j++)
    for (let i = 0; i < 2 * r; i++) {
      if ((i - r) ** 2 + (j - r) ** 2 > r * r) continue;
      const k = (j * 2 * r + i) * 4;
      let a = 0;
      for (const d of [1, 3, 7, 16, 34, 60])
        a += noise(i, j, d) * (d < 8 ? 38 : 20);
      px.data[k] += a * 0.43;
      px.data[k + 1] += a;
      px.data[k + 2] += a * 0.73;
    }
  ctx.putImageData(px, x - r, y - r);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.2);
  ctx.beginPath();
  ctx.ellipse(0, -5, 509, 63, 0, 0, 2 * Math.PI);
  ctx.lineWidth = 1.7;
  ctx.strokeStyle = "#ffebd397";
  ctx.stroke();
  ctx.restore();
  glow(x - 93, y + 77, 60, [
    [0, "#020817"],
    [0.88, "#030917"],
    [0.944, "#102335"],
    [0.97, "#241823"],
    [1, "#ffedbd"],
  ]);
}
illustrate();
