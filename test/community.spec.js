import { test, expect } from "@playwright/test";
import { digest } from "../docs/core.js";
import feed from "../docs/sky-news.json" with { type: "json" };
const base = "http://127.0.0.1:4173/";
async function mock(page, entries = []) {
  let remembered = false,
    active = false;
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
              verdict: item.report.match(/^VERDICT: (.+)$/m)[1],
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
    if (url.pathname.endsWith("sw_credit_device")) {
      if (body.action === "connect") {
        active = true;
        remembered = body.remember;
      } else if (!active || body.device !== "e".repeat(64))
        return reply({ expired: true });
      if (body.action === "logout") {
        active = false;
        return reply({ expired: true });
      }
      const info = {
        remember: remembered,
        masked: "t•••@example.org",
        expires: new Date(
          Date.now() + (remembered ? 30 * 86400000 : 1800000),
        ).toISOString(),
      };
      if (body.action === "submit") {
        const credited = [],
          results = [];
        for (const item of body.items) {
          const match = issued.find((x) => x.id === item.id);
          if (match.status === "open") {
            submitted.push(item);
            Object.assign(match, {
              status: "saved",
              receipt: crypto.randomUUID(),
              verdict: "no-transit",
              received: 1,
              goal: 3,
            });
            credited.push(match.receipt);
            stored.push({ ...match, saved: "2027-01-01" });
          }
          results.push(match);
        }
        return reply({ ...info, credited, results, total: stored.length });
      }
      if (["status", "touch"].includes(body.action))
        return reply({ ...info, total: stored.length });
      claims.push(body);
      for (const id of body.received || [])
        stored.push({
          ...issued.find((x) => x.receipt === id),
          saved: "2027-01-01",
        });
      return reply({
        ...info,
        device: body.action === "connect" ? "e".repeat(64) : undefined,
        total: stored.length,
        contributions: stored,
        ...body.prefs,
      });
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
test("A five-shard prompt issues only on copy and supports partial returns, duplicates and one verified claim", async ({
  page,
}) => {
  const { issued, submitted, claims, errors } = await mock(page);
  await page.setViewportSize({ width: 375, height: 810 });
  await page.goto(base);
  if (!(await page.locator("#taskOptions").evaluate(e => e.open))) await page.click("#taskOptions summary");
  await page.getByRole("button", { name: "5", exact: true }).click();
  expect(issued).toHaveLength(0);
  await page.click("#copyVisit");
  await expect(page.locator("#copyStatus")).toContainText("Copied 5");
  expect(issued).toHaveLength(5);
  expect(
    (await page.locator("#prompt").inputValue()).match(/SHARD_ID:/g),
  ).toHaveLength(5);
  await page.click("#copyVisit");
  await expect(page.locator("#copyStatus")).toContainText("Copied 5");
  expect(issued).toHaveLength(5);
  await expect(page.locator("#sizePicker button")).toHaveText([
    "1",
    "2",
    "3",
    "4",
    "5", "6", "7", "8", "9", "10",
  ]);
  expect(
    await page.evaluate(() =>
      [sessionStorage, localStorage].some((s) => s.getItem("sw-pack-v1")),
    ),
  ).toBe(false);
  const blocks = issued.slice(0, 3).map(report);
  await page.fill(
    "#reply",
    [...blocks, blocks[0], "SHARD_ID: wrong"].join("\n\n"),
  );
  await expect(page.locator("#foundReply")).toContainText("3 ready");
  await expect(page.locator("#foundReply")).toContainText("Repeated ID");
  expect(submitted).toHaveLength(0);
  await page.click("#saveVisit");
  await expect(page.locator("#copyVisit")).toHaveText("Copy again · 2 shards");
  await expect(page.locator("#summary")).toContainText("3 new");
  await expect(page.locator("#reply")).not.toHaveValue("");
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
  await expect(page.locator("#creditList li")).toHaveCount(2);
  expect(claims.at(-1).action).toBe("history");
  await expect(page.locator("#creditDetail")).toContainText("2 contributions");
  page.once("dialog", (d) => d.dismiss());
  await page.click("#endCredit");
  await expect(page.locator("#creditDetail")).toContainText("2 contributions");
  await page.click("#closeCredit");
  await page.fill("#reply", issued.slice(3, 5).map(report).join("\n"));
  await expect(page.locator("#saveVisit")).toBeEnabled();
  await page.click("#saveVisit");
  await expect(page.locator("#creditSaved")).toContainText("2 credited");
  await expect(page.locator("#summary")).toBeFocused();
  await page.click("#nextStar");
  await expect(page.locator("#saved")).toBeHidden();
  await expect(page.locator("#copyVisit")).toBeFocused();
  await expect(page.locator("#creditDetail")).toContainText("4 contributions");
  await expect(page.locator("#creditOffer")).toBeHidden();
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
  ).toHaveCount(3);
  await expect(page.locator("#statsGrid a")).toHaveCount(3);
  await expect(page.locator("#worldTotals a")).toHaveCount(3);
  await expect(page.locator("#newsCandidates")).toContainText(
    "No candidates published yet",
  );
  await expect(page.locator("#newsCandidates summary")).toHaveCount(0);
  await expect(page.locator("#newsLists h2")).toHaveText([
    "Elsewhere: NASA’s latest candidates",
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
  if (!(await page.locator("#taskOptions").evaluate(e => e.open))) await page.click("#taskOptions summary");
  await page.getByRole("button", { name: "5", exact: true }).click();
  for (let n = 1; n <= 10; n++) {
    if (n > 1) await page.click("#another");
    await page.click("#copyVisit");
    await expect(page.locator("#copyStatus")).toContainText("Copied 5");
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
  await expect(page.locator("#issued")).toBeHidden();
  await expect(page.locator("#creditSelection summary")).toContainText(
    "50 of 50 selected",
  );
  await page.reload();
  await expect(page.locator("#issued")).toBeHidden();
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

for (const keep of [false, true])
  test(
    "Personal and shared credit isolation, remember " + keep,
    async ({ page, context }) => {
      const { errors } = await mock(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(base);
      await page.click("#openMine");
      await expect(page.locator("#keepCredit")).not.toBeChecked();
      if (keep) await page.check("#keepCredit");
      await page.fill("#creditEmail", "tester@example.org");
      await page.click("#sendCredit");
      await page.fill("#creditCode", "12345678");
      await page.click("#redeemCredit");
      await expect(page.locator("#creditDetail")).toContainText(
        "t•••@example.org",
      );
      await page.click("#closeCredit");
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: "/tmp/credit-" + keep + ".png" });
      expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390);
      expect(
        await page.evaluate(
          () => !!localStorage.getItem("sw-credit-device-v1"),
        ),
      ).toBe(keep);
      expect(
        await page.evaluate(() =>
          JSON.stringify([localStorage, sessionStorage]),
        ),
      ).not.toMatch(/tester@|in-memory/);
      await page.reload();
      await expect(page.locator("#creditIdentity")).toContainText("enabled");
      const other = await context.newPage();
      await mock(other);
      await other.route("**/rpc/sw_credit_device", (r) =>
        r.fulfill({
          json: {
            masked: "t•••@example.org",
            total: 0,
            remember: keep,
            expires: new Date(Date.now() + 86400000).toISOString(),
          },
        }),
      );
      await other.goto(base);
      await expect(other.locator("#creditIdentity")).toContainText(
        keep ? "enabled" : "anonymously",
      );
      await page.click("#switchCredit");
      await expect(page.locator("#creditEmail")).toBeVisible();
      await expect(page.locator("#creditEmail")).toHaveValue("");
      await expect(page.locator("#creditBar")).not.toContainText("example.org");
      await expect(other.locator("#creditIdentity")).toContainText(
        "anonymously",
      );
      expect(
        await page.evaluate(() =>
          JSON.stringify([sessionStorage, localStorage]),
        ),
      ).not.toContain("e".repeat(64));
      expect(errors).toEqual([]);
    },
  );
test("Shared session times out without input even if a history is open", async ({
  page,
}) => {
  await mock(page);
  await page.clock.install();
  await page.goto(base);
  await page.click("#openMine");
  await page.fill("#creditEmail", "tester@example.org");
  await page.click("#sendCredit");
  await page.fill("#creditCode", "12345678");
  await page.click("#redeemCredit");
  await expect(page.locator("#creditIdentity")).toContainText("enabled");
  await page.fill("#reply", "Unfinished reply");
  await page.clock.fastForward(31 * 60 * 1000);
  await expect(page.locator("#reply")).toHaveValue("Unfinished reply");
  await expect(page.locator("#creditIdentity")).toContainText("anonymously");
  await expect(page.locator("#creditHistory")).toBeHidden();
});

test("A single return uses the active credit session and sign-out forgets it", async ({
  page,
}) => {
  const { issued, submitted, errors } = await mock(page);
  const item = {
    id: crypto.randomUUID(),
    number: 12,
    status: "open",
    hash: "a".repeat(64),
    span: 14,
    samples: 340,
    expires: new Date(Date.now() + 3600000).toISOString(),
  };
  issued.push(item);
  const visits = [];
  await page.route("**/rpc/sw_community", (route) => {
    visits.push(route.request().postDataJSON().op);
    return route.fulfill({ json: item });
  });
  await page.goto(base);
  await page.click("#openMine");
  await page.fill("#creditEmail", "tester@example.org");
  await page.click("#sendCredit");
  await page.fill("#creditCode", "12345678");
  await page.click("#redeemCredit");
  await expect(page.locator("#creditIdentity")).toContainText("enabled");
  await page.click("#closeCredit");
  await page.fill("#reply", report(item) + "\nEVIDENCE: Baseline unclear.");
  await expect(page.locator("#saveVisit")).toBeEnabled();
  await page.click("#reviewNotes .noteRow button");
  await page
    .getByLabel("Shard 012 research notes")
    .fill("Only one usable event.");
  await page.click("#saveVisit");
  await expect(page.locator("#creditSaved")).toContainText(
    "1 credited · t•••@example.org",
  );
  await expect(page.locator("#creditDetail")).toContainText("1 contribution");
  expect(visits).toEqual(["match"]);
  expect(submitted).toHaveLength(1);
  expect(submitted[0].report).toBe(report(item));
  expect(submitted[0].note).toBe("Only one usable event.");
  await page.click("#endCredit");
  await expect(page.locator("#creditDetail")).toContainText("Signed out");
  await expect(page.locator("#creditHistory")).toBeHidden();
  expect(
    await page.evaluate(() => sessionStorage.getItem("sw-visitor-v1")),
  ).toBeNull();
  expect(errors).toEqual([]);
});

test("Mobile limits reflect available images, with separate private notes and attribution", async ({
  page,
}) => {
  const { issued, submitted } = await mock(page);
  await page.route("**/rpc/sw_visit_stock", (r) =>
    r.fulfill({ json: { plates: 2, curve: 50, mix: 50 } }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "#participate");
  if (!(await page.locator("#taskOptions").evaluate(e => e.open))) await page.click("#taskOptions summary");
  await page.click("#plates");
  await expect(page.locator("#stock")).toContainText("2 shards");
  await expect(
    page.getByRole("button", { name: "5", exact: true }),
  ).toBeDisabled();
  if (!(await page.locator("#taskOptions").evaluate(e => e.open))) await page.click("#taskOptions summary");
  await page.getByRole("button", { name: "2", exact: true }).click();
  expect(issued.length).toBe(0);
  await expect(page.locator("#copyVisit")).toHaveText("Copy 2 shards");
  await expect(page.locator("#statsGrid .statGroup").first()).toContainText(
    "Shardwork",
  );
  await expect(page.locator("#worldTotals")).toContainText(
    "Worldwide",
  );
  await page.locator("#counters").screenshot({ path: "/tmp/swcounter.png" });
  const blocks = [];
  for (const i of [1, 2]) {
    const id = crypto.randomUUID(),
      hash = await digest("demo" + i);
    issued.push({
      id,
      hash,
      status: "open",
      kind: "plates",
      number: "P00" + i,
      samples: 3,
      expires: new Date(Date.now() + 100000).toISOString(),
    });
    blocks.push(
      [
        "SHARD_ID: " + id,
        "SHARD_HASH: " + hash,
        "VERDICT: variable",
        "TARGET_VERIFIED: yes",
        "RANKING_BRIGHT_TO_FAINT: C > A > B",
        "CONFIDENCE: " + (i === 1 ? 95 : 75),
        "MODEL: Test",
      ].join("\n"),
    );
  }
  await page.fill(
    "#reply",
    blocks.join("\n\n") +
      "\n\n- **Set 1:** Strong.\n- **Set 2:** Weak.\n  - **Caveat:** Check filters.",
  );
  await expect(page.locator("#saveVisit")).toBeEnabled();
  await expect(page.locator("#noteFields")).toBeHidden();
  await page.click("#reviewNotes .noteRow button");
  await expect(page.locator("#noteFields section").first()).toContainText(
    "Strong.",
  );
  await expect(page.locator("#noteFields section").last()).toContainText(
    "Check filters",
  );
  await page.getByRole("button", { name: "Add suggested note" }).last().click();
  await page.click("#saveVisit");
  await expect(page.locator("#summary")).toContainText("2 new");
  expect(submitted[0].note).toBeUndefined();
  expect(submitted[1].note).toContain("Check filters");
  await expect(page.locator("#batchOutcomes details").first()).toContainText(
    "95 out of 100",
  );
  await expect(page.locator("#batchOutcomes details").last()).toContainText(
    "75 out of 100",
  );
});

test("A three-panel discovery strip has a verifiable manifest and a single working link", async ({
  page,
}) => {
  await mock(page);
  await page.route("**/rpc/sw_pack", async (r) => {
    const idx = await (
      await page.request.get(base + "cutouts/index.json")
    ).json();
    return r.fulfill({
      json: {
        results: [
          {
            id: crypto.randomUUID(),
            number: "P101",
            kind: "plates",
            status: "open",
            samples: 3,
            hash: await digest("ABC " + idx.P101 + "\n"),
            expires: new Date(Date.now() + 100000).toISOString(),
          },
        ],
      },
    });
  });
  await page.goto(base + "#participate");
  if (!(await page.locator("#taskOptions").evaluate(e => e.open))) await page.click("#taskOptions summary");
  await page.click("#plates");
  await page.click("#copyVisit");
  await expect(page.locator("#copyVisit")).toContainText("P101");
  await expect(page.locator("#publicPhotos img")).toBeVisible();
  const text = await page.locator("#prompt").inputValue();
  expect(text).toMatch(
    /ABC http:\/\/127.0.0.1:4173\/cutouts\/[0-9a-f]{64}\.png/,
  );
  expect(text).toContain("left to right");
});

test("One mobile selection copies exactly one prompt of the chosen size and resets on refresh", async ({
  page,
}) => {
  const { issued, errors } = await mock(page);
  await page.route("**/rpc/sw_visit_stock", (r) =>
    r.fulfill({ json: { plates: 0, curve: 50, mix: 50 } }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "#participate");
  if (!(await page.locator("#taskOptions").evaluate(e => e.open))) await page.click("#taskOptions summary");
  await page.click("#plates");
  await expect(page.locator("#copyVisit")).toBeDisabled();
  await page.click("#curves");
  await expect(page.locator("#copyVisit")).toHaveText("Copy task for my AI");
  for (const n of [1,2,3,4,5,6,7,8,9,10]) {
    if (!(await page.locator("#taskOptions").evaluate(e => e.open))) await page.click("#taskOptions summary");
    await page
      .locator("#sizePicker button")
      .nth(n - 1)
      .click();
    await expect(page.locator("#copyVisit")).toHaveText(
      n === 1 ? "Copy task for my AI" : "Copy " + n + " shards",
    );
    if (n === 5)
      await page
        .locator("#workshop")
        .screenshot({ path: "/tmp/prompt-mobile.png" });
    await page.click("#copyVisit");
    await expect(page.locator("#copyStatus")).toContainText("Copied " + n);
    expect(
      (await page.evaluate(() => navigator.clipboard.readText())).match(
        /^SHARD_ID:/gm,
      ),
    ).toHaveLength(n);
  }
  expect(issued).toHaveLength(55);
  await page.reload();
  await expect(page.locator("#copyVisit")).toHaveText("Copy task for my AI");
  await expect(page.locator("#prompt")).toHaveValue("");
  expect(issued).toHaveLength(55);
  expect(errors).toEqual([]);
});

test("A cached visit-goal page upgrades in place, even with the stock request pending", async ({
  page,
}) => {
  const { issued, errors } = await mock(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(base, async (route) => {
    const source = await (await route.fetch()).text();
    const legacy = source
      .replace('id="sizePicker"', 'id="goalPicker"')
      .replace("Shards in one prompt", "Your goal for this visit")
      .replace(
        /(<fieldset id="goalPicker">[\s\S]*?<\/legend>)[\s\S]*?(<\/fieldset>)/,
        "$1" +
          [1, 5, 10, 25, 50].map((n) => "<button>" + n + "</button>").join("") +
          "$2",
      )
      .replace(
        'id="stock" role="status" hidden>',
        'id="stock" role="status">Checking available shards…',
      )
      .replace("Participating anonymously?", "Participating anonymously")
      .replace("Enable attribution for your research", "Enable research credit")
      .replace("Copy task for my AI", "Copy a real prompt");
    await route.fulfill({ contentType: "text/html", body: legacy });
  });
  let release;
  const stall = new Promise((resolve) => {
    release = resolve;
  });
  let checks = 0;
  await page.route("**/rpc/sw_visit_stock", async (r) => {
    checks++;
    await stall;
    await r.fulfill({ json: { curve: 0, plates: 0, mix: 0 } }).catch(() => {});
  });
  try {
    await page.goto(base);
    await expect(page.locator("#creditIdentity")).toHaveText(
      "Participating anonymously?",
    );
    await expect(page.locator("#openMine")).toHaveText(
      "Enable attribution for your research",
    );
    await expect(page.locator("#stock")).toBeHidden();
    await expect(page.locator("#sizePicker button")).toHaveText([
      "1",
      "2",
      "3",
      "4",
      "5",
    ]);
    await expect(page.locator("#copyVisit")).toBeEnabled();
    expect(checks).toBe(1);
    await page.click("#copyVisit");
    await expect(page.locator("#copyStatus")).toContainText("Copied 1 shard.");
    expect(issued).toHaveLength(1);
  } finally {
    release();
  }
  await expect(page.locator("#copyVisit")).toBeEnabled();
  expect(errors).toEqual([]);
});

test("Anonymous attribution fits narrow screens with an existing visit", async ({
  page,
}) => {
  await mock(page);
  await page.addInitScript(() =>
    sessionStorage.setItem("sw-visitor-v1", "d".repeat(64)),
  );
  await page.goto(base);
  await expect(page.locator("#endCredit")).toBeVisible();
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await page
      .locator("#creditBar")
      .screenshot({ path: "/tmp/swattr" + width + ".png" });
    expect(
      await page
        .locator("#creditBar")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  }
  await page.click("#openMine");
  await expect(page.locator("#creditEmail")).toBeVisible();
});

test("Five mobile replies submit in one tap with only matched science notes", async ({
  page,
}) => {
  const { issued, submitted, errors } = await mock(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "#participate");
  const blocks = [];
  for (let i = 1; i <= 5; ++i) {
    const id = crypto.randomUUID(),
      hash = await digest("plates" + i);
    issued.push({
      id,
      hash,
      status: "open",
      kind: "plates",
      number: "P13" + i,
      samples: 3,
      expires: new Date(Date.now() + 300000).toISOString(),
    });
    blocks.push(
      [
        "SHARD_ID: " + id,
        "SHARD_HASH: " + hash,
        "VERDICT: no-change",
        "TARGET_VERIFIED: yes",
        "RANKING_BRIGHT_TO_FAINT: none",
        "CONFIDENCE: " + (82 + i),
        "EVIDENCE: Measured " + i + " peaks.",
        "CAVEATS: Limited exposure.",
        "MODEL: Test",
      ].join("\n"),
    );
  }
  await page.fill(
    "#reply",
    "Unrelated chat.\n" + blocks.join("\n\n") + "\nMore unrelated chat.",
  );
  await expect(page.locator("#saveVisit")).toHaveText("Submit 5 for review");
  await expect(page.locator("#returnBox")).not.toContainText("87 out of 100");
  await expect(page.locator("#saved")).toBeHidden();
  await expect(page.locator("#noteFields")).toBeHidden();
  await expect(page.locator("#reviewNotes input")).toBeChecked();
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page
      .locator("#reply")
      .evaluate((e) => e.scrollIntoView({ block: "start" }));
    await expect(page.locator("#saveVisit")).toBeInViewport({ ratio: 1 });
    const shape = await page
      .locator("#reviewNotes label.checkRow")
      .evaluate((el) => {
        const [check, caption] = [...el.children].map((e) =>
          e.getBoundingClientRect(),
        );
        return [
          Math.abs(
            check.top + check.height / 2 - caption.top - caption.height / 2,
          ),
          caption.height,
          document.body.scrollWidth,
        ];
      });
    expect(shape[0]).toBeLessThan(2);
    expect(shape[1]).toBeLessThan(30);
    expect(shape[2]).toBeLessThanOrEqual(width);
  }
  await page
    .locator("#returnBox")
    .screenshot({ path: "/tmp/return-compact.png" });
  expect(submitted).toHaveLength(0);
  await page.click("#saveVisit");
  await expect(page.locator("#summary")).toContainText("5 new");
  expect(submitted).toHaveLength(5);
  for (const [i, item] of submitted.entries()) {
    expect(item.id).toBe(issued[i].id);
    expect(item.note).toBe(
      "EVIDENCE: Measured " + (i + 1) + " peaks.\nCAVEATS: Limited exposure.",
    );
    expect(JSON.stringify(item)).not.toContain("chat");
  }
  await expect(page.locator("#batchOutcomes summary")).toHaveCount(5);
  await page.locator("#batchOutcomes summary").last().click();
  await expect(page.locator("#batchOutcomes details").last()).toContainText(
    "87 out of 100",
  );
  expect(errors).toEqual([]);
});
test("Excluded private notes and unchecked notes never travel in the batch", async ({
  page,
}) => {
  const { issued, submitted } = await mock(page);
  await page.goto(base);
  if (!(await page.locator("#taskOptions").evaluate(e => e.open))) await page.click("#taskOptions summary");
  await page.getByRole("button", { name: "2", exact: true }).click();
  await page.click("#copyVisit");
  await expect(page.locator("#copyStatus")).toContainText("Copied 2");
  await page.fill(
    "#reply",
    issued
      .map(
        (x, i) =>
          report(x) +
          "\nEVIDENCE: " +
          (i ? "Only one dip" : "private@example.com"),
      )
      .join("\n\n"),
  );
  await expect(page.locator("#reviewNotes small")).toContainText(
    "We left out a note",
  );
  await page.getByRole("button", {name:"Review note", exact:true}).click();
  await expect(page.locator("#noteFields pre")).toContainText("private@example.com");
  await expect(page.locator("#noteFields textarea").first()).toHaveValue("");
  await page.getByLabel("Include research notes").uncheck();
  await page.click("#saveVisit");
  await expect(page.locator("#summary")).toContainText("2 new");
  expect(submitted.map((x) => x.note)).toEqual([undefined, undefined]);
});

test("An anonymous reply survives idle, tab return and restored navigation", async ({page}) => {
  await mock(page);
  await page.clock.install();
  await page.setViewportSize({width:390,height:664});
  await page.goto(base);
  const button = page.locator("#copyVisit");
  await expect(button).toHaveText("Copy task for my AI");
  const box = await button.boundingBox();
  expect(box.y+box.height).toBeLessThan(664);
  await page.screenshot({path:"/tmp/launch390.png"});
  await button.click();
  await expect(page.locator("#copyStatus")).toContainText("Copied");
  await page.fill("#reply","test missing id");
  await page.clock.fastForward(31*60000);
  await page.evaluate(()=>{
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}));
  });
  await expect(page.locator("#reply")).toHaveValue("test missing id");
  await expect(page.locator("#creditDetail")).toBeEmpty();
  await expect(page.locator("#foundReply")).toHaveAttribute("data-state","error");
  await page.click("#fixReply");
  const fix = await page.evaluate(()=>navigator.clipboard.readText());
  expect(fix).toContain("Include the SHARD_ID line");
  expect(fix).toContain("PERIOD_DAYS");
  expect(fix).not.toContain("test missing id");
});

test("Ten one-line photo replies keep their own hashes, rankings and notes", async ({ page }) => {
  const { issued, submitted, errors } = await mock(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + "#participate");
  const blocks = [];
  for (let i = 0; i < 10; i++) {
    const id = crypto.randomUUID();
    const hash = await digest("image " + i);
    issued.push({
      id, hash, kind: "plates", samples: 3, status: "open", number: "P" + i,
      expires: new Date(Date.now() + 300000).toISOString(),
    });
    blocks.push([
      "SHARD_ID: " + id, "SHARD_HASH: " + hash,
      "VERDICT: " + (i === 8 ? "uncertain" : "no-change"),
      "TARGET_VERIFIED: yes", "RANKING_BRIGHT_TO_FAINT: " + (i === 8 ? "A>B>C" : "none"),
      "CONFIDENCE: " + (80 + i), "EVIDENCE: Comparison " + i + ".", "CAVEATS: Crowding.",
    ].join(" "));
  }
  const paste = blocks.join("\n\n");
  await page.fill("#reply", paste);
  await expect(page.locator("#foundReply")).toHaveText("10 ready to submit");
  await expect(page.locator("#reply")).toHaveValue(paste);
  expect(submitted).toHaveLength(0);
  await page.click("#saveVisit");
  await expect(page.locator("#summary")).toContainText("10 new");
  expect(submitted).toHaveLength(10);
  submitted.forEach((item, i) => {
    expect(item.report.replaceAll("\n", " ").replace("NONE", "none") + " " +
      item.note.replaceAll("\n", " ")).toBe(blocks[i]);
  });
  expect(errors).toEqual([]);
});
