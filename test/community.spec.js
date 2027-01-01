import { test, expect } from "@playwright/test";
import { digest } from "../docs/core.js";
import feed from "../docs/sky-news.json" with { type: "json" };
const base = "http://127.0.0.1:4173/";
async function mock(page, entries = []) {
  const issued = [],
    submitted = [],
    claims = [],
    stored = [],
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(
    () =>
      (window.turnstile = {
        render(_, opts) {
          queueMicrotask(() => opts.callback("test"));
          return "a";
        },
        remove() {},
      }),
  );
  await page.route("https://**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      body = req.postDataJSON(),
      reply = (json) =>
        route.fulfill({
          json,
          headers: { "Access-Control-Allow-Origin": "*" },
        });
    if (url.pathname.endsWith("/intake"))
      return reply({ history: [], entries, shard: null });
    if (url.pathname.endsWith("sw_news"))
      return reply({
        feeds: feed,
        stars: 17,
        candidates: 0,
        confirmed: 0,
        community: 3,
        images: 2,
      });
    if (url.pathname.endsWith("sw_pack")) {
      const results = [];
      for (const item of body.items) {
        if (body.op === "start") {
          const n = issued.length + 1,
            data = "0,0\n1," + n + "\n2,4\n";
          const record = {
            status: "open",
            id: crypto.randomUUID(),
            hash: await digest(data),
            number: n,
            span: 2,
            samples: 3,
            data,
            expires: new Date(Date.now() + 8500000).toISOString(),
          };
          issued.push(record);
          results.push(record);
        } else {
          const match = issued.find((x) => x.id === item.id);
          if (match.status === "open" && body.op === "submit") {
            submitted.push(item);
            Object.assign(match, {
              status: "saved",
              receipt: crypto.randomUUID(),
              verdict: "no-transit",
              goal: 3,
              received: 1,
            });
          }
          results.push(match);
        }
      }
      return reply({ results });
    }
    if (url.pathname.endsWith("/otp")) return reply({});
    if (url.pathname.endsWith("/verify"))
      return reply({ access_token: "in-memory" });
    if (url.pathname.endsWith("/user"))
      return reply({
        email: "tester@example.org",
        email_confirmed_at: "verified",
      });
    if (url.pathname.endsWith("sw_my_discoveries")) {
      claims.push(body);
      for (const id of body.received || [])
        stored.push({
          ...issued.find((x) => x.receipt === id),
          saved: "2027-01-01",
        });
      return reply({ contributions: stored, ...body.prefs });
    }
    return route.abort();
  });
  return { issued, submitted, claims, errors };
}
const report = (x) =>
  [
    "SHARD_ID: " + x.id,
    "SHARD_HASH: " + x.hash,
    "VERDICT: no-transit",
    "PERIOD_DAYS: none",
    "EPOCH_DAY: none",
    "DURATION_HOURS: none",
    "DEPTH_PPM: none",
    "EVENTS: none",
  ].join("\n");
