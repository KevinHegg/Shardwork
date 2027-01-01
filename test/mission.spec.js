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
  await page.locator("#retry").click();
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
  offline = true;
  await page.locator("#retry").click();
  await expect(page.locator("#status")).toContainText("Offline");
  await expect(page.locator("#cases")).toHaveText("50");
  offline = false;
  payload.coverage.cases++;
  payload.as_of = new Date(Date.now() - 900000).toISOString();
  await page.locator("#retry").click();
  await expect(page.locator("#status")).toContainText("Delayed");
  await expect(page.locator("#cases")).toHaveText("51");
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
  await expect(page.locator("#tile-strong strong")).toHaveText("2");
  await expect(page.locator("#tile-again strong")).toHaveText("3");
  await expect(page.locator("#tile-published strong")).toHaveText("1");
  await expect(page.locator("#tile-known strong")).toHaveText("11");
  await page.locator("#tile-known").click();
  await expect(page.locator("#explainer")).toContainText(
    "don’t count as new planets",
  );
  await page.locator("#tile-again").click();
  await expect(page.locator("#explainer")).toContainText(
    "1 live follow-up shard",
  );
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
