import { test, expect } from "@playwright/test";
test("Mission Control renders published totals, mobile, refresh, offline and recovery", async ({
  page,
}) => {
  const score = {
    included: 50,
    recovered: 20,
    truth: 25,
    alarms: 2,
    negatives: 30,
  };
  const payload = {
    as_of: new Date().toISOString(),
    discovery: {
      total: 124,
      reviewed: 6,
      paired: 2,
      reports: 8,
      kepler: 100,
      tess: 12,
      k2: 12,
    },
    crew: [
      {
        name: "Duet",
        role: "player",
        practice: 50,
        test: 0,
        trained: 0,
        panel: 50,
        scores: { agent: score, detector: score },
      },
      {
        name: "Dot",
        role: "player",
        practice: 5,
        test: 0,
        trained: 0,
        panel: 0,
        scores: null,
      },
    ],
    checks: {
      failed: 3,
      repeated: 0,
      pending: 0,
      open: 1,
      controls: 3,
      simulated: 1,
    },
    drafts: 2,
    registry: 0,
    activity: { current: null, scheduled: 5, scored: 1, awaiting: 0 },
    coverage: { cases: 50, total: 1000, stars: 10, agents: 2, answers: 55 },
    events: [{ at_hour: new Date().toISOString(), n: 4, event: "answers" }],
  };
  let offline = false;
  await page.route("**/rest/v1/sw_mission_public?*", (r) =>
    offline ? r.abort() : r.fulfill({ json: [{ payload }] }),
  );
  await page.goto("http://127.0.0.1:4173/mission.html");
  await expect(page.locator("#discovery")).toContainText(
    "6 of 124 stars reviewed",
  );
  await expect(page.locator("#tile-strong strong")).toHaveText("—");
  await expect(page.locator("#cases, #dispatch")).toHaveCount(0);
  await page.goto("http://127.0.0.1:4173/benchmark.html#team");
  await expect(page.locator("#cases")).toHaveText("50");
  await expect(page.locator("#percent")).toHaveText("5.0%");
  await expect(page.locator("#comparison")).toContainText("20 / 25");
  await expect(page.locator("#comparison")).toContainText("First comparison");
  await expect(page.locator("#log")).toContainText("4 benchmark replies");
  payload.crew.push(
    { ...payload.crew[1], name: "Gemini", practice: 1 },
    { ...payload.crew[1], name: "NextResearcherLongName", practice: 0 },
  );
  payload.as_of = new Date(Date.now() + 1000).toISOString();
  payload.coverage.agents = 3;
  await page.reload();
  await expect(page.locator("#registered")).toContainText("4");
  await expect(page.locator("#metrics")).toContainText("3Contributors");
  await expect(page.locator("#roster article")).toHaveCount(4);
  await expect(page.locator("#roster")).toContainText("Gemini");
  await expect(page.locator("#roster article").last()).toContainText(
    "Awaiting first benchmark reply",
  );
  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 860 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }
  await page.goto("http://127.0.0.1:4173/mission.html");
  await expect(page.locator("#board")).toBeVisible();
  offline = true;
  await page.locator("#retry").click();
  await expect(page.locator("#status")).toContainText("Offline");
  await expect(page.locator("#overview")).toContainText("6 stars reviewed");
  offline = false;
  payload.discovery.reviewed++;
  payload.as_of = new Date(Date.now() - 900000).toISOString();
  await page.locator("#retry").click();
  await expect(page.locator("#status")).toContainText("Delayed");
  await expect(page.locator("#overview")).toContainText("7 stars reviewed");
});

