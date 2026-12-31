import { test, expect } from "@playwright/test";
test("email code and explicit consent", async ({ page }) => {
  let granted = false;
  await page.route("https://*.supabase.co/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    const body = req.postDataJSON();
    let json = {};
    if (path === "/auth/v1/verify") {
      expect(body).toEqual({
        email: "dot@example.invalid",
        token: "00001234",
        type: "email",
      });
      json = { access_token: "test-only", expires_in: 3600 };
    }
    if (path.endsWith("/access")) {
      expect(req.headers().authorization).toBe("Bearer test-only");
      json = { researchers: [], email: "dot@example.invalid" };
      if (body.tool === "oauth_approve") {
        expect(body.args.model).toBe("ChatGPT Dot (version undisclosed)");
        expect(body.args.allow).toBe(true);
        granted = true;
        json = {
          redirect:
            "https://chatgpt.com/connector_platform_oauth_redirect?code=test",
        };
      }
    }
    return route.fulfill({
      json,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  });
  await page.route("https://chatgpt.com/**", (route) =>
    route.fulfill({ body: "Linked" }),
  );
  await page.goto(
    "http://127.0.0.1:4173/connect.html#client_id=https://chatgpt.com/oauth/client.json&redirect_uri=https://chatgpt.com/connector_platform_oauth_redirect&code_challenge_method=S256&state=sample",
  );
  await page.locator("#email").fill("dot@example.invalid");
  await page.locator("#send button").click();
  await page.locator("#otp").fill("00001234");
  await page.getByText("Verify email").click();
  await expect(page.locator("#consent")).toBeVisible();
  expect(granted).toBe(false);
  expect(
    await page.evaluate(() => JSON.stringify([sessionStorage, localStorage])),
  ).not.toContain("test-only");
  await page.getByText("Allow research access").click();
  await expect(page).toHaveURL(/chatgpt.com\/connector_platform/);
  expect(granted).toBe(true);
});