test("A 50-shard visit issues only on copy and supports partial returns, duplicates and one verified claim", async ({
  page,
}) => {
  const { issued, submitted, claims, errors } = await mock(page);
  await page.setViewportSize({ width: 375, height: 810 });
  await page.goto(base);
  await page.getByRole("button", { name: "50", exact: true }).click();
  expect(issued).toHaveLength(0);
  await page.click("#copyVisit");
  await expect(page.locator("#copyStatus")).toContainText("Copied 5");
  expect(issued).toHaveLength(5);
  expect(
    (await page.locator("#prompt").inputValue()).match(/SHARD_ID:/g),
  ).toHaveLength(5);
  await page.screenshot({ path: "/tmp/batchgoal.png" });
  await page.reload();
  await expect(page.locator("#batchCount")).toContainText("5 awaiting");
  await page.click("#nextPack");
  await expect(page.locator("#batchCount")).toContainText("10 awaiting");
  const blocks = issued.slice(0, 3).map(report);
  await page.fill(
    "#reply",
    [...blocks, blocks[0], "SHARD_ID: wrong"].join("\n\n"),
  );
  await expect(page.locator("#foundReply")).toContainText("3 ready");
  await expect(page.locator("#foundReply")).toContainText("Repeated ID");
  expect(submitted).toHaveLength(0);
  await page.click("#saveVisit");
  await expect(page.locator("#batchCount")).toContainText("3 of 50 saved");
  await expect(page.locator("#summary")).toContainText("3 new");
  await page.click("#clearReply");
  await page.fill("#reply", blocks.join("\n"));
  await expect(page.locator("#summary")).toContainText("0 new");
  expect(submitted).toHaveLength(3);
  await page.click("#creditOffer summary");
  await page.click("#creditSelection summary");
  await page.locator("#creditSelection input").last().uncheck();
  await page.fill("#creditEmail", "tester@example.org");
  await page.click("#sendCredit");
  await page.fill("#creditCode", "12345678");
  await page.click("#redeemCredit");
  await expect(page.locator("#creditList li")).toHaveCount(2);
  expect(claims[0].received).toHaveLength(2);
  await page.fill("#byline", "Comet");
  await page.check("#newsOpt");
  await page.click("#creditPrefs button");
  await expect(page.locator("#prefStatus")).toContainText("saved");
  await page.click("#closeCredit");
  await page.click("#openMine");
  await page.fill("#creditEmail", "tester@example.org");
  await page.click("#sendCredit");
  await page.fill("#creditCode", "12345678");
  await page.click("#redeemCredit");
  await expect(page.locator("#creditList li")).toHaveCount(2);
  expect(claims.at(-1).received).toHaveLength(0);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "tester@",
  );
  expect(errors).toEqual([]);
});
test("News, counters, daily illustration, links and narrow layout", async ({
  page,
}) => {
  const { issued, errors } = await mock(page);
  await page.goto(base + "#news");
  await expect(page.locator("#dayPlanet h2")).toBeVisible();
  await expect(
    page.locator("#newsLists article, #newsMore article"),
  ).toHaveCount(4);
  await expect(page.locator("#statsGrid a")).toHaveCount(6);
  await expect(page.locator("#newsCandidates")).toContainText(
    "No candidates published yet",
  );
  await expect(page.locator("#newsCandidates summary")).toHaveCount(0);
  await expect(page.locator("#newsLists h2")).toHaveText([
    "Possible new worlds",
    "New worlds in the catalog",
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("#newsLists .skyItem").first()).toBeInViewport();
  for (const panel of await page
    .locator("#newsLists article, #newsMore article")
    .all()) {
    const toggle = panel.locator("summary");
    const n = await panel.locator(".skyItem").count();
    await expect(panel.locator(".skyItem:visible")).toHaveCount(1);
    await expect(toggle).toHaveText("Show " + (n - 1) + " more");
    await toggle.click();
    await expect(toggle).toHaveText("Show less");
    await expect(panel.locator(".skyItem:visible")).toHaveCount(n);
    await toggle.press("Enter");
    await expect(panel.locator(".skyItem:visible")).toHaveCount(1);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 890 });
    await page.screenshot({ path: "/tmp/sky" + width + ".png" });
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
  }
  await page.click("nav a[href='#participate']");
  await expect(page.locator("#statsGrid")).toContainText("17");
  expect(issued).toHaveLength(0);
  expect(errors).toEqual([]);
});
test("A full 50-result paste saves each ticket once and can be reclaimed after refresh", async ({
  page,
}) => {
  const { issued, submitted, errors } = await mock(page);
  await page.goto(base);
  await page.getByRole("button", { name: "50", exact: true }).click();
  for (let n = 1; n <= 10; n++) {
    await page.click(n === 1 ? "#copyVisit" : "#nextPack");
    await expect(page.locator("#batchCount")).toContainText(
      n * 5 + " awaiting",
    );
  }
  expect(issued).toHaveLength(50);
  await page.click("#pendingCopies summary");
  await page.locator("#pendingButtons button").first().click();
  await expect(page.locator("#copyStatus")).toContainText("alone");
  expect(
    (await page.evaluate(() => navigator.clipboard.readText())).match(
      /SHARD_ID:/g,
    ),
  ).toHaveLength(1);
  expect(issued).toHaveLength(50);
  const reply = issued.map(report).join("\n\n");
  await page.fill("#reply", reply);
  await expect(page.locator("#saveVisit")).toHaveText("Submit 50 for review");
  await page.click("#saveVisit");
  await expect(page.locator("#summary")).toContainText("50 new");
  await expect(page.locator("#batchCount")).toContainText("50 of 50 saved");
  await expect(page.locator("#creditSelection summary")).toContainText(
    "50 of 50 selected",
  );
  await page.reload();
  await expect(page.locator("#batchCount")).toContainText("50 of 50 saved");
  await page.fill("#reply", reply);
  await expect(page.locator("#summary")).toContainText("0 new");
  expect(submitted).toHaveLength(50);
  expect(errors).toEqual([]);
});

test("News leads with the newest approved Shardwork candidate only", async ({
  page,
}) => {
  await mock(page, [
    { approved_at: "2026-12-01", title: "Older report" },
    { approved_at: null, title: "Draft" },
    {
      approved_at: "2027-01-01",
      title: "Latest report",
      summary: "A dimming star.",
    },
  ]);
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(base + "#news");
  const box = page.locator("#newsCandidates");
  await expect(box.locator("h3:visible")).toHaveText(["Latest report"]);
  await expect(box.locator("h3").first()).toBeInViewport();
  await expect(box).not.toContainText("Draft");
  await box.locator("summary").click();
  await expect(box.locator("h3:visible")).toHaveText([
    "Latest report",
    "Older report",
  ]);
  await box.locator('a[href="#candidates"]').click();
  await expect(page.locator("#entries")).toContainText("A dimming star.");
});