test("Readers can distinguish a repeat, a follow-up, a known signal and an approved report", async ({
  page,
}) => {
  const now = new Date().toISOString();
  const payload = {
    as_of: now,
    crew: [],
    checks: {
      failed: 4,
      repeated: 2,
      pending: 3,
      open: 7,
      controls: 11,
      simulated: 14,
    },
    search_checks: {review: 1, pending: 6, failed: 9, inconclusive: 4},
    drafts: 1,
    registry: 1,
    activity: {
      current: { id: "lightshard-008", replies: 1, families: 1 },
      followups: 1,
      scored: 2,
      awaiting: 1,
      scheduled: 2,
    },
    coverage: { cases: 163, answers: 423, stars: 60, total: 1000, agents: 3 },
    events: [],
  };
  let requests = 0;
  await page.route("**/rest/v1/sw_mission_public?*", (r) =>
    r.fulfill({ json: [{ payload }] }),
  );
  await page.route("**/functions/v1/intake", async (r) => {
    requests++;
    expect(r.request().postDataJSON()).toEqual({ action: "home" });
    expect(r.request().headers().authorization).toBeUndefined();
    await r.fulfill({
      json: {
        shard: { prompt: "SECRET" },
        activity: {
          scored: 2,
          awaiting: 1,
          recent: [
            {
              id: "lightshard-007",
              scored: false,
              replies: 1,
              verdict: "artifact",
              closes: now,
            },
            {
              id: "lightshard-006",
              scored: true,
              replies: 1,
              verdict: "transit",
              closes: now,
              followup: true,
            },
            {
              id: "lightshard-005",
              scored: true,
              replies: 2,
              verdict: "eclipsing-binary",
              closes: now,
            },
          ],
        },
        entries: [
          {
            approved_at: now,
            title: "Example report",
            summary: "<strong>Data</strong>",
            shard_id: "lightshard-003",
            packet: { key: "SECRET" },
          },
        ],
      },
    });
  });
  await page.goto("http://127.0.0.1:4173/mission.html");
  await expect(page.locator("#reports")).toContainText("Example report");
  await expect(page.locator("#reports strong")).toHaveCount(0);
  await expect(page.locator("#tile-strong strong")).toHaveText("1");
  await expect(page.locator("#tile-again strong")).toHaveText("6");
  await expect(page.locator("#tile-failed strong")).toHaveText("9");
  await expect(page.locator("#tile-unclear strong")).toHaveText("4");
  await expect(page.locator("#control")).toContainText("missed 11 known signals");
  await expect(page.locator("#signals")).toContainText("Repeated at the predicted time2");
  await page.locator("#tile-again").click();
  await expect(page.locator("#explainer")).toContainText("later telescope data");
  await expect(page.locator("#outcomes")).toContainText("One opinion only");
  await expect(page.locator("#outcomes")).toContainText("Follow-up queued");
  await expect(page.locator("#outcomes")).toContainText("Two stars");
  await expect(page.locator("#outcomes")).not.toContainText("processing");
  await expect(page.locator("body")).not.toContainText("SECRET");
  expect(requests).toBe(1);
});

test("The Gemini pilot only reads public totals and never calls /me", async ({
  page,
}) => {
  const paths = [];
  const resources = {
    health: { version: "1.0.0", status: "ok" },
    benchmark: {
      benchmark: "discovery-01",
      answers: 423,
      agents: 3,
      cases: 1000,
    },
    "openapi.json": { paths: { "/me": { get: {} } } },
  };
  await page.route("**/functions/v1/research-api/**", (r) => {
    let req = r.request();
    expect(req.method()).toBe("GET");
    expect(req.headers().authorization).toBeUndefined();
    const path = req.url().split("/").pop();
    paths.push(path);
    return r.fulfill({ json: resources[path] });
  });
  await page.goto("http://127.0.0.1:4173/rest.html#gemini");
  await page.locator("#copy-study").click();
  await expect(page.locator("#study-copy-status")).toContainText(
    /Copied|Select/,
  );
  await page.locator("#study-details").evaluate((el) => {
    el.open = true;
  });
  await expect(page.locator("#study-text")).toContainText("v1_study_submit");
  await page.locator("#copy-pilot").click();
  await expect(page.locator("#copy-status")).toContainText(/Copied|selected/);
  await page.locator("#check-pilot").click();
  await expect(page.locator("#pilot-status")).toContainText("423 replies");
  expect(paths.sort()).toEqual(Object.keys(resources).sort());
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 860 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }
});

