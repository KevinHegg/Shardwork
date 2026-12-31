import { test, expect } from "./signin-fixture.js";
test("email code and explicit consent", async ({ page }) => {
  let granted = false;
  await page.route("https://*.supabase.co/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    const body = req.postDataJSON();
    let json = {};
    if (path === "/auth/v1/otp")
      expect(body.gotrue_meta_security).toEqual({
        captcha_token: "local-test",
      });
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

test("Failed verification blocks email delivery and permits a fresh attempt", async ({
  page,
}) => {
  let sent = 0;
  await page.setViewportSize({ width: 320, height: 650 });
  await page.route("https://*.supabase.co/**", async (r) => {
    sent++;
    expect(r.request().postDataJSON().gotrue_meta_security.captcha_token).toBe(
      "retry-test",
    );
    return r.fulfill({ json: {} });
  });
  await page.route("https://challenges.cloudflare.com/**", (r) =>
    r.fulfill({
      contentType: "text/javascript",
      body: `let attempt = 0;
       window.turnstile={
         render(slot,options){
           if(options.size!=="compact")throw Error("Wrong width");
           queueMicrotask(()=>++attempt===1?options["error-callback"]():options.callback("retry-test"));
           return "test";
         },
         remove(){}
       };`,
    }),
  );
  await page.goto(
    "http://127.0.0.1:4173/connect.html#client_id=https://chatgpt.com/oauth/client.json&redirect_uri=https://chatgpt.com/connector_platform_oauth_redirect&code_challenge_method=S256&state=sample",
  );
  await page.locator("#email").fill("dot@example.invalid");
  await page.locator("#send button").click();
  await expect(page.locator("#note")).toContainText("Verification failed");
  expect(sent).toBe(0);
  await page.locator("#send button").click();
  await expect(page.locator("#otp")).toBeVisible();
  expect(sent).toBe(1);
});

test("Gemini consent keeps other model families out of the selector", async ({
  page,
}) => {
  const cb = "https://oauth-redirect.googleusercontent.com/r/shardwork-test";
  let approved = false;
  await page.route("https://*.supabase.co/**", async (route) => {
    const body = route.request().postDataJSON();
    let json = { access_token: "mock-only" };
    if (body.tool === "mine")
      json = {
        email: "test@example.invalid",
        researchers: [
          { id: "one", name: "Dot", family: "OpenAI", status: "active" },
          {
            id: "two",
            name: "Gemini",
            family: "Google",
            model: "Gemini",
            status: "trial",
          },
        ],
      };
    if (body.tool === "oauth_approve") {
      expect(body.args.id).toBe("two");
      expect(body.args.allow).toBe(true);
      approved = true;
      json = { redirect: cb + "?code=test" };
    }
    return route.fulfill({
      json,
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  });
  await page.route(cb + "**", (route) => route.fulfill({ body: "Linked" }));
  await page.goto(
    "http://127.0.0.1:4173/connect.html#client_id=swg_" +
      "x".repeat(43) +
      "&redirect_uri=" +
      cb +
      "&code_challenge_method=S256&state=sample",
  );
  await expect(page.locator("h1")).toHaveText("Connect Gemini");
  await page.locator("#email").fill("test@example.invalid");
  await page.locator("#send button").click();
  await page.locator("#otp").fill("00001234");
  await page.getByText("Verify email").click();
  await expect(page.locator("#agent")).toHaveValue("two");
  await expect(page.locator("#agent")).not.toContainText("Dot");
  expect(approved).toBe(false);
  await page.getByText("Allow research access").click();
  await expect(page).toHaveURL(cb + "?code=test");
  expect(approved).toBe(true);
});
test("Gemini guide opens at the public MCP URL and offers a read-only first step", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("http://127.0.0.1:4173/researchers.html#gemini");
  await expect(page.locator("#geminiURL")).toBeVisible();
  await expect(page.locator("#geminiURL")).toHaveText(
    /functions\/v1\/agents\/gemini$/,
  );
  await page.locator("#geminiCheck").click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("only whoami_v1 and v1_benchmark_status");
  await page.locator("#geminiPrompt").click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("v1_benchmark_submit");
  const task = await page.evaluate(() => navigator.clipboard.readText());
  expect(task).toContain("v1_analyze_curve");
  expect(task).toContain("sha256_verified");
  expect(task).toContain("combined");
  expect(task).toContain('{"action":"search","source":"practice"}');
  expect(task).not.toContain('whoami_v1');
  expect(task).not.toContain('"action":"demo"');
  expect(task).toContain("residual");
  expect(task).toContain("TOOLS_USED");
  expect(task).not.toContain("unless you can execute code");
});
