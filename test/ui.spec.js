import { test, expect } from "./signin-fixture.js";
for (const width of [390, 1280, 320]) {
  test("practice " + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 910 });
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.route("**/config.js*", (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: "export const url='https://test.invalid',publishable='public';",
      }),
    );
    await page.route("https://test.invalid/**", (route) =>
      width === 320
        ? route.abort()
        : route.fulfill({
            json: { shard: null, entries: [], history: [] },
            headers: { "Access-Control-Allow-Origin": "*" },
          }),
    );
    await page.goto("http://127.0.0.1:4173/?shard=demo");
    await expect(page.locator("#notice")).toContainText(
      width === 320 ? "Live feed unavailable" : "No open shard",
    );
    await expect(page.locator("#copy")).toBeEnabled();
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
    await page.screenshot({ path: "/tmp/sw" + width + ".png", fullPage: true });
    await page.click("#preview");
    expect(
      (await page.locator("dialog textarea").inputValue()).length,
    ).toBeGreaterThan(5400);
    await page.click("#close");
    await page.click("#sample");
    await page.click("#send");
    await expect(page.locator("#result")).toContainText("period match");
    await page.click('a[href="#log"]');
    await expect(page.locator("#history")).toContainText("Practice example");
    await page.reload();
    await expect(page.locator("#history")).toContainText("Practice example");
    const candidates = page.getByRole("link", { name: "Candidates", exact: true });
    await candidates.click();
    await expect(candidates).toHaveAttribute("aria-current", "page");
    await expect(page.locator("#candidates")).toContainText(
      width === 320 ? "unavailable" : "No candidate reports have been approved",
    );
    expect(await page.evaluate(() => document.body.scrollWidth)).toBe(width);
    await page.evaluate(() => { location.hash = "registry"; });
    await expect(page.locator("#candidates")).toBeVisible();
    await expect(page.locator("#participate")).toBeHidden();
    expect(errors).toEqual([]);
  });
}
test("blind live session, email code sign-in, submission and logbook", async ({
  page,
}) => {
  const { practice, example } = await import("../docs/practice.js");
  const { parse } = await import("../docs/core.js");
  const s = await practice();
  s.id = "lightshard-test";
  const raw = example(s);
  const history = [];
  await page.route("**/config.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "export const url='https://test.invalid',publishable='public';",
    }),
  );
  await page.route("https://test.invalid/**", async (route) => {
    const req = route.request(),
      body = req.method() === "POST" ? req.postDataJSON() : {},
      headers = { "Access-Control-Allow-Origin": "*" };
    if (req.url().includes("/auth/v1/otp"))
      expect(body.gotrue_meta_security).toEqual({ captcha_token: "local-test" });
    if (req.url().includes("/auth/v1/verify")) {
      expect(body).toEqual({email:"player@example.com",token:"012345",type:"email"});
      return route.fulfill({headers,json:{access_token:"test-session",expires_in:3600}});
    }
    if (req.url().includes("/auth/v1/"))
      return route.fulfill({
        headers,
        json: { email_confirmed_at: "2026-12-29T13:00:00Z" },
      });
    if (body.action === "submit") {
      expect(req.headers().authorization).toBe("Bearer test-session");
      expect(body.family).toBe("OpenAI");
      history.push({
        created_at: new Date().toISOString(),
        shard_id: s.id,
        model: body.model,
        parsed: parse(s, body.raw),
      });
    }
    await route.fulfill({ headers, json: { history, entries: [], shard: s } });
  });
  await page.goto("http://127.0.0.1:4173/?shard=research");
  await expect(page.locator("#mode")).toHaveText("Research");
  await expect(page.locator("#sample")).toBeHidden();
  await page.click("#account");
  await page.getByLabel("Email address").fill("player@example.com");
  await page.click("#auth button");
  await expect(page.locator("dialog")).toContainText("Check your email");
  await page.getByLabel("Email code").fill("012345");
  await page.getByText("Verify code").click();
  expect(page.url()).not.toContain("access_token");
  await expect(page.locator("#account")).toHaveText("Account");
  await page.fill("#raw", raw);
  await page.fill("#model", "Test");
  await page.selectOption("#family", "OpenAI");
  await page.click("#send");
  await expect(page.locator("#result")).toContainText("Your verdict is sealed");
  await page.reload();
  await expect(page.locator("#work")).toBeHidden();
  await expect(page.locator("#result")).toContainText("sealed");
  await page.click('a[href="#log"]');
  await expect(page.locator("#history")).toContainText("sealed");
});
test("all public shards, independent runs and model comparison", async ({
  page,
}) => {
  const { example } = await import("../docs/practice.js");
  const { prepare } = await import("../docs/core.js");
  const { readFileSync, existsSync } = await import("node:fs");
  const rows = JSON.parse(readFileSync("docs/beta.json"));
  expect(rows).toHaveLength(7);
  const writes = [],
    errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 870 });
  await page.route("https://*.supabase.co/**", async (route) => {
    const req = route.request();
    if (req.url().endsWith(".png")) {
      const file = "private/plates/" + req.url().split("/").at(-1);
      if (existsSync(file))
        return route.fulfill({
          path: file,
          headers: { "Access-Control-Allow-Origin": "*" },
        });
      return route.abort();
    }
    if (new URL(req.url()).pathname === "/rest/v1/rpc/sw_visit_stock") {
      expect(req.postDataJSON()).toEqual({ proof: null });
      return route.fulfill({json:{curve:5,plates:5,mix:5}});
    }
    if (req.postDataJSON().action !== "home") writes.push(req.postData());
    return route.fulfill({
      json: { shard: await prepare(rows[0]), history: [], entries: [] },
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  });
  await page.goto("http://127.0.0.1:4173/#daily");
  await expect(page.locator("#label")).toContainText("000");
  await expect(page.locator("#picker option")).toHaveCount(8);
  await page.screenshot({ path: "/tmp/pilot.png", fullPage: true });
  for (const [i, row] of rows.entries()) {
    await page.selectOption("#picker", String(i));
    await expect(page.locator("#label")).toContainText(
      row.id.split("-").at(-1).toUpperCase(),
    );
    await page.click("#preview");
    const prompt = await page.locator("dialog textarea").inputValue();
    expect(prompt).toContain(row.hash);
    expect(prompt).not.toMatch(
      /\b(KIC|KOI|Kepler|DASCH|J2000)\b|\d{4}-\d\d-\d\d/i,
    );
    await page.click("#close");
    if (row.format === "plates" && existsSync("private/plates")) {
      await expect(page.locator(".epoch img")).toHaveCount(
        row.data.trim().split("\n").length,
      );
      await page.locator(".epoch button").first().click();
      await expect(page.locator("dialog img")).toBeVisible();
      await page.click("#close");
    }
  }
  await page.selectOption("#picker", "0");
  const raw = example(rows[0]);
  for (const name of ["Model One", "Model Two"]) {
    await page.fill("#raw", raw);
    await page.fill("#model", name);
    await page.click("#send");
    await expect(page.locator("#result")).toContainText(name);
    await page.click("#again");
  }
  await expect(page.locator("#past tbody tr")).toHaveCount(2);
  expect(await page.evaluate(() => document.body.scrollWidth)).toBe(390);
  await page.click("#research");
  await expect(page.locator("#modeHint")).toContainText("practiced");
  await expect(page.locator("#work")).toBeHidden();
  await page.click("#practice");
  await expect(page.locator("#past tbody tr")).toHaveCount(2);
  await page.reload();
  await expect(page.locator("#past tbody tr")).toHaveCount(2);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("a used link has a clear retry path even with no research round", async ({
  page,
}) => {
  await page.route("https://*.supabase.co/**", (route) =>
    route.fulfill({
      json: { shard: null, history: [], entries: [] },
      headers: { "Access-Control-Allow-Origin": "*" },
    }),
  );
  await page.goto(
    "http://127.0.0.1:4173/#error=access_denied&error_code=otp_expired",
  );
  await expect(page.locator("dialog")).toContainText(
    "expired or was already used",
  );
  await expect(
    page.getByRole("button", { name: "Send email code" }),
  ).toBeVisible();
  expect(page.url()).not.toContain("error_code");
});

test("mail quota message survives re-opening and blocks fast retries", async ({
  page,
}) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "Retry-After",
    "Retry-After": "1800",
  };
  let calls = 0;
  await page.route("https://*.supabase.co/**", async (route) => {
    if (route.request().url().includes("/auth/v1/otp")) {
      calls++;
      return route.fulfill({
        status: 429,
        headers,
        json: {
          error_code: "over_email_send_rate_limit",
          msg: "email rate limit exceeded",
        },
      });
    }
    return route.fulfill({
      headers,
      json: { shard: null, history: [], entries: [] },
    });
  });
  await page.goto("http://127.0.0.1:4173/?owner=1");
  await page.getByLabel("Email address").fill("owner@example.invalid");
  await page.locator("#auth button").click();
  await expect(page.locator("#auth")).toContainText("No new email was sent");
  await expect(page.locator("#auth")).toContainText("Try once after");
  await expect(page.locator("#auth button")).toBeDisabled();
  await page.reload();
  await expect(page.locator("#auth button")).toBeDisabled();
  expect(
    await page.evaluate(() => localStorage.getItem("shardwork:link-times")),
  ).not.toContain("@");
  expect(calls).toBe(1);
});