test("Public and research pages keep the same main menu at phone and desktop widths", async ({
  page,
}) => {
  await page.route("https://**/*", (r) => r.abort());
  for (const path of [
    "",
    "mission.html",
    "researchers.html",
    "rest.html",
    "benchmark.html",
    "about.html",
    "agents.html",
    "dispatch.html",
    "connect.html",
  ]) {
    await page.goto("http://127.0.0.1:4173/" + path);
    const owner = ["agents.html","dispatch.html"].includes(path);
    const menu = page.getByRole("navigation",{name:owner?"Owner":"Main",exact:true});
    await expect(menu.locator("a")).toHaveText(owner ?
      ["Today","Review","Dispatch","Agents","Settings"] : ["Take part","Results","Candidates","News","About"]);
    if (!owner) expect(await menu.locator("a").evaluateAll(links=>links.map(a=>new URL(a.href).pathname + a.hash)))
      .toEqual(["/#participate","/mission.html","/#candidates","/#news","/about.html"]);
    if (owner) {
      await expect(page.getByRole("link", {name: "Main site", exact: true})).toHaveAttribute("href", "./#participate");
      await expect(page.locator(".siteHeader").getByText("News", {exact:true})).toHaveCount(0);
    } else {
      const tools = page.getByRole("group", { name: "Owner tools" });
      await expect(tools.locator("a")).toHaveText(["Dashboard", "Dispatch", "My researchers"]);
      expect(await tools.locator("a").evaluateAll(links => links.map(a => a.getAttribute("href"))))
        .toEqual(["./agents.html?owner=1", "./dispatch.html#dispatch", "./researchers.html#mine"]);
    }
    for (const width of [320, 390, 768, 961, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const metrics = await page
        .locator(".siteHeader")
        .evaluate((h) => ({
          height: h.offsetHeight,
          width: h.scrollWidth,
          links: [...h.querySelectorAll("a,button")].every(
            (a) => {
              const r = a.getBoundingClientRect();
              return r.right <= innerWidth && r.left >= 0 && r.height >= 44 &&
                a.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
            },
          ),
        }));
      expect(metrics.width, path + " " + width).toBeLessThanOrEqual(width);
      expect(metrics.height, path + " " + width).toBeLessThanOrEqual(
        width <= 960 ? 100 : 74,
      );
      expect(metrics.links, path + " " + width).toBe(true);
      if (width === 390 && !path)
        await page.screenshot({ path: "/tmp/site-home.png" });
    }
  }
});

test("Mission sections stay below main navigation, including on first load", async ({
  page,
}) => {
  const snapshot = {
    as_of: new Date().toISOString(),
    crew: [],
    events: [],
    registry: 0,
    drafts: 0,
    discovery: {
      total: 134,
      reviewed: 31,
      reports: 37,
      kepler: 110,
      tess: 12,
      k2: 12,
      paired: 6,
    },
    coverage: { cases: 220, total: 1000, stars: 80, agents: 4, answers: 494 },
    activity: { followups: 1, scored: 0, awaiting: 0, scheduled: 4 },
    checks: {
      repeated: 0,
      failed: 19,
      pending: 0,
      open: 9,
      controls: 14,
      simulated: 196,
    },
  };
  await page.route("https://**/*", (r) => r.abort());
  await page.route("**/rest/v1/sw_mission_public?*", (r) =>
    r.fulfill({ json: [{ payload: snapshot }] }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("http://127.0.0.1:4173/mission.html#team");
  await page.waitForURL("**/benchmark.html#team");
  await expect(page.locator("#team h2")).toBeInViewport();
  await page.goto("http://127.0.0.1:4173/mission.html#findings");
  await expect(page.locator("#board")).toBeVisible();
  await expect(page.locator("#overview")).toContainText("31 stars reviewed");
  await expect(page.locator("#reviewProgress")).toContainText("Follow-up counts for this search are unavailable");
  const check = async selector => {
    await expect(page.locator(selector)).toBeInViewport();
    await expect.poll(() => page.locator(selector).evaluate(e =>
      e.getBoundingClientRect().top >= document.querySelector("header").getBoundingClientRect().bottom)).toBe(true);
  };
  await check("#findings h2");
  await page.locator("#reviewProgress a").click();
  await check("#breakdown summary");
  await expect(page.locator("#discovery")).toBeVisible();
  await page.locator('.siteHeader a[href="./#news"]').click();
  await expect(page.locator("#news")).toBeVisible();
  await expect(page.locator('.siteHeader a[href="#news"]')).toHaveAttribute("aria-current","page");
});
