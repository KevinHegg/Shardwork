import { test, expect } from "@playwright/test";
test("Benchmark launch on mobile, live counters and both prompts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/agents/benchmark", (r) =>
    r.fulfill({ json: { agents: 2, answers: 21, cases: 1000 } }),
  );
  await page.goto("http://127.0.0.1:4173/benchmark.html");
  await expect(page.locator("#live")).toContainText("21 replies");
  await page.locator("#claude").click();
  await expect(page.locator("#prompt")).toHaveValue(/^Claude,.*Discovery 01/);
  await expect(page.locator("#prompt")).not.toHaveValue(/invitation/);
  await expect(page.locator("#setupClaude")).toHaveAttribute(
    "href",
    "./researchers.html?setup=claude",
  );
  await page.locator("#stage").selectOption("1000");
  await page.locator("#muse").click();
  await expect(page.locator("#prompt")).toHaveValue(
    /^Muse,[\s\S]*"set":"test"/,
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );
  await page.screenshot({ path: "/tmp/bench-mobile.png", fullPage: true });
});
