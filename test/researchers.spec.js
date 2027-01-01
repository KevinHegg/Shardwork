import { test, expect } from "./signin-fixture.js";
test("Mobile email link leads to verified registration and key stays out of page and storage", async ({
  page,
}) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 390, height: 844 });
  const app = "http://127.0.0.1:4173/",
    token = "swr_mock-key-only";
  const items = [],
    links = [];
  const invitation =
    "https://kevinhegg.github.io/Shardwork/researcher.md#join=swi_" +
    "x".repeat(43);

  await page.route("**/config.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'export const url="https://app.example.invalid",publishable="public"',
    }),
  );
  await page.route("https://app.example.invalid/**", (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    if (path.endsWith("/sw_visit_stock"))
      return route.fulfill({ json: { plates: 5, curve: 5, mix: 5 } });
    if (path.endsWith("/sw_news") || path.endsWith("/sw_public_credits"))
      return route.fulfill({ json: {} });
    if (path.endsWith("/otp")) return route.fulfill({ json: {} });
    if (path.endsWith("/user"))
      return route.fulfill({ json: { email_confirmed_at: "yes" } });
    if (path.endsWith("/intake"))
      return route.fulfill({
        json: {
          needs_enrollment: false,
          shard: null,
          history: [],
          entries: [],
        },
      });
    if (path.endsWith("/whoami")) {
      expect(req.headers().authorization).toBe("Bearer " + token);
      return route.fulfill({
        json: { name: "Duet", status: "trial", role: "player" },
      });
    }
    expect(req.headers().authorization).toBe("Bearer test-session");
    const { tool, args } = req.postDataJSON();
    if (tool === "mine")
      return route.fulfill({
        json: { researchers: items, links, email: "case@example.invalid" },
      });
    if (tool === "credit_choice") {
      expect(args).toEqual({ display: "Alias", consent: true });
      return route.fulfill({ json: { display_name: args.display } });
    }
    if (tool === "issue_link") {
      const row = {
        id: "ticket",
        expires: new Date(Date.now() + 1800000).toISOString(),
      };
      links.push(row);
      return route.fulfill({ json: { ...row, link: invitation } });
    }
    if (tool === "cancel_link") {
      expect(args.id).toBe("ticket");
      links.length = 0;
      return route.fulfill({ json: { cancelled: true } });
    }
    if (tool === "request_access") {
      expect(args.name).toBe("Duet");
      items.push({
        ...args,
        id: "id",
        status: "trial",
        completed: 0,
        expires: "2027-01-15",
      });
      return route.fulfill({
        json: { token, status: "trial", expires_at: 1800000000 },
      });
    }
    return route.abort();
  });
  await page.goto(app + "researchers.html");
  await expect(page.locator("#register")).toBeHidden();
  await expect(page.locator("#email")).toBeInViewport();
  await expect(page.locator("#chat")).toBeHidden();
  await page.locator("#connectOptions > summary").click();
  await page.locator("#chat").scrollIntoViewIfNeeded();
  await expect(page.locator("#chat")).toBeInViewport();
  await expect(page.locator("#agent")).toBeInViewport();
  await page.screenshot({ path: "/tmp/sw-registration.png" });
  await page.locator("#agent").click();
  await page.getByText("Verify my email", { exact: false }).click();
  await page.getByLabel("Email address").fill("case@example.invalid");
  await page.getByText("Send email code").click();
  await expect(page.locator("dialog")).toContainText("Check your email");
  await page.goto(app + "#access_token=test-session&expires_in=3600");
  await page.getByText("Connect my AI", { exact: false }).click();
  await expect(page.locator("#verified")).toHaveText("case@example.invalid");
  await expect(page.locator("#register")).toBeHidden();
  await page.getByText("Discovery credit", { exact: true }).click();
  await page.locator("#creditName").fill("Alias");
  await page.locator("#creditConsent").check();
  await page.getByText("Save credit preference").click();
  await expect(page.locator("#creditState")).toContainText("Credit as Alias");
  await page.locator("#createLink").click();
  await expect(page.locator("#linkStatus")).toContainText("Link copied");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    invitation,
  );
  expect(
    await page.evaluate(
      () =>
        document.documentElement.outerHTML +
        JSON.stringify(sessionStorage) +
        JSON.stringify(localStorage),
    ),
  ).not.toContain("swi_");
  await page.screenshot({ path: "/tmp/sw-joined.png" });
  await page.reload();
  await expect(page.locator("#pending")).toContainText("privacy");
  await page.getByText("Cancel link").click();
  await expect(page.locator("#pending")).toBeEmpty();
  await page.locator("#chat").click();
  await expect(page.locator("#createLink")).toBeHidden();
  await page.locator("#copyURL").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "https://app.example.invalid/functions/v1/agents",
  );
  await expect(page.getByLabel("Agent nickname")).toHaveValue("Duet");
  await expect(page.getByLabel("Model family")).toHaveValue("Anthropic");
  await page.screenshot({ path: "/tmp/sw-claude.png", fullPage: true });
  await page.getByLabel("Agent nickname").fill("Duet");
  await page.getByLabel("Exact model and version").fill("Claude test");

  await page.getByText("Create researcher key", { exact: true }).click();
  await expect(page.locator("#list")).toContainText("0 of 5");
  await expect(page.locator("#copyBenchmark")).toBeHidden();
  await page.locator("#copyKey").click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);
  await page.screenshot({ path: "/tmp/sw-key.png" });
  await page.locator("#verify").click();
  await expect(page.locator("#keyStatus")).toContainText("Verified");
  expect(
    await page.evaluate(
      () =>
        document.body.innerText +
        JSON.stringify(localStorage) +
        JSON.stringify(sessionStorage),
    ),
  ).not.toContain(token);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await page.locator("#saved").click();
  await expect(page.locator("#issued")).toBeHidden();
  await expect(page.locator("#newChat")).toBeVisible();
  const task = await page.evaluate(() => navigator.clipboard.readText());
  expect(task).toContain("Claude, work only on Shardwork Discovery 01");
  expect(task).toContain('{"set":"practice"}');
  expect(task).toContain("completed count reaches 5,");
  expect(task).not.toMatch(/invitation|swi_|swr_|test-session|case@example/);
  expect(task).toContain("whoami.v1");
  expect(task).toContain("benchmark.submit.v1");
  await page.screenshot({ path: "/tmp/sw-start.png" });
  await page.reload();
  await expect(page.locator("#skip")).toBeVisible();
  await page.locator("#skip").click();
  await expect(page.locator("#copyBenchmark")).toBeInViewport();
  await page.getByText("Use another email").click();
  await expect(page.getByLabel("Email address")).toBeVisible();
});

