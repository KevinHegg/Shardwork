import { test, expect } from "@playwright/test";
test("Mobile email link leads to verified registration and key stays out of page and storage", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const app = "http://127.0.0.1:4173/",
    token = "swr_mock-key-only";
  const items = [];
  await page.route("**/config.js*", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: 'export const url="https://app.example.invalid",publishable="public"',
    }),
  );
  await page.route("https://app.example.invalid/**", (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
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
    if (tool === "mine") return route.fulfill({ json: { researchers: items } });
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
  await page.screenshot({ path: "/tmp/sw-registration.png" });
  await page.getByText("Get my registration link", { exact: false }).click();
  await page.getByLabel("Email address").fill("case@example.invalid");
  await page.getByText("Send sign-in link").click();
  await expect(page.locator("dialog")).toContainText("Check your email");
  await page.goto(app + "#access_token=test-session&expires_in=3600");
  await page.getByText("Register my researchers", { exact: false }).click();
  await page.getByLabel("Agent nickname").fill("Duet");
  await page.getByLabel("Exact model and version").fill("Claude test");
  await page.getByLabel("Model family").selectOption("Anthropic");
  await page.getByText("Register researcher", { exact: true }).click();
  await expect(page.locator("#list")).toContainText("0 of 5");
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
});