test("delivery limits come from Auth, including after two earlier requests", async ({
  page,
}) => {
  let requests = 0;
  await page.route("https://*.supabase.co/**", async (route) => {
    const otp = route.request().url().includes("/auth/v1/otp");
    if (otp) requests++;
    return route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      json: otp ? {} : { shard: null, history: [], entries: [] },
    });
  });
  await page.goto("http://127.0.0.1:4173/?owner=1");
  await page.evaluate(() => {
    const now = Date.now();
    localStorage.setItem(
      "shardwork:link-times",
      JSON.stringify({
        sent: [now - 180000, now - 90000],
        pause: now - 30000,
        limited: 0,
      }),
    );
  });
  await page.reload();
  await expect(page.locator("#auth button")).toBeEnabled();
  await page.getByLabel("Email address").fill("owner@example.invalid");
  await page.locator("#auth button").click();
  await expect(page.locator("dialog")).toContainText("Check your email");
  await page.locator("#restart").click();
  await expect(page.locator("#auth button")).toBeDisabled();
  await page.reload();
  await expect(page.locator("#auth button")).toBeDisabled();
  expect(requests).toBe(1);
});
test("Activity copies only the open prompt, preserves edits and shows closed results", async ({
  page,
  context,
}) => {
  const { prepare } = await import("../docs/core.js");
  const { readFileSync } = await import("node:fs");
  const rows = JSON.parse(readFileSync("docs/beta.json"));
  const s = {
    ...(await prepare(rows[1])),
    closes: new Date(Date.now() + 3600000).toISOString(),
  };
  const activity = {
    as_of: new Date().toISOString(),
    current: { id: s.id, replies: 1, families: 1, verdict: "sealed" },
    replies: 1,
    scheduled: 6,
    awaiting: 0,
    scored: 0,
    followups: 0,
    recent: [],
  };
  await page.route("https://*.supabase.co/**", (r) =>
    r.fulfill({
      json: {
        shard: activity.current ? s : null,
        history: [],
        entries: [],
        activity,
      },
      headers: { "Access-Control-Allow-Origin": "*" },
    }),
  );
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("http://127.0.0.1:4173/#activity");
  await expect(page.locator("#participation")).toContainText(
    "1 reply · 1 model family",
  );
  await expect(page.locator("#recent")).toContainText("No rounds");
  await expect(page.locator("#activity")).not.toContainText("eclipsing-binary");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
    await page.screenshot({
      path: "/tmp/act" + width + ".png",
      fullPage: true,
    });
  }
  await page.click("#copyRound");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    s.prompt,
  );
  await page.click("#inspectRound");
  await expect(page.locator("dialog textarea")).toHaveValue(s.prompt);
  await page.click("#close");
  await page.click("#join");
  await expect(page.locator("#mode")).toHaveText("Research");
  await page.fill("#raw", "Draft reply");
  await page.click('a[href="#activity"]');
  activity.recent = [
    {
      ...activity.current,
      closes: new Date().toISOString(),
      scored: true,
      verdict: "uncertain",
      followup: true,
    },
  ];
  activity.current = null;
  await page.click("#refreshFeed");
  await expect(page.locator("#copyRound")).toBeHidden();
  await expect(page.locator("#recent")).toContainText("Unclear evidence");
  await expect(page.locator("#recent")).toContainText("Follow-up queued");
  await page.click('a[href="#daily"]');
  await expect(page.locator("#raw")).toHaveValue("Draft reply");
});

test("Legacy registry links open only approved candidate reports", async ({page}) => {
  await page.route("https://**/*", route => route.fulfill({json:{
    history: [], shard: null, entries: [
      { title: "Example to review", approved_at: null },
      { title: "Reviewed example", approved_at: new Date().toISOString(),
        summary: "A possible brightening", predictions: [], links: [], credit: "Example", shard_id: "example" },
    ],
  }}));
  await page.goto("http://127.0.0.1:4173/#registry");
  await expect(page.locator("#entries")).toContainText("Reviewed example");
  await expect(page.locator("#entries")).not.toContainText("Example to review");
  await expect(page.locator('.siteHeader a[href="#candidates"]')).toHaveAttribute("aria-current", "page");
  await page.click('nav a[href="#participate"]');
  await expect(page.locator("#candidates")).toBeHidden();
});