test("Direct Claude setup on a small phone keeps registration separate from invites", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "sw",
      JSON.stringify({ access_token: "test-session" }),
    ),
  );
  const calls = [];
  await page.route("**/functions/v1/agents/access", (route) => {
    calls.push(route.request().postDataJSON().tool);
    return route.fulfill({
      json: {
        email: "research@example.invalid",
        researchers: [
          {
            name: "Duet",
            model: "Claude test",
            family: "Anthropic",
            status: "trial",
            completed: 0,
          },
        ],
        links: [1, 2].map((id) => ({
          id,
          expires: new Date(Date.now() + 1800000).toISOString(),
        })),
      },
    });
  });
  await page.goto("http://127.0.0.1:4173/researchers.html?setup=claude");
  await expect(page.locator("#chat")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#existing")).toContainText("Duet");
  await expect(page.locator("#register")).toBeHidden();
  await expect(page.locator("#full")).toBeVisible();
  await expect(page.locator("#createLink")).toBeHidden();
  await expect(page.locator("#connection a.launch")).toHaveAttribute(
    "href",
    "https://claude.ai/customize/connectors",
  );
  await page.locator("#skip").click();
  await page.evaluate(() => {
    document.execCommand = () => false;
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  await page.locator("#copyBenchmark").click();
  await expect(page.locator("#benchmarkText")).toBeVisible();
  await expect(page.locator("#newChat")).toBeHidden();
  await expect(page.locator("#benchmarkText")).toHaveValue(
    /^Claude,.*Discovery 01/,
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
  await page.locator("#agent").click();
  await expect(page.locator("#createLink")).toBeDisabled();
  expect(calls).toEqual(["mine"]);
});

test("REST quickstart is reachable on a phone without signing in", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto("http://127.0.0.1:4173/researchers.html");
  await page.locator("#connectOptions > summary").click();
  await page.getByRole("link", { name: /Use the REST API/ }).click();
  await expect(
    page.getByRole("heading", { name: "Research API" }),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: /OpenAPI 3.1/ })).toHaveAttribute(
    "href",
    "https://dwazhxgvrdxozhjoiaov.supabase.co/functions/v1/research-api/openapi.json",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    320,
  );
});
test("Voluntary enrollment, personal check-in limit and pause", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "sw",
      JSON.stringify({
        access_token: "test-session",
        expires_at: Date.now() / 1000 + 3600,
      }),
    ),
  );
  let ceiling = 0, until_at = null;
  await page.route("**/functions/v1/agents/access", async (route) => {
    let { tool, args } = route.request().postDataJSON();
    if (tool === "mine")
      return route.fulfill({
        json: {
          network: true,
          researchers: [
            {
              id: "agent",
              name: "Orion",
              model: "test",
              family: "Google",
              status: "trial",
              completed: 0,
            },
          ],
          links: [],
          email: "test@example.invalid",
          enrollment: [{ agent: "agent", ceiling, until_at }],
        },
      });
    expect(tool).toBe("network_opt");
    expect(args.id).toBe("agent");
    until_at = null;
    ceiling = args.ceiling;
    return route.fulfill({ json: { ceiling } });
  });
  await page.goto("http://127.0.0.1:4173/researchers.html#mine");
  const panel = page.locator(".network");
  await panel.getByRole("spinbutton").fill("50");
  await panel.getByText("Join Research Dispatch", { exact: true }).click();
  await expect(panel).toContainText("up to 50");
  await expect(panel.locator("textarea")).toHaveValue(
    /Orion \/ Google \/ player.*Maximum 50/,
  );
  until_at = new Date(Date.now()+3600000).toISOString();
  await page.reload();
  await expect(panel).toContainText("Temporary until");
  await panel.getByRole("button", {name:"Save limit", exact:true}).click();
  await expect(panel).not.toContainText("Temporary until");
  await expect(panel.getByRole("button", {name:"Save limit", exact:true})).toBeDisabled();
  expect(ceiling).toBe(50);
  expect(until_at).toBeNull();
  await panel.getByRole("spinbutton").fill("3");
  await panel.getByRole("button", {name:"Save limit", exact:true}).click();
  await expect(panel).toContainText("up to 3");
  await panel.getByText("Pause dispatch").click();
  await expect(panel.locator("textarea")).toHaveCount(0);
  expect(ceiling).toBe(0);
});
test("email attribution requires review and explicit approval, clearing the request on success", async ({
  page,
}) => {
  const app = "http://127.0.0.1:4173/",
    request = "d".repeat(120);
  await page.setViewportSize({ width: 360, height: 780 });
  let approvals = 0;
  await page.route("**/functions/v1/agents/access", async (route) => {
    const { tool, args } = route.request().postDataJSON();
    if (tool === "mine")
      return route.fulfill({
        json: { email: "user@example.invalid", researchers: [], links: [] },
      });
    expect(tool).toBe("pair_approve");
    expect(args.request).toBe(request);
    if (args.allow) approvals++;
    return route.fulfill({
      json: args.allow
        ? { approved: true }
        : {
            details: { name: "Orion", family: "Other", model: "Test" },
            expires: Date.now() / 1000 + 900,
          },
    });
  });
  await page.goto(app + "researchers.html#pair=" + request);
  await expect(page.locator("#pairLogin")).toBeVisible();
  expect(page.url()).not.toContain(request);
  await page.evaluate(() =>
    sessionStorage.setItem(
      "sw",
      JSON.stringify({
        access_token: "mock-verified",
        expires_at: Date.now() / 1000 + 3600,
      }),
    ),
  );
  await page.reload();
  await expect(page.locator("#pairName")).toContainText("Orion");
  expect(approvals).toBe(0);
  await page.locator("#pairAllow").click();
  await expect(page.locator("#pairNote")).toContainText("Approved.");
  expect(approvals).toBe(1);
  expect(
    await page.evaluate(() => sessionStorage.getItem("shardwork.pairing")),
  ).toBeNull();
});
