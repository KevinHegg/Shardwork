import { url, publishable } from "./config.js?v=beta1";
const $ = (id) => document.getElementById(id);
const archive = "https://exoplanetarchive.ipac.caltech.edu/";
const toiURL = archive + "cgi-bin/TblView/nph-tblView?app=ExoTbls&config=toi";
const planetURL = (name) => archive + "overview/" + encodeURIComponent(name);
const listURL = archive + "docs/exonews_archive.html";
const dateStr = (x) =>
  x
    ? new Date(String(x).slice(0, 10) + "T12:00:00Z").toLocaleDateString(
        "en-US",
        { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" },
      )
    : "";
function tag(type, text, cls) {
  const el = document.createElement(type);
  if (text != null) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function link(name, url) {
  const a = tag("a", name);
  a.href = url;
  if (url.startsWith("https:")) {
    a.rel = "noopener noreferrer";
    a.target = "_blank";
  }
  return a;
}
async function get(name) {
  const r = await fetch(url + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: { apikey: publishable, "Content-Type": "application/json" },
    body: "{}",
    credentials: "omit",
    signal: AbortSignal.timeout(11000),
  });
  if (!r.ok) throw Error("Unavailable");
  return r.json();
}
let names;
export async function publicCredits(rows) {
  const elements = [...document.querySelectorAll("#entries .entry")];
  try {
    names ??= get("sw_public_credits");
    const credits = await names;
    rows.forEach((r, i) => {
      const credit = credits
        .filter((x) => x.shard === r.shard_id)
        .map((x) => x.byline);
      if (credit.length)
        elements[i]?.append(
          tag("p", "Community contributors · " + credit.join(", ")),
        );
    });
  } catch {
    names = null;
  }
}
const num = (x) =>
  Number(Number(x).toPrecision(3)).toLocaleString("en-US", {
    maximumSignificantDigits: 3,
  });
function facts(x) {
  return [
    x.pl_orbper > 0 && "Orbit of " + num(x.pl_orbper) + " days",
    x.pl_rade > 0 && num(x.pl_rade) + " × Earth’s radius",
    x.sy_dist > 0 && num(x.sy_dist * 3.26156) + " light-years away",
  ]
    .filter(Boolean)
    .join(" · ");
}
const explain = {
  Transit: "Astronomers saw the star dim as the planet crossed in front of it.",
  "Radial Velocity":
    "Astronomers measured a small wobble in the star’s light as the planet’s gravity tugged on it.",
  Imaging:
    "Astronomers separated the planet’s light from its much brighter star.",
  Microlensing:
    "Gravity bent light from a more distant star, revealing the planet.",
};
function planetOfDay(pool) {
  if (!pool.length) return;
  const day = Math.floor(Date.now() / 86400000);
  const world = pool[day % pool.length];
  const art = tag("div", null, "globe");
  art.setAttribute("role", "img");
  art.setAttribute(
    "aria-label",
    "Illustration of a planet, with imagined colors",
  );
  art.style.setProperty("--hue", String((day * 67) % 360) + "deg");
  const box = tag("div");
  box.append(
    tag("div", "Planet of the Day · Illustration", "tag"),
    tag("h2", world.pl_name),
    tag("p", facts(world)),
    tag(
      "p",
      explain[world.discoverymethod] ||
        "Discovery method · " + world.discoverymethod,
    ),
    link("Explore this world at NASA →", planetURL(world.pl_name)),
  );
  $("dayPlanet").replaceChildren(art, box);
}
function preview(section, items, label) {
  if (!items.length) {
    section.append(tag("p", "No entries available right now."));
    return;
  }
  const [first, ...rest] = items;
  section.append(first);
  if (!rest.length) return;
  const more = tag("details");
  const toggle = tag("summary");
  const count = rest.length;
  const update = () => {
    toggle.textContent = more.open ? "Show less" : `Show ${count} more`;
    toggle.setAttribute("aria-label", toggle.textContent + " · " + label);
  };
  more.addEventListener("toggle", update);
  update();
  more.append(toggle, ...rest);
  section.append(more);
}
export function candidateNews(rows, available) {
  const box = $("candidatePreview");
  const expanded = box.querySelector("details")?.open;
  box.replaceChildren();
  if (!rows.length) {
    box.append(
      tag(
        "p",
        available
          ? "No candidates published yet. We’re checking for dips that repeat in other observations."
          : "Candidate reports are temporarily unavailable.",
      ),
      link("Track our search →", "./mission.html#findings"),
    );
    return;
  }
  const items = [...rows]
    .sort((a, b) => Date.parse(b.approved_at) - Date.parse(a.approved_at))
    .map((r) => {
      const item = tag("div", null, "skyItem");
      item.append(
        tag("span", "Published " + dateStr(r.approved_at), "tag"),
        tag("h3", r.title),
      );
      if (r.summary) item.append(tag("p", r.summary));
      return item;
    });
  preview(box, items, "Shardwork candidates");
  if (expanded && box.querySelector("details"))
    box.querySelector("details").open = true;
  box.append(link("See candidate reports and evidence →", "#candidates"));
}
function panel(container, heading, description, items, footer) {
  const section = tag("article");
  section.append(tag("h2", heading), tag("p", description));
  preview(
    section,
    items.map(([title, url, body]) => {
      const div = tag("div", null, "skyItem");
      div.append(link(title, url), tag("p", body));
      return div;
    }),
    heading,
  );
  if (footer) section.append(footer);
  $(container).append(section);
}
function render(local, f, offline) {
  const data = (k) => (Array.isArray(f[k]?.data) ? f[k].data : []);
  const month = new Date().toISOString().slice(0, 7);
  const current = f.month?.updated?.slice(0, 7) === month;
  const totals = [
    [data("confirmed")[0]?.total, "Confirmed planets worldwide", archive],
    [
      current ? data("month").length : null,
      "Planets first listed this month",
      listURL,
    ],
    [data("pending")[0]?.total, "TESS planet candidates", toiURL],
    [local.stars, "Stars reviewed for dips", "./mission.html#findings"],
    [local.candidates, "Candidates published by Shardwork", "#candidates"],
    [local.confirmed, "Confirmed planets with Shardwork credit", "#candidates"],
  ];
  const grid = $("statsGrid");
  grid.replaceChildren();
  const here = tag("div", null, "statGroup");
  const world = tag("div", null, "statGroup");
  grid.append(
    here,
    tag("h3", "Worldwide · NASA Exoplanet Archive"),
    tag(
      "p",
      "These totals include discoveries by astronomers worldwide. Shardwork’s own results appear above.",
      "fine",
    ),
    world,
  );
  totals.forEach(([n, t, u], i) => {
    const box = link("", u);
    box.append(
      tag("strong", Number.isFinite(n) ? n.toLocaleString("en-US") : "—"),
      tag("span", t),
    );
    (i < 3 ? world : here).append(box);
  });
  const stale = Date.now() - Date.parse(f.confirmed?.updated) > 86400000;
  const status =
    (offline || stale ? "Saved NASA snapshot" : "NASA Exoplanet Archive") +
    " · " +
    dateStr(f.confirmed?.updated);
  $("counterDate").textContent =
    status +
    ". Counts use catalog dates in UTC. A dash means data is unavailable.";
  $("newsStatus").textContent = status + " UTC";
  planetOfDay(data("picks"));
  $("newsLists").replaceChildren();
  $("newsMore").replaceChildren();
  panel(
    "newsLists",
    "Possible new worlds",
    "NASA’s TESS telescope spotted dips in starlight. These possible planets still need confirmation.",
    data("candidates")
      .slice(0, 5)
      .map((x) => [
        "TOI " + x.toi + " →",
        "https://exofop.ipac.caltech.edu/tess/target.php?id=" +
          encodeURIComponent(x.tid),
        dateStr(x.toi_created) + " · " + facts(x),
      ]),
    link("Browse TESS objects of interest →", toiURL),
  );
  const first = data("firsts").slice(0, 6);
  panel(
    "newsLists",
    "New worlds in the catalog",
    "Dates show when NASA added each confirmed planet to its archive.",
    first.map((x) => {
      const w = data("planets").find((y) => y.pl_name === x.pl_name);
      return [
        x.pl_name + " →",
        planetURL(x.pl_name),
        [dateStr(x.added), w && facts(w)].filter(Boolean).join(" · "),
      ];
    }),
    link("All archive announcements →", listURL),
  );
  const stories = data("stories")
    .filter((x) => /^https:\/\/science\.nasa\.gov\//.test(x.url))
    .slice(0, 3)
    .map((x) => [
      x.title,
      x.url,
      "NASA Science · " +
        (Number.isFinite(Date.parse(x.date))
          ? dateStr(new Date(x.date).toISOString())
          : ""),
    ]);
  stories.push(
    [
      "Could a distant world be colder than Mars? →",
      "https://science.nasa.gov/universe/exoplanets/discovery-alert-an-ice-cold-earth/",
      "A possible rocky world turned up in old Kepler data. See why a single dip deserves another look.",
    ],
    [
      "How TESS found a planet through gravity →",
      "https://science.nasa.gov/missions/tess/nasas-tess-mission-finds-planetary-system-in-new-way/",
      "Discover how a star’s gravity can briefly magnify the light of another star.",
    ],
    [
      "A planet still in its infancy →",
      "https://science.nasa.gov/universe/newfound-baby-planet-smashes-record-for-youngest-known-world/",
      "Researchers used archival observations to study a world less than a million years old.",
    ],
  );
  panel(
    "newsMore",
    "Inside Shardwork",
    "See what visitors and connected researchers are doing. These counts leave out practice.",
    [
      [
        "Community observations",
        "#participate",
        Number.isFinite(local.community)
          ? local.community +
            " star brightness replies and " +
            local.images +
            " image comparisons saved."
          : "Join a public review.",
      ],
      [
        "What has passed review?",
        "#candidates",
        Number.isFinite(local.candidates)
          ? local.candidates +
            " published candidate reports. A report needs more evidence before confirmation."
          : "Learn how the evidence is checked.",
      ],
      [
        "Follow the research",
        "./mission.html#findings",
        "See repeat checks, known signals and cases that need more observations.",
      ],
      [
        "My Discoveries",
        "#participate",
        "Open your private contribution history on Participate.",
      ],
    ],
  );
  panel(
    "newsMore",
    "Discovery stories",
    "Selected reading from NASA Science.",
    stories,
  );
}
let last = 0;
export async function loadNews() {
  if (Date.now() - last < 300000) return;
  last = Date.now();
  const [local, backup] = await Promise.all([
    get("sw_news").catch(() => ({})),
    fetch("./sky-news.json?v=community2")
      .then((x) => x.json())
      .catch(() => ({})),
  ]);
  const f = { ...backup, ...local.feeds };
  for (const key of ["firsts", "candidates", "planets"]) {
    const stamp = (a) =>
      a?.[0]?.added || a?.[0]?.toi_created || a?.[0]?.releasedate || "";
    if (stamp(backup[key]?.data) > stamp(f[key]?.data)) f[key] = backup[key];
  }
  if (!f.confirmed) {
    $("newsStatus").textContent =
      "Catalog unavailable. Please try again later.";
    $("newsLists").replaceChildren(link("Open NASA’s archive →", archive));
    last = 0;
    return;
  }
  render(local, f, !local.feeds?.confirmed);
}
