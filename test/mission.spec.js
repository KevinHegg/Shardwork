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
  await expect(page.locator("#cases")).toHaveText("50");
  await expect(page.locator("#percent")).toHaveText("5.0%");
  await expect(page.locator("#comparison")).toContainText("20 / 25");
  await expect(page.locator("#comparison")).toContainText("First comparison");
  await expect(page.locator("#log")).toContainText("4 benchmark replies");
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
